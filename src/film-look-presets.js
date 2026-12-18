// The stage looks a timeline shot can name with `stageOverride.look`. Plain data, so the MCP server, render jobs and the Studio
// editor read one table. `setup` is a lighting setup, `look` a display look, `skyTop` and `skyBottom` the visible gradient
// (encoded colours 0 to 1), `background` the flat colour the editor paints behind a 2D layer and `foreground` the text colour on it.

export const FILM_LOOK_PRESETS = Object.freeze([
  Object.freeze({ id: 'studio-clean', name: 'Studio Light', setup: 'studio', look: 'cool', exposure: 1.04, background: '#f5f6f8', skyTop: Object.freeze([0.95, 0.96, 0.98]), skyBottom: Object.freeze([0.84, 0.86, 0.9]), foreground: '#0d0d0d' }),
  Object.freeze({ id: 'charcoal-rim', name: 'Dark Studio', setup: 'studio', look: 'contrast', exposure: 1.08, background: '#111114', skyTop: Object.freeze([0.09, 0.09, 0.11]), skyBottom: Object.freeze([0.04, 0.04, 0.06]), foreground: '#ffffff' }),
  Object.freeze({ id: 'warm-clay', name: 'Warm Studio', setup: 'daylight', look: 'warm', exposure: 1.0, background: '#efeae4', skyTop: Object.freeze([0.94, 0.91, 0.88]), skyBottom: Object.freeze([0.83, 0.79, 0.75]), foreground: '#0d0d0d' }),
]);

export const FILM_LOOK_PRESET_IDS = Object.freeze(FILM_LOOK_PRESETS.map(preset => preset.id));

export function filmLookPreset(id) {
  return FILM_LOOK_PRESETS.find(preset => preset.id === id) ?? null;
}
