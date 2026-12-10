/**
 * Singleton Web Worker client for on-device Whisper speech-to-text.
 * Persists across modal open/close cycles so the model only loads once.
 */

let workerInstance = null;
let jobSeq = 0;
const pendingJobs = new Map();
const progressListeners = new Set();

function ensureWorker() {
  if (!workerInstance) {
    workerInstance = new Worker(
      new URL('../workers/whisperWorker.js', import.meta.url),
      { type: 'module' }
    );

    workerInstance.addEventListener('message', (event) => {
      const msg = event.data || {};
      if (msg.type === 'progress') {
        progressListeners.forEach((cb) => {
          try {
            cb(msg.progress);
          } catch {}
        });
        return;
      }

      if (msg.type === 'result' && pendingJobs.has(msg.id)) {
        const { resolve } = pendingJobs.get(msg.id);
        pendingJobs.delete(msg.id);
        resolve(msg.text || '');
        return;
      }

      if (msg.type === 'error' && msg.id && pendingJobs.has(msg.id)) {
        const { reject } = pendingJobs.get(msg.id);
        pendingJobs.delete(msg.id);
        reject(new Error(msg.error || 'Voice transcription failed'));
      }
    });

    workerInstance.addEventListener('error', (err) => {
      const error = new Error(err?.message || 'Voice worker error');
      for (const [, { reject }] of pendingJobs) {
        reject(error);
      }
      pendingJobs.clear();
      workerInstance = null;
    });
  }
  return workerInstance;
}

export function warmupLocalSpeechModel() {
  try {
    const worker = ensureWorker();
    worker.postMessage({ type: 'warmup' });
  } catch {}
}

export function subscribeModelProgress(cb) {
  progressListeners.add(cb);
  return () => progressListeners.delete(cb);
}

export function transcribeAudioLocally(audioFloat32, language = 'en-IN') {
  const worker = ensureWorker();
  const id = ++jobSeq;
  return new Promise((resolve, reject) => {
    pendingJobs.set(id, { resolve, reject });
    // Transfer the underlying buffer for zero-copy worker messaging
    worker.postMessage(
      { type: 'transcribe', id, audio: audioFloat32, language },
      [audioFloat32.buffer]
    );
  });
}
