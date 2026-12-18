// Where old setup links go now that the site has no /install page: Studio links open studio.codepawl.com, and setup
// links open the MCP guide in the docs. The edge Worker and the home page both use these.
export const STUDIO_URL = 'https://studio.codepawl.com';
// Studio plans are sold on the Studio site, so the engine site's old /pricing links go there.
export const STUDIO_PRICING_URL = 'https://studio.codepawl.com/pricing';
export const MCP_GUIDE_PATH = '/docs#connect-mcp';
export const USE_CASE_LIMIT = 1000;

const LEGACY_HOME_HASHES = ['studio', 'desktop', 'mcp'];
const LEGACY_MODES = ['studio', 'mcp', 'desktop'];

export function refFromSearch(search) {
  const value = new URLSearchParams(search).get('ref')?.toLowerCase();
  return value && /^[a-z0-9-]{1,32}$/.test(value) ? value : undefined;
}

export function promptFromSearch(search) {
  const raw = new URLSearchParams(search).get('prompt');
  if (!raw) return undefined;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, USE_CASE_LIMIT);
  return cleaned || undefined;
}

export function studioLaunchUrl(prompt, refTag) {
  const url = new URL('/', STUDIO_URL);
  if (prompt) url.searchParams.set('prompt', prompt);
  if (refTag) url.searchParams.set('ref', refTag);
  return url.href;
}

export function modeFromLocation(search, hash) {
  const params = new URLSearchParams(search);
  const queryMode = params.get('mode')?.toLowerCase();
  if (queryMode === 'mcp') return 'mcp';
  if (queryMode === 'studio' || queryMode === 'desktop') return 'studio';
  const cleanHash = String(hash ?? '').replace(/^#/, '').toLowerCase();
  if (cleanHash === 'mcp') return 'mcp';
  if (cleanHash === 'studio' || cleanHash === 'desktop') return 'studio';
  return undefined;
}

/** Where a visitor who came for Studio goes: a studio mode link, or a prompt queued without the MCP mode. */
export function studioRedirectFromLocation(locationLike) {
  const search = locationLike?.search ?? '';
  const mode = modeFromLocation(search, locationLike?.hash ?? '');
  const queuedPrompt = promptFromSearch(search);
  if (mode === 'mcp') return null;
  if (mode !== 'studio' && !queuedPrompt) return null;
  return studioLaunchUrl(queuedPrompt, refFromSearch(search));
}

/** Where an old /install link goes: Studio for Studio links and queued prompts, the MCP guide for everything else. */
export function installRedirectUrl(locationLike) {
  return studioRedirectFromLocation(locationLike) ?? MCP_GUIDE_PATH;
}

/** Where an old setup link on the home page goes: /#mcp and ?mode=mcp open the MCP guide, Studio links open Studio.
 * /#install stays, because the home page has its own install section. */
export function legacyHomeRedirectUrl(locationLike) {
  if (!locationLike) return null;
  const pathname = locationLike.pathname ?? '/';
  if (pathname !== '/' && pathname !== '/index.html') return null;
  const search = locationLike.search ?? '';
  const cleanHash = String(locationLike.hash ?? '').replace(/^#/, '').toLowerCase();
  const params = new URLSearchParams(search);
  const legacyHash = LEGACY_HOME_HASHES.includes(cleanHash);
  const legacyQuery = LEGACY_MODES.includes(params.get('mode')?.toLowerCase()) || params.has('early-access');
  if (!legacyHash && !legacyQuery) return null;
  if (modeFromLocation(search, locationLike.hash ?? '') === 'mcp') return MCP_GUIDE_PATH;
  return studioLaunchUrl(promptFromSearch(search), refFromSearch(search));
}
