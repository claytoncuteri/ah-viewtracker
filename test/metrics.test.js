import test from 'node:test';
import assert from 'node:assert/strict';
import { num, sumNumbers } from '../lib/num.js';
import { mergePlatform, platformUrl, samePlatformHandle, sumObservations } from '../lib/platforms.js';
import { instagramSampleEstimate, sampleEstimateNote, withViewEstimates } from '../lib/estimate.js';
import { rankAccounts } from '../lib/aggregate.js';
import { parseFacebookCounts } from '../collector/facebook.js';
import { instagramFromProfile, instagramEmbedCounts } from '../collector/public.js';
import { aggregate, DEFAULT_FILTER, growthFor, toggleSelection } from '../lib/aggregate.js';
import { chooseRate, estimateAt, measuredRate } from '../lib/project.js';
import { createLiveCounter, introDisplay, INTRO_MS } from '../lib/live.js';
import { mergeTikTokObservations, velocityFromVideos } from '../collector/tiktok.js';
import { combineTikTok, parseTikTokEmbed, parseTikTokProfile } from '../collector/tiktok.js';
import { interpretApifyItems } from '../collector/apify-tiktok.js';

test('missing numbers stay null and are not summed as zero', () => {
  assert.equal(num(null), null);
  assert.equal(num(''), null);
  assert.equal(num('nope'), null);
  assert.equal(num(0), 0);
  assert.equal(sumNumbers([null, undefined]), null);
  assert.equal(sumNumbers([null, 0, 4]), 4);
});

test('a failed collect never wipes a previous reading', () => {
  const prev = { status: 'available', views: 10, likes: 5, followers: 2, comments: null, viewsComplete: true };
  const failed = mergePlatform(prev, { ok: false, error: 'timeout' }, { checkedAt: '2026-11-22T00:00:00.000Z' });
  assert.equal(failed.views, 10);
  assert.equal(failed.likes, 5);
  assert.equal(failed.status, 'stale');
  assert.equal(failed.error, 'timeout');

  const empty = mergePlatform(null, { ok: false, error: 'not found' });
  assert.equal(empty.views, null);
  assert.equal(empty.followers, null);
  assert.equal(empty.status, 'unavailable');
});

test('a null field on success keeps the previous number, and a real zero is kept', () => {
  const prev = { views: 10, likes: 5, followers: 2, comments: 1, viewsComplete: true };
  const kept = mergePlatform(prev, { ok: true, views: null, likes: 9, followers: 4, comments: null, source: 'test' });
  assert.equal(kept.views, 10);
  assert.equal(kept.likes, 9);
  assert.equal(kept.followers, 4);
  assert.equal(kept.comments, 1);
  const zero = mergePlatform(prev, { ok: true, views: 0, likes: 0, followers: 0, comments: 0, viewsComplete: true });
  assert.equal(zero.views, 0);
  assert.equal(zero.likes, 0);
});

const snapshot = {
  accounts: [
    {
      id: 'quest', handle: 'quest', name: 'Quest', category: 'quests',
      platforms: {
        tiktok: { handle: 'quest', status: 'partial', views: 100, likes: 5, comments: null, followers: 20, viewsComplete: false },
        youtube: { handle: 'quest', status: 'unavailable', views: null, likes: null, comments: null, followers: null },
      },
    },
    {
      id: 'fan', handle: 'fan', name: 'Fan page', category: 'fan',
      platforms: {
        tiktok: { handle: 'fan', status: 'available', views: 50, likes: null, comments: 3, followers: 8, viewsComplete: true },
      },
    },
    {
      id: 'person', handle: 'person', name: 'Person', category: 'creators',
      platforms: {
        tiktok: { handle: 'person', status: 'available', views: 999, likes: 40, comments: 1, followers: 70, viewsComplete: true },
      },
    },
  ],
};

test('all accounts and platforms are included by default and nulls are not zeros', () => {
  assert.deepEqual(DEFAULT_FILTER.categories, ['all']);
  assert.deepEqual(DEFAULT_FILTER.platforms, ['all']);
  const view = aggregate(snapshot);
  assert.equal(view.matched, 3);
  assert.equal(view.views, 1149);
  assert.equal(view.likes, 45);
  assert.equal(view.comments, 4);
  assert.equal(view.followers, 98);
  assert.equal(view.viewsPartial, true);
  assert.equal(view.platformTotals.youtube.views, null);
  assert.equal(view.platformTotals.tiktok.views, 1149);
});

