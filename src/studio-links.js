// Shared route constants for the Crucible showcase site.
// Crucible Studio and pricing were retired on 2026-12-20; links now stay on the engine showcase or point to An's portfolio.
export const PORTFOLIO_URL = 'https://an.codepawl.com/';
export const MCP_GUIDE_PATH = '/docs#connect-mcp';
export const USE_CASE_LIMIT = 1000;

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

export function installRedirectUrl(locationLike) {
  const params = new URLSearchParams(locationLike?.search ?? '');
  const queryMode = params.get('mode')?.toLowerCase();
  const cleanHash = String(locationLike?.hash ?? '').replace(/^#/, '').toLowerCase();
  if (queryMode === 'mcp' || cleanHash === 'mcp') return MCP_GUIDE_PATH;
  return '/#install';
}

export function legacyHomeRedirectUrl() {
  return null;
}
