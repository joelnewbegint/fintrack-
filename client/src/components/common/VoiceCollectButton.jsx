import React, { useState, useRef, useEffect } from 'react';
import {
  Mic,
  MicOff,
  Volume2,
  Keyboard,
  Check,
  X,
  Globe,
  Info,
  Search,
  CheckCircle2,
  Banknote,
  QrCode,
  Loader2,
} from 'lucide-react';
import { parseVoiceCollectionCommand } from '../../utils/voiceParser';
import { formatCurrency } from '../../utils/currency';
import { useLanguage } from '../../context/LanguageContext';
import { startMicRecorder, decodeAudioBlobTo16kHzMono } from '../../utils/audioCapture';
import {
  warmupLocalSpeechModel,
  subscribeModelProgress,
  transcribeAudioLocally,
} from '../../utils/localSpeechService';

const PREFER_LOCAL_VOICE_KEY = 'fintrack_prefer_local_voice';

export const VoiceCollectButton = ({
  candidates = [],
  onParsed,
  compact = false,
  className = '',
}) => {
  const { lang } = useLanguage();
  const [speechLang, setSpeechLang] = useState(lang === 'ta' ? 'ta-IN' : 'en-IN');
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [activeEngine, setActiveEngine] = useState('native'); // 'native' | 'local'
  const [modelProgress, setModelProgress] = useState(null);
  const [transcript, setTranscript] = useState('');
  const [parsedPreview, setParsedPreview] = useState(null);
  const [error, setError] = useState('');
  const [preferLocalVoice, setPreferLocalVoice] = useState(() => {
    try {
      return typeof sessionStorage !== 'undefined' &&
        sessionStorage.getItem(PREFER_LOCAL_VOICE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [showFallback, setShowFallback] = useState(false);
  const [manualText, setManualText] = useState('');
  const recognitionRef = useRef(null);
  const localRecorderRef = useRef(null);
  const retriedRef = useRef(false);
  const manualInputRef = useRef(null);
  const speechLangRef = useRef(speechLang);
  speechLangRef.current = speechLang;

  const SpeechRecognitionAPI =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  useEffect(() => {
    const unsubscribe = subscribeModelProgress((progress) => {
      if (!progress) return;
      if (progress.status === 'ready') {
        setModelProgress(null);
      } else if (typeof progress.progress === 'number') {
        setModelProgress(Math.max(1, Math.min(99, Math.round(progress.progress))));
      }
    });
    return () => {
      unsubscribe();
      try {
        recognitionRef.current?.stop();
      } catch {}
      try {
        localRecorderRef.current?.stop();
      } catch {}
    };
  }, []);

  useEffect(() => {
    if (showFallback) {
      setTimeout(() => manualInputRef.current?.focus(), 50);
    }
  }, [showFallback]);

  const applyCommandText = (rawText, triggerCallback = true) => {
    const clean = String(rawText || '').trim();
    setTranscript(clean);
    if (!clean) {
      setParsedPreview(null);
      return;
    }
    const parsed = parseVoiceCollectionCommand(clean, candidates);
    setParsedPreview(parsed);
    if (triggerCallback && onParsed) {
      onParsed(parsed);
    }
  };

  const getFriendlyVoiceError = (errCode, errMsg = '') => {
    if (
      errCode === 'not-allowed' ||
      errCode === 'NotAllowedError' ||
      errCode === 'PermissionDeniedError' ||
      errCode === 'service-not-allowed'
    ) {
      return lang === 'ta'
        ? 'மைக்ரோஃபோன் அனுமதி மறுக்கப்பட்டது. உலாவியில் மைக் அனுமதிக்கவும் அல்லது கீழே தட்டச்சு செய்யவும்.'
        : 'Microphone permission blocked. Allow mic access in your browser or type below.';
    }
    if (
      errCode === 'audio-capture' ||
      errCode === 'NotFoundError' ||
      errCode === 'DevicesNotFoundError'
    ) {
      return lang === 'ta'
        ? 'மைக்ரோஃபோன் சாதனம் கிடைக்கவில்லை. கீழே தட்டச்சு செய்யவும்.'
        : 'No microphone detected on this device. Type your command below.';
    }
    if (errCode === 'not-supported') {
      return lang === 'ta'
        ? 'இந்த உலாவியில் மைக்ரோஃபோன் பதிவு கிடைக்கவில்லை. கீழே தட்டச்சு செய்யவும்.'
        : 'Microphone recording is unavailable in this browser context. Type below.';
    }
    return errMsg || `Voice error: ${errCode}`;
  };

  const markPreferLocalVoice = () => {
    setPreferLocalVoice(true);
    try {
      sessionStorage.setItem(PREFER_LOCAL_VOICE_KEY, 'true');
    } catch {}
  };

  const finishLocalRecording = async (recorderHandle) => {
    localRecorderRef.current = null;
    setListening(false);
    setTranscribing(true);
    try {
      const blob = await recorderHandle.stop();
      if (!blob || blob.size < 200) {
        setError(
          lang === 'ta'
            ? 'குரல் பதிவாகவில்லை. மீண்டும் முயற்சிக்கவும் அல்லது கீழே தட்டச்சு செய்யவும்.'
            : 'No audio captured. Try speaking closer to the mic or type below.'
        );
        return;
      }
      const pcm16k = await decodeAudioBlobTo16kHzMono(blob);
      const text = await transcribeAudioLocally(pcm16k, speechLangRef.current);
      setModelProgress(null);

      if (!text) {
        setError(
          lang === 'ta'
            ? 'பேச்சு தெளிவாகப் பதிவாகவில்லை. மீண்டும் பேசுங்கள் அல்லது கீழே தட்டச்சு செய்யவும்.'
            : 'Could not catch speech clearly. Try again or type below.'
        );
        return;
      }

      applyCommandText(text, true);
      setError('');
    } catch (err) {
      setModelProgress(null);
      setError(getFriendlyVoiceError(err?.name || err?.code || 'transcribe', err?.message));
      setShowFallback(true);
    } finally {
      setTranscribing(false);
    }
  };

  const startLocalVoiceRecording = async () => {
    setError('');
    setTranscript('');
    setParsedPreview(null);
    setActiveEngine('local');
    warmupLocalSpeechModel();

    try {
      const recorderHandle = await startMicRecorder({
        maxDurationMs: 8000,
        silenceDurationMs: 1500,
        onAutoStop: () => {
          if (localRecorderRef.current === recorderHandle) {
            finishLocalRecording(recorderHandle);
          }
        },
      });
      localRecorderRef.current = recorderHandle;
      setListening(true);
    } catch (err) {
      setListening(false);
      setError(getFriendlyVoiceError(err?.name || err?.code || 'audio-capture', err?.message));
      setShowFallback(true);
    }
  };

  const launchRecognition = (useInterim = true) => {
    const recognition = new SpeechRecognitionAPI();
    recognition.lang = speechLang;
    recognition.interimResults = useInterim;
    recognition.maxAlternatives = 1;
    recognition.continuous = false;

    recognition.onstart = () => {
      setActiveEngine('native');
      setListening(true);
      setError('');
      setTranscript('');
      setParsedPreview(null);
    };

    recognition.onresult = (event) => {
      let combined = '';
      let isFinal = false;
      for (let i = 0; i < event.results.length; i++) {
        combined += event.results[i][0].transcript + ' ';
        if (event.results[i].isFinal) isFinal = true;
      }
      const clean = combined.trim();
      setTranscript(clean);

      if (isFinal && clean) {
        applyCommandText(clean, true);
      }
    };

    recognition.onerror = (ev) => {
      setListening(false);
      // Retry once without interimResults on transient network error when online
      if (
        ev.error === 'network' &&
        useInterim &&
        !retriedRef.current &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        retriedRef.current = true;
        try {
          launchRecognition(false);
          return;
        } catch {}
      }

      if (ev.error === 'no-speech' || ev.error === 'aborted') {
        return;
      }

      // Automatically switch to on-device Whisper mic whenever built-in Google speech is unavailable
      if (['network', 'service-not-allowed', 'language-not-supported'].includes(ev.error)) {
        markPreferLocalVoice();
        startLocalVoiceRecording();
        return;
      }

      setError(getFriendlyVoiceError(ev.error));
      if (['not-allowed', 'audio-capture'].includes(ev.error)) {
        setShowFallback(true);
      }
    };

    recognition.onend = () => {
      setListening(false);
    };

    recognitionRef.current = recognition;
    recognition.start();
  };

  const startListening = () => {
    setError('');
    retriedRef.current = false;

    if (transcribing) return;

    if (listening) {
      if (activeEngine === 'local' && localRecorderRef.current) {
        finishLocalRecording(localRecorderRef.current);
      } else {
        try {
          recognitionRef.current?.stop();
        } catch {}
        setListening(false);
      }
      return;
    }

    if (preferLocalVoice || !SpeechRecognitionAPI) {
      startLocalVoiceRecording();
      return;
    }

    try {
      launchRecognition(true);
    } catch {
      markPreferLocalVoice();
      startLocalVoiceRecording();
    }
  };

  const handleManualSubmit = (e) => {
    e?.preventDefault();
    if (!manualText.trim()) return;
    applyCommandText(manualText, true);
    setError('');
  };

  const handleApplyPreview = () => {
    const sourceText = manualText.trim() || transcript.trim();
    if (!sourceText) return;
    applyCommandText(sourceText, true);
    setError('');
  };

  return (
    <div
      className={`rounded-2xl border border-[#D5E9FA] dark:border-slate-700/80 bg-gradient-to-r from-[#F3F9FF] via-white to-[#EAF5FF]/70 dark:from-slate-800/80 dark:to-slate-900/70 p-2 space-y-2 shadow-2xs ${className}`}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={startListening}
          disabled={transcribing}
          className={`flex-1 h-9 px-3 rounded-xl text-xs font-black flex items-center justify-center gap-2 transition active:scale-[0.98] disabled:opacity-80 ${
            listening
              ? 'bg-rose-600 text-white shadow-md shadow-rose-500/30 animate-pulse'
              : transcribing
                ? 'bg-[#0F5FA8] text-white shadow-xs'
                : 'bg-gradient-to-r from-[#0878D1] to-[#1A68C4] text-white shadow-xs hover:brightness-105'
          }`}
        >
          <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center shrink-0">
            {transcribing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : listening ? (
              <MicOff className="w-3.5 h-3.5" />
            ) : (
              <Mic className="w-3.5 h-3.5" />
            )}
          </span>
          <span className="truncate">
            {transcribing
              ? modelProgress !== null
                ? lang === 'ta'
                  ? `குரல் மாதிரி ஏற்றுகிறது... ${modelProgress}%`
                  : `Loading voice model... ${modelProgress}%`
                : lang === 'ta'
                  ? 'குரல் படிக்கிறது...'
                  : 'Understanding speech...'
              : listening
                ? activeEngine === 'local'
                  ? lang === 'ta'
                    ? 'கேட்கிறது... நிறுத்த தட்டவும்'
                    : 'Listening... Tap to stop'
                  : lang === 'ta'
                    ? 'கேட்கிறது... பேசுங்கள்'
                    : 'Listening... Speak now'
                : compact
                  ? lang === 'ta'
                    ? 'குரல் வசூல்'
                    : 'Voice Fill'
                  : lang === 'ta'
                    ? 'குரல் வசூல் ("முருகன் 500")'
                    : 'Voice Collect ("Murugan 500 cash")'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setSpeechLang((prev) => (prev === 'ta-IN' ? 'en-IN' : 'ta-IN'))}
          title="Switch voice language / மொழி மாற்று"
          className="h-9 px-2.5 rounded-xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 text-[11px] font-black text-[#0878D1] dark:text-[#55B8F5] hover:bg-[#EAF5FF] dark:hover:bg-slate-800 transition flex items-center gap-1 shrink-0"
        >
          <Globe className="w-3.5 h-3.5 shrink-0" />
          <span>{speechLang === 'ta-IN' ? 'தமிழ்' : 'EN'}</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setShowFallback((prev) => !prev);
            if (showFallback) setError('');
          }}
          title={lang === 'ta' ? 'விரைவு தட்டச்சு / கீபோர்டு மைக்' : 'Quick Type / Keyboard Mic'}
          className={`h-9 px-2.5 rounded-xl border text-[11px] font-black shrink-0 transition flex items-center gap-1 ${
            showFallback
              ? 'bg-[#0878D1] text-white border-[#0878D1] shadow-xs'
              : 'bg-white dark:bg-slate-900 border-[#D5E9FA] dark:border-slate-700 text-[#0878D1] dark:text-[#55B8F5] hover:bg-[#EAF5FF] dark:hover:bg-slate-800'
          }`}
        >
          <Keyboard className="w-3.5 h-3.5 shrink-0" />
          <span className="hidden sm:inline">{lang === 'ta' ? 'தட்டச்சு' : 'Type'}</span>
        </button>
      </div>

      {showFallback && (
        <form onSubmit={handleManualSubmit} className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Keyboard className="w-3.5 h-3.5 text-[#647C95] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={manualInputRef}
              type="text"
              value={manualText}
              onChange={(e) => {
                setManualText(e.target.value);
                applyCommandText(e.target.value, false);
              }}
              placeholder={
                lang === 'ta'
                  ? 'கீபோர்டு மைக் / தட்டச்சு: "முருகன் 500 cash"'
                  : 'Type or use keyboard mic: "Banumathi 2084 upi"'
              }
              className="w-full h-8 pl-8 pr-2.5 rounded-xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 text-[11px] font-semibold text-[#183653] dark:text-white placeholder-[#647C95] outline-none focus:border-[#0878D1]"
            />
          </div>
          <button
            type="submit"
            disabled={!manualText.trim()}
            className="h-8 px-2.5 rounded-xl bg-[#18A879] hover:bg-[#138861] disabled:opacity-40 text-white text-[11px] font-black flex items-center gap-1 shrink-0 transition"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{lang === 'ta' ? 'பயன்படுத்து' : 'Apply'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowFallback(false);
              setError('');
            }}
            className="h-8 w-8 rounded-xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 text-[#647C95] hover:text-[#183653] flex items-center justify-center shrink-0 transition"
            aria-label="Close quick command"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </form>
      )}

      {transcript && !showFallback && (
        <div className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 text-[11px] flex items-center gap-2">
          <Volume2 className="w-3.5 h-3.5 text-[#0878D1] shrink-0" />
          <span className="font-semibold text-[#183653] dark:text-slate-200 break-words">“{transcript}”</span>
        </div>
      )}

      {parsedPreview && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
          {parsedPreview.matchedLoan && (
            <button
              type="button"
              onClick={handleApplyPreview}
              className="px-2 py-0.5 rounded-lg bg-emerald-100 hover:bg-emerald-200 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1 transition"
              title="Tap to select borrower"
            >
              <CheckCircle2 className="w-3 h-3" />
              {parsedPreview.matchedLoan.customerId?.name || parsedPreview.matchedLoan.customerName}
            </button>
          )}
          {!parsedPreview.matchedLoan && parsedPreview.nameQuery && (
            <button
              type="button"
              onClick={handleApplyPreview}
              className="px-2 py-0.5 rounded-lg bg-sky-100 hover:bg-sky-200 text-sky-800 border border-sky-200 inline-flex items-center gap-1 transition"
              title="Tap to filter list"
            >
              <Search className="w-3 h-3" />
              {parsedPreview.nameQuery}
            </button>
          )}
          {parsedPreview.amount > 0 && (
            <span className="px-2 py-0.5 rounded-lg bg-amber-100 text-amber-800 border border-amber-200 inline-flex items-center gap-1">
              <Banknote className="w-3 h-3" />
              {formatCurrency(parsedPreview.amount)}
            </span>
          )}
          {parsedPreview.mode && (
            <span className="px-2 py-0.5 rounded-lg bg-indigo-100 text-indigo-800 border border-indigo-200 uppercase inline-flex items-center gap-1">
              {parsedPreview.mode === 'upi' ? <QrCode className="w-3 h-3" /> : <Banknote className="w-3 h-3" />}
              {parsedPreview.mode}
            </span>
          )}
        </div>
      )}

      {error && (
        <div className="px-2.5 py-1.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 flex items-start justify-between gap-2 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
          <div className="flex items-start gap-1.5 min-w-0">
            <Info className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
            <span className="leading-snug break-words">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError('')}
            className="text-amber-600 hover:text-amber-900 shrink-0 mt-0.5"
            aria-label="Dismiss voice note"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}
    </div>
  );
};

export default VoiceCollectButton;