test('multi-select filters recompute totals and All is exclusive', () => {
  const creators = aggregate(snapshot, { categories: ['creators'], platforms: ['all'] });
  assert.equal(creators.matched, 1);
  assert.equal(creators.views, 999);
  const both = aggregate(snapshot, { categories: ['quests', 'fan'], platforms: ['tiktok', 'youtube'] });
  assert.equal(both.views, 150);
  assert.equal(both.platformTotals.youtube.views, null);
  assert.equal(toggleSelection(['all'], 'tiktok').join(), 'tiktok');
  assert.equal(toggleSelection(['tiktok', 'youtube'], 'tiktok').join(), 'youtube');
  assert.equal(toggleSelection(['youtube'], 'youtube').join(), 'all');
  assert.equal(toggleSelection(['tiktok', 'instagram'], 'all').join(), 'all');
  const search = aggregate(snapshot, { categories: ['all'], platforms: ['tiktok'], query: 'fan' });
  assert.deepEqual(search.accounts.map((account) => account.id), ['fan']);
  assert.equal(search.views, 50);
});

test('growth uses a snapshot at least a day old and ignores null history', () => {
  const now = Date.parse('2026-11-22T00:00:00.000Z');
  const history = [
    { checkedAt: '2026-11-20T00:00:00.000Z', accounts: { quest: { tiktok: { views: 40 } } } },
    { checkedAt: '2026-11-21T12:00:00.000Z', accounts: { quest: { tiktok: { views: 80 } } } },
  ];
  const account = aggregate(snapshot).accounts.find((item) => item.id === 'quest');
  const growth = growthFor(history, account, 'views', 'all', now);
  assert.equal(growth.delta, 60);
  const tooSoon = growthFor([
    { checkedAt: '2026-11-21T12:00:00.000Z', accounts: { quest: { tiktok: { views: 80 } } } },
  ], account, 'views', 'all', now);
  assert.equal(tooSoon, null);
});

test('the opening count-up eases from zero onto the live value', () => {
  assert.equal(introDisplay(75518, 0, INTRO_MS, false), 0);
  const halfway = introDisplay(1000, INTRO_MS / 2, INTRO_MS, false);
  assert.ok(Math.abs(halfway - 968.75) < 0.001);
  assert.ok(halfway > 900);
  const projected = 75518 + 0.5 * (INTRO_MS / 1000);
  assert.equal(introDisplay(projected, INTRO_MS, INTRO_MS, false), projected);
  assert.equal(introDisplay(projected, INTRO_MS + 1000, INTRO_MS, false), projected);
  assert.equal(introDisplay(75518, 0, INTRO_MS, true), 75518);
  assert.equal(Math.floor(introDisplay(1000.9, INTRO_MS, INTRO_MS, false)), 1000);
  const lateLive = 5000000;
  const late = introDisplay(lateLive, INTRO_MS - 16, INTRO_MS, false);
  assert.ok(Math.abs(late - lateLive) < 1);
  const counter = createLiveCounter();
  const start = 1_700_000_000_000;
  counter.push(1200, 0.4, start);
  let previous = 0;
  for (let elapsed = 0; elapsed <= INTRO_MS; elapsed += 16) {
    const live = counter.sample(start + elapsed);
    const shown = Math.floor(introDisplay(live, elapsed, INTRO_MS, false));
    assert.equal(Number.isInteger(shown), true);
    assert.ok(shown >= previous);
    previous = shown;
  }
  const landed = counter.sample(start + INTRO_MS);
  assert.equal(Math.floor(introDisplay(landed, INTRO_MS, INTRO_MS, false)), Math.floor(landed));
});

