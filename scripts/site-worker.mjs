// Edge handler for crucible.codepawl.com. Only legacy redirect routes run through this Worker
// (wrangler.jsonc run_worker_first); static pages and assets serve directly from Cloudflare edge cache.
import { MCP_GUIDE_PATH, installRedirectUrl } from '../src/studio-links.js';

export const LEGACY_REDIRECTS = Object.freeze({
  '/downloads': MCP_GUIDE_PATH,
  '/downloads.html': MCP_GUIDE_PATH,
  '/getting-started': '/docs#install',
  '/getting-started.html': '/docs#install',
  '/modeling': '/docs#procedural-modeling',
  '/modeling.html': '/docs#procedural-modeling',
  '/pricing': '/',
  '/pricing.html': '/',
  '/pricing/': '/',
  '/marketplace': '/showcase',
  '/marketplace.html': '/showcase',
  '/marketplace/': '/showcase',
});

const INSTALL_PATHS = new Set(['/install', '/install.html', '/install/']);

function redirectTo(location, status) {
  return new Response(null, { status, headers: { location, 'cache-control': status === 301 ? 'public, max-age=3600' : 'no-store' } });
}

export async function handleSiteRequest(request, env) {
  const url = new URL(request.url);
  if (INSTALL_PATHS.has(url.pathname)) {
    return redirectTo(new URL(installRedirectUrl(url), url.origin).href, 301);
  }
  const redirectTarget = LEGACY_REDIRECTS[url.pathname];
  if (redirectTarget) {
    return redirectTo(new URL(redirectTarget, url.origin).href, 301);
  }
  if (url.pathname.startsWith('/get/')) {
    return redirectTo(new URL('/', url.origin).href, 301);
  }
  return env.ASSETS.fetch(request);
}

export default {
  fetch: handleSiteRequest,
};
