// Re-exports the standalone update checker so published bin/ CLIs and src/MCP share one implementation.
export {
  UPDATE_CHECK_URL,
  UPDATE_CHECK_TIMEOUT_MS,
  UPDATE_CHECK_INTERVAL_MS,
  crucibleCacheDirectory,
  updateCheckDisabled,
  isNewerVersion,
  updateCachePath,
  buildUpdateAvailable,
  updateNoticeText,
  formatCliUpdateNotice,
  readCachedUpdate,
  startUpdateCheck,
  describeUpdateCheck,
} from '../bin/crucible-update-check.mjs';
