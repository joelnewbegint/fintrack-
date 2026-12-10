import { pipeline, env } from '@huggingface/transformers';

// Run purely from remote HuggingFace Hub + Browser Cache API (no local /models/ fetch needed)
env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = true;

let transcriberPromise = null;

async function getTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = pipeline(
      'automatic-speech-recognition',
      'Xenova/whisper-tiny',
      {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (progress) => {
          self.postMessage({ type: 'progress', progress });
        },
      }
    ).catch((err) => {
      transcriberPromise = null;
      throw err;
    });
  }
  return transcriberPromise;
}

self.addEventListener('message', async (event) => {
  const { type, id, audio, language } = event.data || {};

  if (type === 'warmup') {
    try {
      await getTranscriber();
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'error', id, error: err?.message || 'Failed to load voice model' });
    }
    return;
  }

  if (type === 'transcribe') {
    try {
      const transcriber = await getTranscriber();
      const langName = language === 'ta-IN' ? 'tamil' : 'english';
      const result = await transcriber(audio, {
        language: langName,
        task: 'transcribe',
      });
      const text = Array.isArray(result)
        ? result.map((r) => r?.text || '').join(' ').trim()
        : (result?.text || '').trim();
      self.postMessage({ type: 'result', id, text });
    } catch (err) {
      self.postMessage({
        type: 'error',
        id,
        error: err?.message || 'Local voice transcription failed',
      });
    }
  }
});
