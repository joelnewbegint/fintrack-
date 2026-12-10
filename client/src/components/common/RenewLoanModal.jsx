import React, { useState, useMemo, useEffect } from 'react';
import confetti from 'canvas-confetti';
import api from '../../services/api';
import { useLanguage } from '../../context/LanguageContext';
import { formatCurrency, formatDateForInput } from '../../utils/currency';
import { parseCustomerName } from '../../utils/customerName';
import TrustScoreBadge from './TrustScoreBadge';
import {
  X,
  RefreshCw,
  Calculator,
  Sparkles,
  CheckCircle,
  AlertCircle,
  ArrowRight,
  Banknote,
  Wallet,
  Landmark,
  ShieldCheck,
} from 'lucide-react';

export const RenewLoanModal = ({ loan, trustScore, onClose, onSuccess }) => {
  const { lang } = useLanguage();

  const oldRemaining = Math.max(0, Number(loan?.remainingBalance) || 0);
  const suggestedLimit = Number(trustScore?.suggestedSafeLimit) || 0;
  const basePrincipal = Number(loan?.principal) || 10000;
  const defaultNewPrincipal = Math.max(
    suggestedLimit > oldRemaining ? suggestedLimit : basePrincipal,
    Math.ceil((oldRemaining + 5000) / 1000) * 1000
  );

  const [principal, setPrincipal] = useState(defaultNewPrincipal);
  const [interestPercent, setInterestPercent] = useState(Number(loan?.interestPercent) || 10);
  const [chargeAmount, setChargeAmount] = useState(() =>
    Math.round((defaultNewPrincipal * (Number(loan?.interestPercent) || 10)) / 100)
  );
  const [interestType, setInterestType] = useState(loan?.interestType || 'deduction');
  const [fundingSource, setFundingSource] = useState(loan?.fundingSource || 'hand_cash');
  const [financeType, setFinanceType] = useState(loan?.financeType || 'daily');
  const [duration, setDuration] = useState(Number(loan?.duration) || 100);
  const [startDate, setStartDate] = useState(formatDateForInput());
  const [interestRebate, setInterestRebate] = useState(0);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [renewalResult, setRenewalResult] = useState(null);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [submitting, onClose]);

  const handlePrincipalChange = (val) => {
    setPrincipal(val);
    const p = val === '' ? 0 : Number(val);
    const pct = Number(interestPercent) || 0;
    setChargeAmount(Math.round((p * pct) / 100));
  };

  const handleInterestPercentChange = (val) => {
    setInterestPercent(val);
    const pct = val === '' ? 0 : Number(val);
    const p = Number(principal) || 0;
    if (val !== '') setChargeAmount(Math.round((p * pct) / 100));
  };

  const handleChargeAmountChange = (val) => {
    setChargeAmount(val);
    const c = val === '' ? 0 : Number(val);
    const p = Number(principal) || 0;
    if (p > 0 && val !== '') {
      setInterestPercent(Number(((c / p) * 100).toFixed(2)));
    }
  };

  const handleSchemeChange = (scheme) => {
    setFinanceType(scheme);
    if (scheme === 'daily') setDuration(100);
    else if (scheme === 'weekly') setDuration(12);
    else setDuration(10);
  };

  const calc = useMemo(() => {
    const p = Math.max(0, Number(principal) || 0);
    const c = Math.max(0, Number(chargeAmount) || 0);
    const d = Math.max(1, Number(duration) || 1);
    const disbursed = interestType === 'deduction' ? Math.max(0, p - c) : p;
    const totalPayable = interestType === 'deduction' ? p : p + c;
    const installmentAmount = Math.ceil(totalPayable / d);
    const rebate = Math.min(oldRemaining, Math.max(0, Number(interestRebate) || 0));
    const settlementAmount = Math.max(0, oldRemaining - rebate);
    const netCashToDisburse = disbursed - settlementAmount;
    return {
      p,
      c,
      d,
      disbursed,
      totalPayable,
      installmentAmount,
      rebate,
      settlementAmount,
      netCashToDisburse,
    };
  }, [principal, chargeAmount, duration, interestType, interestRebate, oldRemaining]);

  const principalPresets = useMemo(() => {
    const set = new Set([10000, 20000, 30000, 50000, 100000]);
    if (suggestedLimit >= 5000) set.add(suggestedLimit);
    return Array.from(set).sort((a, b) => a - b).slice(0, 6);
  }, [suggestedLimit]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (calc.p < 100) {
      setError(lang === 'ta' ? 'குறைந்தபட்ச அசல் ₹100 இருக்க வேண்டும்.' : 'Principal must be at least ₹100.');
      return;
    }
    if (calc.netCashToDisburse < 0) {
      setError(
        lang === 'ta'
          ? `புதிய வழங்கும் தொகை (${formatCurrency(calc.disbursed)}) பழைய நிலுவையை (${formatCurrency(calc.settlementAmount)}) விட அதிகமாக இருக்க வேண்டும்.`
          : `New disbursed amount (${formatCurrency(calc.disbursed)}) must cover old loan settlement (${formatCurrency(calc.settlementAmount)}).`
      );
      return;
    }

    try {
      setSubmitting(true);
      const res = await api.renewLoan(loan._id, {
        principal: calc.p,
        interestPercent: Number(interestPercent) || 0,
        chargeAmount: calc.c,
        interestType,
        fundingSource,
        financeType,
        duration: calc.d,
        startDate,
        interestRebate: calc.rebate,
        notes: notes.trim(),
      });
      if (res?.success) {
        setRenewalResult(res);
        try {
          confetti({ particleCount: 70, spread: 60, origin: { y: 0.7 } });
        } catch {}
      } else {
        setError(res?.message || 'Renewal failed');
      }
    } catch (err) {
      setError(err.message || 'Failed to renew loan');
    } finally {
      setSubmitting(false);
    }
  };

  const customerName = parseCustomerName(loan?.customerId?.name || loan?.customerName || 'Borrower');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-md animate-fade-in"
      onClick={() => !submitting && onClose()}
    >
      <div
        className="bg-white dark:bg-slate-900 rounded-3xl border border-[#D5E9FA] dark:border-slate-800 shadow-2xl max-w-2xl w-full max-h-[92vh] overflow-y-auto animate-scale-up"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="sticky top-0 z-10 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-5 py-4 border-b border-[#D5E9FA] dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center space-x-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-[#0878D1] to-emerald-500 text-white flex items-center justify-center shadow-md shrink-0">
              <RefreshCw className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="font-black text-base text-[#183653] dark:text-white truncate">
                {lang === 'ta' ? 'கடன் புதுப்பிப்பு & டாப்-அப்' : '1-Tap Loan Top-Up & Renewal'}
              </h2>
              <p className="text-xs text-[#647C95] dark:text-slate-400 truncate">
                {customerName.primary} • <span className="font-mono font-bold text-[#0878D1]">{loan?.loanNo}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              if (renewalResult && onSuccess) onSuccess(renewalResult);
              else onClose();
            }}
            className="w-9 h-9 rounded-full flex items-center justify-center text-[#647C95] hover:bg-[#EAF5FF] dark:hover:bg-slate-800 transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Success View */}
        {renewalResult ? (
          <div className="p-6 space-y-5 text-center">
            <div className="w-16 h-16 rounded-3xl bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 text-emerald-600 mx-auto flex items-center justify-center shadow-sm">
              <CheckCircle className="w-9 h-9" />
            </div>
            <div>
              <h3 className="text-xl font-black text-[#183653] dark:text-white">
                {lang === 'ta' ? 'கடன் வெற்றிகரமாக புதுப்பிக்கப்பட்டது!' : 'Loan Renewed Successfully!'}
              </h3>
              <p className="text-xs text-[#647C95] dark:text-slate-400 mt-1">
                {renewalResult.summary?.oldLoanNo} →{' '}
                <span className="font-mono font-black text-[#0878D1]">{renewalResult.summary?.newLoanNo}</span>
              </p>
            </div>

            <div className="bg-[#F3F9FF] dark:bg-slate-800/70 rounded-2xl p-4 border border-[#D5E9FA] dark:border-slate-700 text-left space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-[#647C95]">{lang === 'ta' ? 'பழைய கடன் நிலுவை:' : 'Old Loan Settled:'}</span>
                <span className="font-bold text-[#183653] dark:text-white">{formatCurrency(renewalResult.summary?.settlementAmount)}</span>
              </div>
              {renewalResult.summary?.rebate > 0 && (
                <div className="flex justify-between text-emerald-600">
                  <span>{lang === 'ta' ? 'முன்-முடிப்பு தள்ளுபடி:' : 'Early-Closure Rebate:'}</span>
                  <span className="font-bold">{formatCurrency(renewalResult.summary?.rebate)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-[#647C95]">{lang === 'ta' ? 'புதிய கடன் வழங்கல்:' : 'New Loan Disbursed:'}</span>
                <span className="font-bold text-[#183653] dark:text-white">{formatCurrency(renewalResult.summary?.newDisbursed)}</span>
              </div>
              <div className="flex justify-between pt-2 border-t border-[#D5E9FA] dark:border-slate-700 text-sm">
                <span className="font-black text-[#183653] dark:text-white">
                  {lang === 'ta' ? 'கையில் கொடுக்க வேண்டிய நிகர தொகை:' : 'Net Cash Handed Over:'}
                </span>
                <span className="font-black text-emerald-600">
                  {formatCurrency(renewalResult.summary?.netCashToDisburse)}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => onSuccess && onSuccess(renewalResult)}
                className="px-6 py-3 rounded-2xl bg-gradient-to-r from-[#0878D1] to-emerald-600 text-white font-black text-sm shadow-lg flex items-center space-x-2 active:scale-95 transition"
              >
                <span>{lang === 'ta' ? 'புதிய கடனைத் திறக்கவும்' : 'Open New Loan'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 space-y-5">
            {/* Existing Loan & Trust Banner */}
            <div className="rounded-2xl bg-[#F3F9FF] dark:bg-slate-800/60 border border-[#D5E9FA] dark:border-slate-700 p-3.5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-[11px] font-bold uppercase text-[#647C95]">
                  {lang === 'ta' ? 'தற்போதைய கடன் நிலுவை' : 'Current Loan Balance to Settle'}
                </p>
                <p className="text-lg font-black text-[#064B8E] dark:text-[#55B8F5] tabular-nums">
                  {formatCurrency(oldRemaining)}
                </p>
              </div>
              {trustScore && (
                <div className="flex items-center gap-2">
                  <TrustScoreBadge trustScore={trustScore} lang={lang} showLimit={true} compact={false} />
                </div>
              )}
            </div>

            {/* Scheme Selector */}
            <div>
              <label className="text-xs font-black text-[#183653] dark:text-slate-200 block mb-2">
                {lang === 'ta' ? 'புதிய கடன் திட்டம்' : 'New Finance Scheme'}
              </label>
              <div className="grid grid-cols-3 gap-2">
                {[
                  { id: 'daily', label: lang === 'ta' ? 'தினசரி (Daily)' : 'Daily' },
                  { id: 'weekly', label: lang === 'ta' ? 'வார (Weekly)' : 'Weekly' },
                  { id: 'monthly', label: lang === 'ta' ? 'மாத (Monthly)' : 'Monthly' },
                ].map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleSchemeChange(s.id)}
                    className={`py-2.5 px-3 rounded-xl text-xs font-black border transition ${
                      financeType === s.id
                        ? 'bg-[#0878D1] text-white border-[#0878D1] shadow-sm'
                        : 'bg-white dark:bg-slate-800 text-[#183653] dark:text-slate-200 border-[#D5E9FA] dark:border-slate-700'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            {/* New Principal + Quick Presets */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-black text-[#183653] dark:text-slate-200">
                  {lang === 'ta' ? 'புதிய அசல் தொகை (₹)' : 'New Principal Amount (₹)'}
                </label>
                {suggestedLimit > 0 && (
                  <button
                    type="button"
                    onClick={() => handlePrincipalChange(suggestedLimit)}
                    className="text-[11px] font-bold text-emerald-600 hover:underline flex items-center gap-1"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    <span>Safe Limit: {formatCurrency(suggestedLimit)}</span>
                  </button>
                )}
              </div>
              <input
                type="number"
                min="100"
                required
                value={principal}
                onChange={(e) => handlePrincipalChange(e.target.value)}
                className="w-full px-4 py-3 rounded-2xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-lg font-black text-[#183653] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0878D1]"
              />
              <div className="flex flex-wrap gap-1.5 mt-2">
                {principalPresets.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => handlePrincipalChange(p)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${
                      Number(principal) === p
                        ? 'bg-[#EAF5FF] text-[#0878D1] border-[#0878D1]'
                        : 'bg-slate-50 dark:bg-slate-800 text-[#647C95] border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    {formatCurrency(p)}
                  </button>
                ))}
              </div>
            </div>

            {/* Interest & Duration */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-bold text-[#647C95] block mb-1">
                  {lang === 'ta' ? 'வட்டி / கமிஷன் (%)' : 'Interest / Charge (%)'}
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={interestPercent}
                  onChange={(e) => handleInterestPercentChange(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-bold text-[#183653] dark:text-white"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-[#647C95] block mb-1">
                  {lang === 'ta' ? 'கமிஷன் தொகை (₹)' : 'Charge Amount (₹)'}
                </label>
                <input
                  type="number"
                  min="0"
                  value={chargeAmount}
                  onChange={(e) => handleChargeAmountChange(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-bold text-[#183653] dark:text-white"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-[#647C95] block mb-1">
                  {lang === 'ta'
                    ? `காலம் (${financeType === 'daily' ? 'நாட்கள்' : financeType === 'weekly' ? 'வாரங்கள்' : 'மாதங்கள்'})`
                    : `Duration (${financeType === 'daily' ? 'Days' : financeType === 'weekly' ? 'Weeks' : 'Months'})`}
                </label>
                <input
                  type="number"
                  min="1"
                  required
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-sm font-bold text-[#183653] dark:text-white"
                />
              </div>
            </div>

            {/* Interest Type, Funding Source & Early-Closure Rebate */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-xs font-bold text-[#647C95] block mb-1">
                  {lang === 'ta' ? 'வட்டி முறை' : 'Interest Mode'}
                </label>
                <select
                  value={interestType}
                  onChange={(e) => setInterestType(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-[#183653] dark:text-white"
                >
                  <option value="deduction">Deduct Upfront / முன்பிடித்தம்</option>
                  <option value="addon">Add-On / கூடுதல்</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-[#647C95] block mb-1">
                  {lang === 'ta' ? 'நிதி ஆதாரம்' : 'Funding Source'}
                </label>
                <select
                  value={fundingSource}
                  onChange={(e) => setFundingSource(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-[#183653] dark:text-white"
                >
                  <option value="hand_cash">Hand Cash / கைப்பணம்</option>
                  <option value="investment">Investment / முதலீடு</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-bold text-[#647C95] block mb-1">
                  {lang === 'ta' ? 'தொடக்க தேதி' : 'Start Date'}
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-[#183653] dark:text-white"
                />
              </div>
            </div>

            {/* Early Closure Rebate */}
            <div className="rounded-2xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/60 dark:bg-amber-950/20 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-black text-amber-900 dark:text-amber-200">
                  {lang === 'ta' ? 'முன்-முடிப்பு தள்ளுபடி (Early Rebate ₹)' : 'Early-Closure Interest Rebate (₹)'}
                </label>
                <div className="flex items-center gap-1">
                  {[0, 5, 10].map((pct) => {
                    const val = Math.round((oldRemaining * pct) / 100);
                    return (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => setInterestRebate(val)}
                        className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300"
                      >
                        {pct}% ({formatCurrency(val)})
                      </button>
                    );
                  })}
                </div>
              </div>
              <input
                type="number"
                min="0"
                max={oldRemaining}
                value={interestRebate}
                onChange={(e) => setInterestRebate(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-800 text-sm font-bold text-[#183653] dark:text-white"
              />
            </div>

            {/* Net Disbursement Live Breakdown */}
            <div className="rounded-2xl bg-gradient-to-br from-[#064B8E] to-[#0878D1] text-white p-4 space-y-2 shadow-lg">
              <div className="flex items-center justify-between text-xs text-white/80">
                <span>{lang === 'ta' ? 'புதிய கடன் வழங்கல் (Disbursed):' : 'New Loan Disbursed:'}</span>
                <span className="font-bold text-white">+ {formatCurrency(calc.disbursed)}</span>
              </div>
              <div className="flex items-center justify-between text-xs text-white/80">
                <span>
                  {lang === 'ta' ? 'பழைய கடன் முடிவு தொகை:' : 'Old Balance Settlement:'}
                  {calc.rebate > 0 && ` (Rebate -${formatCurrency(calc.rebate)})`}
                </span>
                <span className="font-bold text-amber-200">- {formatCurrency(calc.settlementAmount)}</span>
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-white/20">
                <div>
                  <span className="text-xs font-black uppercase tracking-wide block">
                    {lang === 'ta' ? 'கையில் கொடுக்க வேண்டிய நிகர ரொக்கம்' : 'Net Cash to Disburse'}
                  </span>
                  <span className="text-[11px] text-white/80">
                    {lang === 'ta' ? 'புதிய தவணை:' : 'New Installment:'} {formatCurrency(calc.installmentAmount)} × {calc.d}
                  </span>
                </div>
                <span
                  className={`text-2xl font-black tabular-nums ${
                    calc.netCashToDisburse < 0 ? 'text-rose-300' : 'text-emerald-300'
                  }`}
                >
                  {formatCurrency(calc.netCashToDisburse)}
                </span>
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-bold text-rose-700 dark:text-rose-300 flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 text-xs font-bold text-[#647C95] hover:bg-[#F3F9FF] dark:hover:bg-slate-800"
              >
                {lang === 'ta' ? 'ரத்து' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={submitting || calc.netCashToDisburse < 0}
                className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#0878D1] to-emerald-600 hover:opacity-95 text-white font-black text-xs shadow-lg disabled:opacity-50 flex items-center gap-2 transition active:scale-95"
              >
                <RefreshCw className={`w-4 h-4 ${submitting ? 'animate-spin' : ''}`} />
                <span>
                  {submitting
                    ? lang === 'ta'
                      ? 'புதுப்பிக்கிறது...'
                      : 'Renewing...'
                    : lang === 'ta'
                      ? `புதுப்பித்து ${formatCurrency(calc.netCashToDisburse)} வழங்கவும்`
                      : `Confirm Renewal & Pay ${formatCurrency(calc.netCashToDisburse)}`}
                </span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};

export default RenewLoanModal;
