import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyTextureSet } from '../src/texture-set-classify.js';

const KINDS = {
  baseColor: ['basecolor', 'base_color', 'albedo', 'diffuse', 'diff', 'col', 'color'],
  normal: ['normal', 'nor', 'nrm', 'norm'],
  roughness: ['roughness', 'rough', 'rgh'],
  metallic: ['metallic', 'metalness', 'metal', 'mtl'],
  ambientOcclusion: ['ao', 'ambientocclusion', 'occlusion'],
  height: ['height', 'displacement', 'disp'],
};

test('every alias of every supported kind is recognised', () => {
  for (const [kind, aliases] of Object.entries(KINDS)) {
    for (const alias of aliases) {
      const result = classifyTextureSet([`rock_${alias}_1k.png`]);
      assert.deepEqual(result.assigned, { [kind]: `rock_${alias}_1k.png` }, `${alias} is ${kind}`);
      assert.deepEqual(result.unknown, []);
    }
  }
});

test('case, separators and camelCase do not matter', () => {
  const result = classifyTextureSet(['Rock-BaseColor.PNG', 'rock NORMAL.jpg', 'RockAmbientOcclusion.webp', 'rockRoughness.png', 'ROCK.METAL.png', 'rock_Height.png']);
  assert.deepEqual(result.assigned, {
    baseColor: 'Rock-BaseColor.PNG',
    normal: 'rock NORMAL.jpg',
    roughness: 'rockRoughness.png',
    metallic: 'ROCK.METAL.png',
    ambientOcclusion: 'RockAmbientOcclusion.webp',
    height: 'rock_Height.png',
  });
});

test('the last map word names the kind, so a prefix does not hide it', () => {
  assert.deepEqual(classifyTextureSet(['metal_plate_rough.png']).assigned, { roughness: 'metal_plate_rough.png' });
});

test('an OpenGL normal map beats a DirectX one, which is reported as a conflict', () => {
  const result = classifyTextureSet(['rock_Normal_DX.png', 'rock_Normal_GL.png']);
  assert.deepEqual(result.assigned, { normal: 'rock_Normal_GL.png' });
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].fileName, 'rock_Normal_DX.png');
  assert.equal(result.conflicts[0].kind, 'normal');
  assert.match(result.conflicts[0].reason, /OpenGL normal map \(rock_Normal_GL\.png\) is used/);
  assert.deepEqual(classifyTextureSet(['rock_nor_dx.png']).assigned, { normal: 'rock_nor_dx.png' }, 'a lone DirectX map is still the normal map');
});

test('two files of one kind keep the first in sorted order and list the rest', () => {
  const result = classifyTextureSet(['b_albedo.png', 'a_diffuse.png', 'c_color.png']);
  assert.deepEqual(result.assigned, { baseColor: 'a_diffuse.png' });
  assert.deepEqual(result.conflicts.map(entry => entry.fileName), ['b_albedo.png', 'c_color.png']);
  assert.match(result.conflicts[0].reason, /a_diffuse\.png already fills the baseColor map/);
});

test('unknown names, emission, opacity and packed maps are listed with a reason and never assigned', () => {
  const result = classifyTextureSet(['rock_albedo.png', 'notes.png', 'rock_emissive.png', 'rock_opacity.png', 'rock_ARM.png', 'rock_orm.png']);
  assert.deepEqual(result.assigned, { baseColor: 'rock_albedo.png' });
  assert.deepEqual(result.unknown.map(entry => entry.fileName), ['notes.png', 'rock_ARM.png', 'rock_emissive.png', 'rock_opacity.png', 'rock_orm.png']);
  const reasons = Object.fromEntries(result.unknown.map(entry => [entry.fileName, entry.reason]));
  assert.match(reasons['notes.png'], /no map word/);
  assert.match(reasons['rock_emissive.png'], /no emission image slot/);
  assert.match(reasons['rock_opacity.png'], /no opacity image slot/);
  assert.match(reasons['rock_ARM.png'], /packed occlusion, roughness and metallic/);
});

test('the result is the same for any input order', () => {
  const names = ['t_normal_dx.png', 't_normal_gl.png', 't_albedo.png', 't_diff.png', 't_ao.png', 'readme.png', 't_arm.png'];
  const expected = JSON.stringify(classifyTextureSet(names));
  for (const permutation of [[...names].reverse(), [...names].sort(), [names[3], names[0], names[6], names[1], names[5], names[2], names[4]]]) {
    assert.equal(JSON.stringify(classifyTextureSet(permutation)), expected);
  }
});

test('an empty list gives an empty plan and a bad argument says what to pass', () => {
  assert.deepEqual(classifyTextureSet([]), { assigned: {}, unknown: [], conflicts: [] });
  assert.throws(() => classifyTextureSet('rock_ao.png'), /needs an array of file names/);
  assert.throws(() => classifyTextureSet([42]), /needs an array of file names/);
});
