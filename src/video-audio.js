// Client-side audio tools for 3D+2D video: SRT/VTT caption parsing, beat detection,
// -12 dB auto-ducking, ITU-R BS.1770-4 integrated LUFS / true-peak measurement and -14 LUFS normalization.

export const TARGET_VIDEO_LUFS = -14;
export const DEFAULT_DUCK_DB = -12;
export const DEFAULT_TRUE_PEAK_CEILING_DB = -1.0;

function parseTimestamp(text) {
  const normalized = String(text ?? '').trim().replace(',', '.');
  const parts = normalized.split(':').map(Number);
  if (parts.length === 3 && parts.every(Number.isFinite)) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  if (parts.length === 2 && parts.every(Number.isFinite)) {
    return parts[0] * 60 + parts[1];
  }
  return NaN;
}

function stripSubtitleTags(rawText) {
  let cleaned = rawText;
  let previous;
  do {
    previous = cleaned;
    cleaned = cleaned.replace(/<[^<>]+>/g, '');
  } while (cleaned !== previous);
  return cleaned.trim();
}

export function parseSubtitles(sourceText) {
  const normalized = String(sourceText ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    if (lines[0].toUpperCase().startsWith('WEBVTT')) continue;
    const timingIndex = lines.findIndex(line => line.includes('-->'));
    if (timingIndex < 0) continue;
    const arrowParts = lines[timingIndex].split('-->');
    if (arrowParts.length < 2) continue;
    const start = parseTimestamp(arrowParts[0]);
    const endToken = arrowParts[1].trim().split(/\s+/)[0];
    const end = parseTimestamp(endToken);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const text = stripSubtitleTags(lines.slice(timingIndex + 1).join(' '));
    if (text) cues.push({ index: cues.length + 1, start, end, text });
  }
  return cues;
}

export function activeSubtitleCue(cues, time) {
  for (const cue of cues ?? []) {
    if (time >= cue.start && time < cue.end) return cue.text;
  }
  return '';
}

export function detectBeats(samples, sampleRate, { minBpm = 70, maxBpm = 165, sensitivity = 1.45 } = {}) {
  if (!samples?.length || !(sampleRate > 0)) {
    return { bpm: 120, beats: [], onsetTimes: [] };
  }
  const hopSamples = Math.max(128, Math.round(sampleRate * 0.01));
  const frameCount = Math.floor(samples.length / hopSamples);
  const energies = new Float32Array(frameCount);
  for (let frame = 0; frame < frameCount; frame++) {
    let sum = 0;
    const offset = frame * hopSamples;
    for (let sample = 0; sample < hopSamples; sample++) {
      const value = samples[offset + sample];
      sum += value * value;
    }
    energies[frame] = Math.sqrt(sum / hopSamples);
  }
  const flux = new Float32Array(frameCount);
  for (let frame = 1; frame < frameCount; frame++) {
    flux[frame] = Math.max(0, energies[frame] - energies[frame - 1]);
  }
  const onsetTimes = [];
  const halfWindow = 10;
  const minimumSpacingSeconds = 60 / maxBpm * 0.65;
  let lastBeatTime = -minimumSpacingSeconds;
  for (let frame = 2; frame < frameCount - 1; frame++) {
    let localSum = 0;
    let count = 0;
    for (let neighbor = Math.max(0, frame - halfWindow); neighbor <= Math.min(frameCount - 1, frame + halfWindow); neighbor++) {
      localSum += flux[neighbor];
      count++;
    }
    const localMean = localSum / Math.max(1, count);
    if (flux[frame] > localMean * sensitivity && flux[frame] > 0.004 && flux[frame] >= flux[frame - 1] && flux[frame] > flux[frame + 1]) {
      const candidateTime = (frame * hopSamples) / sampleRate;
      if (candidateTime - lastBeatTime >= minimumSpacingSeconds) {
        onsetTimes.push(Number(candidateTime.toFixed(3)));
        lastBeatTime = candidateTime;
      }
    }
  }
  let bpm = 120;
  if (onsetTimes.length >= 2) {
    const histogram = new Map();
    for (let index = 1; index < onsetTimes.length; index++) {
      const interval = onsetTimes[index] - onsetTimes[index - 1];
      if (interval <= 0) continue;
      let candidateBpm = 60 / interval;
      while (candidateBpm < minBpm) candidateBpm *= 2;
      while (candidateBpm > maxBpm) candidateBpm /= 2;
      const quantized = Math.round(candidateBpm);
      histogram.set(quantized, (histogram.get(quantized) ?? 0) + 1);
    }
    let bestScore = -1;
    for (const [candidate, score] of histogram.entries()) {
      if (score > bestScore) {
        bestScore = score;
        bpm = candidate;
      }
    }
  }
  return { bpm, beats: onsetTimes, onsetTimes };
}

