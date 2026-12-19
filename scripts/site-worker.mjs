// Edge handler for crucible.codepawl.com. Only /get/* and legacy redirect routes run through this Worker
// (wrangler.jsonc run_worker_first); static pages and assets still serve directly from Cloudflare edge cache.
import { MCP_GUIDE_PATH, STUDIO_PRICING_URL, installRedirectUrl } from '../src/studio-links.js';

export const GRANT_GATE_ORIGIN = 'https://studio.codepawl.com';

const GET_PATH_PATTERN = /^\/get\/\d+\.\d+\.\d+\/crucible-studio-[0-9A-Za-z._-]{1,80}$/;

export const LEGACY_REDIRECTS = Object.freeze({
  '/downloads': MCP_GUIDE_PATH,
  '/downloads.html': MCP_GUIDE_PATH,
  '/getting-started': '/docs#install',
  '/getting-started.html': '/docs#install',
  '/modeling': '/docs#procedural-modeling',
  '/modeling.html': '/docs#procedural-modeling',
  '/marketplace': '/docs#addons-and-limits',
  '/marketplace.html': '/docs#addons-and-limits',
  '/marketplace/': '/docs#addons-and-limits',
});

// The /install page is gone: Studio links go to Studio and the rest to the MCP guide. The target depends on the query,
// so the redirect is temporary.
const INSTALL_PATHS = new Set(['/install', '/install.html', '/install/']);

// Studio plans live on the Studio site, so the old engine-site pricing page sends visitors there with their query.
const PRICING_PATHS = new Set(['/pricing', '/pricing.html', '/pricing/']);

function redirectTo(location, status) {
  return new Response(null, { status, headers: { location, 'cache-control': status === 301 ? 'public, max-age=3600' : 'no-store' } });
}

/** Forwards verified download grant callbacks to the Pages function that checks the JWT and counts downloads,
 * and promotes legacy meta-refresh routes to instant 301 edge redirects. */
export async function handleSiteRequest(request, env) {
  const url = new URL(request.url);
  if (INSTALL_PATHS.has(url.pathname)) {
    return redirectTo(new URL(installRedirectUrl(url), url.origin).href, 302);
  }
  if (PRICING_PATHS.has(url.pathname)) {
    return redirectTo(`${STUDIO_PRICING_URL}${url.search}`, 301);
  }
  const redirectTarget = LEGACY_REDIRECTS[url.pathname];
  if (redirectTarget) {
    return redirectTo(new URL(redirectTarget, url.origin).href, 301);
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
