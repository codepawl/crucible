import { registerShaderFeatureCode } from './shader-registry.js';
import { fullscreenVertex } from './gl-program.js';
import { METER_GRID, SAMPLES_PER_CELL_SIDE, MINIMUM_LUMINANCE, LUMA_WEIGHTS, resolveAutoExposure, meteredLuminance, targetExposure, adaptExposure } from './auto-exposure-math.js';

// Automatic exposure (#2797), a post step that is off until effects.autoExposure is set. Each frame the renderer meters the
// log-average luminance of the lit frame on a fixed grid, picks the exposure that brings it to `key`, clamps it to
// [minimum, maximum] and moves toward it at `speed`. The adaptation runs on the frame's own time (frame.time), never the
// wall clock, so a render job that steps frames at a fixed interval repeats the same exposures on every run.

export { METERING_MODES, resolveAutoExposure, meteredLuminance, targetExposure, adaptExposure } from './auto-exposure-math.js';

const METER_FRAGMENT = `#version 300 es
precision highp float;
in vec2 textureCoordinate;
uniform sampler2D frameTexture;
out vec4 outputColor;
void main() {
  vec2 cell = floor(textureCoordinate * ${METER_GRID}.0) / ${METER_GRID}.0;
  float sum = 0.0;
  for (int row = 0; row < ${SAMPLES_PER_CELL_SIDE}; row++) {
    for (int column = 0; column < ${SAMPLES_PER_CELL_SIDE}; column++) {
      vec2 offset = (vec2(float(column), float(row)) + 0.5) / ${SAMPLES_PER_CELL_SIDE}.0 / ${METER_GRID}.0;
      vec3 color = min(texture(frameTexture, cell + offset).rgb, vec3(65504.0));
      sum += log(max(dot(color, vec3(${LUMA_WEIGHTS})), ${MINIMUM_LUMINANCE}));
    }
  }
  outputColor = vec4(sum / ${SAMPLES_PER_CELL_SIDE * SAMPLES_PER_CELL_SIDE}.0, 0.0, 0.0, 1.0);
}`;

function createMeter(renderer) {
  const { context, backend } = renderer;
  const program = backend.finishProgram(backend.startProgram(fullscreenVertex, METER_FRAGMENT));
  const texture = context.createTexture();
  context.bindTexture(context.TEXTURE_2D, texture);
  context.texImage2D(context.TEXTURE_2D, 0, context.RGBA32F, METER_GRID, METER_GRID, 0, context.RGBA, context.FLOAT, null);
  context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.NEAREST);
  context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.NEAREST);
  const framebuffer = context.createFramebuffer();
  context.bindFramebuffer(context.FRAMEBUFFER, framebuffer);
  context.framebufferTexture2D(context.FRAMEBUFFER, context.COLOR_ATTACHMENT0, context.TEXTURE_2D, texture, 0);
  if (context.checkFramebufferStatus(context.FRAMEBUFFER) !== context.FRAMEBUFFER_COMPLETE) {
    throw new Error('The auto exposure meter target could not be allocated. Remove effects.autoExposure or render on a GPU with float render targets.');
  }
  return { program, frameTextureLocation: context.getUniformLocation(program, 'frameTexture'), framebuffer, pixels: new Float32Array(METER_GRID * METER_GRID * 4) };
}

function readMeterGrid(renderer, sourceTexture) {
  const { context } = renderer;
  renderer.autoExposureMeter ??= createMeter(renderer);
  const meter = renderer.autoExposureMeter;
  context.disable(context.DEPTH_TEST);
  context.disable(context.CULL_FACE);
  context.bindVertexArray(null);
  context.bindFramebuffer(context.FRAMEBUFFER, meter.framebuffer);
  context.viewport(0, 0, METER_GRID, METER_GRID);
  context.useProgram(meter.program);
  context.activeTexture(context.TEXTURE0);
  context.bindTexture(context.TEXTURE_2D, sourceTexture);
  context.uniform1i(meter.frameTextureLocation, 0);
  context.drawArrays(context.TRIANGLES, 0, 3);
  context.readPixels(0, 0, METER_GRID, METER_GRID, context.RGBA, context.FLOAT, meter.pixels);
  context.bindFramebuffer(context.FRAMEBUFFER, null);
  return Array.from({ length: METER_GRID * METER_GRID }, (unused, index) => meter.pixels[index * 4]);
}

const TONE_MAP_START = '  if (hdrEnabled > 0.5) {\n    color = clamp((color * (2.51';

registerShaderFeatureCode('autoExposure', {
  /** Splices the exposure scale in before the tone map, so bloom and fog are scaled with the rest of the radiance. */
  post(mainBody) {
    if (!mainBody.includes(TONE_MAP_START) || !mainBody.startsWith('void main() {')) {
      throw new Error('The post shader no longer holds the tone map line that auto exposure is applied before.');
    }
    return `uniform float autoExposureScale;\n${mainBody.replace(TONE_MAP_START, `  color *= autoExposureScale;\n${TONE_MAP_START}`)}`;
  },
  /**
   * Meters the frame, adapts the exposure on frame.time and returns the factor the post pass multiplies the frame by.
   * The chosen exposure and the metered luminance are left on renderer.autoExposure for scene_inspect.
   */
  measure(renderer, frame, sourceTexture) {
    if (!renderer.hdr) {
      throw new Error('effects.autoExposure needs an HDR renderer: create the renderer with hdr: true, or remove effects.autoExposure.');
    }
    const settings = resolveAutoExposure(frame.effects.autoExposure);
    const frameExposure = frame.exposure ?? 1;
    const luminance = meteredLuminance(readMeterGrid(renderer, sourceTexture), settings.metering);
    const target = targetExposure(luminance / frameExposure, settings);
    const time = frame.time ?? 0;
    const exposure = adaptExposure(renderer.autoExposure, target, time, settings.speed);
    renderer.autoExposure = { exposure, target, luminance: luminance / frameExposure, time };
    return exposure / frameExposure;
  },
});
