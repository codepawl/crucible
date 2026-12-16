// Edge handler for crucible.codepawl.com. Only /get/* and legacy redirect routes run through this Worker
// (wrangler.jsonc run_worker_first); static pages and assets still serve directly from Cloudflare edge cache.
export const GRANT_GATE_ORIGIN = 'https://studio.codepawl.com';
const GET_PATH_PATTERN = /^\/get\/\d+\.\d+\.\d+\/crucible-studio-[0-9A-Za-z._-]{1,80}$/;

export const LEGACY_REDIRECTS = Object.freeze({
  '/downloads': '/install#desktop',
  '/downloads.html': '/install#desktop',
  '/getting-started': '/docs#install',
  '/getting-started.html': '/docs#install',
  '/modeling': '/docs#procedural-modeling',
  '/modeling.html': '/docs#procedural-modeling',
});

/** Forwards verified download grant callbacks to the Pages function that checks the JWT and counts downloads,
 * and promotes legacy meta-refresh routes to instant 301 edge redirects. */
export async function handleSiteRequest(request, env) {
  const url = new URL(request.url);
  const redirectTarget = LEGACY_REDIRECTS[url.pathname];
  if (redirectTarget) {
    return new Response(null, {
      status: 301,
      headers: {
        location: new URL(redirectTarget, url.origin).href,
        'cache-control': 'public, max-age=3600',
      },
    });
  }
  if (url.pathname.startsWith('/get/')) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { 'cache-control': 'no-store', allow: 'GET, HEAD' } });
    }
    if (!GET_PATH_PATTERN.test(url.pathname)) {
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    const target = new URL(`${url.pathname}${url.search}`, GRANT_GATE_ORIGIN);
    return new Response(null, {
      status: 302,
      headers: {
        location: target.href,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      },
    });
  }
  return env.ASSETS.fetch(request);
}

export default {
  fetch: handleSiteRequest,
};
