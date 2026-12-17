export const SUMMIT_LIGHTING = Object.freeze({
  daySun: Object.freeze([0.417, 0.274, -0.9366]),
  duskSun: Object.freeze([-0.19, 0.272, -1]),
  dayFillScale: 0.8,
  dayShadowFloor: 0.85,
  duskFillScale: 1,
  duskShadowFloor: 0.85,
  exposure: 0.76,
  rgbmMaxRange: 8,
});

export const SUMMIT_MATERIAL_PBR = Object.freeze({
  mahoganyRoughness: 0.11,
  mahoganyF0: 0.045,
  chromeRoughness: 0.12,
  chromeF0: Object.freeze([0.88, 0.89, 0.9]),
  glassRoughness: 0.045,
  glassF0: 0.045,
  skinRoughness: 0.56,
  skinF0: 0.028,
  fabricRoughness: 0.86,
  fabricF0: 0.025,
  vestRoughness: 0.58,
  vestF0: 0.035,
  leatherRoughness: 0.52,
  leatherF0: 0.035,
  rubberRoughness: 0.68,
  rubberF0: 0.03,
  waterAbsorption: Object.freeze([0.88, 0.28, 0.36]),
  waterPebbleTint: Object.freeze([0.86, 1.18, 0.96]),
});

// Texture slots: 0=rock diffuse, 1=pebbles diffuse, 2=timber diffuse, 3=rock normal map.
export const SUMMIT_TEXTURE_COLOR_SPACES = Object.freeze(['srgb', 'srgb', 'srgb', 'linear']);

export function sunElevationDegrees(direction) {
  const horizontal = Math.hypot(direction[0], direction[2]);
  return (Math.atan2(direction[1], horizontal) * 180) / Math.PI;
}

export function srgbToLinearChannel(value) {
  const clamped = Math.max(0, value);
  return clamped <= 0.04045 ? clamped / 12.92 : ((clamped + 0.055) / 1.055) ** 2.4;
}

export function linearToSrgbChannel(value) {
  const clamped = Math.max(0, value);
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

export function acesToneMapChannel(linearValue) {
  const x = Math.max(0, linearValue);
  const mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
  return Math.max(0, Math.min(1, mapped));
}

export function displayToneMapChannel(linearValue, exposure = SUMMIT_LIGHTING.exposure) {
  return linearToSrgbChannel(acesToneMapChannel(linearValue * exposure));
}

export function textureColorSpace(index) {
  return SUMMIT_TEXTURE_COLOR_SPACES[index] ?? 'linear';
}

export function probeHalfFloatRenderMipmap(gl) {
  if (!gl.getExtension('EXT_color_buffer_half_float') && !gl.getExtension('EXT_color_buffer_float')) {
    return false;
  }
  while (gl.getError() !== gl.NO_ERROR);
  const texture = gl.createTexture();
  const framebuffer = gl.createFramebuffer();
  const previousFramebuffer = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const previousTexture = gl.getParameter(gl.TEXTURE_BINDING_2D);
  let supported = false;
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 4, 4, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    if (complete && gl.getError() === gl.NO_ERROR) {
      gl.clearColor(2.0, 1.0, 0.5, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.generateMipmap(gl.TEXTURE_2D);
      supported = gl.getError() === gl.NO_ERROR;
    }
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, previousFramebuffer);
    gl.bindTexture(gl.TEXTURE_2D, previousTexture);
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
  }
  return supported;
}

export function createReflectionTarget(gl, width, height, { forceRgbmFallback = false } = {}) {
  const useHalfFloat = !forceRgbmFallback && probeHalfFloatRenderMipmap(gl);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  if (useHalfFloat) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const framebuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const depthBuffer = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, depthBuffer);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthBuffer);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('Cannot allocate the reflection buffer. Free GPU memory and reload the viewer.');
  }
  return {
    texture,
    framebuffer,
    depthBuffer,
    formatName: useHalfFloat ? 'RGBA16F' : 'RGBA8-RGBM',
    encoded: useHalfFloat ? 0 : 1,
  };
}

export function uploadSummitTexture(gl, index, image) {
  const srgb = textureColorSpace(index) === 'srgb';
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  while (gl.getError() !== gl.NO_ERROR);
  let decodedInHardware = true;
  if (srgb) {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (gl.getError() !== gl.NO_ERROR) {
      decodedInHardware = false;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.generateMipmap(gl.TEXTURE_2D);
    }
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  const filter = gl.getExtension('EXT_texture_filter_anisotropic');
  if (filter) {
    gl.texParameterf(
      gl.TEXTURE_2D,
      filter.TEXTURE_MAX_ANISOTROPY_EXT,
      Math.min(8, gl.getParameter(filter.MAX_TEXTURE_MAX_ANISOTROPY_EXT)),
    );
  }
  if (gl.getError() !== gl.NO_ERROR || gl.isContextLost()) {
    throw Error('Could not upload Summit textures. Free GPU memory or use the default lake.');
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  return { texture, srgb, decodedInHardware };
}
