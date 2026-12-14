// Named brush presets of Studio sculpt mode: brush, radius, strength, spacing, stabilise and auto-mask under a name. A few are
// built in and cannot change. A person's own presets live in the browser's local store, the same store the movable bars use for
// their place, and in memory alone where the browser refuses it.

export const PRESET_STORAGE_KEY = 'crucible.studio.sculpt.presets';
export const MAX_PRESET_NAME_LENGTH = 32;
export const MAX_USER_PRESETS = 24;

export const BUILT_IN_PRESETS = Object.freeze([
  Object.freeze({ name: 'Block in', settings: Object.freeze({ brush: 'clay', radius: 0.8, strength: 0.6, spacingPercent: 25, stabilisePercent: 0, autoMaskConnected: false, autoMaskFaceSet: false }) }),
  Object.freeze({ name: 'Steady line', settings: Object.freeze({ brush: 'draw', radius: 0.3, strength: 0.4, spacingPercent: 12, stabilisePercent: 60, autoMaskConnected: false, autoMaskFaceSet: false }) }),
  Object.freeze({ name: 'Smooth finish', settings: Object.freeze({ brush: 'smooth', radius: 0.5, strength: 0.5, spacingPercent: 15, stabilisePercent: 30, autoMaskConnected: false, autoMaskFaceSet: false }) }),
  Object.freeze({ name: 'Inside one set', settings: Object.freeze({ brush: 'inflate', radius: 0.4, strength: 0.4, spacingPercent: 18, stabilisePercent: 0, autoMaskConnected: false, autoMaskFaceSet: true }) }),
]);

/** The trimmed name, or a thrown error that says what to change. */
export function validatePresetName(name) {
  if (typeof name !== 'string') throw new TypeError('A preset name must be text.');
  const trimmed = name.trim();
  if (trimmed.length === 0) throw new RangeError('A preset name needs at least one character.');
  if (trimmed.length > MAX_PRESET_NAME_LENGTH) throw new RangeError(`A preset name holds at most ${MAX_PRESET_NAME_LENGTH} characters; shorten it.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw new RangeError('A preset name cannot hold control characters; use plain text.');
  return trimmed;
}

function sameName(first, second) {
  return first.toLowerCase() === second.toLowerCase();
}

function readStored(storage, sanitize) {
  try {
    const parsed = JSON.parse(storage?.getItem(PRESET_STORAGE_KEY) ?? 'null');
    if (!Array.isArray(parsed)) return [];
    const presets = [];
    for (const entry of parsed) {
      if (presets.length >= MAX_USER_PRESETS) break;
      try {
        const name = validatePresetName(entry?.name);
        const settings = sanitize(entry.settings);
        if (settings && !presets.some(preset => sameName(preset.name, name))) presets.push({ name, settings });
      } catch {
        // A damaged entry is dropped; the rest stay.
      }
    }
    return presets;
  } catch {
    return [];
  }
}

/**
 * The presets of one Studio. `storage` is a Storage or null (kept in memory then). `sanitize` turns stored settings into valid
 * ones or returns null; it keeps this module free of the brush list.
 */
export function createPresetStore({ storage = null, sanitize }) {
  if (typeof sanitize !== 'function') throw new TypeError('A preset store needs a sanitize function for stored settings.');
  const userPresets = readStored(storage, sanitize);

  function persist() {
    try {
      storage?.setItem(PRESET_STORAGE_KEY, JSON.stringify(userPresets));
    } catch {
      // The presets last for this session when the browser will not keep them.
    }
  }

  function findBuiltIn(name) {
    return BUILT_IN_PRESETS.find(preset => sameName(preset.name, name));
  }

  function indexOfUser(name) {
    return userPresets.findIndex(preset => sameName(preset.name, name));
  }

  function checkFree(name, ignoredIndex = -1) {
    if (findBuiltIn(name)) throw new RangeError(`"${name}" is a built-in preset name; choose another.`);
    const taken = indexOfUser(name);
    if (taken >= 0 && taken !== ignoredIndex) throw new RangeError(`A preset named "${name}" exists; choose another name.`);
  }

  return {
    list() {
      return [
        ...BUILT_IN_PRESETS.map(preset => ({ name: preset.name, builtIn: true, settings: { ...preset.settings } })),
        ...userPresets.map(preset => ({ name: preset.name, builtIn: false, settings: { ...preset.settings } })),
      ];
    },
    get(name) {
      return this.list().find(preset => sameName(preset.name, name)) ?? null;
    },
    save(name, settings) {
      const cleanName = validatePresetName(name);
      const cleanSettings = sanitize(settings);
      if (!cleanSettings) throw new TypeError('Preset settings are not valid; pass brush, radius, strength, spacingPercent, stabilisePercent and the two auto-mask flags.');
      const existing = indexOfUser(cleanName);
      if (existing < 0) {
        checkFree(cleanName);
        if (userPresets.length >= MAX_USER_PRESETS) throw new RangeError(`At most ${MAX_USER_PRESETS} presets fit; delete one first.`);
        userPresets.push({ name: cleanName, settings: cleanSettings });
      } else {
        userPresets[existing] = { name: userPresets[existing].name, settings: cleanSettings };
      }
      persist();
      return cleanName;
    },
    rename(name, newName) {
      const index = indexOfUser(name);
      if (index < 0) throw new RangeError(`No saved preset is named "${name}"; built-in presets cannot be renamed.`);
      const cleanName = validatePresetName(newName);
      checkFree(cleanName, index);
      userPresets[index] = { name: cleanName, settings: userPresets[index].settings };
      persist();
      return cleanName;
    },
    remove(name) {
      const index = indexOfUser(name);
      if (index < 0) throw new RangeError(`No saved preset is named "${name}"; built-in presets cannot be deleted.`);
      userPresets.splice(index, 1);
      persist();
      return true;
    },
  };
}
