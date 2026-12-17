import { buildSummit } from './summit-banks.js';
import { createReflectionTarget, SUMMIT_LIGHTING, uploadSummitTexture } from './summit-lighting.js';
import { summitPrograms } from './summit-shaders.js';

import { mat4 } from 'gl-matrix';
import { sampleLake, sampleHull } from './lake-motion.js';

import { solveLaunchWake, launchEddies } from '../../src/launch-wake.js';

import { oceanWaves } from '../../src/ocean-waves.js';
import { compileProgram } from '../../src/gl-program.js';
import { applyProjection } from '../../src/camera.js';

const canvas = document.querySelector('canvas');
const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: true });
if (!gl) throw new Error('Enable WebGL 2 to play the lake film.');
gl.disable(gl.DITHER);
const { sin, abs } = Math;
const { land, rocks, shoreline, forest, depthSamples, skyOcclusion, terrainNormalMap, meshStats, boat, body, head, windshield } = buildSummit(gl);
const { header, water, solid } = summitPrograms(gl);
// Retain the strongest components of the Crucible spectrum for the fragment pass.
const waves = oceanWaves({ windSpeed: 3.5, direction: 52, size: 17, seed: 729, resolution: 15 })
  .sort((a, b) => abs(b.amplitude) - abs(a.amplitude))
  .slice(0, 26);
const wakePhysics = solveLaunchWake();
gl.activeTexture(gl.TEXTURE6);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.texImage2D(
  gl.TEXTURE_2D,
  0,
  gl.RGBA,
  wakePhysics.width,
  wakePhysics.height,
  0,
  gl.RGBA,
  gl.UNSIGNED_BYTE,
  wakePhysics.result,
);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.activeTexture(gl.TEXTURE1);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 521, 396, 0, gl.RED, gl.UNSIGNED_BYTE, depthSamples);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
gl.activeTexture(gl.TEXTURE9);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, skyOcclusion.width, skyOcclusion.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, skyOcclusion.data);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
gl.activeTexture(gl.TEXTURE10);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, terrainNormalMap.width, terrainNormalMap.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, terrainNormalMap.data);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
gl.activeTexture(gl.TEXTURE0);
window.summitOcclusionInfo = {
  buildMs: skyOcclusion.buildMs,
  skyOcclusionBytes: skyOcclusion.data.byteLength,
  terrainNormalBytes: terrainNormalMap.data.byteLength,
};
window.summitMeshStats = meshStats;
// Render mirrored geometry first, then filter that image at the water fragment�s viewing distance.
const reflectionTarget = createReflectionTarget(gl, canvas.width, canvas.height);
let rgbmFallbackTarget = null;
const textureDecodeInHardware = [true, true, true, true];
window.summitColorInfo = {
  reflectionFormat: reflectionTarget.formatName,
  reflectionEncoded: reflectionTarget.encoded,
  hardwareSrgbTextures: [true, true, true],
};
gl.enable(gl.DEPTH_TEST);
gl.depthFunc(gl.LEQUAL);
const passes = [water, solid].map((program) => {
  const uniforms = new Map();
  const location = (name) => {
    if (!uniforms.has(name)) uniforms.set(name, gl.getUniformLocation(program, name));
    return uniforms.get(name);
  };
  return { program, location };
});
window.ready = (async () => {
  for (const [index, source] of window.sources.entries()) {
    const image = new Image();
    image.src = source;
    await image.decode();
    if (Math.max(image.width, image.height) > gl.getParameter(gl.MAX_TEXTURE_SIZE))
      throw Error('Summit needs a GPU with 8192 pixel textures.');

    gl.activeTexture(gl.TEXTURE2 + index);
    const uploaded = uploadSummitTexture(gl, index, image);
    textureDecodeInHardware[index] = uploaded.decodedInHardware;
    if (index < 3) window.summitColorInfo.hardwareSrgbTextures[index] = uploaded.decodedInHardware;
  }
  gl.activeTexture(gl.TEXTURE0);
})();
const spray = compileProgram(
  gl,
  header +
    `
out float opacity;
float rnd(float x){return fract(sin(x*35.472)*4384.312);}
void main(){
 float id=float(gl_VertexID);
 float stepTime=fract(time*(1.83+rnd(id+2.)*.74)+rnd(id+3.));
 float age=stepTime*.39;
 float side=mod(id,2.)*2.-1.;
 float originZ=mix(-3.86,-.06,pow(rnd(id+8.),.54));
 float x=mix(.69,1.,smoothstep(-4.,-2.15,originZ))+age*(.36+rnd(id+1.)*1.32);
 float y=age*(.66+1.21*rnd(id+4.))-4.905*age*age+.014;
 vec3 location=stern+vec3(side*x,y,originZ+age*3.25);
 gl_Position=vp*vec4(location,1.);
 gl_PointSize=clamp((.009+.018*rnd(id+12.))*950./gl_Position.w,.8,4.);
 opacity=(y>0.?1.:0.)*(1.-stepTime)*.5;
}`,
  header +
    `
in float opacity;
out vec4 shade;
vec3 srgbToLinearSpray(vec3 s){
 vec3 c=max(s,vec3(0.));
 return mix(c/12.92,pow((c+.055)/1.055,vec3(2.4)),step(vec3(.04045),c));
}
vec3 linearToSrgbSpray(vec3 l){
 vec3 c=max(l,vec3(0.));
 return mix(c*12.92,1.055*pow(c,vec3(1./2.4))-.055,step(vec3(.0031308),c));
}
void main(){
 float r=length(gl_PointCoord-.5);
 vec3 sprayLinear=srgbToLinearSpray(vec3(.88,.963,1.))*mix(1.,.28,dusk)*exposure;
 vec3 mapped=clamp((sprayLinear*(2.51*sprayLinear+.03))/(sprayLinear*(2.43*sprayLinear+.59)+.14),0.,1.);
 shade=vec4(linearToSrgbSpray(mapped),opacity*(1.-smoothstep(.14,.5,r)));
}`,
);
const lightSpace = mat4.create();
const shadowProgram = compileProgram(
  gl,
  `#version 300 es
layout(location=0) in vec3 pos;
uniform mat4 view;
void main(){gl_Position=view*vec4(pos,1);}`,
  `#version 300 es
precision highp float; void main(){}`,
);
const localLight = mat4.create();
const localBuffer = gl.createFramebuffer();
gl.bindFramebuffer(gl.FRAMEBUFFER, localBuffer);
gl.activeTexture(gl.TEXTURE8);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, 1536, 1536, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
gl.drawBuffers([gl.NONE]);
gl.readBuffer(gl.NONE);
if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
  throw Error('Could not allocate Summit shadows. Free GPU memory or use the default lake.');
