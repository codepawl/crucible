// The names a recipe may use, kept apart from the curves so that validating a recipe does not pull the curves in.

/** Display transforms: aces is the built-in curve and the default; standard is the sRGB curve with no tone mapping; filmic is the Filmic transform at its base contrast. */
export const VIEW_TRANSFORM_NAMES = Object.freeze(['aces', 'agx', 'neutral', 'standard', 'filmic']);

const CONTRAST_LEVELS = ['very-low', 'low', 'medium-low', 'medium-high', 'high', 'very-high'];

/** AgX contrast looks (base contrast is plain `agx` with no look). */
export const AGX_CONTRAST_LOOK_NAMES = Object.freeze(CONTRAST_LEVELS.map(level => `agx-${level}-contrast`));

/** Filmic contrast looks (medium contrast is plain `filmic` with no look). */
export const FILMIC_CONTRAST_LOOK_NAMES = Object.freeze(CONTRAST_LEVELS.map(level => `filmic-${level}-contrast`));

/** Looks a recipe can name. They are built in code, so no file path crosses the recipe or the MCP boundary. */
export const LOOK_NAMES = Object.freeze(['warm', 'cool', 'contrast', 'faded', ...AGX_CONTRAST_LOOK_NAMES, ...FILMIC_CONTRAST_LOOK_NAMES]);
