// Owner-connected Instagram: a creator opens a private invite link, logs in with
// Instagram ("Instagram API with Instagram Login"), and the collector then reads the
// real view count of every post they made, through Instagram's official API.
//
// - Login keys (access tokens) are encrypted (AES-256-GCM) and kept in a private
//   Vercel Blob store, never in this public repo or the snapshot.
// - Only handles listed in accounts.json can connect.
// - Each run reads a capped number of posts, so a big account fills in over a few
//   runs. Until every post has been read once, the old public reading stays.
import crypto from 'node:crypto';

export const OWNER_METHOD = 'owner_connected_insights';
export const SCOPES = ['instagram_business_basic', 'instagram_business_manage_insights'];
const GRAPH = 'https://graph.instagram.com';
const STORE_PREFIX = 'ig-owner/';
const DAY = 86400000;
const RECENT_DAYS = 30; // posts this new are re-read every run; their counts still move
const STALE_DAYS = 7; // older posts are re-read about once a week
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80002]);

export function ownerConfigured(env = process.env) {
  return Boolean(env.IG_APP_ID && env.IG_APP_SECRET && storeToken(env));
}

function storeToken(env) {
  return env.IG_STORE_READ_WRITE_TOKEN || '';
}

export function redirectUri(env = process.env) {
  return env.IG_REDIRECT_URI || 'https://ah-viewtracker.vercel.app/api/ig-callback';
}

// ---------- secrets ----------

function key(env, purpose) {
  if (!env.IG_APP_SECRET) throw Error('IG_APP_SECRET is not set');
  return Buffer.from(crypto.hkdfSync('sha256', env.IG_APP_SECRET, 'ah-viewtracker', purpose, 32));
}

export function encryptToken(token, env = process.env) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(env, 'token'), iv);
  const data = Buffer.concat([cipher.update(String(token), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function decryptToken(box, env = process.env) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(env, 'token'), Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]).toString('utf8');
}

/** Compare a submitted invite code with IG_CONNECT_CODE without leaking timing. */
export function inviteOk(code, env = process.env) {
  const want = env.IG_CONNECT_CODE || '';
  if (want.length < 12 || typeof code !== 'string') return false;
  const a = crypto.createHash('sha256').update(code).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
}

/** OAuth state: signed, expires after 15 minutes, so the callback knows the invite was checked. */
export function makeState(env = process.env, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ t: now, n: crypto.randomBytes(9).toString('base64url') })).toString('base64url');
  const sig = crypto.createHmac('sha256', key(env, 'state')).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function stateOk(state, env = process.env, now = Date.now()) {
  if (typeof state !== 'string' || !state.includes('.')) return false;
  const [body, sig] = state.split('.');
  const want = crypto.createHmac('sha256', key(env, 'state')).update(body).digest('base64url');
  if (!sig || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return false;
  try {
    const { t } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    return typeof t === 'number' && now - t >= 0 && now - t < 15 * 60000;
  } catch { return false; }
}

export function authorizeUrl(env = process.env, now = Date.now()) {
  const params = new URLSearchParams({
    client_id: env.IG_APP_ID,
    redirect_uri: redirectUri(env),
    response_type: 'code',
    scope: SCOPES.join(','),
    state: makeState(env, now),
    force_reauth: 'true',
  });
  return `https://www.instagram.com/oauth/authorize?${params}`;
}

// ---------- handles ----------

export function trackedInstagramHandles(config) {
  const out = new Set();
  for (const account of config?.accounts || []) {
    if (account.enabled === false) continue;
    const spec = account.platforms?.instagram;
    if (!spec) continue;
    for (const h of [spec.handle, ...(Array.isArray(spec.handles) ? spec.handles : [])]) {
      if (h) out.add(cleanHandle(h));
    }
  }
  return out;
}

export function cleanHandle(h) {
  return String(h || '').trim().replace(/^@+/, '').toLowerCase();
}

// ---------- Instagram API ----------

async function getJson(fetchImpl, url, init) {
  const response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20000) });
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  return { ok: response.ok, status: response.status, body };
}

function apiError(r, what) {
  const e = Error(`${what}: ${r.body?.error?.message || r.body?.error_message || `HTTP ${r.status}`}`);
  e.code = r.body?.error?.code ?? null;
  e.rateLimited = RATE_LIMIT_CODES.has(e.code) || r.status === 429;
  e.badToken = e.code === 190;
  return e;
}

