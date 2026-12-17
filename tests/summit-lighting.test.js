import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acesToneMapChannel,
  createReflectionTarget,
  displayToneMapChannel,
  linearToSrgbChannel,
  srgbToLinearChannel,
  SUMMIT_LIGHTING,
  SUMMIT_MATERIAL_PBR,
  SUMMIT_TEXTURE_COLOR_SPACES,
  sunElevationDegrees,
  textureColorSpace,
} from '../scripts/alpine-lake/summit-lighting.js';

function createMockWebgl2({ halfFloatSupported = true, halfFloatError = false } = {}) {
  const calls = [];
  let errorCode = 0;
  let boundTexture = null;
  let nextId = 1;
  return {
    calls,
    NO_ERROR: 0,
    INVALID_OPERATION: 0x0502,
    TEXTURE_2D: 0x0de1,
    RGBA16F: 0x881a,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    HALF_FLOAT: 0x140b,
    UNSIGNED_BYTE: 0x1401,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    LINEAR: 0x2601,
    CLAMP_TO_EDGE: 0x812f,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    FRAMEBUFFER: 0x8d40,
    RENDERBUFFER: 0x8d41,
    COLOR_ATTACHMENT0: 0x8ce0,
    DEPTH_ATTACHMENT: 0x8d00,
    DEPTH_COMPONENT24: 0x81a6,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    COLOR_BUFFER_BIT: 0x4000,
    FRAMEBUFFER_BINDING: 0x8ca6,
    TEXTURE_BINDING_2D: 0x8069,
    getExtension(name) {
      if (name === 'EXT_color_buffer_half_float' || name === 'EXT_color_buffer_float') {
        return halfFloatSupported ? {} : null;
      }
      return null;
    },
    getError() {
      const current = errorCode;
      errorCode = 0;
      return current;
    },
    getParameter() {
      return null;
    },
    createTexture: () => ({ id: nextId++ }),
    createFramebuffer: () => ({ id: nextId++ }),
    createRenderbuffer: () => ({ id: nextId++ }),
    bindTexture(target, texture) {
      boundTexture = texture;
    },
    bindFramebuffer() {},
    bindRenderbuffer() {},
    deleteTexture() {},
    deleteFramebuffer() {},
    texImage2D(target, level, internalFormat, width, height, border, format, type) {
      calls.push({ op: 'texImage2D', internalFormat, width, height, type, boundTexture });
    },
    texParameteri() {},
    framebufferTexture2D() {},
    renderbufferStorage() {},
    framebufferRenderbuffer() {},
    checkFramebufferStatus() {
      return 0x8cd5;
    },
    clearColor() {},
    clear() {},
    generateMipmap() {
      if (halfFloatError) errorCode = 0x0502;
    },
  };
}

test('Summit daylight sun keeps the reference elevation while cross-lighting the valley', () => {
  const baselineElevation = sunElevationDegrees([0.226, 0.274, -1]);
  const daylightElevation = sunElevationDegrees(SUMMIT_LIGHTING.daySun);
  assert.ok(Math.abs(daylightElevation - baselineElevation) < 0.05);
  assert.ok(SUMMIT_LIGHTING.daySun[0] > 0.226);
  assert.deepEqual(SUMMIT_LIGHTING.duskSun, [-0.19, 0.272, -1]);
});

test('Summit daylight fill and exposure parameters stay bounded and leave dusk untouched', () => {
  assert.ok(SUMMIT_LIGHTING.dayFillScale > 0 && SUMMIT_LIGHTING.dayFillScale <= 1);
  assert.ok(SUMMIT_LIGHTING.dayShadowFloor > 0 && SUMMIT_LIGHTING.dayShadowFloor <= 1);
  assert.ok(SUMMIT_LIGHTING.exposure > 0 && SUMMIT_LIGHTING.exposure <= 2);
  assert.equal(SUMMIT_LIGHTING.duskFillScale, 1);
  assert.equal(SUMMIT_LIGHTING.duskShadowFloor, 0.85);
});

