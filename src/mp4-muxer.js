// Zero-dependency ISO BMFF MP4 muxer (+faststart) and browser WebCodecs video/audio export pipeline.
// Writes H.264 (avc1/avcC) video and AAC-LC (mp4a/esds) audio tracks with moov placed before mdat.

const SAMPLE_RATE_INDEXES = Object.freeze({
  96000: 0, 88200: 1, 64000: 2, 48000: 3, 44100: 4, 32000: 5,
  24000: 6, 22050: 7, 16000: 8, 12000: 9, 11025: 10, 8000: 11, 7350: 12,
});

function concatBytes(chunks) {
  let totalLength = 0;
  for (const chunk of chunks) totalLength += chunk.byteLength;
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function uint32Be(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, false);
  return bytes;
}

function uint16Be(value) {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value & 0xffff, false);
  return bytes;
}

function asciiBytes(text) {
  const output = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) output[i] = text.charCodeAt(i);
  return output;
}

function box(type, ...children) {
  const payload = concatBytes(children);
  return concatBytes([uint32Be(8 + payload.byteLength), asciiBytes(type), payload]);
}

function fullBox(type, version, flags, ...children) {
  const header = new Uint8Array([version & 0xff, (flags >> 16) & 0xff, (flags >> 8) & 0xff, flags & 0xff]);
  return box(type, header, ...children);
}

function matrixIdentity() {
  return concatBytes([
    uint32Be(0x00010000), uint32Be(0), uint32Be(0),
    uint32Be(0), uint32Be(0x00010000), uint32Be(0),
    uint32Be(0), uint32Be(0), uint32Be(0x40000000),
  ]);
}

export function aacAudioSpecificConfig(sampleRate = 48000, channels = 2) {
  const rateIndex = SAMPLE_RATE_INDEXES[sampleRate] ?? 3;
  const objectType = 2; // AAC-LC
  const firstByte = (objectType << 3) | (rateIndex >> 1);
  const secondByte = ((rateIndex & 1) << 7) | ((channels & 0x0f) << 3);
  return new Uint8Array([firstByte, secondByte]);
}

function esdsBox(audioSpecificConfig) {
  const decSpecificLength = audioSpecificConfig.byteLength;
  const decoderConfigPayload = concatBytes([
    new Uint8Array([0x40, 0x15, 0, 0, 0]),
    uint32Be(192000),
    uint32Be(192000),
    new Uint8Array([0x05, decSpecificLength]),
    audioSpecificConfig,
  ]);
  const esDescriptorPayload = concatBytes([
    uint16Be(1),
    new Uint8Array([0x00]),
    new Uint8Array([0x04, decoderConfigPayload.byteLength]),
    decoderConfigPayload,
    new Uint8Array([0x06, 0x01, 0x02]),
  ]);
  return fullBox('esds', 0, 0, new Uint8Array([0x03, esDescriptorPayload.byteLength]), esDescriptorPayload);
}

function buildRunLengthStts(samples, timescale, fallbackDurationTicks) {
  const entries = [];
  for (let i = 0; i < samples.length; i++) {
    const durationTicks = Math.max(1, Math.round((samples[i].durationSeconds * timescale) || fallbackDurationTicks));
    const previous = entries[entries.length - 1];
    if (previous && previous.durationTicks === durationTicks) {
      previous.sampleCount++;
    } else {
      entries.push({ sampleCount: 1, durationTicks });
    }
  }
  const body = new Uint8Array(4 + entries.length * 8);
  const view = new DataView(body.buffer);
  view.setUint32(0, entries.length, false);
  entries.forEach((entry, index) => {
    view.setUint32(4 + index * 8, entry.sampleCount, false);
    view.setUint32(8 + index * 8, entry.durationTicks, false);
  });
  return fullBox('stts', 0, 0, body);
}

function buildStsz(samples) {
  const body = new Uint8Array(8 + samples.length * 4);
  const view = new DataView(body.buffer);
  view.setUint32(0, 0, false);
  view.setUint32(4, samples.length, false);
  samples.forEach((sample, index) => view.setUint32(8 + index * 4, sample.bytes.byteLength, false));
  return fullBox('stsz', 0, 0, body);
}

function buildStss(samples) {
  const syncIndexes = [];
  samples.forEach((sample, index) => {
    if (sample.isKey) syncIndexes.push(index + 1);
  });
  const body = new Uint8Array(4 + syncIndexes.length * 4);
  const view = new DataView(body.buffer);
  view.setUint32(0, syncIndexes.length, false);
  syncIndexes.forEach((sampleNumber, index) => view.setUint32(4 + index * 4, sampleNumber, false));
  return fullBox('stss', 0, 0, body);
}