function dbToLinear(decibels) {
  return 10 ** (decibels / 20);
}

export function computeDuckingEnvelope({
  voChannels,
  durationSeconds,
  sampleRate = 48000,
  duckDb = DEFAULT_DUCK_DB,
  thresholdDb = -36,
  attackMs = 45,
  releaseMs = 240,
  holdMs = 120,
} = {}) {
  const length = Math.max(1, Math.round(durationSeconds * sampleRate));
  const envelope = new Float32Array(length);
  envelope.fill(1);
  if (!voChannels?.length || !voChannels[0]?.length) return envelope;

  const thresholdLinear = dbToLinear(thresholdDb);
  const duckGain = dbToLinear(duckDb);
  const attackStep = 1 / Math.max(1, Math.round((attackMs / 1000) * sampleRate));
  const releaseStep = 1 / Math.max(1, Math.round((releaseMs / 1000) * sampleRate));
  const holdSamples = Math.round((holdMs / 1000) * sampleRate);
  let remainingHold = 0;
  let currentGain = 1;
  let detector = 0;
  const detectorDecay = Math.exp(-1 / (sampleRate * 0.025));

  for (let sample = 0; sample < length; sample++) {
    let peak = 0;
    for (const channel of voChannels) {
      if (sample < channel.length) peak = Math.max(peak, Math.abs(channel[sample]));
    }
    detector = Math.max(peak, detector * detectorDecay);
    if (detector >= thresholdLinear) remainingHold = holdSamples;
    const targetGain = remainingHold > 0 ? duckGain : 1;
    if (remainingHold > 0) remainingHold--;
    if (currentGain > targetGain) {
      currentGain = Math.max(targetGain, currentGain - attackStep * (1 - duckGain));
    } else if (currentGain < targetGain) {
      currentGain = Math.min(targetGain, currentGain + releaseStep * (1 - duckGain));
    }
    envelope[sample] = currentGain;
  }
  return envelope;
}

function biquadCoefficientsShelf(sampleRate) {
  if (Math.round(sampleRate) === 48000) {
    return {
      b0: 1.53512485958697, b1: -2.69169618940638, b2: 1.19839281085285,
      a1: -1.69065929318241, a2: 0.73248077421585,
    };
  }
  const highGain = 10 ** (3.999843853973347 / 20);
  const shelfGain = highGain ** 0.4996667741545416;
  const warp = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
  const norm = 1 + warp / 0.7071752369554196 + warp * warp;
  return {
    b0: (highGain + (shelfGain * warp) / 0.7071752369554196 + warp * warp) / norm,
    b1: (2 * (warp * warp - highGain)) / norm,
    b2: (highGain - (shelfGain * warp) / 0.7071752369554196 + warp * warp) / norm,
    a1: (2 * (warp * warp - 1)) / norm,
    a2: (1 - warp / 0.7071752369554196 + warp * warp) / norm,
  };
}

function biquadCoefficientsHighpass(sampleRate) {
  if (Math.round(sampleRate) === 48000) {
    return { b0: 1, b1: -2, b2: 1, a1: -1.99004745483398, a2: 0.99007225036621 };
  }
  const warp = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
  const qualityFactor = 0.5003270373238773;
  const norm = 1 + warp / qualityFactor + warp * warp;
  return {
    b0: 1 / norm,
    b1: -2 / norm,
    b2: 1 / norm,
    a1: (2 * (warp * warp - 1)) / norm,
    a2: (1 - warp / qualityFactor + warp * warp) / norm,
  };
}

