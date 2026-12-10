import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { DEFAULT_FONT_NAME, checkedTextInput, layoutGlyphs, text } from '../src/text-geometry.js';

const TONE_MARKS = ['̀', '́', '̉', '̃', '̣'];
const TONED_BASES = ['a', 'ă', 'â', 'e', 'ê', 'i', 'o', 'ô', 'ơ', 'u', 'ư', 'y'];
const SHAPED_LETTERS = ['ă', 'â', 'ê', 'ô', 'ơ', 'ư', 'đ'];
const ASCII_HASH = '293f0b5f9e22f32f43438e4cae571ee476f10eb9b165b3fa04fda1b5b0e78b35';

function vietnameseLetters() {
  const lowercase = [...SHAPED_LETTERS];
  for (const base of TONED_BASES) for (const mark of TONE_MARKS) lowercase.push((base + mark).normalize('NFC'));
  return [...lowercase, ...lowercase.map(letter => letter.toUpperCase())];
}

function latinOneLetters() {
  const characters = [];
  for (let code = 0xa1; code <= 0xff; code++) characters.push(String.fromCharCode(code));
  return characters;
}

// A closed, consistently wound surface walks every edge once each way, so the signed counts of each edge cancel.
function openEdgeCount(mesh) {
  const vertexKey = index => [0, 1, 2].map(axis => Math.round(mesh.positions[index * 3 + axis] * 1e4)).join(',');
  const balance = new Map();
  for (let triangle = 0; triangle < mesh.indices.length; triangle += 3) {
    const corners = [0, 1, 2].map(corner => vertexKey(mesh.indices[triangle + corner]));
    for (let corner = 0; corner < 3; corner++) {
      const from = corners[corner];
      const to = corners[(corner + 1) % 3];
      if (from === to) continue;
      const key = from < to ? `${from}>${to}` : `${to}>${from}`;
      balance.set(key, (balance.get(key) ?? 0) + (from < to ? 1 : -1));
    }
  }
  return [...balance.values()].filter(value => value !== 0).length;
}

function advanceOf(character) {
  const { font, lines, factor } = checkedTextInput(character, { size: 1, depth: 0.2, fontName: DEFAULT_FONT_NAME, align: 'left', curveSegments: 4 });
  const [placement] = layoutGlyphs(lines, font, DEFAULT_FONT_NAME, factor, 'left', 1);
  return placement.record[0] * factor;
}

function assertBuilds(character) {
  const mesh = text(character);
  assert.ok(mesh.positions.length > 0 && mesh.indices.length > 0, `${character} is empty`);
  assert.equal(openEdgeCount(mesh), 0, `${character} has an open edge`);
  const advance = advanceOf(character);
  assert.ok(advance > 0.2 && advance < 1.6, `${character} advance ${advance}`);
  let minimumX = Infinity;
  let maximumX = -Infinity;
  let maximumY = -Infinity;
  for (let index = 0; index < mesh.positions.length; index += 3) {
    minimumX = Math.min(minimumX, mesh.positions[index]);
    maximumX = Math.max(maximumX, mesh.positions[index]);
    maximumY = Math.max(maximumY, mesh.positions[index + 1]);
  }
  assert.ok(minimumX > -0.5 && maximumX < advance + 0.5, `${character} sticks out sideways`);
  assert.ok(maximumY < 1.4, `${character} rises too far (${maximumY})`);
}

test('the list holds 134 Vietnamese letters, each one character', () => {
  const letters = vietnameseLetters();
  assert.equal(new Set(letters).size, 134);
  for (const letter of letters) assert.equal([...letter].length, 1, letter);
});

test('every Vietnamese letter, upper and lower case, builds closed geometry with a sensible advance', () => {
  for (const letter of vietnameseLetters()) assertBuilds(letter);
});

test('every Latin-1 letter and sign builds closed geometry with a sensible advance', () => {
  for (const character of latinOneLetters()) assertBuilds(character);
});

test('Tiếng Việt, Đà Nẵng and Phở build', () => {
  for (const content of ['Tiếng Việt', 'Đà Nẵng', 'Phở', 'Tiếng Việt, Đà Nẵng, Phở', '1.000₫']) {
    const mesh = text(content);
    assert.ok(mesh.indices.length > 0, content);
    assert.equal(openEdgeCount(mesh), 0, content);
  }
});

test('a mark sits above its letter and a dot sits below it', () => {
  const bounds = content => {
    const { positions } = text(content, { size: 1 });
    let minimum = Infinity;
    let maximum = -Infinity;
    for (let index = 1; index < positions.length; index += 3) {
      minimum = Math.min(minimum, positions[index]);
      maximum = Math.max(maximum, positions[index]);
    }
    return { minimum, maximum };
  };
  assert.ok(bounds('ế').maximum > bounds('e').maximum + 0.15);
  assert.ok(bounds('ạ').minimum < bounds('a').minimum - 0.05);
  assert.ok(Math.abs(bounds('ế').minimum - bounds('e').minimum) < 1e-6);
});

test('precomposed and combining forms of the same letters build the same bytes', () => {
  const precomposed = 'Tiếng Việt, Đà Nẵng, Phở, Ơ ư ỹ Ạ';
  const combining = precomposed.normalize('NFD');
  assert.notEqual(precomposed, combining);
  const first = text(precomposed);
  const second = text(combining);
  assert.deepEqual(Buffer.from(first.positions.buffer), Buffer.from(second.positions.buffer));
  assert.deepEqual(first.indices, second.indices);
});

test('ASCII text keeps the bytes it had before accented letters were added', () => {
  const hash = createHash('sha256');
  const printable = Array.from({ length: 94 }, (_, index) => String.fromCharCode(33 + index)).join('');
  for (const sample of [printable, 'Hello, World!\nSecond line', 'The quick brown fox jumps over the lazy dog 0123456789']) {
    for (const options of [{}, { size: 2, depth: 0.5, align: 'center', curveSegments: 6 }]) {
      const mesh = text(sample, options);
      for (const array of [mesh.positions, mesh.normals, mesh.uvs, mesh.indices]) hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
    }
  }
  assert.equal(hash.digest('hex'), ASCII_HASH);
});

test('a character with no glyph names itself and the supported ranges', () => {
  for (const content of ['漢字', 'Hello\tWorld', '😀', 'Ɛ']) {
    assert.throws(() => text(content), error => error instanceof RangeError
      && /has no glyph for/.test(error.message)
      && /Latin-1/.test(error.message)
      && /Vietnamese/.test(error.message)
      && error.message.includes(JSON.stringify([...content.normalize('NFC')].find(character => !/[ -~¡-ſ]/.test(character)))), content);
  }
});

test('no composed letter holds the same part twice at one spot', async () => {
  const { EXTENDED_FONT_DATA } = await import('../src/font-latin-extended.js');
  for (const [character, entry] of Object.entries(EXTENDED_FONT_DATA.composed)) {
    const placements = [];
    for (let index = 1; index < entry.length; index += 3) placements.push(entry.slice(index, index + 3).join('|'));
    assert.equal(new Set(placements).size, placements.length, `${character} repeats a part at the same place`);
  }
});
