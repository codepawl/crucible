import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allowedFile, normalizeJobSettings } from '../scripts/agent-render-jobs.mjs';
import {
  MIX_FILE_NAME, audioInputArguments, deinterleaveStereo, mixStemsToWav, prepareStemMix, stemDecodeArguments,
} from '../scripts/job-audio.mjs';
import { computeDuckingEnvelope, measureLoudness } from '../src/video-audio.js';

const RATE = 48000;
const SECONDS = 3;

function tone(frequency, amplitude, from, to) {
  const samples = new Float32Array(SECONDS * RATE);
  for (let index = Math.round(from * RATE); index < Math.round(to * RATE); index++) {
    samples[index] = amplitude * Math.sin(2 * Math.PI * frequency * index / RATE);
  }
  return [samples, samples];
}

const music = () => tone(440, 0.3, 0, SECONDS);
const voice = () => tone(220, 0.5, 1, 2);
const wavSamples = wav => {
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  return Array.from({ length: (wav.length - 44) / 4 }, (_, frame) => view.getInt16(44 + frame * 4, true) / 32768);
};

test('a music and voice mix gives the same WAV bytes every time', () => {
  const first = mixStemsToWav({ musicChannels: music(), voiceChannels: voice(), durationSeconds: SECONDS }).wav;
  const second = mixStemsToWav({ musicChannels: music(), voiceChannels: voice(), durationSeconds: SECONDS }).wav;
  assert.equal(first.length, 44 + SECONDS * RATE * 4);
  assert.deepEqual(first, second);
  assert.equal(createHash('sha256').update(first).digest('hex'), 'a6eb2a6ebf20d9f88d050d9b317d63bc5cfe243ca65637e3314b85102e5b5e68');
});

test('the music ducks while the voice speaks', () => {
  const envelope = computeDuckingEnvelope({ voChannels: voice(), durationSeconds: SECONDS, sampleRate: RATE });
  assert.equal(envelope[Math.round(0.5 * RATE)], 1);
  assert.ok(envelope[Math.round(1.5 * RATE)] < 0.26, 'music sits about 12 dB down inside the voice');
  const mixed = wavSamples(mixStemsToWav({ musicChannels: music(), voiceChannels: voice(), durationSeconds: SECONDS }).wav);
  const peak = (from, to) => Math.max(...mixed.slice(from * RATE, to * RATE).map(Math.abs));
  assert.ok(peak(0, 0.5) > 0.05, 'music plays before the voice');
  assert.ok(peak(2.6, 3) > peak(0, 0.5) * 0.9, 'music returns after the voice');
});

test('the mix lands on the loudness target', () => {
  for (const loudness of [-14, -20]) {
    const { wav, after } = mixStemsToWav({ musicChannels: music(), voiceChannels: voice(), durationSeconds: SECONDS, loudness });
    const samples = wavSamples(wav);
    const left = Float32Array.from(samples.filter((_, index) => index % 2 === 0));
    const right = Float32Array.from(samples.filter((_, index) => index % 2 === 1));
    assert.ok(Math.abs(measureLoudness([left, right], RATE).integratedLufs - loudness) < 0.5);
    assert.ok(Math.abs(after.integratedLufs - loudness) < 0.5);
  }
});

test('a stem with no sound after its offset is refused with the fix', () => {
  assert.throws(() => mixStemsToWav({ musicChannels: music(), voiceChannels: [new Float32Array(0)], durationSeconds: SECONDS }), /audio\.voice has no sound.*Lower voice\.offset/);
  assert.throws(() => mixStemsToWav({ musicChannels: [new Float32Array(0)], voiceChannels: voice(), durationSeconds: SECONDS }), /audio\.file has no sound/);
  assert.throws(() => mixStemsToWav({ musicChannels: music(), voiceChannels: voice(), durationSeconds: SECONDS, loudness: 0 }), /audio\.loudness must be within -30 and -9/);
});