test('the live counter climbs every moment and never steps down', () => {
  const counter = createLiveCounter();
  const start = Date.parse('2026-11-22T00:00:00.000Z');
  counter.push(1000, 0.5, start);
  const later = counter.sample(start + 2000);
  assert.ok(later >= 1000.9 && later <= 1001.1);
  counter.push(900, 0.5, start + 2000);
  const held = counter.sample(start + 2000);
  assert.ok(held >= later - 0.001);
  const stillUp = counter.sample(start + 4000);
  assert.ok(stillUp > held);
  assert.equal(chooseRate(0, 0.25).source, 'video-velocity');
  assert.equal(chooseRate(1.2, 0.25).source, 'measured');
  const hour = 3600 * 1000;
  const rate = velocityFromVideos([
    { id: '1', playCount: 3600, createdAt: start - hour },
  ], start);
  assert.ok(Math.abs(rate - 1) < 0.01);
});

test('the live estimate ticks only from a positive measured rate', () => {
  const config = { accounts: [{ id: 'quest', name: 'Quest', handle: 'quest', category: 'quests' }] };
  const history = [
    { checkedAt: '2026-11-21T00:00:00.000Z', accounts: { quest: { tiktok: { views: 1000 } } } },
    { checkedAt: '2026-11-21T01:00:00.000Z', accounts: { quest: { tiktok: { views: 1360 } } } },
  ];
  const rate = measuredRate(history, config);
  assert.equal(rate.perSecond, 0.1);
  const estimate = estimateAt(rate, 1360, Date.parse('2026-11-21T01:00:10.000Z'));
  assert.equal(estimate.mode, 'estimate');
  assert.equal(estimate.value, 1361);
  const held = estimateAt({ ...rate, perSecond: -2 }, 1360, Date.parse('2026-11-21T02:00:00.000Z'));
  assert.equal(held.mode, 'flat');
  assert.equal(held.value, 1360);
  const still = estimateAt({ perSecond: null, anchorAt: rate.anchorAt }, 1360, Date.now());
  assert.equal(still.mode, 'recorded');
  assert.equal(still.value, 1360);
});

test('tiktok public parse keeps profile likes and marks a short embed partial', () => {
  const profileHtml = `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: {
      'webapp.user-detail': {
        statusCode: 0,
        userInfo: {
          user: { uniqueId: 'americahousedc', nickname: 'America House' },
          stats: { followerCount: 113, heartCount: 910, videoCount: 39 },
        },
      },
    },
  })}</script>`;
  const embedHtml = `<script id="__FRONTITY_CONNECT_STATE__" type="application/json">${JSON.stringify({
    source: { data: { '/embed/@americahousedc': { videoList: [{ id: '1', playCount: 270 }, { id: '2', playCount: 30 }] } } },
  })}</script>`;
  const combined = combineTikTok(parseTikTokProfile(profileHtml), parseTikTokEmbed(embedHtml));
  assert.equal(combined.ok, true);
  assert.equal(combined.followers, 113);
  assert.equal(combined.likes, 910);
  assert.equal(combined.views, 300);
  assert.equal(combined.viewsComplete, false);
  assert.equal(combined.comments, null);
});

test('ranks use the summed metric for the selected platforms', () => {
  const rows = [
    { id: 'americaclipping', name: 'America Clipping', views: 124, followers: 41, likes: 3 },
    { id: 'americahousedc', name: 'America House DC', views: 66863, followers: 537, likes: 911 },
    { id: 'ganadelrey', name: 'Gana Mukhtar', views: 26149113, followers: 13400, likes: 3000000 },
    { id: 'brandon', name: 'Brandon Conceicao', views: 942643, followers: 297000, likes: 109900 },
  ];
  assert.deepEqual(rankAccounts(rows, 'followers').map((row) => row.id), ['brandon', 'ganadelrey', 'americahousedc', 'americaclipping']);
  assert.notEqual(rankAccounts(rows, 'followers')[0].id, 'ganadelrey');
  assert.equal(rankAccounts(rows, 'views')[0].id, 'ganadelrey');
  const instagramOnly = [
    { id: 'ganadelrey', name: 'Gana Mukhtar', views: null, followers: null, likes: null },
    { id: 'brandon', name: 'Brandon Conceicao', views: null, followers: 297000, likes: null },
    { id: 'americaclipping', name: 'America Clipping', views: null, followers: 41, likes: null },
    { id: 'americahousedc', name: 'America House DC', views: null, followers: 537, likes: null },
  ];
  const followers = rankAccounts(instagramOnly, 'followers').map((row) => row.id);
  assert.deepEqual(followers, ['brandon', 'americahousedc', 'americaclipping', 'ganadelrey']);
  const summed = sumObservations([
    { ok: true, views: 1000, followers: 10, viewsComplete: true, viewsCounted: 2 },
    { ok: true, views: 250, followers: 4, viewsComplete: true, viewsCounted: 1 },
  ]);
  assert.equal(summed.views, 1250);
  assert.equal(summed.followers, 14);
  assert.equal(summed.viewsComplete, true);
});

