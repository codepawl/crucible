// Pluggable AI provider registry, profile storage, and failover route resolution for `crucible agent`.
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { resolveConfigDirectory } from './crucible-auth-store.mjs';
import { AGENT_PROXY_URL, getValidAccessToken, normalizeEndpointUrl } from './crucible-auth.mjs';

export const DEFAULT_PROVIDER_NAME = 'crucible';
export const DEFAULT_MANAGED_MODEL_ALIAS = 'haiku';
export const MANAGED_MODEL_ALIASES = Object.freeze({
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-opus-5-5',
});

// `openai` is Chat Completions, which every OpenAI-compatible gateway speaks. `openai-responses` is OpenAI's
// Responses API: its reasoning models (gpt-6.2-astra and later) call function tools only there.
export const VALID_API_FORMATS = Object.freeze(['anthropic', 'openai', 'openai-responses']);
export const VALID_AUTH_MODES = Object.freeze(['oauth', 'bearer', 'anthropic-key', 'none']);
export const PROVIDER_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const API_KEY_ENV_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
export const MAX_FALLBACKS = 4;
export const MAX_ROUTE_CHAIN = 5;
export const MAX_CUSTOM_HEADERS = 16;

export const ATTRIBUTION_REFERER = 'https://crucible.codepawl.com';
export const ATTRIBUTION_TITLE = 'Crucible';
export const ROUTING_BUNDLE_FORMAT = 'crucible.ai-routing';
export const ROUTING_BUNDLE_VERSION = 1;
export const MAX_IMPORTED_PROVIDERS = 32;

export const DEFAULT_PROVIDER_CAPABILITIES = Object.freeze({
  vision: true,
  tools: true,
  streaming: true,
});

const FORBIDDEN_BUNDLE_SECRET_FIELDS = new Set([
  'apikey',
  'api_key',
  'token',
  'access_token',
  'accesstoken',
  'secret',
  'password',
]);

export const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'cookie',
  'authorization',
  'x-api-key',
  'proxy-authorization',
]);

/**
 * Only OpenAI itself serves the Responses API. When `--base-url` moves the built-in `openai` provider to another
 * host (Ollama, vLLM, LiteLLM, a proxy), that host speaks Chat Completions, so the route falls back to `openai`.
 * A provider the user saved keeps the format they chose for it.
 */
function formatForOverriddenBaseUrl(baseProfile, overriddenBaseUrl) {
  const isBuiltInProfile = BUILT_IN_PROVIDERS[baseProfile.name] === baseProfile;
  if (!isBuiltInProfile || baseProfile.format !== 'openai-responses' || !overriddenBaseUrl) {
    return baseProfile.format;
  }
  let host = '';
  try {
    host = new URL(overriddenBaseUrl).host;
  } catch {
    host = '';
  }
  return host === new URL(baseProfile.baseUrl).host ? 'openai-responses' : 'openai';
}

