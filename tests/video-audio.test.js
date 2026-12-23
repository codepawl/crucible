import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activeSubtitleCue,
  computeDuckingEnvelope,
  detectBeats,
  encodeWavPcm16,
  measureLoudness,
  mixAndNormalizeStems,
  normalizeToLufs,
  parseSubtitles,
} from '../src/video-audio.js';

test('parseSubtitles reads SRT and VTT captions and activeSubtitleCue resolves active text', () => {
  const srt = `1
00:00:00,500 --> 00:00:02,000
Hello world

2
00:00:02,500 --> 00:00:04,000
Second caption
line two`;
  const cues = parseSubtitles(srt);
  assert.equal(cues.length, 2);
  assert.equal(activeSubtitleCue(cues, 0.4), '');
  assert.equal(activeSubtitleCue(cues, 1.2), 'Hello world');
  assert.equal(activeSubtitleCue(cues, 3.0), 'Second caption line two');

  const vtt = `WEBVTT\n\n00:01.000 --> 00:02.500\n<b>Clean</b> VTT cue\n\n00:03.000 --> 00:04.000\n<scr<script>ipt>Safe</script> cue`;
  const vttCues = parseSubtitles(vtt);
  assert.equal(vttCues.length, 2);
  assert.equal(vttCues[0].text, 'Clean VTT cue');
  assert.ok(!vttCues[1].text.includes('<script'), `expected nested tags stripped, got ${vttCues[1].text}`);
  assert.equal(vttCues[1].text, 'Safe cue');
});

test('detectBeats locates periodic pulse transients and estimates BPM cleanly', () => {
  const sampleRate = 48000;
  const durationSeconds = 4;
  const samples = new Float32Array(sampleRate * durationSeconds);
  const beatPeriod = 0.5; // 120 BPM
  for (let beatIndex = 0; beatIndex < 8; beatIndex++) {
    const start = Math.round(beatIndex * beatPeriod * sampleRate);
    for (let offset = 0; offset < 2400 && start + offset < samples.length; offset++) {
      samples[start + offset] = Math.sin((2 * Math.PI * 160 * offset) / sampleRate) * Math.exp(-offset / 600) * 0.85;
    }
  }
  const detected = detectBeats(samples, sampleRate);
  assert.ok(detected.beats.length >= 6, `expected >= 6 beats, got ${detected.beats.length}`);
  assert.ok(Math.abs(detected.bpm - 120) <= 3, `expected ~120 BPM, got ${detected.bpm}`);
});

test('measureLoudness and normalizeToLufs calibrate 1 kHz sine and multi-stem mixes to -14 LUFS', () => {
  const sampleRate = 48000;
  const length = sampleRate * 2;
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const sample = 0.1 * Math.sin((2 * Math.PI * 1000 * i) / sampleRate);
    left[i] = sample;
    right[i] = sample;
  }
  const normalized = normalizeToLufs([left, right], sampleRate, { targetLufs: -14, maxTruePeakDb: -1.0 });
  assert.ok(Math.abs(normalized.after.integratedLufs - (-14)) < 0.25, `got ${normalized.after.integratedLufs} LUFS`);
  assert.ok(normalized.after.truePeakDb <= -0.95, `peak exceeded ceiling: ${normalized.after.truePeakDb}`);

  // Test -12 dB auto-ducking + mixed stems + WAV header.
  const vo = new Float32Array(length);
  for (let i = sampleRate * 0.5; i < sampleRate * 1.5; i++) {
    vo[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  const envelope = computeDuckingEnvelope({ voChannels: [vo], durationSeconds: 2, sampleRate, duckDb: -12 });
  assert.ok(envelope[Math.round(sampleRate * 0.1)] > 0.99);
  assert.ok(envelope[Math.round(sampleRate * 1.0)] < 0.3, `expected ducked gain < 0.3, got ${envelope[Math.round(sampleRate * 1.0)]}`);

  const mixed = mixAndNormalizeStems({
    voChannels: [vo, vo],
    bgmChannels: [left, right],
    sampleRate,
    durationSeconds: 2,
    targetLufs: -14,
  });
  assert.ok(Math.abs(mixed.after.integratedLufs - (-14)) < 0.35, `mixed LUFS ${mixed.after.integratedLufs}`);
  const wavBytes = encodeWavPcm16(mixed.channels, sampleRate);
  assert.equal(String.fromCharCode(...wavBytes.subarray(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wavBytes.subarray(8, 12)), 'WAVE');
});