test('instagram followers stay out of the view total', () => {
  const result = instagramFromProfile({
    username: 'prophetmode',
    edge_followed_by: { count: 1102431 },
    edge_owner_to_timeline_media: {
      count: 80,
      edges: [
        { node: { video_play_count: 1200, edge_liked_by: { count: 40 }, edge_media_to_comment: { count: 3 } } },
        { node: { edge_liked_by: { count: 10 }, edge_media_to_comment: { count: 1 } } },
      ],
    },
  });
  assert.equal(result.followers, 1102431);
  assert.equal(result.views, 1200);
  assert.equal(result.likes, 50);
  assert.equal(result.comments, 4);
  assert.equal(result.viewsComplete, false);
  assert.notEqual(result.views, result.followers);
});

test('facebook public text keeps follower counts and ignores a page with none', () => {
  const html = '<meta property="og:description" content="Clayton Cuteri. 465,671 followers &#xb7; 19,824 talking about this." />';
  assert.equal(parseFacebookCounts(html).followers, 465671);
  assert.equal(parseFacebookCounts(html).likes, null);
  const likesOnly = '<meta property="og:description" content="Example Page. 1,200 likes." />';
  assert.equal(parseFacebookCounts(likesOnly).likes, 1200);
  assert.equal(parseFacebookCounts(likesOnly).followers, null);
  assert.deepEqual(parseFacebookCounts('<html>login</html>'), { followers: null, likes: null });
  assert.equal(platformUrl('facebook', 'clayton.cuteri.2025'), 'https://www.facebook.com/clayton.cuteri.2025');
  assert.equal(platformUrl('facebook', '61583541975692'), 'https://www.facebook.com/profile.php?id=61583541975692');
  assert.equal(samePlatformHandle({ handle: 'claytoncuteri' }, 'claytoncuterii'), false);
  assert.equal(samePlatformHandle({ handle: '@Sydney.Thackray' }, 'sydney.thackray'), true);
});

test('apify video rows do not invent a lifetime like total from one digg count', () => {
  const parsed = interpretApifyItems([
    { playCount: 10, diggCount: 2, commentCount: 1, authorMeta: { fans: 100, video: 40 } },
    { playCount: 15, diggCount: 3, commentCount: 0, authorMeta: { fans: 100, video: 40 } },
  ]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.followers, 100);
  assert.equal(parsed.views, 25);
  assert.equal(parsed.viewsComplete, false);
  assert.equal(parsed.likes, null);
  assert.equal(parsed.comments, null);
});

test('Instagram profile previews count distinct posts and only matched reel views', async () => {
  const embed = body => JSON.stringify({ contextJSON: JSON.stringify(body) });
  const media = { id: '12', shortcode: 'abc', is_video: true, edge_liked_by: { count: 18 }, edge_media_to_comment: { count: 3 } };
  const html = embed({ context: { username: 'sample', posts_count: 25, graphql_media: [media, media].map(shortcode_media => ({ shortcode_media })) } });
  const collect = id => instagramEmbedCounts(html, 'sample', async () => embed({ gql_data: { shortcode_media: { id, video_view_count: 75 } } }));
  const result = await collect('12');
  assert.deepEqual([result.views, result.likes, result.comments, result.viewsComplete], [75, 18, 3, false]);
  assert.equal((await collect('99')).views, null);
  assert.equal(await instagramEmbedCounts(html, 'someone_else'), null);
});

