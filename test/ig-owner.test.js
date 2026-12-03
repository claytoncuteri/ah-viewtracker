import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeUrl, decryptToken, encryptToken, exchangeCode, inviteOk, makeState, ownerConnections, planReads,
  resetOwnerConnections, saveConnection, stateOk, sweepAccount, trackedInstagramHandles, viewsFromInsights, OWNER_METHOD,
} from '../lib/ig-owner.js';
import { instagramSampleEstimate } from '../lib/estimate.js';
import { withVerifiedTotals } from '../lib/verified.js';
import connect from '../api/ig-connect.js';

const env = { IG_APP_ID: '123', IG_APP_SECRET: 'app-secret-for-tests', IG_STORE_READ_WRITE_TOKEN: 'store', IG_CONNECT_CODE: 'invite-code-123456' };
const DAY = 86400000;
const now = Date.parse('2026-12-03T12:00:00Z');

function memoryStore() {
  const files = new Map();
  return {
    files,
    async read(name) { return files.has(name) ? JSON.parse(files.get(name)) : null; },
    async write(name, value) { files.set(name, JSON.stringify(value)); },
    async names(prefix) { return [...files.keys()].filter((name) => name.startsWith(prefix)); },
  };
}

/** A fake Instagram: `posts` is [{id, views, timestamp}], a missing views means "no insights". */
function fakeInstagram(posts, { limitAfter = Infinity, badToken = false } = {}) {
  const calls = { insights: 0 };
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.host === 'api.instagram.com') return json(200, { access_token: 'short', user_id: 'u1' });
    if (u.pathname === '/access_token') return json(200, { access_token: 'long-token', expires_in: 5184000 });
    if (u.pathname === '/refresh_access_token') return json(200, { access_token: 'refreshed-token', expires_in: 5184000 });
    if (badToken) return json(400, { error: { code: 190, message: 'Session expired' } });
    if (u.pathname === '/me') return json(200, { user_id: 'u1', username: 'ClaytonCuteri', account_type: 'MEDIA_CREATOR' });
    if (u.pathname === '/me/media') {
      const after = Number(u.searchParams.get('after') || 0);
      const page = posts.slice(after, after + 100).map(({ id, timestamp }) => ({ id, timestamp }));
      return json(200, { data: page, paging: after + 100 < posts.length ? { next: `https://graph.instagram.com/me/media?after=${after + 100}` } : {} });
    }
    const m = u.pathname.match(/^\/(.+)\/insights$/);
    if (m) {
      calls.insights++;
      if (calls.insights > limitAfter) return json(400, { error: { code: 4, message: 'Application request limit reached' } });
      const post = posts.find((p) => p.id === m[1]);
      if (post.views == null) return json(400, { error: { code: 100, message: 'Not supported for this media' } });
      return json(200, { data: [{ name: 'views', period: 'lifetime', values: [{ value: post.views }] }] });
    }
    return json(404, {});
  };
  return { fetchImpl, calls };
}

const posts = (n, start = now - 400 * DAY) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, views: 1000 + i, timestamp: new Date(start + i * DAY / 4).toISOString() }));

test('invite code, signed state and the Instagram login link', () => {
  assert.equal(inviteOk('invite-code-123456', env), true);
  assert.equal(inviteOk('wrong', env), false);
  assert.equal(inviteOk('anything', { ...env, IG_CONNECT_CODE: 'short' }), false, 'Too-short codes are refused');
  const state = makeState(env, now);
  assert.equal(stateOk(state, env, now + 60000), true);
  assert.equal(stateOk(state, env, now + 16 * 60000), false, 'State expires');
  assert.equal(stateOk(state.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), env, now), false, 'Tampered state fails');
  const link = new URL(authorizeUrl(env, now));
  assert.equal(link.host, 'www.instagram.com');
  assert.equal(link.searchParams.get('scope'), 'instagram_business_basic,instagram_business_manage_insights');
  assert.equal(link.searchParams.get('redirect_uri'), 'https://ah-viewtracker.vercel.app/api/ig-callback');
});

test('tokens are encrypted at rest and need the app secret to read', () => {
  const box = encryptToken('secret-token', env);
  assert.ok(!JSON.stringify(box).includes('secret-token'));
  assert.equal(decryptToken(box, env), 'secret-token');
  assert.throws(() => decryptToken(box, { IG_APP_SECRET: 'other' }));
});

test('login code becomes a long-lived token for the right username', async () => {
  const { fetchImpl } = fakeInstagram([]);
  const info = await exchangeCode('abc', { env, fetchImpl });
  assert.equal(info.username, 'claytoncuteri');
  assert.equal(info.token, 'long-token');
  assert.ok(info.expiresAt > Date.now() + 50 * DAY);
});

test('only tracked handles (including multi-handle entries) can connect', () => {
  const set = trackedInstagramHandles({ accounts: [
    { id: 'a', platforms: { instagram: { handle: '@ClaytonCuteri' } } },
    { id: 'b', platforms: { instagram: { handles: ['one', 'two'] } } },
    { id: 'c', enabled: false, platforms: { instagram: { handle: 'off' } } },
  ] });
  assert.deepEqual([...set].sort(), ['claytoncuteri', 'one', 'two']);
});

