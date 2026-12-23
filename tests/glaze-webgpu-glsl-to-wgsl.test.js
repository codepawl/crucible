import assert from 'node:assert/strict';
import test from 'node:test';

import { tokenize } from '../src/glaze-webgpu-glsl-parser.js';
import { translateGlslSnippetToWgsl } from '../src/glaze-webgpu-glsl-to-wgsl.js';

test('translates 4-arg and 5-arg materialHook with inout pointers, discard, helpers, and uniforms', () => {
  const source = `
const float SCALE = 8.0;
float hash(vec2 point) {
  point = fract(point * 0.3183099 + 0.1);
  return fract(sin(dot(point, vec2(12.9898, 78.233))) * 43758.5453);
}
void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition, float seconds) {
  if (hash(floor(worldPosition.xz * SCALE)) < threshold) discard;
  color *= tint * (0.75 + 0.25 * sin(seconds * 6.0));
  alpha = clamp(alpha * opacityGain, 0.0, 1.0);
}`;
  const result = translateGlslSnippetToWgsl(source, {
    uniforms: {
      threshold: { type: 'float', expr: 'clip.u67_u_threshold.x' },
      tint: { type: 'vec3', expr: 'clip.u67_u_tint.xyz' },
      opacityGain: { type: 'float', expr: 'clip.u67_u_opacityGain.x' },
    },
    prefix: 'u67_s_',
    entryRewrite: { materialHook: 'u67_materialHook' },
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.usesFragCoord, false);
  assert.deepEqual(result.usedUniforms, ['opacityGain', 'threshold', 'tint']);
  assert.match(result.code, /const u67_s_SCALE: f32 = 8\.0;/);
  assert.match(result.code, /fn u67_s_hash\(u67_p_point: vec2<f32>\) -> f32 \{/);
  assert.match(result.code, /var point: vec2<f32> = u67_p_point;/);
  assert.match(result.code, /point = fract\(\(\(point \* 0\.3183099\) \+ vec2<f32>\(0\.1\)\)\);/);
  assert.match(result.code, /fn u67_materialHook\(color: ptr<function, vec3<f32>>, alpha: ptr<function, f32>, uv: vec2<f32>, worldPosition: vec3<f32>, seconds: f32\) \{/);
  assert.match(result.code, /if \(\(u67_s_hash\(floor\(\(worldPosition\.xz \* u67_s_SCALE\)\)\) < clip\.u67_u_threshold\.x\)\) \{\n    discard;\n  \}/);
  assert.match(result.code, /\(\*color\) \*= \(clip\.u67_u_tint\.xyz \* /);
  assert.match(result.code, /\(\*alpha\) = clamp\(\(\(\*alpha\) \* clip\.u67_u_opacityGain\.x\), 0\.0, 1\.0\);/);
  assert.equal(translateGlslSnippetToWgsl(source, {
    uniforms: {
      threshold: { type: 'float', expr: 'clip.u67_u_threshold.x' },
      tint: { type: 'vec3', expr: 'clip.u67_u_tint.xyz' },
      opacityGain: { type: 'float', expr: 'clip.u67_u_opacityGain.x' },
    },
    prefix: 'u67_s_',
    entryRewrite: { materialHook: 'u67_materialHook' },
  }).code, result.code, 'translation is deterministic');
});

test('translates waterHook with WaterInputs host struct', () => {
  const source = `
void waterHook(inout vec3 color, WaterInputs water) {
  float band = floor(clamp(water.lit, 0.0, 0.999) * 4.0) / 3.0;
  color = mix(deep, shallow, band);
  if (water.foam > 0.5) color = vec3(1.0);
}`;
  const result = translateGlslSnippetToWgsl(source, {
    uniforms: {
      deep: { type: 'vec3', expr: 'clip.u67_u_deep.xyz' },
      shallow: { type: 'vec3', expr: 'clip.u67_u_shallow.xyz' },
    },
    structs: {
      WaterInputs: { normal: 'vec3', view: 'vec3', foam: 'float', depthBelow: 'float', time: 'float', lit: 'float' },
    },
    entryRewrite: { waterHook: 'u67_waterHook' },
  });
  assert.equal(result.ok, true, result.reason);
  assert.match(result.code, /fn u67_waterHook\(color: ptr<function, vec3<f32>>, water: WaterInputs\)/);
  assert.match(result.code, /water\.lit/);
  assert.match(result.code, /water\.foam > 0\.5/);
  assert.match(result.code, /vec3<f32>\(1\.0\)/);
});

test('handles chained out/inout pointers, forward prototypes, and overloaded helpers', () => {
  const source = `
float bump(float x);
float bump(vec2 x);
void adjust(inout vec3 targetColor, out float lum) {
  lum = dot(targetColor, vec3(0.299, 0.587, 0.114));
  targetColor += 0.05;
}
float bump(float x) { return x + 1.0; }
float bump(vec2 x) { return x.x + x.y; }
void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) {
  float lum = 0.0;
  adjust(color, lum);
  alpha = clamp(lum + bump(uv) - bump(uv.x), 0.0, 1.0);
}`;
  const result = translateGlslSnippetToWgsl(source, { prefix: 'p_', entryRewrite: { materialHook: 'hook' } });
  assert.equal(result.ok, true, result.reason);
  assert.match(result.code, /fn p_bump__float\(x: f32\) -> f32/);
  assert.match(result.code, /fn p_bump__vec2\(x: vec2<f32>\) -> f32/);
  assert.match(result.code, /p_adjust\(color, &lum\);/);
  assert.match(result.code, /p_bump__vec2\(uv\)/);
  assert.match(result.code, /p_bump__float\(uv\.x\)/);
});

test('translates scalar/vector/matrix constructors, truncations, and matrix math', () => {
  const source = `
vec4 compute(vec4 v4, int ix, float angle) {
  vec3 v3 = vec3(v4);
  vec2 v2 = vec2(ix, 2);
  float scalar = float(v3);
  mat2 id2 = mat2(1.0);
  mat2 rot = mat2(cos(angle), -sin(angle), sin(angle), cos(angle));
  mat3 dyn = mat3(angle);
  mat4 m4 = mat4(dyn);
  mat3 sub = mat3(m4);
  vec2 turned = (id2 * rot) * v2;
  return vec4(sub * v3 + vec3(turned, scalar), 1.0);
}`;
  const result = translateGlslSnippetToWgsl(source);
  assert.equal(result.ok, true, result.reason);
  assert.match(result.code, /var v3: vec3<f32> = v4\.xyz;/);
  assert.match(result.code, /var v2: vec2<f32> = vec2<f32>\(f32\(ix\), 2\.0\);/);
  assert.match(result.code, /var scalar: f32 = f32\(v3\.x\);/);
  assert.match(result.code, /mat2x2<f32>\(1\.0, 0\.0, 0\.0, 1\.0\)/);
  assert.match(result.code, /fn u67_mat3_diag\(scalar: f32\) -> mat3x3<f32>/);
  assert.match(result.code, /var dyn: mat3x3<f32> = u67_mat3_diag\(angle\);/);
  assert.match(result.code, /mat4x4<f32>\(vec4<f32>\(dyn\[0\], 0\.0\)/);
  assert.match(result.code, /mat3x3<f32>\(m4\[0\]\.xyz, m4\[1\]\.xyz, m4\[2\]\.xyz\)/);
});

test('translates swizzles (.stpq -> .xyzw) and desugars multi-component swizzle assignments', () => {
  const source = `
void materialHook(inout vec3 color, inout float alpha, vec2 uv, vec3 worldPosition) {
  vec2 st = uv.st;
  color.rg = st;
  color.rb *= 0.5;
  color.g += 0.1;
}`;
  const result = translateGlslSnippetToWgsl(source, { entryRewrite: { materialHook: 'hook' } });
  assert.equal(result.ok, true, result.reason);
  assert.match(result.code, /uv\.xy/);
  assert.match(result.code, /let u67_sw0 = st;\n  \(\*color\)\.r = u67_sw0\.x;\n  \(\*color\)\.g = u67_sw0\.y;/);
  assert.match(result.code, /let u67_sw1 = \(\(\*color\)\.rb \* 0\.5\);\n  \(\*color\)\.r = u67_sw1\.x;\n  \(\*color\)\.b = u67_sw1\.y;/);
  assert.match(result.code, /\(\*color\)\.g \+= 0\.1;/);
});

test('handles vector-scalar arithmetic, bitwise/shift ops, equality, ternary, and builtins', () => {
  const source = `
vec4 userPass(vec2 uv) {
  ivec2 cell = ivec2(gl_FragCoord.xy) & 3;
  ivec2 shifted = cell << 1;
  vec3 c = 1.0 - vec3(uv, 0.5);
  vec2 invRes = 1.0 / resolution;
  c = clamp(c, 0.0, 1.0);
  c = max(c, 0.05);
  c = smoothstep(0.0, 1.0, c);
  float m = mod(uv.x, 0.25);
  vec2 mv = mod(uv, 0.5);
  float a1 = atan(uv.x);
  float a2 = atan(uv.y, uv.x);
  float inv = inversesqrt(max(dot(uv, uv), 1e-4));
  vec2 grad = vec2(dFdx(uv.x), dFdy(uv.y));
  bool eq = (c == vec3(0.0)) || (c != vec3(1.0));
  bvec2 lt = lessThan(uv, vec2(0.5));
  vec2 picked = mix(uv, grad, lt);
  float k = (isnan(m) || isinf(a1)) ? 0.0 : +m;
  return vec4(c + picked.x + inv + a2 + k + float(shifted.x) + invRes.x + mv.y, eq ? 1.0 : 0.5);
}`;
  const result = translateGlslSnippetToWgsl(source, {
    globals: { resolution: { type: 'vec2', expr: 'u67_frame.resolutionAndTime.xy' } },
    builtins: { gl_FragCoord: 'u67_glFragCoord' },
    entryRewrite: { userPass: 'u67_userPass' },
  });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.usesFragCoord, true);
  assert.match(result.code, /\(vec2<i32>\(u67_glFragCoord\.xy\) & vec2<i32>\(3\)\)/);
  assert.match(result.code, /\(cell << vec2<u32>\(1u\)\)/);
  assert.match(result.code, /\(vec3<f32>\(1\.0\) - vec3<f32>\(uv, 0\.5\)\)/);
  assert.match(result.code, /\(vec2<f32>\(1\.0\) \/ u67_frame\.resolutionAndTime\.xy\)/);
  assert.match(result.code, /clamp\(c, vec3<f32>\(0\.0\), vec3<f32>\(1\.0\)\)/);
  assert.match(result.code, /max\(c, vec3<f32>\(0\.05\)\)/);
  assert.match(result.code, /smoothstep\(vec3<f32>\(0\.0\), vec3<f32>\(1\.0\), c\)/);
  assert.match(result.code, /fn u67_mod_float\(x: f32, y: f32\) -> f32 \{\n  return x - y \* floor\(x \/ y\);\n\}/);
  assert.match(result.code, /fn u67_mod_vec2\(x: vec2<f32>, y: vec2<f32>\) -> vec2<f32>/);
  assert.match(result.code, /atan\(uv\.x\)/);
  assert.match(result.code, /atan2\(uv\.y, uv\.x\)/);
  assert.match(result.code, /inverseSqrt\(/);
  assert.match(result.code, /dpdx\(uv\.x\), dpdy\(uv\.y\)/);
  assert.match(result.code, /all\(c == vec3<f32>\(0\.0\)\)/);
  assert.match(result.code, /any\(c != vec3<f32>\(1\.0\)\)/);
  assert.match(result.code, /select\(uv, grad, lt\)/);
  assert.match(result.code, /bitcast<u32>\(m\)/);
  assert.match(result.code, /select\(m, 0\.0,/);
});

test('emits top-level const arrays as var<private> for dynamic indexing and supports .length()', () => {
  const source = `
const float bayer[4] = float[4](0.0, 2.0, 3.0, 1.0);
const vec2 dirs[] = vec2[](vec2(1.0, 0.0), vec2(0.0, 1.0));
vec4 userPass(vec2 uv) {
  int i = int(gl_FragCoord.x) & 3;
  float total = 0.0;
  for (int step = 0; step < 2; step++) {
    total += step(0.5, uv.x) + bayer[i] + dirs[step].x;
  }
  return vec4(total + float(bayer.length()), 0.0, 0.0, 1.0);
}`;
  const result = translateGlslSnippetToWgsl(source, {
    builtins: { gl_FragCoord: 'u67_glFragCoord' },
    prefix: 'u67_u_',
    entryRewrite: { userPass: 'u67_userPass' },
  });
  assert.equal(result.ok, true, result.reason);
  assert.match(result.code, /var<private> u67_u_bayer: array<f32, 4> = array<f32, 4>\(0\.0, 2\.0, 3\.0, 1\.0\);/);
  assert.match(result.code, /var<private> u67_u_dirs: array<vec2<f32>, 2> = array<vec2<f32>, 2>/);
  // Local variable `step` is mangled so it never shadows WGSL builtin `step()`.
  assert.match(result.code, /for \(var u67_w_step: i32 = 0; \(u67_w_step < 2\); u67_w_step \+= 1\)/);
  assert.match(result.code, /step\(0\.5, uv\.x\)/);
  assert.match(result.code, /f32\(4\)/);
});

test('supports sampler calls with custom helper rewrites, callbacks, and useSampleLevel', () => {
  const source = `
vec4 userPass(vec2 uv) {
  vec4 a = texture(sceneColor, uv);
  vec4 b = textureLod(sceneColor, uv, 1.0);
  ivec2 sz = textureSize(palette, 0);
  vec4 c = texelFetch(palette, ivec2(0, 0), 0);
  vec4 d = texture(snippetMask, uv);
  return a + b + c + d + vec4(float(sz.x));
}`;
  const result = translateGlslSnippetToWgsl(source, {
    samplers: {
      sceneColor: {
        texture: 'sceneColorTex',
        sampler: 'sceneColorSmp',
        sampleFn: 'u67_sample_sceneColor',
        sampleLodFn: (uv, lod) => `u67_sampleLod_sceneColor(${uv}, ${lod})`,
      },
      palette: {
        texture: 'paletteTex',
        sampler: 'paletteSmp',
        fetchFn: 'u67_fetch_palette',
        sizeFn: 'u67_size_palette',
      },
      snippetMask: { texture: 'baseMap', sampler: 'baseSampler', useSampleLevel: true },
    },
    entryRewrite: { userPass: 'u67_userPass' },
  });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.usedSamplers, ['palette', 'sceneColor', 'snippetMask']);
  assert.match(result.code, /u67_sample_sceneColor\(uv\)/);
  assert.match(result.code, /u67_sampleLod_sceneColor\(uv, 1\.0\)/);
  assert.match(result.code, /u67_size_palette\(0\)/);
  assert.match(result.code, /u67_fetch_palette\(vec2<i32>\(0, 0\), 0\)/);
  assert.match(result.code, /textureSampleLevel\(baseMap, baseSampler, uv, 0\.0\)/);
});

test('supports host functions, user structs, reserved-word escaping, and for-loop forms', () => {
  const source = `
struct Tap { vec2 offset; float weight; };
vec4 userPass(vec2 uv) {
  Tap t = Tap(vec2(0.01, 0.0), 0.5);
  float target = depthAt(uv + t.offset);
  int slot = objectSlotAt(uv);
  float acc = 0.0;
  for (int i = 4; i > 0; --i) { acc += t.weight; }
  for (int j = 0; j < 6; j += 2) { acc += bandLimitedLine(uv.x, 0.1, 0.01, 0.005); }
  return vec4(acc + target + float(slot));
}`;
  const result = translateGlslSnippetToWgsl(source, {
    functions: {
      depthAt: { returnType: 'float', params: ['vec2'] },
      objectSlotAt: { returnType: 'int', params: ['vec2'] },
      bandLimitedLine: { returnType: 'float', params: ['float', 'float', 'float', 'float'] },
    },
    prefix: 'u67_p_',
    entryRewrite: { userPass: 'u67_userPass' },
  });
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.usedFunctions, ['bandLimitedLine', 'depthAt', 'objectSlotAt']);
  assert.match(result.code, /struct u67_p_Tap \{/);
  assert.match(result.code, /var u67_w_target: f32 = depthAt/);
  assert.match(result.code, /for \(var i: i32 = 4; \(i > 0\); i -= 1\)/);
  assert.match(result.code, /for \(var j: i32 = 0; \(j < 6\); j \+= 2\)/);
});

test('fails closed with line and column numbers on unsupported or invalid GLSL', () => {
  const cases = [
    ['empty', '   ', /non-empty/],
    ['preprocessor', 'void f() {}\n#define X 1', /line 2, column 1: preprocessor/],
    ['while loop', 'void f() {\n  while (true) {}\n}', /line 2, column 3: "while" is not supported/],
    ['do loop', 'void f() { do {} while (false); }', /"do" is not supported/],
    ['switch', 'void f(int x) { switch (x) { default: break; } }', /"switch" is not supported/],
    ['uniform decl', 'uniform float x;\nvoid f() {}', /line 1, column 1: "uniform" is not supported/],
    ['unclosed comment', '/* oops', /unclosed block comment/],
    ['line continuation', 'float x = 1.0 \\\n + 2.0;', /line continuations/],
    ['unknown function', 'void f() {\n  float x = inverse(mat2(1.0))[0].x;\n}', /line 2, column 13: unsupported function "inverse"/],
    ['undeclared ident', 'void f() {\n  float x = ghost;\n}', /line 2, column 13: undeclared identifier "ghost"/],
    ['postfix in expr', 'void f() { int i = 0; int j = i++; }', /postfix "\+\+" inside an expression/],
    ['assign in expr', 'void f() { float a = 0.0; if ((a = 1.0) > 0.0) {} }', /assignment inside an expression/],
    ['ternary on mat', 'void f(bool c) { mat2 m = c ? mat2(1.0) : mat2(2.0); }', /ternary operator on "mat2"/],
    ['swizzle inout', 'void g(inout vec2 v) { v = vec2(1.0); } void f(inout vec3 c) { g(c.rg); }', /vector swizzle to an out\/inout/],
    ['invalid swizzle', 'float f(vec2 v) { return v.z; }', /out of range for vec2/],
    ['unknown sampler', 'vec4 f(vec2 uv) { return texture(missingMap, uv); }', /declared sampler2D/],
  ];
  for (const [label, source, pattern] of cases) {
    const result = translateGlslSnippetToWgsl(source);
    assert.equal(result.ok, false, `${label} should fail closed`);
    assert.match(result.reason, pattern, label);
  }
});

test('tokenize scans numeric literals linearly without backtracking', () => {
  const tokens = tokenize('0x1f 0XFFu 0 42u .5 1. 1.25e-3f 2e4 0x 1e+');
  assert.deepEqual(
    tokens.slice(0, -1).map((token) => [token.kind, token.text]),
    [
      ['int', '0x1f'],
      ['uint', '0XFFu'],
      ['int', '0'],
      ['uint', '42u'],
      ['float', '.5'],
      ['float', '1.'],
      ['float', '1.25e-3f'],
      ['float', '2e4'],
      ['int', '0'],
      ['ident', 'x'],
      ['int', '1'],
      ['ident', 'e'],
      ['punct', '+'],
    ],
  );
  const longZeros = '0'.repeat(4000);
  const start = performance.now();
  const longTokens = tokenize(longZeros);
  assert.equal(longTokens[0].kind, 'int');
  assert.equal(longTokens[0].text.length, 4000);
  assert.ok(performance.now() - start < 200, 'tokenizing 4000 digits should stay fast');
});
