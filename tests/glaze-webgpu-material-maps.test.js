import assert from 'node:assert/strict';
import test from 'node:test';
import {
  WEBGPU_COMPRESSED_FORMATS,
  bakesNormalSpread,
  hasMaterialMaps,
  materialMapDescriptors,
  materialMapRefusal,
  mipLevelCount,
  packMaterialMapParameters,
  textureFormatFor,
  textureHasMipmaps,
  textureSamplerDescriptor,
  uploadMaterialMapTexture,
} from '../src/glaze-webgpu-material-maps.js';
import { describeCompressedImage } from '../src/compressed-texture.js';
import { createWebGpuOpaqueShader } from '../src/glaze-webgpu-shaders.js';

test('the colour texture is map, with baseMap as the older name', () => {
  const map = { image: {} };
  const base = { width: 1 };
  assert.equal(materialMapDescriptors({ map, baseMap: base })[0], map);
  assert.equal(materialMapDescriptors({ baseMap: base })[0], base);
  assert.equal(hasMaterialMaps({ color: [1, 1, 1] }), false);
  assert.equal(hasMaterialMaps({ occlusionMap: {} }), true);
  assert.equal(hasMaterialMaps({ detailNormalMap: {} }), true, 'a detail normal map alone takes the textured path');
});

test('map parameters pack the scales and one flag per optional map', () => {
  const packed = packMaterialMapParameters({ normalMap: {}, emissiveMap: {}, normalScale: [0.5, 2], occlusionStrength: 0.25 });
  assert.deepEqual([...packed], [0.5, 2, 0.25, 0, 1, 0, 0, 1, 0, 1, 0, 0, ...Array(16).fill(0)]);
  assert.deepEqual([...packMaterialMapParameters({})], [1, 1, 1, 0, 0, 0, 0, 0, 0, 1, 0, 0, ...Array(16).fill(0)]);
});

test('map parameters carry the box mapping scale and axis (#4360)', () => {
  const packed = packMaterialMapParameters({ map: {}, boxMapScale: 1.25, boxMapAxis: 2 });
  assert.deepEqual([...packed.slice(8, 12)], [1.25, 2, 0, 0]);
});

test('sampler descriptors follow the glTF filter and wrap enums', () => {
  assert.deepEqual(textureSamplerDescriptor({}), { addressModeU: 'repeat', addressModeV: 'repeat', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 16 });
  const pixelArt = textureSamplerDescriptor({ minFilter: 9728, magFilter: 9728, wrapS: 33071, wrapT: 33648 });
  assert.deepEqual(pixelArt, { addressModeU: 'clamp-to-edge', addressModeV: 'mirror-repeat', magFilter: 'nearest', minFilter: 'nearest', mipmapFilter: 'nearest' });
  assert.equal(textureSamplerDescriptor({ minFilter: 9729 }).maxAnisotropy, undefined);
});

test('all glTF filters preserve nearest sampling and apply anisotropy only where WebGPU allows it', () => {
  for (const minFilter of [9728, 9729, 9984, 9985, 9986, 9987]) {
    for (const magFilter of [9728, 9729]) {
      for (const limit of [1, 4, 16]) {
        const descriptor = { minFilter, magFilter };
        const unsupported = minFilter === 9985 && magFilter === 9729 && limit > 1;
        assert.equal(Boolean(materialMapRefusal(descriptor, limit)), unsupported);
        const sampler = textureSamplerDescriptor(descriptor, limit);
        assert.equal(sampler.magFilter, magFilter === 9729 ? 'linear' : 'nearest');
        assert.equal(sampler.minFilter, minFilter % 2 ? 'linear' : 'nearest');
        assert.equal(sampler.mipmapFilter, minFilter >= 9986 ? 'linear' : 'nearest');
        assert.equal(sampler.maxAnisotropy, minFilter === 9987 && magFilter === 9729 ? limit : undefined);
      }
    }
  }
});

test('the texture upload passes the renderer limit to the sampler', () => {
  const device = {
    createTexture: () => ({}),
    createSampler: descriptor => descriptor,
    queue: { writeTexture() {} },
  };
  const map = { image: { width: 1, height: 1, data: new Uint8Array(4) } };
  const uploaded = uploadMaterialMapTexture(device, map, { maxAnisotropy: 4 });
  assert.equal(uploaded.sampler.maxAnisotropy, 4);
  for (const invalid of [{ minFilter: '9985' }, { wrapS: 'repeat' }, { wrapT: 'constructor' }]) {
    assert.match(materialMapRefusal(invalid), /unknown/);
  }
});