test('a big account fills in over several runs, then reports the exact total', async () => {
  const list = posts(260);
  const { fetchImpl } = fakeInstagram(list);
  const conn = { token: encryptToken('long-token', env) };
  const first = await sweepAccount(conn, {}, { env, fetchImpl, now, max: 200 });
  assert.equal(first.result, null, 'Not reported until every post was read once');
  assert.equal(first.progress.read, 200);
  const second = await sweepAccount(conn, first.cache, { env, fetchImpl, now, max: 200 });
  const want = list.reduce((sum, p) => sum + p.views, 0);
  assert.equal(second.result.views, want);
  assert.equal(second.result.viewsMethod, OWNER_METHOD);
  assert.equal(second.result.viewsComplete, true);
  assert.equal(second.result.viewsCounted, 260);
});

test('posts without insights count as read, and a rate limit stops the run without losing progress', async () => {
  const list = posts(10);
  list[3].views = null;
  const { fetchImpl } = fakeInstagram(list, { limitAfter: 6 });
  const conn = { token: encryptToken('long-token', env) };
  const first = await sweepAccount(conn, {}, { env, fetchImpl, now, concurrency: 1 });
  assert.equal(first.progress.stoppedEarly, true);
  assert.equal(first.progress.read, 6);
  const { fetchImpl: again } = fakeInstagram(list);
  const second = await sweepAccount(conn, first.cache, { env, fetchImpl: again, now });
  assert.equal(second.result.viewsCounted, 9);
  assert.match(second.result.viewsNote, /1 older posts have no view data/);
});

test('recent posts are re-read every run; old ones about weekly', () => {
  const media = [{ id: 'new', timestamp: new Date(now - DAY).toISOString() }, { id: 'old', timestamp: new Date(now - 300 * DAY).toISOString() }, { id: 'oldStale', timestamp: new Date(now - 300 * DAY).toISOString() }, { id: 'unread', timestamp: new Date(now - 300 * DAY).toISOString() }];
  const cache = { new: { checkedAt: now - 3600000 }, old: { checkedAt: now - DAY }, oldStale: { checkedAt: now - 8 * DAY } };
  assert.deepEqual(planReads(media, cache, { now }).map((m) => m.id), ['unread', 'new', 'oldStale']);
});

test('insights parsing accepts both response shapes', () => {
  assert.equal(viewsFromInsights({ data: [{ name: 'views', values: [{ value: 7 }] }] }), 7);
  assert.equal(viewsFromInsights({ data: [{ name: 'views', total_value: { value: 9 } }] }), 9);
  assert.equal(viewsFromInsights({ data: [] }), null);
});

test('collector: connected handle is read live, token refreshed when due, others untouched', async () => {
  resetOwnerConnections();
  const store = memoryStore();
  await saveConnection(store, { username: 'claytoncuteri', userId: 'u1', token: 'long-token', expiresAt: now + 10 * DAY }, env, now - 50 * DAY);
  const { fetchImpl } = fakeInstagram(posts(5));
  const owner = ownerConnections(env, { store, fetchImpl, now: () => now });
  const result = await owner.collect('@ClaytonCuteri');
  assert.equal(result.views, 5 * 1000 + 10);
  assert.equal(await owner.collect('someoneelse'), null, 'Unconnected accounts keep the public reader');
  const saved = await store.read('token-claytoncuteri.json');
  assert.equal(decryptToken(saved.token, env), 'refreshed-token', 'Token refreshed before it expires');
  assert.ok(!store.files.get('cache-claytoncuteri.json').includes('token'), 'The post cache holds no login key');
  resetOwnerConnections();
});

test('collector: an expired login falls back quietly instead of failing the run', async () => {
  resetOwnerConnections();
  const store = memoryStore();
  await saveConnection(store, { username: 'claytoncuteri', token: 't', expiresAt: now + 50 * DAY }, env, now);
  const { fetchImpl } = fakeInstagram(posts(3), { badToken: true });
  const owner = ownerConnections(env, { store, fetchImpl, now: () => now });
  assert.equal(await owner.collect('claytoncuteri'), null);
  resetOwnerConnections();
});

test('without the Meta app settings nothing changes', () => {
  resetOwnerConnections();
  assert.equal(ownerConnections({}), null);
});

test('a live owner count beats the typed-in total and the sample estimate', () => {
  const live = { views: 300, viewsComplete: true, viewsMethod: OWNER_METHOD, viewsCounted: 90, posts: 100, status: 'available' };
  const snapshot = { accounts: [{ id: 'claytoncuteri', platforms: { instagram: live } }], history: [], projection: { recorded: 300 } };
  const out = withVerifiedTotals(snapshot, [{ handle: 'claytoncuteri', totals: [{ platform: 'instagram', views: 246000000, as_of: '2026-11-23', source: 'x' }] }]);
  assert.equal(out.accounts[0].platforms.instagram.views, 300);
  assert.equal(instagramSampleEstimate({ id: 'claytoncuteri', platforms: { instagram: { ...live, handle: 'claytoncuteri' } } }), null);
});

test('the invite page refuses wrong codes and is never indexed', () => {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = body; } };
  connect({ url: '/api/ig-connect?invite=nope' }, res);
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow');
  const ok = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = body; } };
  connect({ url: '/api/ig-connect?invite=invite-code-123456' }, ok);
  assert.equal(ok.statusCode, 200);
  assert.match(ok.body, /https:\/\/www\.instagram\.com\/oauth\/authorize\?/);
  for (const k of Object.keys(env)) if (!(k in saved)) delete process.env[k];
});