function castShadows(z, direction, parts, visible) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, localBuffer);
  gl.viewport(0, 0, 1536, 1536);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  const aim = [0, 0.49, z - 2.4];
  const view = mat4.lookAt(
    mat4.create(),
    direction.map((v, i) => v * 7 + aim[i]),
    aim,
    [0, 1, 0],
  );
  mat4.ortho(localLight, -3.38, 3.38, -3.38, 3.38, 0.2, 16);
  mat4.multiply(localLight, localLight, view);
  gl.useProgram(shadowProgram);
  if (visible)
    for (const [pose, draw] of parts) {
      gl.uniformMatrix4fv(
        gl.getUniformLocation(shadowProgram, 'view'),
        false,
        mat4.multiply(mat4.create(), localLight, pose),
      );
      draw();
    }
  gl.viewport(0, 0, canvas.width, canvas.height);
}
const shadowBuffer = gl.createFramebuffer();
gl.bindFramebuffer(gl.FRAMEBUFFER, shadowBuffer);
gl.activeTexture(gl.TEXTURE7);
gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, 4096, 4096, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
gl.drawBuffers([gl.NONE]);
gl.readBuffer(gl.NONE);
if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
  throw Error('Could not allocate Summit shadows. Free GPU memory or use the default lake.');
gl.activeTexture(gl.TEXTURE0);
let last;
function shadowPass(direction) {
  if (last && direction.every((value, index) => value === last[index])) return;
  last = direction.slice();
  gl.bindFramebuffer(gl.FRAMEBUFFER, shadowBuffer);
  gl.viewport(0, 0, 4096, 4096);
  gl.clear(gl.DEPTH_BUFFER_BIT);
  const aim = [0, 12, -75];
  const view = mat4.lookAt(
    mat4.create(),
    direction.map((v, i) => v * 300 + aim[i]),
    aim,
    [0, 1, 0],
  );
  mat4.ortho(lightSpace, -132, 132, -112, 112, 1, 650);
  mat4.multiply(lightSpace, lightSpace, view);
  gl.useProgram(shadowProgram);
  gl.uniformMatrix4fv(gl.getUniformLocation(shadowProgram, 'view'), false, lightSpace);
  land();
  rocks();
  shoreline();
  forest();
  gl.viewport(0, 0, canvas.width, canvas.height);
}
function camera(t, z) {
  const dusk = t >= 18 ? 1 : 0;

  if (t < 2.5)
    return {
      // A slow dolly limits shimmer on the nearest leaf edges.
      eye: [8.12 - t * 0.183, 1.21 + 0.027 * t, -11.84 - t * 0.14],
      target: [6.1 - t * 0.165, 1.96, -25],
      fov: 48,
      dusk,
    };
  if (t < 5)
    return { eye: [-4 + t * 0.86, 1.43 + t * 0.16, 8 - t * 2.52], target: [1 + t * 0.56, 3.44, -30], fov: 43, dusk };
  if (t < 9)
    return {
      eye: [-3.47 + 0.62 * (t - 5), 2.36 - 0.14 * (t - 5), z + 7.6],
      target: [0, 1.56, z - 5.25],
      fov: 42,
      dusk,
    };
  if (t < 12)
    return {
      eye: [3.18 - 0.32 * (t - 9), 1.58 + 0.076 * (t - 9), z - 3.08 + 0.75 * (t - 9)],
      target: [0.34, 0.925, z - 2.65],
      fov: 29,
      dusk,
    };
  if (t >= 15 && t < 18)
    return {
      eye: [2.7 - 0.53 * (t - 15), 4.53 + 0.31 * (t - 15), z + 5.3 + 0.57 * (t - 15)],
      target: [0, 0.02, z + 1.37],
      fov: 52,
      dusk,
    };
  if (t < 18)
    return {
      eye: [7.6 - 0.62 * (t - 12), 6.51 - 0.42 * (t - 12), z + 1.9 + (t - 12) * 0.95],
      target: [0, 0, z - 2.2],
      fov: 45,
      dusk,
    };
  return {
    eye: [0.5 * (t - 18) - 0.5, 2.15 + 0.35 * (t - 18), z + 7 + 0.88 * (t - 18)],
    target: [0, 2.8, z - 7],
    fov: 44,
    dusk,
  };
}

