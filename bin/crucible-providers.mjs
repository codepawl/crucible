// CLI for inspecting and managing pluggable AI provider profiles (`crucible providers`).
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  MAX_FALLBACKS,
  VALID_API_FORMATS,
  VALID_AUTH_MODES,
  addProviderProfile,
  exportProvidersBundle,
  importProvidersBundle,
  listProviderProfiles,
  removeProviderProfile,
  resolveRouteChain,
  setDefaultProvider,
  summarizeRoute,
} from './crucible-ai-providers.mjs';
import { fetchProviderModels, formatPricingPerMillion } from './crucible-ai-transport.mjs';
import { getValidAccessToken } from './crucible-auth.mjs';
import packageMetadata from '../package.json' with { type: 'json' };

const MAX_BUNDLE_IMPORT_BYTES = 256 * 1024;
const PROBE_TIMEOUT_MS = 10 * 1000;
const TEST_ALL_STATUS_ORDER = Object.freeze({ ready: 0, failed: 1, unconfigured: 2 });

export const PROVIDERS_USAGE = `Usage: crucible providers list [--json]
       crucible providers add <name> --base-url <url> [--format openai|openai-responses|anthropic] [--api-key-env <VAR>] [--auth bearer|anthropic-key|none] [--model <id>] [--fallback <target>] [--attribution] [--header Key=Value] [--default] [--json]
       crucible providers default <name> [--json]
       crucible providers remove <name> [--json]
       crucible providers models [<name>] [--free] [--json]
       crucible providers test [<name> | --all] [--model <id>] [--json]
       crucible providers export [--out <file>] [--include-built-in] [--json]
       crucible providers import <file> [--overwrite] [--set-default] [--json]`;