test('a short TikTok list cannot replace a fuller stored total', () => {
  const stored = {
    views: 41003542,
    viewsCounted: 1321,
    viewsListed: 1260,
    viewsComplete: false,
    likes: 3100000,
    comments: 36390,
    viewsPerSecond: 0.34,
    viewsNote: 'Sum of play counts on 1321 unique public videos. Not an estimate.',
  };
  const short = {
    ok: true,
    views: 1992680,
    viewsCounted: 80,
    viewsListed: 1260,
    viewsComplete: true,
    likes: 3101000,
    comments: 10,
    viewsPerSecond: 9,
    source: 'tiktok-public-profile+ytdlp',
  };
  const kept = mergePlatform(stored, short, { checkedAt: '2026-12-03T02:22:47.594Z' });
  assert.equal(kept.views, 41003542);
  assert.equal(kept.viewsCounted, 1321);
  assert.equal(kept.comments, 36390);
  assert.equal(kept.viewsPerSecond, 0.34);
  assert.equal(kept.likes, 3101000);
  const marianne = mergePlatform(
    { views: 1963226, viewsCounted: 1415, viewsListed: 1368, viewsComplete: false },
    { ok: true, views: 89761, viewsCounted: 40, viewsListed: 1368, viewsComplete: false },
  );
  assert.equal(marianne.views, 1963226);
  const longer = mergePlatform(stored, { ...short, views: 41100000, viewsCounted: 1322, viewsComplete: false });
  assert.equal(longer.views, 41100000);
  assert.equal(longer.viewsCounted, 1322);
});

test('a full recount can replace a stored total that is far above the listed video count', () => {
  const doubled = { views: 80000000, viewsCounted: 2520, viewsListed: 1260, viewsComplete: false };
  const full = mergePlatform(doubled, { ok: true, views: 41000000, viewsCounted: 1260, viewsListed: 1260, viewsComplete: true });
  assert.equal(full.views, 41000000);
  const stillShort = mergePlatform(doubled, { ok: true, views: 1992680, viewsCounted: 80, viewsListed: 1260, viewsComplete: false });
  assert.equal(stillShort.views, 80000000);
});

test('within one TikTok collect, more videos counted beat a shorter complete list', () => {
  const merged = mergeTikTokObservations(
    { ok: true, source: 'ytdlp', views: 41000000, viewsCounted: 1321, viewsListed: 1260, viewsComplete: false, followers: 13600 },
    { ok: true, source: 'apify', views: 2000000, viewsCounted: 80, viewsListed: 1260, viewsComplete: true, followers: 13600 },
  );
  assert.equal(merged.views, 41000000);
  assert.equal(merged.viewsCounted, 1321);
});