window.draw = (time, live = false) => {
  const { z, wake, visible } = sampleLake(time);
  const { eye, target, fov, dusk } = camera(time, z);
  const vp = mat4.create();
  applyProjection(vp, { fov, far: 500 }, 16 / 9);
  mat4.multiply(vp, vp, mat4.lookAt(mat4.create(), eye, target, [0, 1, 0]));
  const model = mat4.create();
  const hullPose = sampleHull(waves, z, time);
  mat4.translate(model, model, [0, hullPose.height, z - 2.4]);
  mat4.rotateX(model, model, hullPose.pitch);
  mat4.rotateZ(model, model, hullPose.roll);
  const inverse = mat4.invert(mat4.create(), vp);
  const debug = window.summitDebug ?? {};
  const sun = dusk > 0.8 ? SUMMIT_LIGHTING.duskSun : debug.daySun ?? SUMMIT_LIGHTING.daySun;
  const direction = sun.map((value) => value / Math.hypot(...sun));
  const upper = mat4.clone(model);
  mat4.translate(upper, upper, [0, 0.5, -0.2]);
  mat4.rotateZ(upper, upper, -hullPose.roll * 0.49 + 0.012 * sin(time * 2.1));
  mat4.translate(upper, upper, [0, -0.5, 0.2]);
  const skull = mat4.clone(upper);
  mat4.translate(skull, skull, [0.375, 1.03, -0.21]);
  mat4.rotateY(skull, skull, 0.14 * sin(time * 1.38) + 0.27 * Math.exp(-((time - 10) ** 2)));
  mat4.rotateX(skull, skull, 0.037 * sin(3 * time));
  mat4.translate(skull, skull, [-0.375, -1.03, 0.21]);
  const parts = [
    [model, boat],
    [upper, body],
    [skull, head],
  ];
  castShadows(z, direction, parts, visible);
  shadowPass(direction);
  const spectrum = waves.flatMap((wave) => [
    wave.waveX,
    wave.waveZ,
    wave.amplitude,
    wave.phase - time * wave.frequency * 0.74,
  ]);
  const trail = wake.flat();
  const eddyField = launchEddies(time);
  const activeReflection = debug.forceRgbmFallback
    ? (rgbmFallbackTarget ??= createReflectionTarget(gl, canvas.width, canvas.height, { forceRgbmFallback: true }))
    : reflectionTarget;
  const exposure = debug.exposure ?? SUMMIT_LIGHTING.exposure;
  window.summitColorInfo.activeReflectionFormat = activeReflection.formatName;
  window.summitColorInfo.activeExposure = exposure;
  for (const mirror of [-1, 1]) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, mirror < 0 ? activeReflection.framebuffer : null);
    gl.bindTexture(gl.TEXTURE_2D, mirror < 0 ? null : activeReflection.texture);
    if (mirror > 0) gl.generateMipmap(gl.TEXTURE_2D);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const { program, location } of passes) {
      gl.useProgram(program);
      gl.uniform1i(location('rock'), 2);
      gl.uniform1i(location('rockNormal'), 5);
      gl.uniform1i(location('waveMap'), 6);
      gl.uniform1f(location('origin'), wakePhysics.origin);
      gl.uniform1i(location('occlusion'), 7);
      gl.uniform1i(location('localShadow'), 8);
      gl.uniform1i(location('skyOcclusion'), 9);
      gl.uniform1i(location('terrainNormalMap'), 10);
      gl.uniformMatrix4fv(location('localLight'), false, localLight);
      gl.uniformMatrix4fv(location('lightSpace'), false, lightSpace);
      gl.uniform1i(location('pebbles'), 3);
      gl.uniform1i(location('timber'), 4);
      gl.uniform3fv(location('stern'), [0, 0, visible ? z : 1000]);
      const matrix = (name, value) => gl.uniformMatrix4fv(location(name), false, value);
      matrix('vp', vp);
      matrix('inv', inverse);
      gl.uniform3fv(location('eye'), eye);
      gl.uniform3fv(location('sun'), direction);
      gl.uniform1f(location('time'), time);
      gl.uniform1f(location('mirror'), mirror);
      gl.uniform1f(location('dusk'), dusk);
      gl.uniform1i(location('debugMode'), debug.mode ?? 0);
      gl.uniform1f(location('debugFillScale'), debug.fillScale ?? SUMMIT_LIGHTING.dayFillScale);
      gl.uniform1f(location('debugShadowFloor'), debug.shadowFloor ?? SUMMIT_LIGHTING.dayShadowFloor);
      gl.uniform1f(location('exposure'), exposure);
      gl.uniform1f(location('reflectionEncoded'), activeReflection.encoded);
      gl.uniform1f(location('rockDecodeSrgb'), textureDecodeInHardware[0] ? 0 : 1);
      gl.uniform1f(location('pebblesDecodeSrgb'), textureDecodeInHardware[1] ? 0 : 1);
      gl.uniform1f(location('timberDecodeSrgb'), textureDecodeInHardware[2] ? 0 : 1);
      gl.uniform1f(location('enableDirSky'), debug.enableDirSky ?? 1);
      gl.uniform1f(location('enableSkyOcc'), debug.enableSkyOcc ?? 1);
      gl.uniform1f(location('enableSmoothTerrain'), debug.enableSmoothTerrain ?? 1);
      gl.uniform1f(location('enablePbrMaterials'), debug.enablePbrMaterials ?? 1);
      if (program === water) {
        gl.uniform1i(location('reflection'), 0);
        gl.uniform1i(location('lakeDepth'), 1);
        gl.uniform4fv(location('waves'), spectrum);
        gl.uniform4fv(location('wake'), trail);
        gl.uniform4fv(location('eddies'), eddyField);

        gl.bindVertexArray(null);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      } else {
        matrix('model', mat4.create());

        {
          land();
          rocks();
          shoreline();
          forest();
        }
        if (visible) {
          for (const [pose, draw] of parts) {
            matrix('model', pose);
            draw();
          }
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          matrix('model', model);
          windshield();
          gl.disable(gl.BLEND);
        }
      }
    }
  }
  const debugMode = debug.mode ?? 0;
  if (visible && debugMode !== 5 && debugMode !== 6) {
    gl.useProgram(spray);
    gl.uniform1f(gl.getUniformLocation(spray, 'time'), time);
    gl.uniform1f(gl.getUniformLocation(spray, 'dusk'), dusk);
    gl.uniform1f(gl.getUniformLocation(spray, 'exposure'), exposure);
    gl.uniform3fv(gl.getUniformLocation(spray, 'stern'), [0, 0, z]);
    gl.uniformMatrix4fv(gl.getUniformLocation(spray, 'vp'), false, vp);
    gl.bindVertexArray(null);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.drawArrays(gl.POINTS, 0, 1350);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }
  if (gl.isContextLost()) throw new Error('WebGL context lost while drawing the lake.');
  if (live) return;
  return canvas.toDataURL('image/jpeg', 0.96).split(',')[1];
};