test('prepareStemMix decodes both stems, writes the WAV in the work folder and reports loudness', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'stems-'));
  try {
    const calls = [];
    const decode = async (executable, path, window) => { calls.push({ path, ...window }); return path === 'm.wav' ? music() : voice(); };
    const audio = { file: 'm.wav', offset: 2, track: 'aac', voice: { file: 'v.wav', offset: 0.5 }, loudness: -16 };
    const result = await prepareStemMix({ audio, musicPath: 'm.wav', voicePath: 'v.wav', videoSeconds: SECONDS, directory, executable: 'ffmpeg', decode });
    assert.deepEqual(calls, [{ path: 'm.wav', offsetSeconds: 2, durationSeconds: SECONDS }, { path: 'v.wav', offsetSeconds: 0.5, durationSeconds: SECONDS }]);
    assert.equal(result.path, join(directory, MIX_FILE_NAME));
    assert.equal((await readFile(result.path)).length, 44 + SECONDS * RATE * 4);
    assert.ok(Math.abs(result.mix.loudnessAfterLufs + 16) < 0.5);
    const short = async (executable, path) => (path === 'm.wav' ? [new Float32Array(RATE), new Float32Array(RATE)] : voice());
    await assert.rejects(prepareStemMix({ audio, musicPath: 'm.wav', voicePath: 'v.wav', videoSeconds: SECONDS, directory, executable: 'ffmpeg', decode: short }), /Audio has 1\.00 s/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('decoding asks ffmpeg for bounded stereo floats from a plain file only', () => {
  assert.deepEqual(stemDecodeArguments('a.wav', 1.5, 3), ['-hide_banner', '-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
    '-ss', '1.500000', '-t', '3.000000', '-i', 'a.wav', '-map', '0:a:0', '-vn', '-ac', '2', '-ar', '48000', '-f', 'f32le', 'pipe:1']);
  const bytes = new Uint8Array(new Float32Array([0.25, -0.5, 1, 0]).buffer);
  const [left, right] = deinterleaveStereo(bytes);
  assert.deepEqual([...left], [0.25, 1]);
  assert.deepEqual([...right], [-0.5, 0]);
});

test('settings accept voice and loudness and keep a single file unchanged', () => {
  const normalize = audio => normalizeJobSettings({ kind: 'video', width: 64, height: 64, audio }, [], null).audio;
  assert.deepEqual(normalize({ file: 'a.wav' }), { file: 'a.wav', offset: 0, track: 'aac' });
  assert.deepEqual(normalize({ file: 'a.wav', voice: { file: 'v.mp3' } }), { file: 'a.wav', offset: 0, track: 'aac', voice: { file: 'v.mp3', offset: 0 }, loudness: -14 });
  assert.equal(normalize({ file: 'a.wav', voice: { file: 'v.mp3', offset: 2 }, loudness: -18 }).loudness, -18);
  assert.throws(() => normalize({ file: 'a.wav', loudness: -14 }), /audio\.loudness needs audio\.voice/);
  assert.throws(() => normalize({ file: 'a.wav', voice: { file: 'v.wav' }, loudness: -3 }), /audio\.loudness must be within/);
  assert.throws(() => normalize({ file: 'a.wav', voice: { file: '../v.wav' } }), /not allowed/);
  assert.throws(() => normalize({ file: 'a.wav', voice: { file: 'v.wav', track: 'pcm' } }), /Unknown audio\.voice field: track/);
  assert.throws(() => normalize({ voice: { file: 'v.wav' } }), /not allowed/);
  assert.throws(() => normalize({ file: 'a.wav', voice: { file: 'v.wav', offset: 4000 } }), /voice offset must be within/);
});

test('a single audio file still reaches ffmpeg as the same arguments', () => {
  assert.deepEqual(audioInputArguments('C:/audio/a.wav', 1.5), ['-protocol_whitelist', 'file', '-ss', '1.500000', '-i', 'C:/audio/a.wav', '-ar', '48000']);
});

test('a job folder accepts the audio mix file and still refuses foreign entries', () => {
  assert.equal(allowedFile(MIX_FILE_NAME), true);
  assert.equal(allowedFile(`${MIX_FILE_NAME}.partial`), true);
  assert.equal(allowedFile('voice.wav'), false);
  assert.equal(allowedFile('audio-mix.mp3'), false);
});
