// Private invite page: /api/ig-connect?invite=<IG_CONNECT_CODE>
import { loadDotEnv } from '../lib/env.js';
import { authorizeUrl, inviteOk, ownerConfigured } from '../lib/ig-owner.js';
import { page } from '../lib/ig-pages.js';

loadDotEnv();

export default function handler(req, res) {
  const url = new URL(req.url, 'https://x');
  if (!ownerConfigured() || !process.env.IG_CONNECT_CODE) return page(res, 503, 'Not ready yet', '<h1>Not ready yet</h1><p>This link is not set up yet. Ask the person who sent it.</p>');
  if (!inviteOk(url.searchParams.get('invite'))) return page(res, 404, 'Not found', '<h1>Link not valid</h1><p>This invite link is not valid. Ask the person who sent it for a new one.</p>');
  const go = authorizeUrl();
  page(res, 200, 'Connect Instagram · America House view tracker', `<h1>Connect your Instagram</h1>
<p>America House adds up views across all of our creators. Connecting lets the tracker read the <b>real view count on each of your posts</b> straight from Instagram, so your total is exact and updates on its own.</p>
<ul><li>Read-only: it can't post, comment, message or change anything.</li><li>Only view counts are used; your login is never shown to anyone.</li><li>Undo anytime: Instagram → Settings → Apps and websites → remove it.</li></ul>
<p><small>Needs a Professional (Creator or Business) Instagram account. Use the account that's on the America House tracker.</small></p>
<a class="btn" href="${go.replace(/&/g, '&amp;')}" rel="noreferrer">Connect with Instagram</a>`);
}