function applyBiquad(samples, coefficients) {
  const output = new Float32Array(samples.length);
  const { b0, b1, b2, a1, a2 } = coefficients;
  let state1 = 0;
  let state2 = 0;
  for (let index = 0; index < samples.length; index++) {
    const input = samples[index];
    const filtered = b0 * input + state1;
    state1 = b1 * input - a1 * filtered + state2;
    state2 = b2 * input - a2 * filtered;
    output[index] = filtered;
  }
  return output;
}

function truePeakOversampled(channels) {
  let maxSample = 0;
  for (const channel of channels) {
    for (let index = 0; index < channel.length; index++) {
      const sample0 = channel[Math.max(0, index - 1)];
      const sample1 = channel[index];
      const sample2 = channel[Math.min(channel.length - 1, index + 1)];
      const sample3 = channel[Math.min(channel.length - 1, index + 2)];
      maxSample = Math.max(maxSample, Math.abs(sample1));
      for (const fraction of [0.25, 0.5, 0.75]) {
        const cubicCoeff = -0.5 * sample0 + 1.5 * sample1 - 1.5 * sample2 + 0.5 * sample3;
        const quadraticCoeff = sample0 - 2.5 * sample1 + 2 * sample2 - 0.5 * sample3;
        const linearCoeff = -0.5 * sample0 + 0.5 * sample2;
        const interpolated = ((cubicCoeff * fraction + quadraticCoeff) * fraction + linearCoeff) * fraction + sample1;
        maxSample = Math.max(maxSample, Math.abs(interpolated));
      }
    }
  }
  return maxSample > 0 ? 20 * Math.log10(maxSample) : -120;
}

export function measureLoudness(channels, sampleRate = 48000) {
  if (!channels?.length || !channels[0]?.length) {
    return { integratedLufs: -70, truePeakDb: -120 };
  }
  const shelf = biquadCoefficientsShelf(sampleRate);
  const highpass = biquadCoefficientsHighpass(sampleRate);
  const filtered = channels.map(channel => applyBiquad(applyBiquad(channel, shelf), highpass));
  const length = filtered[0].length;
  const blockSamples = Math.max(1, Math.round(sampleRate * 0.4));
  const hopSamples = Math.max(1, Math.round(sampleRate * 0.1));
  const blockPowers = [];

  if (length < blockSamples) {
    let totalPower = 0;
    for (let channelIndex = 0; channelIndex < filtered.length; channelIndex++) {
      let sum = 0;
      for (let i = 0; i < length; i++) sum += filtered[channelIndex][i] ** 2;
      totalPower += sum / Math.max(1, length);
    }
    const loudness = totalPower > 0 ? -0.691 + 10 * Math.log10(totalPower) : -70;
    return { integratedLufs: loudness, truePeakDb: truePeakOversampled(channels) };
  }

  for (let start = 0; start + blockSamples <= length; start += hopSamples) {
    let weightedMeanSquare = 0;
    for (let channelIndex = 0; channelIndex < filtered.length; channelIndex++) {
      let sum = 0;
      const samples = filtered[channelIndex];
      for (let offset = 0; offset < blockSamples; offset++) {
        const sample = samples[start + offset];
        sum += sample * sample;
      }
      weightedMeanSquare += sum / blockSamples;
    }
    blockPowers.push(weightedMeanSquare);
  }

  const absoluteThreshold = 10 ** ((-70 + 0.691) / 10);
  const aboveAbsolute = blockPowers.filter(power => power >= absoluteThreshold);
  if (aboveAbsolute.length === 0) {
    return { integratedLufs: -70, truePeakDb: truePeakOversampled(channels) };
  }
  const meanAbsolute = aboveAbsolute.reduce((sum, power) => sum + power, 0) / aboveAbsolute.length;
  const relativeThreshold = meanAbsolute * 10 ** (-10 / 10);
  const gatedBlocks = aboveAbsolute.filter(power => power >= relativeThreshold);
  const gatedMean = gatedBlocks.reduce((sum, power) => sum + power, 0) / Math.max(1, gatedBlocks.length);
  const integratedLufs = gatedMean > 0 ? -0.691 + 10 * Math.log10(gatedMean) : -70;
  return { integratedLufs, truePeakDb: truePeakOversampled(channels) };
}