test('Summit texture color spaces decode diffuse maps once and keep normal data linear', () => {
  assert.deepEqual(SUMMIT_TEXTURE_COLOR_SPACES, ['srgb', 'srgb', 'srgb', 'linear']);
  assert.equal(textureColorSpace(0), 'srgb');
  assert.equal(textureColorSpace(1), 'srgb');
  assert.equal(textureColorSpace(2), 'srgb');
  assert.equal(textureColorSpace(3), 'linear');
});

test('Summit linear transfer and tone-mapping helpers preserve black and stay monotonic', () => {
  assert.equal(displayToneMapChannel(0), 0);
  for (let sample = 0; sample <= 20; sample++) {
    const srgb = sample / 20;
    const roundTrip = linearToSrgbChannel(srgbToLinearChannel(srgb));
    assert.ok(Math.abs(roundTrip - srgb) < 1e-6);
  }
  let previous = -1;
  for (const linear of [0, 0.02, 0.08, 0.25, 0.6, 1.5, 4, 8]) {
    const display = displayToneMapChannel(linear);
    assert.ok(display > previous && display <= 1);
    assert.ok(acesToneMapChannel(linear) <= 1);
    previous = display;
  }
});

test('createReflectionTarget selects RGBA16F when probed and falls back to RGBA8-RGBM safely', () => {
  const halfFloatGl = createMockWebgl2({ halfFloatSupported: true });
  const hdrTarget = createReflectionTarget(halfFloatGl, 1920, 1080);
  assert.equal(hdrTarget.formatName, 'RGBA16F');
  assert.equal(hdrTarget.encoded, 0);

  const forcedGl = createMockWebgl2({ halfFloatSupported: true });
  const forcedTarget = createReflectionTarget(forcedGl, 1920, 1080, { forceRgbmFallback: true });
  assert.equal(forcedTarget.formatName, 'RGBA8-RGBM');
  assert.equal(forcedTarget.encoded, 1);

  const brokenMipGl = createMockWebgl2({ halfFloatSupported: true, halfFloatError: true });
  const fallbackTarget = createReflectionTarget(brokenMipGl, 1920, 1080);
  assert.equal(fallbackTarget.formatName, 'RGBA8-RGBM');
  assert.equal(fallbackTarget.encoded, 1);
});

test('Summit material roughness, F0, and water absorption stay physically ordered', () => {
  assert.ok(SUMMIT_MATERIAL_PBR.glassRoughness < SUMMIT_MATERIAL_PBR.mahoganyRoughness);
  assert.ok(SUMMIT_MATERIAL_PBR.mahoganyRoughness < SUMMIT_MATERIAL_PBR.chromeRoughness);
  assert.ok(SUMMIT_MATERIAL_PBR.chromeRoughness < SUMMIT_MATERIAL_PBR.leatherRoughness);
  assert.ok(SUMMIT_MATERIAL_PBR.leatherRoughness < SUMMIT_MATERIAL_PBR.skinRoughness);
  assert.ok(SUMMIT_MATERIAL_PBR.skinRoughness < SUMMIT_MATERIAL_PBR.vestRoughness);
  assert.ok(SUMMIT_MATERIAL_PBR.vestRoughness < SUMMIT_MATERIAL_PBR.rubberRoughness);
  assert.ok(SUMMIT_MATERIAL_PBR.rubberRoughness < SUMMIT_MATERIAL_PBR.fabricRoughness);
  assert.ok(SUMMIT_MATERIAL_PBR.fabricRoughness < 1);
  for (const channel of SUMMIT_MATERIAL_PBR.chromeF0) {
    assert.ok(channel > 0.7 && channel < 1);
  }
  const [absorbRed, absorbGreen, absorbBlue] = SUMMIT_MATERIAL_PBR.waterAbsorption;
  assert.ok(absorbRed > absorbBlue && absorbBlue > absorbGreen && absorbGreen > 0);
});

test('Summit shaders wire PBR material toggle, shoreline environment reflection, and shadow-aware foam', () => {
  const shaderSource = readFileSync(resolve(process.cwd(), 'scripts/alpine-lake/summit-shaders.js'), 'utf8');
  for (const token of ['enablePbrMaterials', 'boatEnv', 'ggxSunSpec', 'foamAmbient']) {
    assert.ok(shaderSource.includes(token), `Missing shader token: ${token}`);
  }
});
