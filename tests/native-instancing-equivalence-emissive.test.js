import { cookInstalled, cookModule, cookTest } from './support/cook.js';
import { assertInstancedEquivalence } from './helpers/native-instancing-equivalence.js';

const cook = await cookModule();
const { buildNativeInputV2, findNativeAddon, traceNative } = cook ?? {};

// Instanced emissive copies against the same scene flattened, on the native "cycles" kernel. Skipped without the built addon or a
// ray query adapter.
const addonSkip = !cookInstalled || !findNativeAddon() ? 'the native addon is not built' : false;

for (const variant of ['emissive', 'emissive-rotscale', 'emissive-degenerate']) {
  cookTest(`instanced ${variant} copies render the flattened image within tolerance`, { skip: addonSkip }, t => {
    assertInstancedEquivalence({ buildNativeInputV2, traceNative }, variant, t);
  });
}