function buildStscOnePerChunk() {
  const body = new Uint8Array(16);
  const view = new DataView(body.buffer);
  view.setUint32(0, 1, false);
  view.setUint32(4, 1, false);
  view.setUint32(8, 1, false);
  view.setUint32(12, 1, false);
  return fullBox('stsc', 0, 0, body);
}

function buildStco(samples, mdatPayloadStart) {
  const body = new Uint8Array(4 + samples.length * 4);
  const view = new DataView(body.buffer);
  view.setUint32(0, samples.length, false);
  samples.forEach((sample, index) => view.setUint32(4 + index * 4, (mdatPayloadStart + sample.mdatOffset) >>> 0, false));
  return fullBox('stco', 0, 0, body);
}

function buildVideoTrack({ width, height, timescale, movieTimescale, avcCBytes, samples, fallbackTicks, mdatPayloadStart }) {
  const totalTicks = samples.reduce((sum, item) => sum + Math.max(1, Math.round(item.durationSeconds * timescale || fallbackTicks)), 0);
  const movieTicks = Math.max(1, Math.round((totalTicks / timescale) * movieTimescale));
  const tkhd = fullBox('tkhd', 0, 3,
    uint32Be(0), uint32Be(0), uint32Be(1), uint32Be(0), uint32Be(movieTicks),
    new Uint8Array(8), uint16Be(0), uint16Be(0), uint16Be(0), uint16Be(0),
    matrixIdentity(), uint32Be(width << 16), uint32Be(height << 16),
  );
  const mdhd = fullBox('mdhd', 0, 0,
    uint32Be(0), uint32Be(0), uint32Be(timescale), uint32Be(totalTicks), uint16Be(0x55c4), uint16Be(0),
  );
  const hdlr = fullBox('hdlr', 0, 0, uint32Be(0), asciiBytes('vide'), new Uint8Array(12), asciiBytes('VideoHandler\0'));
  const vmhd = fullBox('vmhd', 0, 1, uint16Be(0), uint16Be(0), uint16Be(0), uint16Be(0));
  const dref = fullBox('dref', 0, 0, uint32Be(1), fullBox('url ', 0, 1));
  const dinf = box('dinf', dref);

  const compressorName = new Uint8Array(32);
  const avcCBox = avcCBytes?.byteLength ? box('avcC', avcCBytes) : box('avcC', new Uint8Array([1, 0x4d, 0x40, 0x28, 0xff, 0xe0, 0]));
  const avc1 = box('avc1',
    new Uint8Array(6), uint16Be(1), uint16Be(0), uint16Be(0), new Uint8Array(12),
    uint16Be(width), uint16Be(height), uint32Be(0x00480000), uint32Be(0x00480000),
    uint32Be(0), uint16Be(1), compressorName, uint16Be(24), uint16Be(0xffff), avcCBox,
  );
  const stsd = fullBox('stsd', 0, 0, uint32Be(1), avc1);
  const stbl = box('stbl',
    stsd,
    buildRunLengthStts(samples, timescale, fallbackTicks),
    buildStss(samples),
    buildStscOnePerChunk(),
    buildStsz(samples),
    buildStco(samples, mdatPayloadStart),
  );
  const minf = box('minf', vmhd, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  return { trackBox: box('trak', tkhd, mdia), movieTicks };
}

function buildAudioTrack({ sampleRate, channels, movieTimescale, ascBytes, samples, mdatPayloadStart }) {
  const timescale = sampleRate;
  const fallbackTicks = 1024;
  const totalTicks = samples.reduce((sum, item) => sum + Math.max(1, Math.round(item.durationSeconds * timescale || fallbackTicks)), 0);
  const movieTicks = Math.max(1, Math.round((totalTicks / timescale) * movieTimescale));
  const tkhd = fullBox('tkhd', 0, 3,
    uint32Be(0), uint32Be(0), uint32Be(2), uint32Be(0), uint32Be(movieTicks),
    new Uint8Array(8), uint16Be(0), uint16Be(0), uint16Be(0x0100), uint16Be(0),
    matrixIdentity(), uint32Be(0), uint32Be(0),
  );
  const mdhd = fullBox('mdhd', 0, 0,
    uint32Be(0), uint32Be(0), uint32Be(timescale), uint32Be(totalTicks), uint16Be(0x55c4), uint16Be(0),
  );
  const hdlr = fullBox('hdlr', 0, 0, uint32Be(0), asciiBytes('soun'), new Uint8Array(12), asciiBytes('SoundHandler\0'));
  const smhd = fullBox('smhd', 0, 0, uint16Be(0), uint16Be(0));
  const dref = fullBox('dref', 0, 0, uint32Be(1), fullBox('url ', 0, 1));
  const dinf = box('dinf', dref);
  const mp4a = box('mp4a',
    new Uint8Array(6), uint16Be(1), new Uint8Array(8),
    uint16Be(channels), uint16Be(16), uint16Be(0), uint16Be(0), uint32Be(sampleRate << 16),
    esdsBox(ascBytes ?? aacAudioSpecificConfig(sampleRate, channels)),
  );
  const stsd = fullBox('stsd', 0, 0, uint32Be(1), mp4a);
  const stbl = box('stbl',
    stsd,
    buildRunLengthStts(samples, timescale, fallbackTicks),
    buildStscOnePerChunk(),
    buildStsz(samples),
    buildStco(samples, mdatPayloadStart),
  );
  const minf = box('minf', smhd, dinf, stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  return { trackBox: box('trak', tkhd, mdia), movieTicks };
}

export function createMp4Muxer({ video, audio = null } = {}) {
  if (!video || !(video.width > 0) || !(video.height > 0)) {
    throw new TypeError('createMp4Muxer requires video { width, height, fps }.');
  }
  const width = Math.floor(video.width);
  const height = Math.floor(video.height);
  const fps = Number(video.fps ?? 30);
  const videoTimescale = 90000;
  const movieTimescale = 1000;
  const videoSamples = [];
  const audioSamples = [];
  const mdatChunks = [];
  let mdatOffset = 0;
  let avcCBytes = video.description ? new Uint8Array(video.description) : null;
  let audioAscBytes = audio?.description ? new Uint8Array(audio.description) : null;

  return {
    addVideoChunk(bytes, { durationSeconds, isKey = false, description } = {}) {
      const copy = new Uint8Array(bytes);
      if (description && !avcCBytes) avcCBytes = new Uint8Array(description);
      videoSamples.push({
        bytes: copy,
        durationSeconds: Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 1 / fps,
        isKey: Boolean(isKey),
        mdatOffset,
      });
      mdatChunks.push(copy);
      mdatOffset += copy.byteLength;
    },
    addAudioChunk(bytes, { durationSeconds, description } = {}) {
      const copy = new Uint8Array(bytes);
      if (description && !audioAscBytes) audioAscBytes = new Uint8Array(description);
      audioSamples.push({
        bytes: copy,
        durationSeconds: Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 1024 / (audio?.sampleRate ?? 48000),
        mdatOffset,
      });
      mdatChunks.push(copy);
      mdatOffset += copy.byteLength;
    },
    finalize() {
      if (videoSamples.length === 0) throw new Error('Cannot finalize MP4 without at least one video sample.');
      const ftyp = box('ftyp', asciiBytes('isom'), uint32Be(512), asciiBytes('isom'), asciiBytes('iso2'), asciiBytes('avc1'), asciiBytes('mp41'));
      const assembleMoov = mdatPayloadStart => {
        const videoBuilt = buildVideoTrack({
          width, height, timescale: videoTimescale, movieTimescale,
          avcCBytes, samples: videoSamples, fallbackTicks: Math.round(videoTimescale / fps), mdatPayloadStart,
        });
        const tracks = [videoBuilt.trackBox];
        let movieDuration = videoBuilt.movieTicks;
        let nextTrackId = 2;
        if (audio && audioSamples.length > 0) {
          const audioBuilt = buildAudioTrack({
            sampleRate: audio.sampleRate ?? 48000,
            channels: audio.numberOfChannels ?? 2,
            movieTimescale,
            ascBytes: audioAscBytes,
            samples: audioSamples,
            mdatPayloadStart,
          });
          tracks.push(audioBuilt.trackBox);
          movieDuration = Math.max(movieDuration, audioBuilt.movieTicks);
          nextTrackId = 3;
        }
        const mvhd = fullBox('mvhd', 0, 0,
          uint32Be(0), uint32Be(0), uint32Be(movieTimescale), uint32Be(movieDuration),
          uint32Be(0x00010000), uint16Be(0x0100), new Uint8Array(10),
          matrixIdentity(), new Uint8Array(24), uint32Be(nextTrackId),
        );
        return box('moov', mvhd, ...tracks);
      };
      const draftMoov = assembleMoov(0);
      const mdatPayloadStart = ftyp.byteLength + draftMoov.byteLength + 8;
      const finalMoov = assembleMoov(mdatPayloadStart);
      const mdat = box('mdat', ...mdatChunks);
      return concatBytes([ftyp, finalMoov, mdat]);
    },
  };
}

export async function exportCanvasVideoMp4({
  width,
  height,
  fps = 30,
  durationSeconds,
  renderFrame,
  audioChannels = null,
  audioSampleRate = 48000,
  videoBitrate = 8_000_000,
  audioBitrate = 192_000,
  onProgress = () => {},
  signal = null,
} = {}) {
  if (typeof globalThis.VideoEncoder !== 'function') {
    throw new Error('WebCodecs VideoEncoder is required in this browser.');
  }
  const hasAudio = Boolean(audioChannels?.length && audioChannels[0]?.length && typeof globalThis.AudioEncoder === 'function');
  const muxer = createMp4Muxer({
    video: { width, height, fps },
    audio: hasAudio ? { sampleRate: audioSampleRate, numberOfChannels: audioChannels.length } : null,
  });

  let videoError = null;
  let audioError = null;
  const videoEncoder = new globalThis.VideoEncoder({
    output: (chunk, metadata) => {
      const bytes = new Uint8Array(chunk.byteLength);
      chunk.copyTo(bytes);
      muxer.addVideoChunk(bytes, {
        durationSeconds: (chunk.duration ?? 1_000_000 / fps) / 1_000_000,
        isKey: chunk.type === 'key',
        description: metadata?.decoderConfig?.description,
      });
    },
    error: error => { videoError = error; },
  });

  const codecCandidates = ['avc1.640028', 'avc1.4d4028', 'avc1.42e028'];
  let chosenCodec = null;
  for (const codec of codecCandidates) {
    const encoderConfig = {
      codec,
      width,
      height,
      bitrate: videoBitrate,
      framerate: fps,
      avc: { format: 'avc' },
    };
    const support = await globalThis.VideoEncoder.isConfigSupported(encoderConfig).catch(() => ({ supported: false }));
    if (support.supported) {
      chosenCodec = encoderConfig;
      break;
    }
  }
  if (!chosenCodec) {
    chosenCodec = { codec: 'avc1.42e028', width, height, bitrate: videoBitrate, framerate: fps, avc: { format: 'avc' } };
  }
  videoEncoder.configure(chosenCodec);

  let audioEncoder = null;
  if (hasAudio) {
    audioEncoder = new globalThis.AudioEncoder({
      output: (chunk, metadata) => {
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        muxer.addAudioChunk(bytes, {
          durationSeconds: (chunk.duration ?? 1024 * 1_000_000 / audioSampleRate) / 1_000_000,
          description: metadata?.decoderConfig?.description,
        });
      },
      error: error => { audioError = error; },
    });
    audioEncoder.configure({
      codec: 'mp4a.40.2',
      sampleRate: audioSampleRate,
      numberOfChannels: audioChannels.length,
      bitrate: audioBitrate,
    });
  }

  const totalFrames = Math.max(1, Math.round(durationSeconds * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);
  for (let frameIndex = 0; frameIndex < totalFrames; frameIndex++) {
    signal?.throwIfAborted?.();
    if (videoError) throw videoError;
    const frameTime = frameIndex / fps;
    const canvasSource = await renderFrame(frameTime, frameIndex, totalFrames);
    const frameTimestampUs = Math.round((frameIndex / fps) * 1_000_000);
    const frame = new globalThis.VideoFrame(canvasSource, {
      timestamp: frameTimestampUs,
      duration: frameDurationUs,
    });
    videoEncoder.encode(frame, { keyFrame: frameIndex % fps === 0 });
    frame.close();
    if (videoEncoder.encodeQueueSize > 8) await videoEncoder.flush();
    onProgress({ phase: 'video', frameIndex: frameIndex + 1, totalFrames });
  }
  await videoEncoder.flush();
  videoEncoder.close();
  if (videoError) throw videoError;

  if (audioEncoder && hasAudio) {
    const channelCount = audioChannels.length;
    const totalSamples = audioChannels[0].length;
    const chunkFrames = 1024;
    for (let offset = 0; offset < totalSamples; offset += chunkFrames) {
      signal?.throwIfAborted?.();
      if (audioError) throw audioError;
      const count = Math.min(chunkFrames, totalSamples - offset);
      const planar = new Float32Array(count * channelCount);
      for (let channelIndex = 0; channelIndex < channelCount; channelIndex++) {
        planar.set(audioChannels[channelIndex].subarray(offset, offset + count), channelIndex * count);
      }
      const audioData = new globalThis.AudioData({
        format: 'f32-planar',
        sampleRate: audioSampleRate,
        numberOfFrames: count,
        numberOfChannels: channelCount,
        timestamp: Math.round((offset / audioSampleRate) * 1_000_000),
        data: planar,
      });
      audioEncoder.encode(audioData);
      audioData.close();
    }
    await audioEncoder.flush();
    audioEncoder.close();
    if (audioError) throw audioError;
  }

  onProgress({ phase: 'mux', frameIndex: totalFrames, totalFrames });
  return muxer.finalize();
}