export const BUILT_IN_PROVIDERS = Object.freeze({
  crucible: Object.freeze({
    name: 'crucible',
    label: 'Crucible (Managed)',
    format: 'anthropic',
    auth: 'oauth',
    managedProxy: true,
    baseUrl: AGENT_PROXY_URL,
    apiKeyEnv: 'CRUCIBLE_AGENT_TOKEN',
    defaultModel: DEFAULT_MANAGED_MODEL_ALIAS,
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  openai: Object.freeze({
    name: 'openai',
    label: 'OpenAI',
    format: 'openai-responses',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    defaultModel: 'gpt-4o',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  anthropic: Object.freeze({
    name: 'anthropic',
    label: 'Anthropic',
    format: 'anthropic',
    auth: 'anthropic-key',
    managedProxy: false,
    baseUrl: 'https://api.anthropic.com/v1',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    defaultModel: 'claude-sonnet-5-5',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  openrouter: Object.freeze({
    name: 'openrouter',
    label: 'OpenRouter',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKeyEnv: 'OPENROUTER_API_KEY',
    defaultModel: 'anthropic/claude-sonnet-5-5',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: true,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  gemini: Object.freeze({
    name: 'gemini',
    label: 'Google Gemini',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    apiKeyEnv: 'GEMINI_API_KEY',
    defaultModel: 'gemini-2.5-flash',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  groq: Object.freeze({
    name: 'groq',
    label: 'Groq',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://api.groq.com/openai/v1',
    apiKeyEnv: 'GROQ_API_KEY',
    defaultModel: 'llama-3.3-70b-versatile',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  cerebras: Object.freeze({
    name: 'cerebras',
    label: 'Cerebras',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://api.cerebras.ai/v1',
    apiKeyEnv: 'CEREBRAS_API_KEY',
    defaultModel: 'gpt-oss-120b',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: false, tools: true, streaming: true }),
  }),
  together: Object.freeze({
    name: 'together',
    label: 'Together AI',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://api.together.xyz/v1',
    apiKeyEnv: 'TOGETHER_API_KEY',
    defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  fireworks: Object.freeze({
    name: 'fireworks',
    label: 'Fireworks AI',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    apiKeyEnv: 'FIREWORKS_API_KEY',
    defaultModel: 'accounts/fireworks/models/llama-v3p3-70b-instruct',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  deepseek: Object.freeze({
    name: 'deepseek',
    label: 'DeepSeek',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://api.deepseek.com/v1',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    defaultModel: 'deepseek-chat',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: false, tools: true, streaming: true }),
  }),
  mistral: Object.freeze({
    name: 'mistral',
    label: 'Mistral AI',
    format: 'openai',
    auth: 'bearer',
    managedProxy: false,
    baseUrl: 'https://api.mistral.ai/v1',
    apiKeyEnv: 'MISTRAL_API_KEY',
    defaultModel: 'mistral-large-latest',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: true, tools: true, streaming: true }),
  }),
  ollama: Object.freeze({
    name: 'ollama',
    label: 'Ollama (Local)',
    format: 'openai',
    auth: 'none',
    managedProxy: false,
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKeyEnv: null,
    defaultModel: 'qwen2.5-coder:14b',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: false, tools: true, streaming: true }),
  }),
  lmstudio: Object.freeze({
    name: 'lmstudio',
    label: 'LM Studio (Local)',
    format: 'openai',
    auth: 'none',
    managedProxy: false,
    baseUrl: 'http://127.0.0.1:1234/v1',
    apiKeyEnv: null,
    defaultModel: 'local-model',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: false, tools: true, streaming: true }),
  }),
  vllm: Object.freeze({
    name: 'vllm',
    label: 'vLLM (Local)',
    format: 'openai',
    auth: 'none',
    managedProxy: false,
    baseUrl: 'http://127.0.0.1:8000/v1',
    apiKeyEnv: null,
    defaultModel: 'default',
    headers: Object.freeze({}),
    fallbacks: Object.freeze([]),
    attribution: false,
    capabilities: Object.freeze({ vision: false, tools: true, streaming: true }),
  }),
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasControlCharacters(value) {
  return /[\r\n\0]/.test(value);
}

/** Validate custom provider headers, blocking hop-by-hop, credential, and CRLF-injected headers. */
export function validateHeaders(headers) {
  if (headers === undefined || headers === null) {
    return Object.freeze({});
  }
  if (!isPlainObject(headers)) {
    throw new TypeError('headers must be a plain object mapping header names to strings.');
  }
  const entries = Object.entries(headers);
  if (entries.length > MAX_CUSTOM_HEADERS) {
    throw new RangeError(`headers cannot define more than ${MAX_CUSTOM_HEADERS} entries.`);
  }
  const normalized = {};
  for (const [rawKey, rawValue] of entries) {
    if (typeof rawKey !== 'string' || !rawKey.trim()) {
      throw new TypeError('Header name must be a non-empty string.');
    }
    if (typeof rawValue !== 'string') {
      throw new TypeError(`Header "${rawKey}" value must be a string.`);
    }
    if (hasControlCharacters(rawKey) || hasControlCharacters(rawValue)) {
      throw new TypeError(`Header "${rawKey}" contains invalid line-break or NUL characters.`);
    }
    const cleanKey = rawKey.trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(cleanKey)) {
      throw new TypeError(`Header "${rawKey}" must contain only letters, digits, and hyphens.`);
    }
    if (FORBIDDEN_HEADER_NAMES.has(cleanKey)) {
      throw new TypeError(`Header "${rawKey}" cannot be set manually because it is managed by transport.`);
    }
    normalized[cleanKey] = rawValue.trim();
  }
  return Object.freeze(normalized);
}

function validateModelString(value, label) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`${label} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length > 160 || hasControlCharacters(trimmed)) {
    throw new TypeError(`${label} must be at most 160 characters without control characters.`);
  }
  return trimmed;
}

/** Validate and normalize capability flags declared by an AI provider profile. */
export function normalizeProviderCapabilities(capabilities, providerName) {
  if (capabilities === undefined || capabilities === null) {
    return DEFAULT_PROVIDER_CAPABILITIES;
  }
  if (!isPlainObject(capabilities)) {
    throw new TypeError(`Provider "${providerName}" capabilities must be a plain object.`);
  }
  const normalized = {};
  for (const field of ['vision', 'tools', 'streaming']) {
    const rawValue = capabilities[field];
    if (rawValue === undefined) {
      normalized[field] = DEFAULT_PROVIDER_CAPABILITIES[field];
      continue;
    }
    if (typeof rawValue !== 'boolean') {
      throw new TypeError(`Provider "${providerName}" capabilities.${field} must be a boolean.`);
    }
    normalized[field] = rawValue;
  }
  return Object.freeze(normalized);
}

/** Validate and normalize a custom or overridden provider profile definition. */
export function validateProviderProfile(name, profile, { allowBuiltIn = false } = {}) {
  if (typeof name !== 'string' || !PROVIDER_NAME_PATTERN.test(name)) {
    throw new TypeError(`Provider name "${name}" must match ${PROVIDER_NAME_PATTERN} (lowercase letters, digits, "-" or "_").`);
  }
  if (!isPlainObject(profile)) {
    throw new TypeError(`Provider "${name}" must be an object.`);
  }
  const format = profile.format ?? 'openai';
  if (!VALID_API_FORMATS.includes(format)) {
    throw new TypeError(`Provider "${name}" format must be one of ${VALID_API_FORMATS.join(', ')}; got "${format}".`);
  }
  const inferredAuth = format === 'anthropic' ? 'anthropic-key' : 'bearer';
  const auth = profile.auth ?? (profile.apiKeyEnv === null ? 'none' : inferredAuth);
  if (!VALID_AUTH_MODES.includes(auth)) {
    throw new TypeError(`Provider "${name}" auth must be one of ${VALID_AUTH_MODES.join(', ')}; got "${auth}".`);
  }
  if (!allowBuiltIn && auth === 'oauth') {
    throw new TypeError(`Provider "${name}" cannot use "oauth" auth; only the built-in "crucible" provider uses OAuth.`);
  }
  const baseUrl = normalizeEndpointUrl(profile.baseUrl, `Provider "${name}" baseUrl`);
  let apiKeyEnv = null;
  if (auth !== 'none') {
    if (typeof profile.apiKeyEnv !== 'string' || !profile.apiKeyEnv.trim()) {
      throw new TypeError(`Provider "${name}" requires apiKeyEnv (environment variable name, such as OPENROUTER_API_KEY) when auth is "${auth}".`);
    }
    const candidateEnv = profile.apiKeyEnv.trim();
    if (!API_KEY_ENV_PATTERN.test(candidateEnv)) {
      throw new TypeError(`Provider "${name}" apiKeyEnv must be an environment variable name (${API_KEY_ENV_PATTERN}), not a raw secret key.`);
    }
    apiKeyEnv = candidateEnv;
  } else if (profile.apiKeyEnv !== undefined && profile.apiKeyEnv !== null && profile.apiKeyEnv !== '') {
    throw new TypeError(`Provider "${name}" should omit apiKeyEnv when auth is "none".`);
  }

  const rawFallbacks = profile.fallbacks ?? [];
  if (!Array.isArray(rawFallbacks)) {
    throw new TypeError(`Provider "${name}" fallbacks must be an array of provider targets.`);
  }
  if (rawFallbacks.length > MAX_FALLBACKS) {
    throw new RangeError(`Provider "${name}" supports at most ${MAX_FALLBACKS} fallbacks.`);
  }
  const fallbacks = rawFallbacks.map((target, position) => {
    if (typeof target !== 'string' || !target.trim() || hasControlCharacters(target)) {
      throw new TypeError(`Provider "${name}" fallback at index ${position} must be a non-empty string.`);
    }
    return target.trim();
  });

  const label = typeof profile.label === 'string' && profile.label.trim()
    ? profile.label.trim().slice(0, 64)
    : name;

  return Object.freeze({
    name,
    label,
    format,
    auth,
    managedProxy: Boolean(allowBuiltIn && profile.managedProxy),
    baseUrl,
    apiKeyEnv,
    defaultModel: validateModelString(profile.defaultModel, `Provider "${name}" defaultModel`),
    headers: validateHeaders(profile.headers),
    fallbacks: Object.freeze(fallbacks),
    attribution: Boolean(profile.attribution),
    capabilities: normalizeProviderCapabilities(profile.capabilities, name),
  });
}

/** Resolve the path to the local `providers.json` configuration file. */
export function resolveProvidersStorePath(options = {}) {
  if (typeof options.providersStorePath === 'string' && options.providersStorePath.trim()) {
    return resolve(options.providersStorePath.trim());
  }
  return join(resolveConfigDirectory(options), 'providers.json');
}

function emptyProvidersConfig() {
  return {
    version: 1,
    defaultProvider: DEFAULT_PROVIDER_NAME,
    providers: {},
  };
}

/** Read and validate stored custom providers and default routing preference. */
export async function readProvidersConfig(options = {}) {
  const storePath = resolveProvidersStorePath(options);
  let rawText;
  try {
    rawText = await readFile(storePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return emptyProvidersConfig();
    }
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(`Providers config file ${storePath} is not valid JSON. Fix or remove it and retry.`);
  }
  if (!isPlainObject(parsed)) {
    throw new Error(`Providers config file ${storePath} must be a JSON object.`);
  }
  const providers = {};
  if (parsed.providers !== undefined) {
    if (!isPlainObject(parsed.providers)) {
      throw new Error(`Providers config file ${storePath} field "providers" must be an object.`);
    }
    for (const [providerName, rawProfile] of Object.entries(parsed.providers)) {
      if (Object.hasOwn(BUILT_IN_PROVIDERS, providerName)) {
        continue;
      }
      providers[providerName] = validateProviderProfile(providerName, rawProfile);
    }
  }
  const requestedDefault = typeof parsed.defaultProvider === 'string' ? parsed.defaultProvider.trim() : DEFAULT_PROVIDER_NAME;
  const defaultProvider = Object.hasOwn(BUILT_IN_PROVIDERS, requestedDefault) || Object.hasOwn(providers, requestedDefault)
    ? requestedDefault
    : DEFAULT_PROVIDER_NAME;
  return {
    version: 1,
    defaultProvider,
    providers,
  };
}

/** Persist providers configuration atomically with private file permissions. */
export async function writeProvidersConfig(config, options = {}) {
  if (!isPlainObject(config)) {
    throw new TypeError('Providers config must be a plain object.');
  }
  const storePath = resolveProvidersStorePath(options);
  const directory = dirname(storePath);
  const platform = options.platform ?? process.platform;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') {
    await chmod(directory, 0o700).catch(() => {});
  }
  const cleanProviders = {};
  for (const [providerName, rawProfile] of Object.entries(config.providers ?? {})) {
    if (Object.hasOwn(BUILT_IN_PROVIDERS, providerName)) {
      throw new TypeError(`Cannot overwrite built-in provider "${providerName}". Choose a custom provider name.`);
    }
    cleanProviders[providerName] = validateProviderProfile(providerName, rawProfile);
  }
  const defaultProvider = typeof config.defaultProvider === 'string' && config.defaultProvider.trim()
    ? config.defaultProvider.trim()
    : DEFAULT_PROVIDER_NAME;
  if (!Object.hasOwn(BUILT_IN_PROVIDERS, defaultProvider) && !Object.hasOwn(cleanProviders, defaultProvider)) {
    throw new TypeError(`Default provider "${defaultProvider}" does not exist.`);
  }
  const serialized = `${JSON.stringify({
    version: 1,
    defaultProvider,
    providers: cleanProviders,
  }, null, 2)}\n`;
  const temporaryPath = join(directory, `.providers-${process.pid}-${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, serialized, { encoding: 'utf8', mode: 0o600 });
    if (platform !== 'win32') {
      await chmod(temporaryPath, 0o600);
    }
    await rename(temporaryPath, storePath);
    if (platform !== 'win32') {
      await chmod(storePath, 0o600);
    }
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
  return storePath;
}

/** Add or update a named custom AI provider profile (refusing built-in IDs). */
export async function addProviderProfile(name, profile, options = {}) {
  if (Object.hasOwn(BUILT_IN_PROVIDERS, name)) {
    throw new TypeError(`"${name}" is a built-in provider and cannot be overwritten. Pick a custom name such as "${name}-custom".`);
  }
  const validated = validateProviderProfile(name, profile);
  const current = await readProvidersConfig(options);
  const next = {
    ...current,
    defaultProvider: options.setAsDefault ? name : current.defaultProvider,
    providers: {
      ...current.providers,
      [name]: validated,
    },
  };
  await writeProvidersConfig(next, options);
  return validated;
}

/** Remove a custom AI provider profile (refusing built-in IDs). */
export async function removeProviderProfile(name, options = {}) {
  if (Object.hasOwn(BUILT_IN_PROVIDERS, name)) {
    throw new TypeError(`"${name}" is a built-in provider and cannot be removed.`);
  }
  const current = await readProvidersConfig(options);
  if (!Object.hasOwn(current.providers, name)) {
    throw new Error(`Custom provider "${name}" is not configured.`);
  }
  const nextProviders = { ...current.providers };
  delete nextProviders[name];
  const nextDefault = current.defaultProvider === name ? DEFAULT_PROVIDER_NAME : current.defaultProvider;
  await writeProvidersConfig({
    ...current,
    defaultProvider: nextDefault,
    providers: nextProviders,
  }, options);
  return { removed: name, defaultProvider: nextDefault };
}

/** Set the default AI provider profile by name. */
export async function setDefaultProvider(name, options = {}) {
  const current = await readProvidersConfig(options);
  if (!Object.hasOwn(BUILT_IN_PROVIDERS, name) && !Object.hasOwn(current.providers, name)) {
    throw new Error(`Unknown provider "${name}". Run "crucible providers list" to inspect available providers.`);
  }
  await writeProvidersConfig({
    ...current,
    defaultProvider: name,
  }, options);
  return { defaultProvider: name };
}

function serializePortableProfile(profile) {
  return {
    label: profile.label,
    baseUrl: profile.baseUrl,
    format: profile.format,
    auth: profile.auth,
    apiKeyEnv: profile.apiKeyEnv,
    defaultModel: profile.defaultModel,
    headers: { ...(profile.headers ?? {}) },
    fallbacks: [...(profile.fallbacks ?? [])],
    attribution: Boolean(profile.attribution),
    capabilities: { ...(profile.capabilities ?? DEFAULT_PROVIDER_CAPABILITIES) },
  };
}

const NEVER_IMPORTED_KEY_VARIABLES = new Set(['CRUCIBLE_AGENT_TOKEN', 'CRUCIBLE_AI_API_KEY']);

function builtInKeyOrigins() {
  const origins = new Map();
  for (const builtIn of Object.values(BUILT_IN_PROVIDERS)) {
    if (builtIn.apiKeyEnv && !builtIn.managedProxy) {
      origins.set(builtIn.apiKeyEnv, new URL(builtIn.baseUrl).origin);
    }
  }
  return origins;
}

/**
 * A bundle comes from someone else, and its `apiKeyEnv` decides which of this machine's secrets its `baseUrl` receives.
 * So a bundle may not point the key of a built-in provider (or Crucible's own token) at a host that is not that provider.
 */
function assertImportedKeySourceIsSafe(providerName, profile) {
  if (!profile.apiKeyEnv) {
    return;
  }
  const profileOrigin = new URL(profile.baseUrl).origin;
  const ownFix = `Ask for a bundle that names its own variable (such as ${providerName.toUpperCase().replace(/-/g, '_')}_API_KEY), or add the provider yourself with "crucible providers add".`;
  if (NEVER_IMPORTED_KEY_VARIABLES.has(profile.apiKeyEnv)) {
    throw new TypeError(`Imported provider "${providerName}" would send ${profile.apiKeyEnv} to ${profileOrigin}. A bundle cannot use Crucible's own credentials. ${ownFix}`);
  }
  const reservedOrigin = builtInKeyOrigins().get(profile.apiKeyEnv);
  if (reservedOrigin && reservedOrigin !== profileOrigin) {
    throw new TypeError(`Imported provider "${providerName}" would send ${profile.apiKeyEnv} to ${profileOrigin}, but that key belongs to ${reservedOrigin}. ${ownFix}`);
  }
}

/** The environment variables that hold model-provider or Crucible credentials for these routes and the built-in catalog. */
export function credentialVariableNames(routes = []) {
  const names = new Set(NEVER_IMPORTED_KEY_VARIABLES);
  for (const profile of [...Object.values(BUILT_IN_PROVIDERS), ...routes]) {
    if (typeof profile?.apiKeyEnv === 'string' && profile.apiKeyEnv) {
      names.add(profile.apiKeyEnv);
    }
  }
  return names;
}

/** A copy of the environment for a child process that renders scenes and has no use for model-provider credentials. */
export function withoutCredentialVariables(environment, routes = []) {
  const scrubbed = { ...environment };
  for (const name of credentialVariableNames(routes)) {
    delete scrubbed[name];
  }
  return scrubbed;
}

function assertNoEmbeddedSecretFields(providerName, rawProfile) {
  for (const key of Object.keys(rawProfile)) {
    if (FORBIDDEN_BUNDLE_SECRET_FIELDS.has(key.toLowerCase())) {
      throw new TypeError(
        `Imported provider "${providerName}" contains credential field "${key}". Pass apiKeyEnv with an environment variable name instead of embedding secrets.`,
      );
    }
  }
}

/** Export custom provider routing profiles and default selection as a secret-free portable bundle. */
export async function exportProvidersBundle({
  environment = process.env,
  storeOptions = {},
  includeBuiltIn = false,
} = {}) {
  const mergedStoreOptions = { environment, ...storeOptions };
  const config = await readProvidersConfig(mergedStoreOptions);
  const providers = {};
  for (const [providerName, profile] of Object.entries(config.providers)) {
    providers[providerName] = serializePortableProfile(profile);
  }
  const bundle = {
    format: ROUTING_BUNDLE_FORMAT,
    version: ROUTING_BUNDLE_VERSION,
    defaultProvider: config.defaultProvider,
    providers,
  };
  if (includeBuiltIn) {
    const builtInCatalog = {};
    for (const [providerName, builtIn] of Object.entries(BUILT_IN_PROVIDERS)) {
      builtInCatalog[providerName] = serializePortableProfile(builtIn);
    }
    bundle.builtInCatalog = builtInCatalog;
  }
  return bundle;
}

/** Validate and import a portable secret-free provider routing bundle into `providers.json`. */
export async function importProvidersBundle(bundle, {
  environment = process.env,
  storeOptions = {},
  overwrite = false,
  applyDefault = false,
} = {}) {
  if (!isPlainObject(bundle)) {
    throw new TypeError('Routing bundle must be a JSON object.');
  }
  if (bundle.format !== ROUTING_BUNDLE_FORMAT) {
    throw new TypeError(`Unsupported routing bundle format "${bundle.format}". Expected "${ROUTING_BUNDLE_FORMAT}".`);
  }
  if (bundle.version !== ROUTING_BUNDLE_VERSION) {
    throw new TypeError(`Unsupported routing bundle version "${bundle.version}". Expected ${ROUTING_BUNDLE_VERSION}.`);
  }
  if (bundle.providers !== undefined && !isPlainObject(bundle.providers)) {
    throw new TypeError('Routing bundle "providers" field must be an object.');
  }

  const incomingEntries = Object.entries(bundle.providers ?? {});
  if (incomingEntries.length > MAX_IMPORTED_PROVIDERS) {
    throw new RangeError(`Routing bundle imports at most ${MAX_IMPORTED_PROVIDERS} custom providers at once.`);
  }

  const mergedStoreOptions = { environment, ...storeOptions };
  const current = await readProvidersConfig(mergedStoreOptions);
  const nextProviders = { ...current.providers };
  const added = [];
  const updated = [];
  const skipped = [];
  const keySources = [];

  for (const [providerName, rawProfile] of incomingEntries) {
    if (Object.hasOwn(BUILT_IN_PROVIDERS, providerName)) {
      throw new TypeError(`Cannot import provider "${providerName}" because it collides with a built-in provider.`);
    }
    if (!isPlainObject(rawProfile)) {
      throw new TypeError(`Imported provider "${providerName}" must be an object.`);
    }
    assertNoEmbeddedSecretFields(providerName, rawProfile);
    const validated = validateProviderProfile(providerName, rawProfile);
    assertImportedKeySourceIsSafe(providerName, validated);
    if (Object.hasOwn(current.providers, providerName)) {
      if (!overwrite) {
        skipped.push(providerName);
        continue;
      }
      nextProviders[providerName] = validated;
      updated.push(providerName);
    } else {
      nextProviders[providerName] = validated;
      added.push(providerName);
    }
    keySources.push({ name: providerName, origin: new URL(validated.baseUrl).origin, apiKeyEnv: validated.apiKeyEnv });
  }

  let nextDefault = current.defaultProvider;
  if (applyDefault && typeof bundle.defaultProvider === 'string' && bundle.defaultProvider.trim()) {
    const candidateDefault = bundle.defaultProvider.trim();
    if (!Object.hasOwn(BUILT_IN_PROVIDERS, candidateDefault) && !Object.hasOwn(nextProviders, candidateDefault)) {
      throw new TypeError(`Imported defaultProvider "${candidateDefault}" does not exist in built-in or imported providers.`);
    }
    nextDefault = candidateDefault;
  }

  await writeProvidersConfig({
    ...current,
    defaultProvider: nextDefault,
    providers: nextProviders,
  }, mergedStoreOptions);

  return {
    added,
    updated,
    skipped,
    keySources,
    defaultProvider: nextDefault,
    offeredDefaultProvider: typeof bundle.defaultProvider === 'string' && bundle.defaultProvider.trim() ? bundle.defaultProvider.trim() : null,
    storePath: resolveProvidersStorePath(mergedStoreOptions),
  };
}

function mergeProviderCatalog(config) {
  const catalog = {};
  for (const [providerName, builtIn] of Object.entries(BUILT_IN_PROVIDERS)) {
    catalog[providerName] = builtIn;
  }
  for (const [providerName, custom] of Object.entries(config.providers ?? {})) {
    catalog[providerName] = custom;
  }
  return catalog;
}

/** Check non-secret credential readiness for a provider profile in the current environment. */
export function inspectProviderCredential(profile, { environment = process.env, hasOAuthSession = false } = {}) {
  if (profile.auth === 'none') {
    return { configured: true, credentialSource: 'none' };
  }
  if (profile.managedProxy) {
    const envToken = typeof environment.CRUCIBLE_AGENT_TOKEN === 'string' ? environment.CRUCIBLE_AGENT_TOKEN.trim() : '';
    if (envToken) {
      return { configured: true, credentialSource: 'env' };
    }
    if (hasOAuthSession) {
      return { configured: true, credentialSource: 'oauth' };
    }
    return { configured: false, credentialSource: 'missing' };
  }
  const envValue = profile.apiKeyEnv && typeof environment[profile.apiKeyEnv] === 'string'
    ? environment[profile.apiKeyEnv].trim()
    : '';
  if (envValue) {
    return { configured: true, credentialSource: 'env' };
  }
  return { configured: false, credentialSource: 'missing' };
}

/** List built-in and custom providers with sanitized configuration and credential status. */
export async function listProviderProfiles({
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  now = Date.now,
} = {}) {
  const mergedStoreOptions = { environment, ...storeOptions };
  const config = await readProvidersConfig(mergedStoreOptions);
  const catalog = mergeProviderCatalog(config);

  let hasOAuthSession = false;
  try {
    const tokenResult = await getValidAccessToken({
      environment,
      storeOptions: mergedStoreOptions,
      fetchImplementation,
      now,
    });
    hasOAuthSession = Boolean(tokenResult?.token);
  } catch {
    hasOAuthSession = false;
  }

  const providers = Object.values(catalog).map(profile => {
    const status = inspectProviderCredential(profile, { environment, hasOAuthSession });
    return {
      name: profile.name,
      label: profile.label,
      builtIn: Object.hasOwn(BUILT_IN_PROVIDERS, profile.name),
      isDefault: config.defaultProvider === profile.name,
      format: profile.format,
      auth: profile.auth,
      managedProxy: profile.managedProxy,
      baseUrl: profile.baseUrl,
      apiKeyEnv: profile.apiKeyEnv,
      defaultModel: profile.defaultModel,
      attribution: profile.attribution,
      capabilities: { ...(profile.capabilities ?? DEFAULT_PROVIDER_CAPABILITIES) },
      fallbacks: [...profile.fallbacks],
      configured: status.configured,
      credentialSource: status.credentialSource,
    };
  });

  return {
    defaultProvider: config.defaultProvider,
    storePath: resolveProvidersStorePath(mergedStoreOptions),
    providers,
  };
}

/**
 * Parse a route target `<provider>`, `<provider>:<model>`, or `<model-with-colons>` without corrupting model IDs
 * such as `qwen2.5-coder:14b` or `openrouter:anthropic/claude-sonnet-5-5:beta`.
 */
export function parseRouteTarget(specification, knownProviderNames, fallbackProviderName = DEFAULT_PROVIDER_NAME) {
  if (typeof specification !== 'string' || !specification.trim()) {
    throw new TypeError('Route target must be a non-empty string such as "openrouter" or "openrouter:anthropic/claude-sonnet-5-5".');
  }
  const trimmed = specification.trim();
  const colonIndex = trimmed.indexOf(':');
  if (colonIndex > 0) {
    const candidateProvider = trimmed.slice(0, colonIndex).trim();
    const candidateModel = trimmed.slice(colonIndex + 1).trim();
    if (knownProviderNames.has(candidateProvider)) {
      if (!candidateModel) {
        throw new TypeError(`Route target "${specification}" must include a model name after ":".`);
      }
      return { providerName: candidateProvider, model: candidateModel };
    }
  }
  if (knownProviderNames.has(trimmed)) {
    return { providerName: trimmed, model: null };
  }
  return { providerName: fallbackProviderName, model: trimmed };
}

/** Resolve the concrete model identifier for a given route hop. */
export function resolveModelForRoute(requestedModel, routeProfile) {
  const candidate = requestedModel ?? routeProfile.defaultModel;
  if (!candidate) {
    throw new TypeError(`No model specified for provider "${routeProfile.name}". Pass --model <name> or configure defaultModel.`);
  }
  if (routeProfile.managedProxy) {
    return MANAGED_MODEL_ALIASES[candidate] ?? candidate;
  }
  return candidate;
}

/** Read a route's API key lazily from the environment without storing it inside route objects. */
export function resolveRouteApiKey(route, environment = process.env) {
  if (route.auth === 'none' || route.managedProxy) {
    return null;
  }
  if (route.apiKeyEnv && typeof environment[route.apiKeyEnv] === 'string' && environment[route.apiKeyEnv].trim()) {
    return environment[route.apiKeyEnv].trim();
  }
  if (route.allowGlobalEnvFallback && typeof environment.CRUCIBLE_AI_API_KEY === 'string' && environment.CRUCIBLE_AI_API_KEY.trim()) {
    return environment.CRUCIBLE_AI_API_KEY.trim();
  }
  return null;
}

/** Build transport attribution headers for non-managed partner/custom routes. */
export function buildAttributionHeaders(route, clientVersion = '0.24.0') {
  if (route.managedProxy) {
    return {};
  }
  const headers = {
    'x-crucible-client': `cli/${clientVersion}`,
  };
  if (route.attribution) {
    headers['http-referer'] = ATTRIBUTION_REFERER;
    headers['x-title'] = ATTRIBUTION_TITLE;
  }
  return headers;
}

/** Summarize a resolved route without ever exposing raw secrets. */
export function summarizeRoute(route, environment = process.env, { hasOAuthSession = false } = {}) {
  const credentialStatus = inspectProviderCredential(route, { environment, hasOAuthSession });
  const fallbackKey = !route.managedProxy && route.allowGlobalEnvFallback && typeof environment.CRUCIBLE_AI_API_KEY === 'string' && environment.CRUCIBLE_AI_API_KEY.trim();
  return {
    provider: route.name,
    baseUrl: route.baseUrl,
    format: route.format,
    model: route.model,
    auth: route.auth,
    managedProxy: route.managedProxy,
    attribution: route.attribution,
    apiKeyEnv: route.apiKeyEnv,
    credentialReady: credentialStatus.configured || Boolean(fallbackKey),
    credentialSource: credentialStatus.configured ? credentialStatus.credentialSource : (fallbackKey ? 'env' : 'missing'),
  };
}

function resolveEnvOverrideString(environment, variableName) {
  return typeof environment?.[variableName] === 'string' && environment[variableName].trim()
    ? environment[variableName].trim()
    : undefined;
}

function parseFallbackEnvList(rawFallbacks) {
  if (!rawFallbacks) {
    return [];
  }
  return rawFallbacks
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

/**
 * Resolve an ordered, deduplicated failover route chain from CLI flags, environment overrides,
 * and saved provider profiles. Default remains the managed `crucible` proxy.
 */
export async function resolveRouteChain({
  provider,
  model,
  modelExplicit = false,
  baseUrl,
  apiFormat,
  apiKeyEnv,
  fallbacks,
  attribution,
  environment = process.env,
  storeOptions = {},
} = {}) {
  const mergedStoreOptions = { environment, ...storeOptions };
  const config = await readProvidersConfig(mergedStoreOptions);
  const catalog = mergeProviderCatalog(config);
  const knownNames = new Set(Object.keys(catalog));

  const envProvider = resolveEnvOverrideString(environment, 'CRUCIBLE_AI_PROVIDER');
  const envBaseUrl = resolveEnvOverrideString(environment, 'CRUCIBLE_AI_BASE_URL');
  const envFormat = resolveEnvOverrideString(environment, 'CRUCIBLE_AI_FORMAT');
  const envModel = resolveEnvOverrideString(environment, 'CRUCIBLE_AI_MODEL');
  const envFallbacks = parseFallbackEnvList(resolveEnvOverrideString(environment, 'CRUCIBLE_AI_FALLBACKS'));
  const hasGlobalApiKey = Boolean(resolveEnvOverrideString(environment, 'CRUCIBLE_AI_API_KEY'));

  const effectiveBaseUrl = baseUrl ?? envBaseUrl;
  const effectiveFormat = apiFormat ?? envFormat;
  const requestedProvider = provider ?? envProvider;

  let primaryProfile;
  let allowGlobalEnvFallback = false;

  if (!requestedProvider && effectiveBaseUrl) {
    const inferredFormat = effectiveFormat ?? 'openai';
    const inferredAuth = apiKeyEnv
      ? (inferredFormat === 'anthropic' ? 'anthropic-key' : 'bearer')
      : hasGlobalApiKey
        ? (inferredFormat === 'anthropic' ? 'anthropic-key' : 'bearer')
        : 'none';
    const resolvedEnvName = apiKeyEnv ?? (inferredAuth === 'none' ? null : 'CRUCIBLE_AI_API_KEY');
    primaryProfile = validateProviderProfile('custom', {
      label: 'Custom endpoint',
      baseUrl: effectiveBaseUrl,
      format: inferredFormat,
      auth: inferredAuth,
      apiKeyEnv: resolvedEnvName,
      // `crucible agent` always passes its default alias; on a custom endpoint only a model the person chose counts.
      defaultModel: validateModelString(modelExplicit ? model : envModel, 'model'),
      attribution: Boolean(attribution),
    });
    allowGlobalEnvFallback = true;
  } else {
    const targetName = requestedProvider ?? config.defaultProvider ?? DEFAULT_PROVIDER_NAME;
    const baseProfile = catalog[targetName];
    if (!baseProfile) {
      throw new Error(`Unknown AI provider "${targetName}". Run "crucible providers list" or add it with "crucible providers add".`);
    }
    const needsOverride = Boolean(
      effectiveBaseUrl
      || effectiveFormat
      || apiKeyEnv
      || attribution !== undefined,
    );
    if (needsOverride) {
      if (baseProfile.managedProxy && (effectiveBaseUrl || (effectiveFormat && effectiveFormat !== 'anthropic') || apiKeyEnv)) {
        throw new TypeError('Cannot override baseUrl, openai format, or apiKeyEnv on the built-in "crucible" provider. Pass --provider <name> or omit --provider with --base-url.');
      }
      primaryProfile = validateProviderProfile(baseProfile.name, {
        ...baseProfile,
        baseUrl: effectiveBaseUrl ?? baseProfile.baseUrl,
        format: effectiveFormat ?? formatForOverriddenBaseUrl(baseProfile, effectiveBaseUrl),
        apiKeyEnv: apiKeyEnv ?? baseProfile.apiKeyEnv,
        auth: apiKeyEnv ? (effectiveFormat === 'anthropic' || baseProfile.format === 'anthropic' ? 'anthropic-key' : 'bearer') : baseProfile.auth,
        attribution: attribution ?? baseProfile.attribution,
      }, { allowBuiltIn: baseProfile.managedProxy });
      allowGlobalEnvFallback = Boolean(hasGlobalApiKey && !baseProfile.managedProxy && !apiKeyEnv);
    } else {
      primaryProfile = baseProfile;
      allowGlobalEnvFallback = Boolean(hasGlobalApiKey && !baseProfile.managedProxy);
    }
  }

  const effectiveModelInput = modelExplicit ? model : (envModel ?? (primaryProfile.managedProxy ? model : null));
  const primaryModel = resolveModelForRoute(effectiveModelInput, primaryProfile);

  const rawFallbackSpecs = Array.isArray(fallbacks) && fallbacks.length > 0
    ? fallbacks
    : envFallbacks.length > 0
      ? envFallbacks
      : primaryProfile.fallbacks;

  if (rawFallbackSpecs.length > MAX_FALLBACKS) {
    throw new RangeError(`Pass at most ${MAX_FALLBACKS} fallback routes.`);
  }

  const routes = [];
  const seenSignatures = new Set();

  const pushRoute = (profile, resolvedModel, globalFallbackAllowed) => {
    const signature = `${profile.name}|${profile.baseUrl}|${profile.format}|${resolvedModel}`;
    if (seenSignatures.has(signature) || routes.length >= MAX_ROUTE_CHAIN) {
      return;
    }
    seenSignatures.add(signature);
    routes.push(Object.freeze({
      ...profile,
      model: resolvedModel,
      allowGlobalEnvFallback: globalFallbackAllowed,
    }));
  };

  pushRoute(primaryProfile, primaryModel, allowGlobalEnvFallback);

  for (const fallbackSpec of rawFallbackSpecs) {
    const parsedTarget = parseRouteTarget(fallbackSpec, knownNames, primaryProfile.name);
    const fallbackProfile = parsedTarget.providerName === primaryProfile.name
      ? primaryProfile
      : catalog[parsedTarget.providerName];
    if (!fallbackProfile) {
      throw new Error(`Unknown fallback provider "${parsedTarget.providerName}" in "${fallbackSpec}".`);
    }
    const fallbackModel = resolveModelForRoute(parsedTarget.model ?? fallbackProfile.defaultModel ?? primaryModel, fallbackProfile);
    pushRoute(fallbackProfile, fallbackModel, false);
  }

  return {
    routes,
    primaryProvider: primaryProfile.name,
    primaryModel,
    defaultProvider: config.defaultProvider,
  };
}
