// Small, unlisted pages for the Instagram connect flow. Not linked from the site.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function page(res, status, title, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('x-robots-tag', 'noindex, nofollow');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a172d;color:#f5efe0;font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:30rem;margin:1.5rem;padding:2rem;border:6px solid #b22234;border-radius:14px;background:#0f2040}
h1{margin:0 0 .75rem;font-size:1.45rem;color:#e9c46a}p{margin:.6rem 0}small{color:#c9c2b0}
.btn{display:inline-block;margin-top:1rem;padding:.8rem 1.3rem;border-radius:999px;background:#b22234;color:#fff;font-weight:700;text-decoration:none}
ul{padding-left:1.2rem;margin:.5rem 0}</style></head><body><main>${body}</main></body></html>`);
}

export { esc };
