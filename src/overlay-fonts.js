// The bundled Inter files that timeline overlays draw with: Latin, Latin extended and Vietnamese, split by unicode range as
// src/brand-fonts.css splits them. Pure data, so the render job (which reads the files) and the preview page (which builds
// the FontFace objects from the bytes) agree on one list. Files live in public/fonts and ship in the npm package.

export const OVERLAY_FONT_FAMILY = 'Inter';
export const OVERLAY_FONT_WEIGHTS = '400 700';
export const OVERLAY_FONT_FILES = Object.freeze([
  Object.freeze({
    file: 'inter-latin-6.woff2',
    unicodeRange: 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD',
  }),
  Object.freeze({
    file: 'inter-latin-ext-5.woff2',
    unicodeRange: 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF',
  }),
  Object.freeze({
    file: 'inter-vietnamese-4.woff2',
    unicodeRange: 'U+0102-0103, U+0110-0111, U+0128-0129, U+0168-0169, U+01A0-01A1, U+01AF-01B0, U+0300-0301, U+0303-0304, U+0308-0309, U+0323, U+0329, U+1EA0-1EF9, U+20AB',
  }),
]);