/** Code from the login redirect → long-lived (60-day) token and the account's username. */
export async function exchangeCode(code, { env = process.env, fetchImpl = fetch } = {}) {
  const form = new URLSearchParams({
    client_id: env.IG_APP_ID, client_secret: env.IG_APP_SECRET,
    grant_type: 'authorization_code', redirect_uri: redirectUri(env), code,
  });
  const short = await getJson(fetchImpl, 'https://api.instagram.com/oauth/access_token', { method: 'POST', body: form });
  const shortToken = short.body?.access_token || short.body?.data?.[0]?.access_token;
  if (!short.ok || !shortToken) throw apiError(short, 'Instagram login');
  const longParams = new URLSearchParams({ grant_type: 'ig_exchange_token', client_secret: env.IG_APP_SECRET, access_token: shortToken });
  const long = await getJson(fetchImpl, `${GRAPH}/access_token?${longParams}`);
  if (!long.ok || !long.body?.access_token) throw apiError(long, 'Long-lived token');
  const me = await getJson(fetchImpl, `${GRAPH}/me?${new URLSearchParams({ fields: 'user_id,username,account_type,media_count', access_token: long.body.access_token })}`);
  if (!me.ok || !me.body?.username) throw apiError(me, 'Instagram profile');
  return {
    token: long.body.access_token,
    expiresAt: Date.now() + (Number(long.body.expires_in) || 60 * 86400) * 1000,
    username: cleanHandle(me.body.username),
    userId: String(me.body.user_id || me.body.id || ''),
    accountType: me.body.account_type || null,
  };
}

async function refreshIfDue(conn, { env, fetchImpl, now }) {
  const age = now - (conn.refreshedAt || conn.connectedAt || 0);
  if (conn.expiresAt - now > 30 * DAY || age < DAY) return null;
  const token = decryptToken(conn.token, env);
  const r = await getJson(fetchImpl, `${GRAPH}/refresh_access_token?${new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token })}`);
  if (!r.ok || !r.body?.access_token) throw apiError(r, 'Token refresh');
  return { ...conn, token: encryptToken(r.body.access_token, env), refreshedAt: now, expiresAt: now + (Number(r.body.expires_in) || 60 * 86400) * 1000 };
}

async function listMedia(token, fetchImpl) {
  const media = [];
  let url = `${GRAPH}/me/media?${new URLSearchParams({ fields: 'id,timestamp,media_product_type', limit: '100', access_token: token })}`;
  const seen = new Set();
  while (url && !seen.has(url) && media.length < 20000) {
    seen.add(url);
    const r = await getJson(fetchImpl, url);
    if (!r.ok) throw apiError(r, 'Media list');
    for (const item of r.body?.data || []) if (item?.id) media.push(item);
    url = r.body?.paging?.next || null;
  }
  return media;
}