test('Clayton and Brandon Instagram views are the sample average times post count', () => {
  const snapshot = {
    meaning: 'Recorded views.',
    projection: { recorded: 1000, perSecond: 0.5, anchorAt: '2026-12-03T00:00:00.000Z' },
    accounts: [
      {
        id: 'claytoncuteri', name: 'Clayton Cuteri', handle: 'claytoncuteri', category: 'creators',
        platforms: {
          instagram: { handle: 'claytoncuteri', views: 280084, likes: 39203, comments: 1611, viewsCounted: 6, viewsListed: 1065, posts: 1065, viewsComplete: false },
          youtube: { handle: 'ClaytonCuteriACP', views: 18887443, viewsComplete: true },
        },
      },
      {
        id: 'brandon_conceicao', name: 'Brandon Conceicao', handle: 'brandon_conceicao', category: 'creators',
        platforms: {
          instagram: { handle: 'brandon_conceicao', views: 290391, likes: 44707, viewsCounted: 7, posts: 372, viewsComplete: false },
        },
      },
      {
        id: 'drserbyn', name: 'Dr. Marianne Serbyn', handle: 'drserbyn', category: 'creators',
        platforms: {
          instagram: { handle: 'drserbyn', views: 25718, viewsCounted: 6, posts: 309, viewsComplete: false },
        },
      },
      {
        id: 'clayton.financial', name: 'Clayton Financial', handle: 'clayton.financial', category: 'creators',
        platforms: {
          instagram: { handle: 'clayton.financial', views: 1000, viewsCounted: 6, posts: 400, viewsComplete: false },
        },
      },
    ],
    history: [
      {
        checkedAt: '2026-12-03T00:00:00.000Z',
        accounts: {
          claytoncuteri: { instagram: { views: 280084 }, youtube: { views: 18887423 } },
          brandon_conceicao: { instagram: { views: 290391 } },
          drserbyn: { instagram: { views: 25718 } },
        },
      },
      {
        checkedAt: '2026-12-03T01:00:00.000Z',
        accounts: {
          claytoncuteri: { instagram: { views: 280084 }, youtube: { views: 18887443 } },
          brandon_conceicao: { instagram: { views: 290391 } },
          drserbyn: { instagram: { views: 25718 } },
        },
      },
    ],
  };
  assert.equal(instagramSampleEstimate(snapshot.accounts[0]).views, 49714910);
  assert.equal(instagramSampleEstimate(snapshot.accounts[1]).views, 15432207);
  assert.equal(instagramSampleEstimate(snapshot.accounts[2]), null);
  const once = withViewEstimates(snapshot);
  const twice = withViewEstimates(once);
  const clayton = once.accounts[0].platforms;
  const brandon = once.accounts[1].platforms.instagram;
  assert.equal(clayton.instagram.views, 49714910);
  assert.equal(clayton.instagram.viewsSample, 280084);
  assert.equal(clayton.instagram.likes, 39203);
  assert.equal(clayton.youtube.views, 18887443);
  assert.match(clayton.instagram.viewsNote, /average of 6 posts/);
  assert.equal(brandon.views, 15432207);
  assert.equal(brandon.likes, 44707);
  assert.equal(once.accounts[2].platforms.instagram.views, 25718);
  assert.equal(once.accounts[2].platforms.instagram.viewsEstimated, undefined);
  assert.equal(once.accounts[3].platforms.instagram.views, 1000);
  assert.equal(once.projection.recorded, 1000 + (49714910 - 280084) + (15432207 - 290391));
  assert.equal(twice.accounts[0].platforms.instagram.views, 49714910);
  assert.equal(twice.projection.recorded, once.projection.recorded);
  assert.equal(once.history[0].accounts.claytoncuteri.instagram.views, 49714910);
  assert.equal(once.history[0].accounts.drserbyn.instagram.views, 25718);
  assert.equal(twice.history[1].accounts.claytoncuteri.instagram.views, 49714910);
  const view = aggregate(once);
  assert.equal(view.views, 49714910 + 18887443 + 15432207 + 25718 + 1000);
  assert.match(sampleEstimateNote(view.accounts), /Clayton Cuteri \(@claytoncuteri\) and Brandon Conceicao \(@brandon_conceicao\)/);
  assert.match(sampleEstimateNote(view.accounts), /do not|only posts with recorded counts/i);
  const youtubeOnly = aggregate(once, { categories: ['all'], platforms: ['youtube'] });
  assert.equal(sampleEstimateNote(youtubeOnly.accounts), 'Across connected accounts. Instagram views, likes and comments include only posts with recorded counts.');
  const rate = measuredRate(once.history, { accounts: once.accounts });
  assert.ok(Math.abs(rate.perSecond - (20 / 3600)) < 1e-9);
  const grown = withViewEstimates({
    accounts: [{
      ...snapshot.accounts[0],
      platforms: { instagram: { ...snapshot.accounts[0].platforms.instagram, posts: 1066 } },
    }],
  });
  assert.equal(grown.accounts[0].platforms.instagram.views, Math.round(280084 * 1066 / 6));
  const complete = instagramSampleEstimate({
    id: 'claytoncuteri',
    platforms: { instagram: { handle: 'claytoncuteri', views: 500, viewsCounted: 10, posts: 10 } },
  });
  assert.equal(complete, null);
});

test('the live total keeps the hours since the snapshot and then ticks forward', () => {
  const anchor = Date.parse('2026-12-03T12:55:14.318Z');
  const recorded = 135406696;
  const perSecond = 0.73;
  const later = anchor + 3 * 3600 * 1000;
  const projected = estimateAt({ perSecond, anchorAt: new Date(anchor).toISOString() }, recorded, later);
  assert.equal(projected.mode, 'estimate');
  assert.equal(projected.value, Math.floor(recorded + perSecond * 3 * 3600));
  const counter = createLiveCounter();
  counter.push(projected.value, perSecond, later);
  const ticked = counter.sample(later + 5000);
  assert.ok(ticked > projected.value + 3);
  assert.ok(ticked < projected.value + 4);
});
