// Lightweight local status cache for crucible-mcp so `crucible doctor` sees recent starts, tool activity, and silent crashes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { crucibleCacheDirectory } from './crucible-update-check.mjs';

export function mcpStatusPath(env = process.env, platform = process.platform) {
  return join(crucibleCacheDirectory(env, platform), 'mcp-status.json');
}

function normalizeStatus(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  return parsed;
}

/** Reads the local MCP status record or returns null when absent or unreadable. */
export function readMcpStatus({ env = process.env, statusPath = mcpStatusPath(env) } = {}) {
  try {
    const parsed = JSON.parse(readFileSync(statusPath, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Best-effort async merge-write of MCP lifecycle status. Never throws or blocks the server. */
export async function recordMcpStatus(patch, { env = process.env, statusPath = mcpStatusPath(env) } = {}) {
  if (env.CRUCIBLE_MCP_NO_STATUS === '1') return;
  try {
    let previous = {};
    try {
      previous = normalizeStatus(JSON.parse(await readFile(statusPath, 'utf8')));
    } catch {
      previous = {};
    }
    const next = { ...previous, ...patch };
    await mkdir(dirname(statusPath), { recursive: true });
    await writeFile(statusPath, JSON.stringify(next));
  } catch {
    // Unwritable cache directories must never break MCP serving.
  }
}

/** Best-effort sync write for fatal startup failures right before process exit. */
export function recordMcpErrorSync(errorInfo, { env = process.env, statusPath = mcpStatusPath(env), now = () => new Date().toISOString() } = {}) {
  if (env.CRUCIBLE_MCP_NO_STATUS === '1') return;
  try {
    const previous = normalizeStatus(readMcpStatus({ env, statusPath }));
    const lastError = {
      at: errorInfo?.at ?? now(),
      stage: errorInfo?.stage ?? 'startup',
      message: String(errorInfo?.message ?? 'Unknown crucible-mcp error').slice(0, 500),
    };
    const next = {
      ...previous,
      ...(errorInfo?.version ? { version: errorInfo.version } : {}),
      lastError,
    };
    mkdirSync(dirname(statusPath), { recursive: true });
    writeFileSync(statusPath, JSON.stringify(next));
  } catch {
    // Ignore cache write errors on shutdown.
  }
}
