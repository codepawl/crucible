// JPEG and WebP are lossy 8-bit files with no alpha, so they carry the lit image only, at an imageQuality of 1 to 100.
export const COMPRESSED_IMAGE_FORMATS = Object.freeze({
  jpeg: Object.freeze({ extension: 'jpg', mimeType: 'image/jpeg' }),
  webp: Object.freeze({ extension: 'webp', mimeType: 'image/webp' }),
});
export const IMAGE_QUALITY_RANGE = Object.freeze({ minimum: 1, maximum: 100, default: 90 });