test('format, mip count and normal spread follow the descriptor', () => {
  assert.equal(textureFormatFor({}), 'rgba8unorm-srgb');
  assert.equal(textureFormatFor({ colorSpace: 'linear' }), 'rgba8unorm');
  assert.equal(mipLevelCount(512, 256), 10);
  assert.equal(mipLevelCount(1, 1), 1);
  assert.equal(textureHasMipmaps({ minFilter: 9729 }), false);
  assert.equal(textureHasMipmaps({}), true);
  assert.equal(bakesNormalSpread({ colorSpace: 'linear' }, true), true);
  assert.equal(bakesNormalSpread({ colorSpace: 'linear' }, false), false);
  assert.equal(bakesNormalSpread({}, true), false);
  assert.equal(bakesNormalSpread({ colorSpace: 'linear', mipLevels: [] }, true), false);
});

test('descriptors WebGPU cannot match are refused with a permanent WebGPU limit tag', () => {
  assert.equal(materialMapRefusal({ image: {} }), null);
  for (const descriptor of [{ image: { compressed: {} } }, { uvChannel: 1 }, { minFilter: 9985 }, { magFilter: 1 }, { wrapT: 5 }]) {
    assert.match(materialMapRefusal(descriptor), /\(WebGPU limit\)$/);
  }
});

test('the mask cut and the blend alpha of a textured shader read the box-projected colour sample (#4360)', () => {
  const shader = createWebGpuOpaqueShader({ hasBaseMap: true });
  assert.match(shader, /sampledBase = sampleBox\(baseMap, baseSampler, boxCoordinates, boxWeight\)/, 'a box scale samples the colour map three times');
  assert.match(shader, /let textureAlpha = select\(1\.0, sampledBase\.a, hasBaseMapFlag\)/, 'the alpha is the one of that sample');
  assert.match(shader, /let rawAlpha = opacity \* textureAlpha/);
  assert.match(shader, /if \(rawAlpha < alphaCutoff\)/);
});

test('each glTF map chooses its own UV set without changing the material buffer layout', () => {
  const uv1 = { uvChannel: 1 };
  const mixed = packMaterialMapParameters({ map: uv1, normalMap: {}, metallicRoughnessMap: uv1, emissiveMap: uv1 });
  assert.deepEqual([...mixed.slice(3, 8)], [1, 1, 2, 0, 2]);
  const other = packMaterialMapParameters({ normalMap: uv1, occlusionMap: uv1 }, mixed);
  assert.deepEqual([...other.slice(3, 8)], [0, 2, 0, 2, 0]);
  const dual = createWebGpuOpaqueShader({ lightMap: true });
  assert.ok(dual.includes('textureSample(baseMap, baseSampler, select(input.textureUv, input.lightUv, mapParameters.scales.w > 0.5))'));
  for (const [name, flag] of [['normal', 'x'], ['metallicRoughness', 'y'], ['occlusion', 'z'], ['emissive', 'w']]) {
    const read = 'textureSample(' + name + 'Map, ' + name + 'Sampler, select(input.textureUv, input.lightUv, mapParameters.flags.' + flag + ' > 1.5))';
    assert.ok(dual.includes(read), read);
  }
  for (const derivative of ['dpdx', 'dpdy']) {
    const gradient = derivative + '(select(input.textureUv, input.lightUv, mapParameters.flags.x > 1.5))';
    assert.ok(dual.includes(gradient));
    const active = 'select(mapParameters.detailState.x, mapParameters.flags.x, mapParameters.flags.x > 0.5)';
    const detailed = createWebGpuOpaqueShader({ lightMap: true, detail: true });
    assert.ok(detailed.includes(derivative + '(select(input.textureUv, input.lightUv, ' + active + ' > 1.5))'));
  }
});