export function viewsFromInsights(body) {
  const row = (body?.data || []).find((item) => item?.name === 'views');
  const value = row?.values?.[0]?.value ?? row?.total_value?.value;
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/** Which posts to read this run: never-read first, then recent ones, then the least recently read. */
export function planReads(media, cache, { now = Date.now(), max = 250 } = {}) {
  const fresh = [], recent = [], stale = [];
  for (const item of media) {
    const known = cache[item.id];
    const posted = Date.parse(item.timestamp || '') || 0;
    if (!known) fresh.push(item);
    else if (now - posted < RECENT_DAYS * DAY) recent.push(item);
    else if (now - (known.checkedAt || 0) > STALE_DAYS * DAY) stale.push(item);
  }
  stale.sort((a, b) => (cache[a.id].checkedAt || 0) - (cache[b.id].checkedAt || 0));
  return [...fresh, ...recent, ...stale].slice(0, max);
}

/**
 * Read views for one connected account and update its cache.
 * Returns the tracker result when every post has been read at least once, else null.
 */
export async function sweepAccount(conn, cache, { env = process.env, fetchImpl = fetch, now = Date.now(), max = Number(env.IG_OWNER_MAX_READS || 250), concurrency = 4 } = {}) {
  const token = decryptToken(conn.token, env);
  const media = await listMedia(token, fetchImpl);
  const ids = new Set(media.map((item) => item.id));
  const next = Object.fromEntries(Object.entries(cache || {}).filter(([id]) => ids.has(id)));
  const queue = planReads(media, next, { now, max });
  let stopped = null;
  let cursor = 0;
  async function worker() {
    while (!stopped && cursor < queue.length) {
      const item = queue[cursor++];
      const r = await getJson(fetchImpl, `${GRAPH}/${encodeURIComponent(item.id)}/insights?${new URLSearchParams({ metric: 'views', access_token: token })}`);
      if (r.ok) { next[item.id] = { views: viewsFromInsights(r.body), checkedAt: now }; continue; }
      const error = apiError(r, 'Post views');
      if (error.rateLimited || error.badToken) { stopped = error; break; }
      // Some posts (for example ones made before the account went professional) have no insights.
      next[item.id] = { views: null, unsupported: true, checkedAt: now };
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  if (stopped?.badToken) throw stopped;
  const read = media.filter((item) => next[item.id]);
  const counted = read.filter((item) => Number.isFinite(next[item.id].views));
  const complete = media.length > 0 && read.length === media.length;
  const views = counted.reduce((sum, item) => sum + next[item.id].views, 0);
  const noData = read.length - counted.length;
  return {
    cache: next,
    progress: { read: read.length, total: media.length, stoppedEarly: Boolean(stopped) },
    result: complete ? {
      ok: true,
      source: 'instagram-owner-connected',
      views,
      viewsComplete: true,
      viewsCounted: counted.length,
      viewsListed: media.length,
      posts: media.length,
      viewsMethod: OWNER_METHOD,
      viewsNote: `Connected by the owner: Instagram's own view count on ${counted.length} posts${noData ? ` (${noData} older posts have no view data)` : ''}.`,
    } : null,
  };
}

// ---------- private store (Vercel Blob) ----------

export function blobStore(env = process.env, lib = () => import('@vercel/blob')) {
  const token = storeToken(env);
  const access = env.IG_STORE_ACCESS || 'private';
  return {
    async read(name) {
      const { get } = await lib();
      try {
        const r = await get(STORE_PREFIX + name, { access, token, useCache: false });
        if (!r || r.statusCode !== 200) return null;
        return JSON.parse(await new Response(r.stream).text());
      } catch (error) {
        if (error?.name === 'BlobNotFoundError' || /not found/i.test(error?.message || '')) return null;
        throw error;
      }
    },
    async write(name, value) {
      const { put } = await lib();
      await put(STORE_PREFIX + name, JSON.stringify(value), {
        access, token, addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 60,
      });
    },
    async names(prefix) {
      const { list } = await lib();
      const out = [];
      let cursor;
      do {
        const page = await list({ prefix: STORE_PREFIX + prefix, token, cursor });
        for (const blob of page.blobs) out.push(blob.pathname.slice(STORE_PREFIX.length));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return out;
    },
  };
}

export async function saveConnection(store, info, env = process.env, now = Date.now()) {
  await store.write(`token-${info.username}.json`, {
    version: 1,
    username: info.username,
    userId: info.userId,
    accountType: info.accountType,
    connectedAt: now,
    refreshedAt: now,
    expiresAt: info.expiresAt,
    token: encryptToken(info.token, env),
  });
}

// ---------- collector side ----------

let loaded = null;

/** Called once per collect run; returns a lookup the Instagram collector uses per handle. */
export function ownerConnections(env = process.env, { store = blobStore(env), fetchImpl = fetch, now = () => Date.now() } = {}) {
  if (!ownerConfigured(env)) return null;
  if (!loaded) loaded = { env, store, fetchImpl, now, byHandle: null };
  return {
    async collect(handle) {
      const state = loaded;
      if (!state.byHandle) {
        state.byHandle = new Map();
        for (const name of await state.store.names('token-')) {
          const conn = await state.store.read(name);
          if (conn?.username) state.byHandle.set(conn.username, conn);
        }
      }
      let conn = state.byHandle.get(cleanHandle(handle));
      if (!conn) return null;
      try {
        const refreshed = await refreshIfDue(conn, { env: state.env, fetchImpl: state.fetchImpl, now: state.now() });
        if (refreshed) { conn = refreshed; await state.store.write(`token-${conn.username}.json`, conn); }
        const cacheName = `cache-${conn.username}.json`;
        const cache = (await state.store.read(cacheName))?.media || {};
        const out = await sweepAccount(conn, cache, { env: state.env, fetchImpl: state.fetchImpl, now: state.now() });
        await state.store.write(cacheName, { username: conn.username, updatedAt: new Date(state.now()).toISOString(), progress: out.progress, media: out.cache });
        if (!out.result) console.log(`Instagram @${conn.username}: connected, ${out.progress.read} of ${out.progress.total} posts read so far.`);
        return out.result;
      } catch (error) {
        console.log(`Instagram @${conn.username}: connected account could not be read (${error.message}).${error.badToken ? ' They need to open the connect link again.' : ''}`);
        return null;
      }
    },
  };
}

export function resetOwnerConnections() { loaded = null; }
