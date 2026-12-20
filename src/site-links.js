// Shared route constants for the Crucible showcase site.
export const PORTFOLIO_URL = 'https://an.codepawl.com/';
export const MCP_GUIDE_PATH = '/docs#connect-mcp';

export function installRedirectUrl(locationLike) {
  const params = new URLSearchParams(locationLike?.search ?? '');
  const queryMode = params.get('mode')?.toLowerCase();
  const cleanHash = String(locationLike?.hash ?? '').replace(/^#/, '').toLowerCase();
  if (queryMode === 'mcp' || cleanHash === 'mcp') return MCP_GUIDE_PATH;
  return '/#install';
}