test('precompressed KTX2 textures map to WebGPU formats, check device features and upload aligned mip chains (#4360)', () => {
  const bc7Levels = [
    { width: 8, height: 8, data: new Uint8Array(4 * 16) },
    { width: 4, height: 4, data: new Uint8Array(16) },
    { width: 2, height: 2, data: new Uint8Array(16) },
    { width: 1, height: 1, data: new Uint8Array(16) },
  ];
  const bc7Srgb = { image: describeCompressedImage(0x8e8c, bc7Levels, 'map', 'srgb'), colorSpace: 'srgb' };
  const bc7Linear = { image: describeCompressedImage(0x8e8c, [bc7Levels[0]], 'normalMap', 'linear'), colorSpace: 'linear' };
  const etc2Rgb = { image: describeCompressedImage(0x9274, [{ width: 4, height: 4, data: new Uint8Array(8) }], 'map', 'srgb'), colorSpace: 'srgb' };
  const astc = { image: describeCompressedImage(0x93b0, [{ width: 4, height: 4, data: new Uint8Array(16) }], 'map', 'linear'), colorSpace: 'linear' };
  const bc1Rgb = { image: describeCompressedImage(0x83f0, [{ width: 4, height: 4, data: new Uint8Array(8) }], 'map', 'srgb'), colorSpace: 'srgb' };
  const nonMultiple = { image: describeCompressedImage(0x8e8c, [{ width: 6, height: 4, data: new Uint8Array(32) }], 'map', 'srgb'), colorSpace: 'srgb' };

  assert.equal(Object.keys(WEBGPU_COMPRESSED_FORMATS).length, 6);
  assert.equal(materialMapRefusal(bc7Srgb, 16, false, new Set(['texture-compression-bc'])), null);
  assert.equal(materialMapRefusal(etc2Rgb, 16, false, new Set(['texture-compression-etc2'])), null);
  assert.equal(materialMapRefusal(astc, 16, false, new Set(['texture-compression-astc'])), null);
  assert.match(materialMapRefusal(bc7Srgb, 16, false, new Set()), /\(WebGPU limit\)$/);
  assert.match(materialMapRefusal(bc1Rgb, 16, false, new Set(['texture-compression-bc'])), /\(WebGPU limit\)$/);
  assert.match(materialMapRefusal(nonMultiple, 16, false, new Set(['texture-compression-bc'])), /\(WebGPU limit\)$/);

  assert.equal(textureFormatFor(bc7Srgb), 'bc7-rgba-unorm-srgb');
  assert.equal(textureFormatFor(bc7Linear), 'bc7-rgba-unorm');
  assert.equal(textureFormatFor(etc2Rgb), 'etc2-rgb8unorm-srgb');
  assert.equal(textureFormatFor(astc), 'astc-4x4-unorm');
  assert.equal(textureHasMipmaps(bc7Srgb), true);
  assert.equal(textureHasMipmaps(bc7Linear), false);
  assert.equal(bakesNormalSpread(bc7Linear, true), false);
  assert.equal(bakesNormalSpread({ ...bc7Srgb, colorSpace: 'linear' }, true), false);
  // Single-level compressed texture drops mip filtering, so LINEAR_MIPMAP_NEAREST is no longer refused.
  assert.equal(materialMapRefusal({ ...bc7Linear, minFilter: 9985 }, 16, false, new Set(['texture-compression-bc'])), null);
  assert.equal(textureSamplerDescriptor(bc7Linear, 16).maxAnisotropy, undefined);
  assert.equal(textureSamplerDescriptor(bc7Srgb, 8).maxAnisotropy, 8);

  const created = [];
  const writes = [];
  const device = {
    features: new Set(['texture-compression-bc']),
    createTexture: descriptor => {
      created.push(descriptor);
      return { descriptor };
    },
    createSampler: descriptor => descriptor,
    queue: {
      writeTexture: (destination, data, layout, size) => writes.push({ level: destination.mipLevel, bytes: data.byteLength, layout, size }),
    },
  };
  const uploaded = uploadMaterialMapTexture(device, bc7Srgb, { isNormalMap: false, maxAnisotropy: 8 });
  assert.equal(uploaded.bytes, 112);
  assert.equal(created[0].format, 'bc7-rgba-unorm-srgb');
  assert.equal(created[0].mipLevelCount, 4);
  assert.equal(created[0].usage & 0x10, 0, 'compressed textures must not request RENDER_ATTACHMENT usage');
  assert.deepEqual(writes, [
    { level: 0, bytes: 64, layout: { bytesPerRow: 32, rowsPerImage: 2 }, size: [8, 8, 1] },
    { level: 1, bytes: 16, layout: { bytesPerRow: 16, rowsPerImage: 1 }, size: [4, 4, 1] },
    { level: 2, bytes: 16, layout: { bytesPerRow: 16, rowsPerImage: 1 }, size: [4, 4, 1] },
    { level: 3, bytes: 16, layout: { bytesPerRow: 16, rowsPerImage: 1 }, size: [4, 4, 1] },
  ]);

  assert.throws(
    () => uploadMaterialMapTexture({ ...device, features: new Set() }, bc7Srgb),
    /texture-compression-bc/,
  );
  assert.throws(
    () => uploadMaterialMapTexture(device, bc1Rgb),
    /BC7, BC1-RGBA, BC3, ASTC 4x4 or ETC2/,
  );
});
