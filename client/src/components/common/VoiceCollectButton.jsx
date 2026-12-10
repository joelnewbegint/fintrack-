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
} from 'lucide-react';
import { parseVoiceCollectionCommand } from '../../utils/voiceParser';
import { formatCurrency } from '../../utils/currency';
import { useLanguage } from '../../context/LanguageContext';

export const VoiceCollectButton = ({
  candidates = [],
  onParsed,
  compact = false,
  className = '',
}) => {
  const { lang } = useLanguage();
  const [speechLang, setSpeechLang] = useState(lang === 'ta' ? 'ta-IN' : 'en-IN');
  const [listening, setListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [parsedPreview, setParsedPreview] = useState(null);
  const [error, setError] = useState('');
  const [showFallback, setShowFallback] = useState(false);
  const [manualText, setManualText] = useState('');
  const recognitionRef = useRef(null);
  const retriedRef = useRef(false);
  const manualInputRef = useRef(null);

  const SpeechRecognitionAPI =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  useEffect(() => {
    return () => {
      try {
        recognitionRef.current?.stop();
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

  const getFriendlyVoiceError = (errCode) => {
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
      return lang === 'ta'
        ? 'மைக்ரோஃபோன் அனுமதி மறுக்கப்பட்டது. கீழே தட்டச்சு செய்யவும் அல்லது விசைப்பலகை மைக் (mic) பயன்படுத்தவும்.'
        : 'Microphone permission blocked. Allow mic access or use keyboard mic / type below.';
    }
    if (errCode === 'audio-capture') {
      return lang === 'ta'
        ? 'மைக்ரோஃபோன் கிடைக்கவில்லை. கீழே தட்டச்சு செய்யவும்.'
        : 'No microphone detected. Type or use keyboard mic below.';
    }
    if (errCode === 'network') {
      if (isOffline) {
        return lang === 'ta'
          ? 'இணையம் இல்லை: குரல் சேவைக்கு இணையம் தேவை. கீழே விசைப்பலகை மைக் அல்லது தட்டச்சு பயன்படுத்தவும்.'
          : 'Offline: browser speech needs internet. Use your keyboard mic or type command below.';
      }
      return lang === 'ta'
        ? 'இந்த உலாவியில் குரல் சேவை இணைக்க முடியவில்லை (Chrome பயன்படுத்தவும் அல்லது கீழே விசைப்பலகை மைக் / தட்டச்சு செய்யவும்).'
        : 'Browser speech service unavailable here (requires Google Chrome/internet). Use keyboard mic or type below:';
    }
    if (errCode === 'language-not-supported') {
      return lang === 'ta'
        ? 'இந்த மொழி ஆதரிக்கப்படவில்லை. EN / Tanglish மாற்றி அல்லது கீழே தட்டச்சு செய்யவும்.'
        : 'Selected voice language not supported on this device. Try EN / Tanglish or type below.';
    }
    return `Voice error: ${errCode}`;
  };

  const launchRecognition = (useInterim = true) => {
    const recognition = new SpeechRecognitionAPI();
    recognition.lang = speechLang;
    recognition.interimResults = useInterim;
    recognition.maxAlternatives = 1;
    recognition.continuous = false;

    recognition.onstart = () => {
      setListening(true);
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

      setError(getFriendlyVoiceError(ev.error));
      if (
        ['network', 'not-allowed', 'service-not-allowed', 'audio-capture', 'language-not-supported'].includes(
          ev.error
        )
      ) {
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

    if (!SpeechRecognitionAPI) {
      setError(
        lang === 'ta'
          ? 'இந்த உலாவியில் குரல் உள்ளீடு ஆதரிக்கப்படவில்லை. கீழே விசைப்பலகை மைக் அல்லது தட்டச்சு பயன்படுத்தவும்.'
          : 'Browser voice API is not supported here. Use your keyboard mic or type below:'
      );
      setShowFallback(true);
      return;
    }

    if (listening) {
      try {
        recognitionRef.current?.stop();
      } catch {}
      setListening(false);
      return;
    }

    try {
      launchRecognition(true);
    } catch (err) {
      setListening(false);
      setError(err.message || 'Could not start voice recognition');
      setShowFallback(true);
    }
  };

  const handleManualSubmit = (e) => {
    e?.preventDefault();
    if (!manualText.trim()) return;
    applyCommandText(manualText, true);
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
          className={`flex-1 h-9 px-3 rounded-xl text-xs font-black flex items-center justify-center gap-2 transition active:scale-[0.98] ${
            listening
              ? 'bg-rose-600 text-white shadow-md shadow-rose-500/30 animate-pulse'
              : 'bg-gradient-to-r from-[#0878D1] to-[#1A68C4] text-white shadow-xs hover:brightness-105'
          }`}
        >
          <span className="w-5 h-5 rounded-full bg-white/20 flex items-center justify-center shrink-0">
            {listening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
          </span>
          <span className="truncate">
            {listening
              ? lang === 'ta'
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

      {transcript && (
        <div className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 text-[11px] flex items-center gap-2">
          <Volume2 className="w-3.5 h-3.5 text-[#0878D1] shrink-0" />
          <span className="font-semibold text-[#183653] dark:text-slate-200 truncate">“{transcript}”</span>
        </div>
      )}

      {parsedPreview && (
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
          {parsedPreview.matchedLoan && (
            <span className="px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-800 border border-emerald-200 inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              {parsedPreview.matchedLoan.customerId?.name || parsedPreview.matchedLoan.customerName}
            </span>
          )}
          {!parsedPreview.matchedLoan && parsedPreview.nameQuery && (
            <span className="px-2 py-0.5 rounded-lg bg-sky-100 text-sky-800 border border-sky-200 inline-flex items-center gap-1">
              <Search className="w-3 h-3" />
              {parsedPreview.nameQuery}
            </span>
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
        <div className="px-2.5 py-1.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/60 flex items-center justify-between gap-2 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-1.5 min-w-0">
            <Info className="w-3.5 h-3.5 text-amber-600 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError('')}
            className="text-amber-600 hover:text-amber-900 shrink-0"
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
