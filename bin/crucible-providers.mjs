// CLI for inspecting and managing pluggable AI provider profiles (`crucible providers`).
import {
  MAX_FALLBACKS,
  VALID_API_FORMATS,
  VALID_AUTH_MODES,
  addProviderProfile,
  listProviderProfiles,
  removeProviderProfile,
  resolveRouteChain,
  setDefaultProvider,
  summarizeRoute,
} from './crucible-ai-providers.mjs';
import { fetchProviderModels } from './crucible-ai-transport.mjs';
import { getValidAccessToken } from './crucible-auth.mjs';
import packageMetadata from '../package.json' with { type: 'json' };

export const PROVIDERS_USAGE = `Usage: crucible providers list [--json]
       crucible providers add <name> --base-url <url> [--format openai|anthropic] [--api-key-env <VAR>] [--auth bearer|anthropic-key|none] [--model <id>] [--fallback <target>] [--attribution] [--header Key=Value] [--default] [--json]
       crucible providers default <name> [--json]
       crucible providers remove <name> [--json]
       crucible providers models [<name>] [--free] [--json]
       crucible providers test [<name>] [--model <id>] [--json]`;

const VALUE_FLAGS = new Set([
  '--base-url',
  '--format',
  '--api-key-env',
  '--auth',
  '--model',
  '--fallback',
  '--header',
]);

function parseHeaderAssignment(rawAssignment) {
  const separatorIndex = rawAssignment.indexOf('=');
  if (separatorIndex <= 0) {
    throw new TypeError(`--header "${rawAssignment}": use Key=Value format.`);
  }
  const key = rawAssignment.slice(0, separatorIndex).trim();
  const value = rawAssignment.slice(separatorIndex + 1).trim();
  return [key, value];
}

/** Parse `crucible providers <subcommand>` arguments into a normalized command descriptor. */
export function parseProvidersArguments(argumentList) {
  const [subcommand, ...rest] = argumentList;
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    return { help: !subcommand ? 'missing' : true };
  }
  const allowedSubcommands = new Set(['list', 'add', 'default', 'remove', 'models', 'test']);
  if (!allowedSubcommands.has(subcommand)) {
    throw new TypeError(`"${subcommand}": unknown providers subcommand. Use list, add, default, remove, models, or test.`);
  }

  const options = {
    subcommand,
    name: null,
    json: false,
    free: false,
    defaultFlag: false,
    attribution: false,
    fallbacks: [],
    headers: {},
    help: false,
  };

  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === '--help' || argument === '-h') {
      return { help: true };
    }
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    if (subcommand === 'models' && argument === '--free') {
      options.free = true;
      continue;
    }
    if (subcommand === 'add' && argument === '--default') {
      options.defaultFlag = true;
      continue;
    }
    if (subcommand === 'add' && argument === '--attribution') {
      options.attribution = true;
      continue;
    }
    if (VALUE_FLAGS.has(argument)) {
      const value = rest[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new TypeError(`${argument}: pass a value after ${argument}.`);
      }
      index += 1;
      if (argument === '--fallback') {
        if (options.fallbacks.length >= MAX_FALLBACKS) {
          throw new RangeError(`--fallback supports at most ${MAX_FALLBACKS} entries.`);
        }
        options.fallbacks.push(value);
      } else if (argument === '--header') {
        const [headerKey, headerValue] = parseHeaderAssignment(value);
        options.headers[headerKey] = headerValue;
      } else if (argument === '--base-url') {
        options.baseUrl = value;
      } else if (argument === '--format') {
        if (!VALID_API_FORMATS.includes(value)) {
          throw new TypeError(`--format must be one of ${VALID_API_FORMATS.join(', ')}, got "${value}".`);
        }
        options.format = value;
      } else if (argument === '--api-key-env') {
        options.apiKeyEnv = value;
      } else if (argument === '--auth') {
        if (!VALID_AUTH_MODES.includes(value) || value === 'oauth') {
          throw new TypeError(`--auth must be one of bearer, anthropic-key, none; got "${value}".`);
        }
        options.auth = value;
      } else if (argument === '--model') {
        options.model = value;
      }
      continue;
    }
    if (argument.startsWith('--')) {
      throw new TypeError(`${argument}: unknown option for "crucible providers ${subcommand}".`);
    }
    if (options.name === null) {
      options.name = argument;
    } else {
      throw new TypeError(`Unexpected argument "${argument}".`);
    }
  }

  if (subcommand === 'add') {
    if (!options.name) {
      throw new TypeError('Pass a provider name: crucible providers add <name> --base-url <url> ...');
    }
    if (!options.baseUrl) {
      throw new TypeError('Pass --base-url <url> when adding a custom provider.');
    }
  }
  if ((subcommand === 'default' || subcommand === 'remove') && !options.name) {
    throw new TypeError(`Pass a provider name: crucible providers ${subcommand} <name>.`);
  }
  return options;
}

function formatProviderLine(provider) {
  const defaultMark = provider.isDefault ? '* ' : '  ';
  const statusTag = provider.configured
    ? `ready (${provider.credentialSource})`
    : provider.managedProxy
      ? 'needs crucible auth login'
      : `missing ${provider.apiKeyEnv ?? 'auth'}`;
  const originTag = provider.builtIn ? 'built-in' : 'custom';
  const modelText = provider.defaultModel ? ` | model=${provider.defaultModel}` : '';
  return `${defaultMark}${provider.name.padEnd(12)} ${provider.format.padEnd(9)} ${statusTag.padEnd(28)} ${provider.baseUrl}${modelText} [${originTag}]`;
}

