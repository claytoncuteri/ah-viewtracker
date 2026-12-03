import { PLATFORM_LABELS, PLATFORM_ORDER } from './platforms.js';

function fmt(value) {
  return Math.round(value).toLocaleString('en-US');
}

function shortDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
}

/**
 * One line that splits the view total by how each number was obtained, e.g.
 * "Counted from public pages 70,830,054 · Verified by owners 316,142,578 · Estimated 15,432,207".
 * When every view was counted, it says so.
 */
export function viewsBreakdownLine(totals) {
  if (!totals || typeof totals.views !== 'number') return '';
  const parts = [];
  if (typeof totals.countedViews === 'number') parts.push(`Counted from public pages ${fmt(totals.countedViews)}`);
  if (typeof totals.verifiedViews === 'number') parts.push(`Verified by owners ${fmt(totals.verifiedViews)}`);
  if (typeof totals.estimatedViews === 'number') parts.push(`Estimated ${fmt(totals.estimatedViews)}`);
  if (parts.length === 1 && typeof totals.countedViews === 'number') return 'All views counted from public pages.';
  return parts.join(' · ');
}

/** Hero label: says when the total includes estimates. */
export function totalLabel(totals) {
  return typeof totals?.estimatedViews === 'number' ? 'Live view feed · includes estimates' : 'Live view feed';
}

/** Which accounts' views come from owner files, with their dates. */
export function verifiedLine(accounts) {
  const bits = [];
  for (const account of accounts || []) {
    const parts = (account.rowPlatforms || [])
      .filter((platform) => platform.viewsVerified === true && typeof platform.views === 'number')
      .map((platform) => `${PLATFORM_LABELS[platform.id] || platform.id} as of ${platform.viewsAsOf}`);
    if (parts.length) bits.push(`${account.name} (${parts.join(', ')})`);
  }
  return bits.length ? `Verified by owner: ${bits.join('; ')}.` : '';
}

/** Stale readings grouped by platform: the last read failed, so earlier numbers are shown. */
export function staleLine(stale) {
  if (!stale?.length) return '';
  const groups = new Map();
  for (const item of stale) {
    const group = groups.get(item.platform) || { count: 0, oldest: null };
    group.count += 1;
    const t = Date.parse(item.observedAt);
    if (Number.isFinite(t) && (group.oldest == null || t < group.oldest)) group.oldest = t;
    groups.set(item.platform, group);
  }
  const parts = PLATFORM_ORDER.filter((id) => groups.has(id)).map((id) => {
    const { count, oldest } = groups.get(id);
    const since = oldest == null ? '' : `, oldest from ${shortDate(new Date(oldest).toISOString())}`;
    return `${PLATFORM_LABELS[id]} ${count} account${count === 1 ? '' : 's'}${since}`;
  });
  return `Stale (latest read failed, last good numbers shown): ${parts.join(' · ')}.`;
}

/** Short tag for one platform's view number on the accounts page. */
export function platformViewTag(platform) {
  const tags = [];
  if (platform?.viewsVerified === true) tags.push(`verified by owner, as of ${platform.viewsAsOf}`);
  else if (platform?.viewsEstimated === true) tags.push('estimated');
  if (platform?.status === 'stale' && platform?.viewsVerified !== true) {
    const when = platform.observedAt ? shortDate(platform.observedAt) : null;
    tags.push(when ? `stale, last read ${when}` : 'stale');
  }
  return tags.length ? ` (${tags.join('; ')})` : '';
}
