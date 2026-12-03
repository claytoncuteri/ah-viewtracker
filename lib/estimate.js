/**
 * Clayton Cuteri and Brandon Conceicao asked for missing Instagram views to be
 * filled as (average views on posts that have a public count) × (their post count).
 * No other account uses this. The stored snapshot keeps the raw sample; this is
 * applied when the feed is read so a later collect can recompute it.
 */
const TARGETS = [
  { id: 'claytoncuteri', handle: 'claytoncuteri' },
  { id: 'brandon_conceicao', handle: 'brandon_conceicao' },
];

const MAX_POSTS = 20000;
const MAX_SAMPLE_RATIO = 1000;

export const ESTIMATE_MEANING = 'Clayton Cuteri (@claytoncuteri) and Brandon Conceicao (@brandon_conceicao) Instagram views are estimates: the average of the posts with public view counts, times their post count. Other Instagram views, and all likes and comments, include only posts with recorded counts.';

function instagramHandle(account) {
  return String(account?.platforms?.instagram?.handle || '').replace(/^@/, '').toLowerCase();
}

function isEstimateTarget(account) {
  const handle = instagramHandle(account);
  return TARGETS.some((item) => item.id === account?.id && item.handle === handle);
}

function commas(value) {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Raw sample average × post count, or null when this account should stay a plain sum. */
export function instagramSampleEstimate(account) {
  const platform = account?.platforms?.instagram;
  // 'owner_connected_insights': the owner connected Instagram, so every post is really counted.
  if (!platform || platform.viewsVerified === true || platform.viewsMethod === 'owner_connected_insights' || !isEstimateTarget(account)) return null;
  const sample = platform.viewsEstimated === true && typeof platform.viewsSample === 'number'
    ? platform.viewsSample
    : platform.views;
  const counted = platform.viewsEstimated === true && typeof platform.viewsSampleCount === 'number'
    ? platform.viewsSampleCount
    : platform.viewsCounted;
  const posts = typeof platform.posts === 'number' ? platform.posts : platform.viewsListed;
  if (typeof sample !== 'number' || !Number.isFinite(sample) || sample < 0) return null;
  if (typeof counted !== 'number' || !Number.isFinite(counted) || counted < 1) return null;
  if (typeof posts !== 'number' || !Number.isFinite(posts) || posts <= counted) return null;
  if (posts > MAX_POSTS || posts / counted > MAX_SAMPLE_RATIO) return null;
  const views = Math.round(sample * posts / counted);
  if (!Number.isFinite(views)) return null;
  return { views, sample, counted, posts };
}

function estimateViewsNote(estimate) {
  return `Estimated Instagram views: the average of ${commas(estimate.counted)} posts with public view counts (${commas(estimate.sample)} views), times ${commas(estimate.posts)} posts.`;
}

function applyToAccount(account) {
  const estimate = instagramSampleEstimate(account);
  if (!estimate) return { account, delta: 0, estimate: null };
  const platform = account.platforms.instagram;
  const current = typeof platform.views === 'number' ? platform.views : 0;
  const delta = estimate.views - current;
  if (platform.viewsEstimated === true && platform.views === estimate.views && platform.viewsSample === estimate.sample) {
    return { account, delta, estimate };
  }
  return {
    delta,
    estimate,
    account: {
      ...account,
      platforms: {
        ...account.platforms,
        instagram: {
          ...platform,
          views: estimate.views,
          viewsSample: estimate.sample,
          viewsSampleCount: estimate.counted,
          viewsEstimated: true,
          viewsComplete: false,
          viewsMethod: 'sample_average_times_post_count',
          viewsNote: estimateViewsNote(estimate),
        },
      },
    },
  };
}

function adjustHistoryPoint(point, estimates) {
  if (!point?.accounts || !estimates.size) return point;
  let changed = false;
  const accounts = { ...point.accounts };
  for (const [id, estimate] of estimates) {
    const row = accounts[id];
    const views = row?.instagram?.views;
    if (typeof views !== 'number' || views !== estimate.sample) continue;
    accounts[id] = { ...row, instagram: { ...row.instagram, views: estimate.views } };
    changed = true;
  }
  return changed ? { ...point, accounts } : point;
}

function withMeaning(meaning, applied) {
  if (!applied) return meaning;
  if (typeof meaning === 'string' && meaning.includes('times their post count')) return meaning;
  return `${meaning ? `${meaning} ` : ''}${ESTIMATE_MEANING}`;
}

/** Return a snapshot whose totals include the two Instagram estimates. Safe to call twice. */
export function withViewEstimates(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.accounts)) return snapshot;
  const estimates = new Map();
  let delta = 0;
  const accounts = snapshot.accounts.map((account) => {
    const applied = applyToAccount(account);
    if (applied.estimate) estimates.set(account.id, applied.estimate);
    delta += applied.delta;
    return applied.account;
  });
  if (!estimates.size) return snapshot;
  const history = Array.isArray(snapshot.history)
    ? snapshot.history.map((point) => adjustHistoryPoint(point, estimates))
    : snapshot.history;
  const projection = snapshot.projection && typeof snapshot.projection.recorded === 'number'
    ? { ...snapshot.projection, recorded: snapshot.projection.recorded + delta }
    : snapshot.projection;
  return {
    ...snapshot,
    accounts,
    history,
    projection,
    meaning: withMeaning(snapshot.meaning, true),
  };
}

function nameList(labels) {
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(', ')}, and ${labels.at(-1)}`;
}

const RECORDED_NOTE = 'Across connected accounts. Instagram views, likes and comments include only posts with recorded counts.';

/** Homepage / accounts note. Names only the estimates included in this total. */
export function sampleEstimateNote(accounts) {
  const estimated = (accounts || [])
    .filter((account) => account.rowPlatforms?.some((platform) => platform.id === 'instagram' && platform.viewsEstimated))
    .sort((a, b) => TARGETS.findIndex((item) => item.id === a.id) - TARGETS.findIndex((item) => item.id === b.id));
  if (!estimated.length) return RECORDED_NOTE;
  const labels = estimated.map((account) => `${account.name} (@${account.platforms.instagram.handle})`);
  return `Across connected accounts. Instagram likes and comments include only posts with recorded counts. Instagram views do too, except ${nameList(labels)}: those views are estimated as the average of the posts that have public view counts, times their post count.`;
}