export function normalizeToLufs(channels, sampleRate = 48000, {
  targetLufs = TARGET_VIDEO_LUFS,
  maxTruePeakDb = DEFAULT_TRUE_PEAK_CEILING_DB,
} = {}) {
  const before = measureLoudness(channels, sampleRate);
  if (before.integratedLufs <= -65) {
    return {
      channels: channels.map(channel => new Float32Array(channel)),
      appliedGainDb: 0,
      before,
      after: before,
    };
  }
  const appliedGainDb = targetLufs - before.integratedLufs;
  const gainLinear = dbToLinear(appliedGainDb);
  const ceilingLinear = dbToLinear(maxTruePeakDb);
  const kneeStart = ceilingLinear * 0.85;
  const scaled = channels.map(channel => {
    const out = new Float32Array(channel.length);
    for (let i = 0; i < channel.length; i++) {
      const sample = channel[i] * gainLinear;
      const magnitude = Math.abs(sample);
      if (magnitude <= kneeStart) {
        out[i] = sample;
      } else {
        const excess = magnitude - kneeStart;
        const head = ceilingLinear - kneeStart;
        const compressed = kneeStart + head * Math.tanh(excess / Math.max(1e-5, head));
        out[i] = Math.sign(sample) * Math.min(ceilingLinear, compressed);
      }
    }
    return out;
  });
  return {
    channels: scaled,
    appliedGainDb,
    before,
    after: measureLoudness(scaled, sampleRate),
  };
}

export function mixAndNormalizeStems({
  voChannels = null,
  bgmChannels = null,
  sfxEvents = [],
  sampleRate = 48000,
  durationSeconds,
  voGainDb = 0,
  bgmGainDb = -6,
  duckDb = DEFAULT_DUCK_DB,
  targetLufs = TARGET_VIDEO_LUFS,
  maxTruePeakDb = DEFAULT_TRUE_PEAK_CEILING_DB,
} = {}) {
  const length = Math.max(1, Math.round(durationSeconds * sampleRate));
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const voLinear = dbToLinear(voGainDb);
  const bgmLinear = dbToLinear(bgmGainDb);
  const duckEnvelope = computeDuckingEnvelope({ voChannels, durationSeconds, sampleRate, duckDb });

  if (voChannels?.length) {
    const voLeft = voChannels[0];
    const voRight = voChannels[1] ?? voLeft;
    const count = Math.min(length, voLeft.length);
    for (let i = 0; i < count; i++) {
      left[i] += voLeft[i] * voLinear;
      right[i] += voRight[i] * voLinear;
    }
  }
  if (bgmChannels?.length) {
    const bgmLeft = bgmChannels[0];
    const bgmRight = bgmChannels[1] ?? bgmLeft;
    for (let i = 0; i < length; i++) {
      const sourceIndex = i % bgmLeft.length;
      const gain = bgmLinear * duckEnvelope[i];
      left[i] += bgmLeft[sourceIndex] * gain;
      right[i] += bgmRight[sourceIndex] * gain;
    }
  }
  for (const event of sfxEvents) {
    if (!event?.channels?.length) continue;
    const offset = Math.max(0, Math.round(Number(event.time ?? 0) * sampleRate));
    const gain = dbToLinear(Number(event.gainDb ?? -6));
    const cueLeft = event.channels[0];
    const cueRight = event.channels[1] ?? cueLeft;
    const count = Math.min(cueLeft.length, length - offset);
    for (let i = 0; i < count; i++) {
      left[offset + i] += cueLeft[i] * gain;
      right[offset + i] += cueRight[i] * gain;
    }
  }
  return normalizeToLufs([left, right], sampleRate, { targetLufs, maxTruePeakDb });
}

export function encodeWavPcm16(channels, sampleRate = 48000) {
  const channelCount = channels.length;
  const frameCount = channels[0]?.length ?? 0;
  const dataBytes = frameCount * channelCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeAscii = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channelCount, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channelCount * 2, true);
  view.setUint16(32, channelCount * 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  let byteOffset = 44;
  for (let frame = 0; frame < frameCount; frame++) {
    for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
      const sample = Math.max(-1, Math.min(1, channels[channelIndex][frame]));
      view.setInt16(byteOffset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      byteOffset += 2;
    }
  }
  return new Uint8Array(buffer);
}
