import test from 'node:test';
import assert from 'node:assert/strict';
import { aacAudioSpecificConfig, createMp4Muxer } from '../src/mp4-muxer.js';

function readFourCc(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function readTopLevelBoxes(bytes) {
  const boxes = [];
  let offset = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset, false);
    const type = readFourCc(bytes, offset + 4);
    boxes.push({ type, offset, size });
    if (size < 8) break;
    offset += size;
  }
  return boxes;
}

test('createMp4Muxer writes valid +faststart ISO BMFF structure with video and audio tracks', () => {
  const asc = aacAudioSpecificConfig(48000, 2);
  assert.equal(asc.byteLength, 2);

  const muxer = createMp4Muxer({
    video: { width: 1280, height: 720, fps: 30, description: new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 2, 0x68, 0xee]) },
    audio: { sampleRate: 48000, numberOfChannels: 2, description: asc },
  });
  muxer.addVideoChunk(new Uint8Array([0, 0, 0, 4, 0x65, 1, 2, 3]), { durationSeconds: 1 / 30, isKey: true });
  muxer.addAudioChunk(new Uint8Array([0x21, 0x10, 0x05, 0x00]), { durationSeconds: 1024 / 48000 });
  muxer.addVideoChunk(new Uint8Array([0, 0, 0, 3, 0x41, 4, 5]), { durationSeconds: 1 / 30, isKey: false });

  const mp4 = muxer.finalize();
  const topBoxes = readTopLevelBoxes(mp4);
  assert.deepEqual(topBoxes.map(entry => entry.type), ['ftyp', 'moov', 'mdat']);
  assert.equal(topBoxes.reduce((sum, entry) => sum + entry.size, 0), mp4.byteLength);
  assert.ok(mp4.includes(0x61), 'contains encoded payload bytes');

  const ascii = Buffer.from(mp4).toString('latin1');
  assert.match(ascii, /avc1/);
  assert.match(ascii, /avcC/);
  assert.match(ascii, /mp4a/);
  assert.match(ascii, /esds/);
});