const VALUE_FLAGS = new Set([
  '--base-url',
  '--format',
  '--api-key-env',
  '--auth',
  '--model',
  '--fallback',
  '--header',
  '--out',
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
  const allowedSubcommands = new Set(['list', 'add', 'default', 'remove', 'models', 'test', 'export', 'import']);
  if (!allowedSubcommands.has(subcommand)) {
    throw new TypeError(`"${subcommand}": unknown providers subcommand. Use list, add, default, remove, models, test, export, or import.`);
  }

  const options = {
    subcommand,
    name: null,
    json: false,
    free: false,
    all: false,
    includeBuiltIn: false,
    overwrite: false,
    applyDefault: false,
    out: null,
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
    if (subcommand === 'test' && argument === '--all') {
      options.all = true;
      continue;
    }
    if (subcommand === 'export' && argument === '--include-built-in') {
      options.includeBuiltIn = true;
      continue;
    }
    if (subcommand === 'import' && argument === '--overwrite') {
      options.overwrite = true;
      continue;
    }
    if (subcommand === 'import' && argument === '--set-default') {
      options.applyDefault = true;
      continue;
    }
    // Kept so older commands still run: leaving the default alone is what import does now.
    if (subcommand === 'import' && argument === '--no-default') {
      options.applyDefault = false;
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
      if (argument === '--out' && subcommand !== 'export') {
        throw new TypeError('--out is only supported with "crucible providers export".');
      }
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
      } else if (argument === '--out') {
        options.out = value;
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
  if (subcommand === 'import' && !options.name) {
    throw new TypeError('Pass a routing bundle file path: crucible providers import <file>.');
  }
  if (subcommand === 'test' && options.all && (options.name || options.model)) {
    throw new TypeError('Cannot pass a provider name or --model with "crucible providers test --all".');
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
  return `${defaultMark}${provider.name.padEnd(12)} ${provider.format.padEnd(16)} ${statusTag.padEnd(28)} ${provider.baseUrl}${modelText} [${originTag}]`;
}

function runWithProbeTimeout(promise, providerName, timeoutMs = PROBE_TIMEOUT_MS) {
  let timer = null;
  const timeoutPromise = new Promise((_, rejectTimeout) => {
    timer = setTimeout(() => {
      rejectTimeout(new Error(`Provider "${providerName}" probe timed out after ${timeoutMs} ms.`));
    }, timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer !== null) {
      clearTimeout(timer);
    }
  });
}

async function probeProviderEntry(provider, {
  environment,
  storeOptions,
  fetchImplementation,
  now,
}) {
  const baseRecord = {
    provider: provider.name,
    label: provider.label,
    format: provider.format,
    isDefault: provider.isDefault,
    builtIn: provider.builtIn,
    defaultModel: provider.defaultModel ?? null,
    capabilities: provider.capabilities,
  };
  if (!provider.configured) {
    const missingHint = provider.managedProxy
      ? 'Run "crucible auth login" or set CRUCIBLE_AGENT_TOKEN.'
      : `Set environment variable ${provider.apiKeyEnv}.`;
    return {
      ...baseRecord,
      status: 'unconfigured',
      ok: false,
      latencyMs: null,
      modelsCount: null,
      freeModelsCount: null,
      freeModelSample: null,
      error: missingHint,
    };
  }
  const startedAt = now();
  try {
    const resolved = await resolveRouteChain({
      provider: provider.name,
      environment,
      storeOptions,
    });
    const route = resolved.routes[0];
    const modelResponse = await runWithProbeTimeout(
      fetchProviderModels(route, {
        environment,
        storeOptions,
        fetchImplementation,
        now,
        clientVersion: packageMetadata.version,
        requireRemote: true,
      }),
      provider.name,
    );
    const freeModels = modelResponse.models.filter(modelEntry => modelEntry.free);
    return {
      ...baseRecord,
      status: 'ready',
      ok: true,
      latencyMs: Math.max(0, now() - startedAt),
      source: modelResponse.source,
      modelsCount: modelResponse.models.length,
      freeModelsCount: freeModels.length,
      freeModelSample: freeModels[0]?.id ?? null,
    };
  } catch (probeError) {
    return {
      ...baseRecord,
      status: 'failed',
      ok: false,
      latencyMs: Math.max(0, now() - startedAt),
      modelsCount: null,
      freeModelsCount: null,
      freeModelSample: null,
      error: probeError.message,
    };
  }
}

function sortProbeResults(results) {
  return [...results].sort((left, right) => {
    const statusDelta = (TEST_ALL_STATUS_ORDER[left.status] ?? 9) - (TEST_ALL_STATUS_ORDER[right.status] ?? 9);
    if (statusDelta !== 0) {
      return statusDelta;
    }
    if (left.status === 'ready') {
      const latencyDelta = (left.latencyMs ?? 0) - (right.latencyMs ?? 0);
      if (latencyDelta !== 0) {
        return latencyDelta;
      }
    }
    return left.provider.localeCompare(right.provider);
  });
}

function formatProbeLine(result) {
  const defaultMark = result.isDefault ? '* ' : '  ';
  if (result.status === 'ready') {
    const latencyText = `${result.latencyMs} ms`.padStart(7);
    const freeSummary = (result.freeModelsCount ?? 0) > 0 ? `, ${result.freeModelsCount} free` : '';
    return `${defaultMark}${result.provider.padEnd(12)} ${result.format.padEnd(16)} ready        ${latencyText} | ${result.modelsCount} model(s)${freeSummary}`;
  }
  if (result.status === 'failed') {
    const latencyText = result.latencyMs === null ? '      -' : `${result.latencyMs} ms`.padStart(7);
    return `${defaultMark}${result.provider.padEnd(12)} ${result.format.padEnd(16)} failed       ${latencyText} | ${result.error}`;
  }
  return `${defaultMark}${result.provider.padEnd(12)} ${result.format.padEnd(16)} unconfigured       - | ${result.error}`;
}

function buildProbeRecommendations(sortedResults) {
  const readyResults = sortedResults.filter(entry => entry.status === 'ready');
  const fastest = readyResults[0] ?? null;
  const freeRoute = readyResults.find(entry => (entry.freeModelsCount ?? 0) > 0) ?? null;
  return {
    fastestReady: fastest
      ? {
          provider: fastest.provider,
          latencyMs: fastest.latencyMs,
          defaultModel: fastest.defaultModel ?? null,
        }
      : null,
    cheapestFree: freeRoute
      ? {
          provider: freeRoute.provider,
          modelId: freeRoute.freeModelSample,
          latencyMs: freeRoute.latencyMs,
          freeModelsCount: freeRoute.freeModelsCount,
        }
      : null,
  };
}

async function writeBundleAtomically(targetPath, serialized, platform = process.platform) {
  const resolvedPath = resolve(targetPath);
  const directory = dirname(resolvedPath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporaryPath = resolve(directory, `.bundle-${process.pid}-${randomUUID()}.tmp`);
  try {
    await writeFile(temporaryPath, serialized, { encoding: 'utf8', mode: 0o600 });
    if (platform !== 'win32') {
      await chmod(temporaryPath, 0o600);
    }
    await rename(temporaryPath, resolvedPath);
    if (platform !== 'win32') {
      await chmod(resolvedPath, 0o600);
    }
  } catch (writeError) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw writeError;
  }
  return resolvedPath;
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
        const pricingText = !modelEntry.free && modelEntry.pricingPerMillion
          ? formatPricingPerMillion(modelEntry.pricingPerMillion)
          : '';
        const pricingSuffix = pricingText ? ` (${pricingText})` : '';
        log(`  ${modelEntry.id}${aliasTarget}${freeTag}${pricingSuffix}`);
      }
      return 0;
    }

    if (options.subcommand === 'test') {
      if (options.all) {
        const listing = await listProviderProfiles({
          environment,
          storeOptions: mergedStoreOptions,
          fetchImplementation,
          now,
        });
        const rawResults = await Promise.all(
          listing.providers.map(providerEntry => probeProviderEntry(providerEntry, {
            environment,
            storeOptions: mergedStoreOptions,
            fetchImplementation,
            now,
          })),
        );
        const results = sortProbeResults(rawResults);
        const readyCount = results.filter(entry => entry.status === 'ready').length;
        const failedCount = results.filter(entry => entry.status === 'failed').length;
        const unconfiguredCount = results.filter(entry => entry.status === 'unconfigured').length;
        const recommendations = buildProbeRecommendations(results);
        const payload = {
          ok: readyCount > 0,
          defaultProvider: listing.defaultProvider,
          summary: {
            total: results.length,
            ready: readyCount,
            failed: failedCount,
            unconfigured: unconfiguredCount,
          },
          recommendations,
          results,
        };
        if (options.json) {
          log(JSON.stringify(payload));
        } else {
          log(`Provider readiness (${readyCount} ready, ${failedCount} failed, ${unconfiguredCount} unconfigured, default: ${listing.defaultProvider}):`);
          for (const result of results) {
            log(formatProbeLine(result));
          }
          if (recommendations.fastestReady) {
            const modelHint = recommendations.fastestReady.defaultModel
              ? ` (model=${recommendations.fastestReady.defaultModel})`
              : '';
            log(`Recommended fastest: ${recommendations.fastestReady.provider} (${recommendations.fastestReady.latencyMs} ms)${modelHint}`);
          }
          if (recommendations.cheapestFree) {
            const sampleText = recommendations.cheapestFree.modelId
              ? `, e.g. ${recommendations.cheapestFree.modelId}`
              : '';
            log(`Recommended free: ${recommendations.cheapestFree.provider} (${recommendations.cheapestFree.freeModelsCount} free${sampleText}, ${recommendations.cheapestFree.latencyMs} ms)`);
          }
        }
        return readyCount > 0 ? 0 : 1;
      }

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
        requireRemote: true,
      });
      const latencyMs = Math.max(0, now() - startedAt);
      const freeModelsCount = modelResponse.models.filter(modelEntry => modelEntry.free).length;
      const output = {
        ok: true,
        route: summary,
        latencyMs,
        source: modelResponse.source,
        modelsCount: modelResponse.models.length,
        freeModelsCount,
      };
      if (options.json) {
        log(JSON.stringify(output));
      } else {
        const freeNote = freeModelsCount > 0 ? `, ${freeModelsCount} free` : '';
        log(`Provider "${route.name}" ready (${route.format}, ${modelResponse.models.length} model(s)${freeNote}, ${latencyMs} ms).`);
      }
      return 0;
    }

    if (options.subcommand === 'export') {
      const bundle = await exportProvidersBundle({
        environment,
        storeOptions: mergedStoreOptions,
        includeBuiltIn: options.includeBuiltIn,
      });
      const serialized = `${JSON.stringify(bundle, null, 2)}\n`;
      if (options.out) {
        const outPath = await writeBundleAtomically(options.out, serialized);
        const providerCount = Object.keys(bundle.providers).length;
        if (options.json) {
          log(JSON.stringify({
            ok: true,
            outPath,
            defaultProvider: bundle.defaultProvider,
            providerCount,
          }));
        } else {
          log(`Exported ${providerCount} custom provider(s) (default: ${bundle.defaultProvider}) to ${outPath}.`);
        }
        return 0;
      }
      log(JSON.stringify(bundle, null, 2));
      return 0;
    }

    if (options.subcommand === 'import') {
      const inputPath = resolve(options.name);
      const rawText = await readFile(inputPath, 'utf8');
      if (Buffer.byteLength(rawText, 'utf8') > MAX_BUNDLE_IMPORT_BYTES) {
        throw new RangeError(`Routing bundle ${inputPath} exceeds ${MAX_BUNDLE_IMPORT_BYTES} bytes.`);
      }
      let parsedBundle;
      try {
        parsedBundle = JSON.parse(rawText);
      } catch {
        throw new Error(`Routing bundle ${inputPath} is not valid JSON.`);
      }
      const result = await importProvidersBundle(parsedBundle, {
        environment,
        storeOptions: mergedStoreOptions,
        overwrite: options.overwrite,
        applyDefault: options.applyDefault,
      });
      if (options.json) {
        log(JSON.stringify({ ok: true, ...result }));
      } else {
        log(
          `Imported routing bundle: added ${result.added.length}, updated ${result.updated.length}, skipped ${result.skipped.length}. Default provider: ${result.defaultProvider}.`,
        );
        for (const source of result.keySources) {
          log(`  ${source.name} sends requests to ${source.origin} with ${source.apiKeyEnv ? `the key in ${source.apiKeyEnv}` : 'no key'}.`);
        }
        if (!options.applyDefault && result.offeredDefaultProvider && result.offeredDefaultProvider !== result.defaultProvider) {
          log(`  The bundle suggests "${result.offeredDefaultProvider}" as default. Check the host above, then run "crucible providers default ${result.offeredDefaultProvider}" to use it.`);
        }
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
