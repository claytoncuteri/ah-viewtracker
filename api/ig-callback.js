// Instagram sends the creator back here after they approve.
import { loadDotEnv } from '../lib/env.js';
import { loadConfig } from '../lib/build.js';
import { blobStore, exchangeCode, ownerConfigured, saveConnection, stateOk, trackedInstagramHandles } from '../lib/ig-owner.js';
import { esc, page } from '../lib/ig-pages.js';

loadDotEnv();
export const maxDuration = 30;

export default async function handler(req, res) {
  const url = new URL(req.url, 'https://x');
  if (!ownerConfigured()) return page(res, 503, 'Not ready yet', '<h1>Not ready yet</h1><p>This isn\'t set up yet.</p>');
  if (url.searchParams.get('error')) return page(res, 200, 'Not connected', '<h1>Not connected</h1><p>You cancelled, so nothing was connected. You can open the invite link again anytime.</p>');
  if (!stateOk(url.searchParams.get('state'))) return page(res, 400, 'Link expired', '<h1>That took too long</h1><p>Please open the invite link again and press Connect.</p>');
  const code = url.searchParams.get('code');
  if (!code) return page(res, 400, 'Not connected', '<h1>Not connected</h1><p>Instagram didn\'t send a login code. Please try the invite link again.</p>');
  try {
    const info = await exchangeCode(code);
    const tracked = trackedInstagramHandles(await loadConfig());
    if (!tracked.has(info.username)) {
      return page(res, 200, 'Account not on the tracker', `<h1>@${esc(info.username)} isn't on the tracker</h1><p>Nothing was saved. Ask the person who sent you the link to add @${esc(info.username)} to the America House tracker, then open the link again. Or log out of Instagram and connect the account that's already listed.</p>`);
    }
    await saveConnection(blobStore(), info);
    return page(res, 200, 'Connected', `<h1>Connected @${esc(info.username)} ✓</h1><p>Thank you! The tracker will now count the real views on every one of your posts. Big accounts take a few hours to count the first time; after that it updates on its own.</p><p><small>You can close this page.</small></p>`);
  } catch (error) {
    console.error('Instagram connect failed:', error.message);
    return page(res, 502, 'Not connected', `<h1>Something went wrong</h1><p>Instagram said: ${esc(error.message)}</p><p>If your account is a Personal account, switch it to Creator or Business in Instagram settings, then try the link again.</p>`);
  }
}
