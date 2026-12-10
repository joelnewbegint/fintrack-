/**
 * Browser-agnostic microphone capture + 16kHz mono Float32 PCM decoder.
 * Works across Chromium, Electron, Antigravity webview, Brave, Firefox, and Safari
 * without requiring Google Chrome's proprietary Web Speech API service.
 */

export async function decodeAudioBlobTo16kHzMono(blob) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this browser');
  }

  const arrayBuffer = await blob.arrayBuffer();
  const audioCtx = new AudioCtx();
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);
    const targetRate = 16000;
    const targetLength = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineAudioContext(1, targetLength, targetRate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  } finally {
    try {
      await audioCtx.close();
    } catch {}
  }
}

export async function startMicRecorder({
  maxDurationMs = 8000,
  silenceDurationMs = 1500,
  onAutoStop,
} = {}) {
  if (!navigator?.mediaDevices?.getUserMedia) {
    const err = new Error('Microphone access is unavailable in this browser context');
    err.code = 'not-supported';
    throw err;
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const mimeCandidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  const supportedMime =
    typeof MediaRecorder !== 'undefined'
      ? mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || ''
      : '';

  const recorder = supportedMime
    ? new MediaRecorder(stream, { mimeType: supportedMime })
    : new MediaRecorder(stream);

  const chunks = [];
  let stopped = false;
  let silenceTimer = null;
  let maxTimer = null;
  let rafId = null;
  let monitorCtx = null;

  const cleanupStreams = () => {
    if (silenceTimer) clearTimeout(silenceTimer);
    if (maxTimer) clearTimeout(maxTimer);
    if (rafId) cancelAnimationFrame(rafId);
    try {
      monitorCtx?.close();
    } catch {}
    stream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {}
    });
  };

  const blobPromise = new Promise((resolve, reject) => {
    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };
    recorder.onerror = (e) => {
      cleanupStreams();
      reject(e?.error || new Error('Microphone recording failed'));
    };
    recorder.onstop = () => {
      cleanupStreams();
      resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }));
    };
  });

  const stop = (fromAuto = false) => {
    if (stopped) return blobPromise;
    stopped = true;
    if (fromAuto && onAutoStop) {
      onAutoStop();
    }
    try {
      if (recorder.state !== 'inactive') {
        recorder.stop();
      }
    } catch {}
    return blobPromise;
  };

  // Optional Voice Activity Detection (auto-stops ~1.5s after user stops speaking)
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      monitorCtx = new AudioCtx();
      const source = monitorCtx.createMediaStreamSource(stream);
      const analyser = monitorCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      let hasSpoken = false;
      let lastLoudAt = Date.now();
      const startedAt = Date.now();

      const checkLevel = () => {
        if (stopped) return;
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const norm = (data[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / data.length);
        const now = Date.now();
        if (rms > 0.02) {
          hasSpoken = true;
          lastLoudAt = now;
        }
        if (hasSpoken && now - startedAt > 1200 && now - lastLoudAt >= silenceDurationMs) {
          stop(true);
          return;
        }
        rafId = requestAnimationFrame(checkLevel);
      };
      rafId = requestAnimationFrame(checkLevel);
    }
  } catch {}

  maxTimer = setTimeout(() => stop(true), maxDurationMs);
  recorder.start(200);

  return {
    stop: () => stop(false),
    blobPromise,
  };
}
