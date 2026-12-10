import React, { useEffect, useState } from 'react';
import api from '../../services/api';
import { useLanguage } from '../../context/LanguageContext';
import { formatCurrency } from '../../utils/currency';
import {
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Users,
  Layers,
} from 'lucide-react';

export const RiskRadarBanner = ({
  customerId = '',
  emiCustomerId = '',
  phone = '',
  idProofNumber = '',
  guarantorPhone = '',
  guarantorName = '',
  currentModule = 'loans',
  compact = false,
}) => {
  const { lang } = useLanguage();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const cleanPhone = String(phone || '').replace(/\D/g, '');
  const cleanId = String(idProofNumber || '').trim();
  const cleanGPhone = String(guarantorPhone || '').replace(/\D/g, '');

  const hasSearchableInput =
    Boolean(customerId) ||
    Boolean(emiCustomerId) ||
    cleanPhone.length >= 6 ||
    cleanId.length >= 4 ||
    cleanGPhone.length >= 6;

  useEffect(() => {
    if (!hasSearchableInput) {
      setData(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        setLoading(true);
        const res = await api.checkRiskRadar({
          customerId,
          emiCustomerId,
          phone,
          idProofNumber,
          guarantorPhone,
          guarantorName,
          currentModule,
        });
        if (!cancelled && res?.success) {
          setData(res);
        }
      } catch {
        // Silent fail so form isn't blocked
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [customerId, emiCustomerId, phone, idProofNumber, guarantorPhone, guarantorName, currentModule, hasSearchableInput]);

  if (!hasSearchableInput) return null;
  if (loading && !data) {
    return (
      <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 px-3 py-2 text-[11px] text-slate-500 flex items-center gap-2">
        <span className="w-2 h-2 rounded-full bg-sky-500 animate-pulse" />
        <span>{lang === 'ta' ? 'குறுக்கு கடன் & உத்தரவாததாரர் ஆய்வு...' : 'Scanning cross-module & guarantor risk...'}</span>
      </div>
    );
  }
  if (!data) return null;

  const warnings = data.warnings || [];
  const borrowerExp = data.borrowerExposure || {};
  const guarantorExp = data.guarantorExposure || {};
  const hasAlerts = warnings.length > 0;
  const hasAnyExposure =
    (borrowerExp.matchedAccounts?.length || 0) > 0 || (guarantorExp.activeGuaranteedLoans || 0) > 0;

  if (!hasAlerts && !hasAnyExposure) {
    return (
      <div className="rounded-2xl border border-emerald-200/80 dark:border-emerald-800/50 bg-emerald-50/70 dark:bg-emerald-950/20 px-3.5 py-2 flex items-center justify-between text-xs">
        <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-bold">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>
            {lang === 'ta'
              ? 'ஆபத்து இல்லை · பிற கடன் / உத்தரவாத சுமை இல்லை'
              : 'Risk Radar Clear · No cross-module defaults or guarantor overload'}
          </span>
        </div>
      </div>
    );
  }

  const isCritical = data.riskLevel === 'critical';
  const isHigh = data.riskLevel === 'high';
  const toneClasses = isCritical
    ? 'border-rose-300 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/35 text-rose-900 dark:text-rose-100'
    : isHigh || hasAlerts
      ? 'border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 text-amber-900 dark:text-amber-100'
      : 'border-sky-200 dark:border-sky-800 bg-sky-50/80 dark:bg-sky-950/30 text-sky-900 dark:text-sky-100';

  return (
    <div className={`rounded-2xl border p-3.5 space-y-2.5 transition-all ${toneClasses}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${
              isCritical
                ? 'bg-rose-600 text-white'
                : hasAlerts
                  ? 'bg-amber-500 text-white'
                  : 'bg-sky-600 text-white'
            }`}
          >
            {isCritical ? <ShieldAlert className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <div className="flex items-center flex-wrap gap-1.5">
              <span className="text-xs font-black uppercase tracking-wide">
                {lang === 'ta' ? 'குறுக்கு ஆபத்து எச்சரிக்கை' : 'Cross-Module Risk Radar'}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                  isCritical
                    ? 'bg-rose-600 text-white'
                    : isHigh
                      ? 'bg-amber-600 text-white'
                      : 'bg-sky-600 text-white'
                }`}
              >
                {data.riskLevel}
              </span>
            </div>

            {warnings.length > 0 ? (
              <ul className="mt-1.5 space-y-1">
                {warnings.map((w, idx) => (
                  <li key={`${w.code}_${idx}`} className="text-xs font-bold leading-snug">
                    • {lang === 'ta' && w.titleTa ? w.titleTa : w.title}
                    {!compact && w.detail && (
                      <span className="block text-[11px] font-medium opacity-85 ml-2.5">{w.detail}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs font-semibold mt-1">
                {lang === 'ta'
                  ? `தற்போதைய மொத்த நிலுவை: ${formatCurrency(borrowerExp.totalOutstanding || 0)}`
                  : `Existing open exposure detected: ${formatCurrency(borrowerExp.totalOutstanding || 0)}`}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="px-2 py-1 rounded-lg bg-white/70 dark:bg-slate-800/70 text-[11px] font-bold flex items-center gap-1 shrink-0"
        >
          <span>{expanded ? (lang === 'ta' ? 'சுருக்கு' : 'Hide') : lang === 'ta' ? 'விவரம்' : 'Details'}</span>
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Quick Exposure Pills */}
      <div className="flex flex-wrap gap-1.5 text-[10px] font-bold">
        {borrowerExp.loansActiveCount > 0 && (
          <span className="px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-black/10 flex items-center gap-1">
            <Layers className="w-3 h-3" />
            Loans: {borrowerExp.loansActiveCount} ({formatCurrency(borrowerExp.loansOutstanding)})
          </span>
        )}
        {borrowerExp.emiActiveCount > 0 && (
          <span className="px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-black/10 flex items-center gap-1">
            <Layers className="w-3 h-3" />
            EMI: {borrowerExp.emiActiveCount} ({formatCurrency(borrowerExp.emiOutstanding)})
          </span>
        )}
        {guarantorExp.activeGuaranteedLoans > 0 && (
          <span className="px-2 py-1 rounded-lg bg-white/80 dark:bg-slate-900/60 border border-black/10 flex items-center gap-1">
            <Users className="w-3 h-3" />
            Guarantor Exposure: {guarantorExp.activeGuaranteedLoans} ({formatCurrency(guarantorExp.totalGuaranteedExposure)})
          </span>
        )}
      </div>

      {expanded && (
        <div className="pt-2 border-t border-black/10 dark:border-white/10 space-y-2 text-[11px]">
          {borrowerExp.matchedAccounts?.length > 0 && (
            <div>
              <p className="font-black uppercase text-[10px] opacity-75 mb-1">
                {lang === 'ta' ? 'வாடிக்கையாளர் செயலில் உள்ள கணக்குகள்' : 'Borrower Active Accounts (Loans & EMI)'}
              </p>
              <div className="space-y-1">
                {borrowerExp.matchedAccounts.map((acc, i) => (
                  <div key={i} className="flex items-center justify-between bg-white/70 dark:bg-slate-900/50 rounded-lg px-2.5 py-1.5">
                    <span>
                      <strong className="uppercase font-mono">{acc.refNo}</strong> · {acc.module.toUpperCase()} ({acc.subLabel})
                    </span>
                    <span className="font-black">
                      {formatCurrency(acc.remainingBalance)} · <span className="uppercase">{acc.status}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {guarantorExp.backedAccounts?.length > 0 && (
            <div>
              <p className="font-black uppercase text-[10px] opacity-75 mb-1">
                {lang === 'ta' ? 'உத்தரவாததாரர் பொறுப்பேற்ற கடன்கள்' : 'Loans Backed by This Guarantor'}
              </p>
              <div className="space-y-1">
                {guarantorExp.backedAccounts.map((acc, i) => (
                  <div key={i} className="flex items-center justify-between bg-white/70 dark:bg-slate-900/50 rounded-lg px-2.5 py-1.5">
                    <span>
                      <strong className="uppercase font-mono">{acc.refNo}</strong> · {acc.customerName} ({acc.module.toUpperCase()})
                    </span>
                    <span className="font-black">
                      {formatCurrency(acc.remainingBalance)} · <span className="uppercase">{acc.status}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default RiskRadarBanner;