/** Execute `crucible providers` subcommands and return an exit status code. */
export async function runProvidersCommand(argumentList, {
  log = console.log,
  error = console.error,
  environment = process.env,
  storeOptions = {},
  fetchImplementation = fetch,
  now = Date.now,
} = {}) {
  let options;
  try {
    options = parseProvidersArguments(argumentList);
  } catch (parseError) {
    error(`crucible providers: ${parseError.message}\n${PROVIDERS_USAGE}`);
    return 1;
  }
  if (options.help === 'missing') {
    error(PROVIDERS_USAGE);
    return 1;
  }
  if (options.help === true) {
    log(PROVIDERS_USAGE);
    return 0;
  }

  const mergedStoreOptions = { environment, ...storeOptions };

  try {
    if (options.subcommand === 'list') {
      const listing = await listProviderProfiles({
        environment,
        storeOptions: mergedStoreOptions,
        fetchImplementation,
        now,
      });
      if (options.json) {
        log(JSON.stringify(listing));
        return 0;
      }
      log(`Default AI provider: ${listing.defaultProvider}`);
      for (const provider of listing.providers) {
        log(formatProviderLine(provider));
      }
      return 0;
    }

    if (options.subcommand === 'add') {
      const saved = await addProviderProfile(options.name, {
        baseUrl: options.baseUrl,
        format: options.format ?? 'openai',
        auth: options.auth,
        apiKeyEnv: options.apiKeyEnv,
        defaultModel: options.model,
        fallbacks: options.fallbacks,
        headers: options.headers,
        attribution: options.attribution,
      }, { ...mergedStoreOptions, setAsDefault: options.defaultFlag });
      if (options.json) {
        log(JSON.stringify({ ok: true, provider: saved, default: options.defaultFlag }));
        return 0;
      }
      log(`Saved provider "${saved.name}" (${saved.format}, ${saved.baseUrl})${options.defaultFlag ? ' and set as default' : ''}.`);
      return 0;
    }

    if (options.subcommand === 'default') {
      const result = await setDefaultProvider(options.name, mergedStoreOptions);
      if (options.json) {
        log(JSON.stringify({ ok: true, ...result }));
        return 0;
      }
      log(`Default AI provider set to "${result.defaultProvider}".`);
      return 0;
    }

    if (options.subcommand === 'remove') {
      const result = await removeProviderProfile(options.name, mergedStoreOptions);
      if (options.json) {
        log(JSON.stringify({ ok: true, ...result }));
        return 0;
      }
      log(`Removed custom provider "${result.removed}". Default provider: ${result.defaultProvider}.`);
      return 0;
    }

    if (options.subcommand === 'models') {
      const resolved = await resolveRouteChain({
        provider: options.name ?? undefined,
        environment,
        storeOptions: mergedStoreOptions,
      });
      const route = resolved.routes[0];
      const modelResponse = await fetchProviderModels(route, {
        environment,
        storeOptions: mergedStoreOptions,
        fetchImplementation,
        now,
        clientVersion: packageMetadata.version,
      });
      const models = options.free
        ? modelResponse.models.filter(modelEntry => modelEntry.free)
        : modelResponse.models;
      if (options.json) {
        log(JSON.stringify({ provider: route.name, source: modelResponse.source, models }));
        return 0;
      }
      log(`Models for ${route.name} (${modelResponse.source}, ${models.length}):`);
      for (const modelEntry of models) {
        const freeTag = modelEntry.free ? ' [free]' : '';
        const aliasTarget = modelEntry.targetId ? ` -> ${modelEntry.targetId}` : '';
        log(`  ${modelEntry.id}${aliasTarget}${freeTag}`);
      }
      return 0;
    }

    if (options.subcommand === 'test') {
      const resolved = await resolveRouteChain({
        provider: options.name ?? undefined,
        model: options.model,
        modelExplicit: Boolean(options.model),
        environment,
        storeOptions: mergedStoreOptions,
      });
      const route = resolved.routes[0];
      let hasOAuthSession = false;
      if (route.managedProxy) {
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
      }
      const summary = summarizeRoute(route, environment, { hasOAuthSession });
      if (!summary.credentialReady) {
        const hint = route.managedProxy
          ? 'Run "crucible auth login" or set CRUCIBLE_AGENT_TOKEN.'
          : `Set environment variable ${route.apiKeyEnv}.`;
        if (options.json) {
          log(JSON.stringify({ ok: false, route: summary, error: `Missing credentials. ${hint}` }));
        } else {
          error(`Provider "${route.name}" is missing credentials. ${hint}`);
        }
        return 1;
      }

      const startedAt = now();
      const modelResponse = await fetchProviderModels(route, {
        environment,
        storeOptions: mergedStoreOptions,
        fetchImplementation,
        now,
        clientVersion: packageMetadata.version,
      });
      const latencyMs = Math.max(0, now() - startedAt);
      const output = {
        ok: true,
        route: summary,
        latencyMs,
        source: modelResponse.source,
        modelsCount: modelResponse.models.length,
      };
      if (options.json) {
        log(JSON.stringify(output));
      } else {
        log(`Provider "${route.name}" ready (${route.format}, ${modelResponse.models.length} model(s), ${latencyMs} ms).`);
      }
      return 0;
    }
  } catch (failure) {
    if (options.json) {
      log(JSON.stringify({ ok: false, error: failure.message }));
    } else {
      error(`crucible providers: ${failure.message}`);
    }
    return 1;
  }
  return 0;
}
