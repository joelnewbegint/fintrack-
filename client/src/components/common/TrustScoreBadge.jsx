import React from 'react';
import { ShieldCheck, ShieldAlert, Shield } from 'lucide-react';
import { formatCurrency } from '../../utils/currency';

export const TrustScoreBadge = ({ trustScore, lang = 'en', showLimit = false, compact = false }) => {
  if (!trustScore || typeof trustScore.score !== 'number') return null;

  const { score, tier, label, labelTa, suggestedSafeLimit, renewalEligible } = trustScore;

  const styles =
    tier === 'trusted'
      ? {
          pill: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
          Icon: ShieldCheck,
        }
      : tier === 'watchlist'
      ? {
          pill: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
          Icon: ShieldAlert,
        }
      : {
          pill: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
          Icon: Shield,
        };

  const Icon = styles.Icon;
  const displayLabel = lang === 'ta' ? `${labelTa || label}` : label;

  return (
    <div className="inline-flex items-center flex-wrap gap-1.5">
      <span
        className={`inline-flex items-center gap-1 rounded-full border font-black uppercase tracking-tight whitespace-nowrap ${
          compact ? 'px-2 py-0.5 text-[9.5px]' : 'px-2.5 py-0.5 text-[10px]'
        } ${styles.pill}`}
        title={trustScore.summary || `Trust Score ${score}/100`}
      >
        <Icon className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
        <span>
          {displayLabel} · {score}
        </span>
      </span>

      {showLimit && suggestedSafeLimit > 0 && (
        <span
          className={`inline-flex items-center gap-1 rounded-full border font-bold whitespace-nowrap ${
            compact ? 'px-2 py-0.5 text-[9.5px]' : 'px-2.5 py-0.5 text-[10px]'
          } ${
            renewalEligible
              ? 'bg-[#EAF5FF] text-[#0878D1] border-[#D5E9FA] dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800'
              : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700'
          }`}
        >
          {lang === 'ta' ? 'பாதுகாப்பு வரம்பு' : 'Safe Limit'}: {formatCurrency(suggestedSafeLimit)}
        </span>
      )}
    </div>
  );
};

export default TrustScoreBadge;
