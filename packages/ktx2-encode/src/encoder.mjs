// A KTX2 encoder on the Basis Universal WASM build. This file touches no file system and no DOM, so the same code runs in
// Node and in a browser: the caller loads the Basis module and hands it in.
import { trimKtx2Levels } from './ktx2-levels.mjs';

export const KTX2_KINDS = Object.freeze(['colour', 'colourSharp', 'data', 'normal']);
export const KTX2_SOURCE_FORMATS = Object.freeze(['png', 'jpeg']);

// The 32-bit Basis build refuses more source pixels than this for ETC1S and UASTC (BASISU_ENCODER_MAX_SOURCE_IMAGE_PIXELS_HIGHER_LIMIT).
export const MAXIMUM_SOURCE_PIXELS = 12 * 1024 * 1024;

const MINIMUM_OUTPUT_BYTES = 1024 * 1024;
// UASTC stores one byte per pixel before supercompression and a full mip chain adds a third, so two bytes per pixel always fits.
const OUTPUT_BYTES_PER_PIXEL = 2;
const ETC1S_QUALITY = 128;
const ETC1S_EFFORT = 1;

// Measured on 2048 px scans (#4251): the faster UASTC level is within 0.1 dB of the default one and about 2.6 times quicker,
// and rate-distortion optimisation costs four times the time for files at most a tenth smaller, so it stays off.
const SETTINGS_BY_KIND = Object.freeze({
  colour: Object.freeze({ uastc: false, srgb: true, normal: false }),
  colourSharp: Object.freeze({ uastc: true, srgb: true, normal: false }),
  data: Object.freeze({ uastc: false, srgb: false, normal: false }),
  normal: Object.freeze({ uastc: true, srgb: false, normal: true }),
});

function requirePositiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`${name} is ${value}; pass the image ${name} in pixels as a positive integer.`);
}

function checkSource(image, { kind, format, width, height, maximumEdge }) {
  if (!(image instanceof Uint8Array) || image.length === 0) throw new TypeError('encode needs the bytes of one PNG or JPEG file as a Uint8Array.');
  if (!KTX2_KINDS.includes(kind)) throw new RangeError(`kind is ${kind}; use ${KTX2_KINDS.join(', ')}.`);
  if (!KTX2_SOURCE_FORMATS.includes(format)) throw new RangeError(`format is ${format}; use ${KTX2_SOURCE_FORMATS.join(' or ')}. Convert other images to PNG first.`);
  requirePositiveInteger(width, 'width');
  requirePositiveInteger(height, 'height');
  if (maximumEdge !== undefined && (!Number.isInteger(maximumEdge) || maximumEdge < 1)) {
    throw new RangeError(`maximumEdge is ${maximumEdge}; pass the longest edge to keep in pixels as a positive integer, or omit it to keep the image size.`);
  }
  if (width * height > MAXIMUM_SOURCE_PIXELS) {
    throw new RangeError(`The image is ${width}x${height}, above the ${MAXIMUM_SOURCE_PIXELS} pixels this encoder takes. Resize it to 2048 pixels on the long side, or to 4096x2048 at most.`);
  }
}

function configure(basis, encoder, settings) {
  encoder.setCreateKTX2File(true);
  encoder.setKTX2UASTCSupercompression(true);
  encoder.setKTX2AndBasisSRGBTransferFunc(settings.srgb);
  encoder.setPerceptual(settings.srgb);
  encoder.setMipGen(true);
  encoder.setMipSRGB(settings.srgb);
  encoder.setMipRenormalize(settings.normal);
  encoder.setCheckForAlpha(true);
  encoder.setUASTC(settings.uastc);
  if (settings.uastc) {
    encoder.setPackUASTCFlags(basis.cPackUASTCLevelFaster);
    encoder.setRDOUASTC(false);
    return;
  }
  encoder.setQualityLevel(ETC1S_QUALITY);
  encoder.setETC1SCompressionLevel(ETC1S_EFFORT);
}

/**
 * Wraps an initialised Basis Universal encoder module. `encode(image, { kind, format, width, height })` takes the bytes of one
 * PNG or JPEG file and returns one KTX2 file with a full mip chain: ETC1S for `colour` and `data`, UASTC for `colourSharp` and
 * `normal`. `colour` and `colourSharp` are sRGB, the others linear. An image with real transparency keeps its alpha. With
 * `maximumEdge`, an image whose long edge is above it loses its largest mip levels until it fits: a 2048 px normal map comes out
 * at 1024 px with `maximumEdge: 1024`.
 * The call blocks the thread it runs on: about 4 to 12 seconds for a 2048 px map.
 */
export function createKtx2Encoder(basis) {
  if (typeof basis?.BasisEncoder !== 'function') throw new TypeError('createKtx2Encoder needs the Basis Universal encoder module. In Node, call loadKtx2Encoder() instead.');
  return Object.freeze({
    maximumSourcePixels: MAXIMUM_SOURCE_PIXELS,
    encode(image, options = {}) {
      checkSource(image, options);
      const { kind, format, width, height, maximumEdge } = options;
      const output = new Uint8Array(Math.max(MINIMUM_OUTPUT_BYTES, width * height * OUTPUT_BYTES_PER_PIXEL));
      const encoder = new basis.BasisEncoder();
      try {
        const sourceType = format === 'png' ? basis.ldr_image_type.cPNGImage : basis.ldr_image_type.cJPGImage;
        if (!encoder.setSliceSourceImage(0, image, 0, 0, sourceType.value)) throw new Error(`The ${format.toUpperCase()} image could not be read. Pass an 8-bit PNG or a baseline JPEG.`);
        configure(basis, encoder, SETTINGS_BY_KIND[kind]);
        const byteLength = encoder.encode(output);
        if (!byteLength) throw new Error(`Basis Universal failed to encode a ${width}x${height} ${kind} map.`);
        const encoded = output.slice(0, byteLength);
        return maximumEdge === undefined ? encoded : trimKtx2Levels(encoded, maximumEdge);
      } finally {
        encoder.delete();
      }
    },
  });
}
