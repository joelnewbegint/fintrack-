import React, { useState, useEffect, useMemo, useCallback } from 'react';
import api from '../services/api';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { formatCurrency, formatDateForInput } from '../utils/currency';
import { parseCustomerName } from '../utils/customerName';
import { openWhatsApp } from '../utils/whatsapp';
import PaymentModal from '../components/common/PaymentModal';
import ReceiptModal from '../components/common/ReceiptModal';
import {
  MapPin,
  CheckCircle2,
  Clock,
  Store,
  PhoneOff,
  Phone,
  MessageCircle,
  Banknote,
  Search,
  RefreshCw,
  CalendarClock,
  Sparkles,
  X,
  ChevronRight,
  Route,
  Users,
} from 'lucide-react';

const STATUS_META = {
  ptp_due: {
    label: 'PTP Due Today',
    labelTa: 'இன்று உறுதி நாள்',
    badge: 'bg-amber-500 text-white',
    border: 'border-amber-300 dark:border-amber-700',
  },
  pending: {
    label: 'Pending Visit',
    labelTa: 'செல்லவில்லை',
    badge: 'bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300',
    border: 'border-[#D5E9FA] dark:border-slate-800',
  },
  collected: {
    label: 'Collected',
    labelTa: 'வசூல் ஆனது',
    badge: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300',
    border: 'border-emerald-300 dark:border-emerald-800',
  },
  promised: {
    label: 'Promised (PTP)',
    labelTa: 'உறுதியளித்தது',
    badge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300',
    border: 'border-amber-200 dark:border-amber-800',
  },
  shop_closed: {
    label: 'Shop Closed',
    labelTa: 'கடை மூடல்',
    badge: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    border: 'border-slate-300 dark:border-slate-700',
  },
  not_reachable: {
    label: 'Not Reachable',
    labelTa: 'தொடர்பு இல்லை',
    badge: 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300',
    border: 'border-rose-200 dark:border-rose-800',
  },
  visited: {
    label: 'Visited',
    labelTa: 'பார்த்தது',
    badge: 'bg-indigo-100 text-indigo-700',
    border: 'border-indigo-200',
  },
};

export const BeatSheet = ({ onViewLoan }) => {
  const { lang } = useLanguage();
  const { isOwner } = useAuth();

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState(null);
  const [areaStats, setAreaStats] = useState([]);
  const [todayPromises, setTodayPromises] = useState([]);
  const [stops, setStops] = useState([]);

  const [selectedArea, setSelectedArea] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loggingId, setLoggingId] = useState('');

  // PTP Promise Modal state
  const [ptpStop, setPtpStop] = useState(null);
  const [ptpDate, setPtpDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return formatDateForInput(d);
  });
  const [ptpTime, setPtpTime] = useState('17:00');
  const [ptpNote, setPtpNote] = useState('');
  const [ptpSaving, setPtpSaving] = useState(false);

  // Payment Modal state
  const [payLoanItem, setPayLoanItem] = useState(null);
  const [receiptPayment, setReceiptPayment] = useState(null);

  const fetchBeatSheet = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getBeatSheet({});
      if (res?.success) {
        setSummary(res.summary || null);
        setAreaStats(res.areaStats || []);
        setTodayPromises(res.todayPromises || []);
        setStops(res.stops || []);
      }
    } catch (err) {
      console.error('Failed to load beat sheet:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchBeatSheet();
    const handler = () => fetchBeatSheet();
    window.addEventListener('fintrack:data-updated', handler);
    return () => window.removeEventListener('fintrack:data-updated', handler);
  }, [fetchBeatSheet]);

  const handleQuickFieldLog = async (stop, status) => {
    try {
      setLoggingId(stop.loanId);
      await api.logFieldVisit(stop.loanId, {
        status,
        note:
          status === 'shop_closed'
            ? 'Shop closed during field round'
            : status === 'not_reachable'
              ? 'Borrower not reachable / phone off'
              : '',
      });
      await fetchBeatSheet();
    } catch (err) {
      alert(err.message || 'Could not log visit');
    } finally {
      setLoggingId('');
    }
  };

  const handleSavePromise = async (e) => {
    e.preventDefault();
    if (!ptpStop || !ptpDate) return;
    try {
      setPtpSaving(true);
      await api.logFieldVisit(ptpStop.loanId, {
        status: 'promised',
        promisedDate: ptpDate,
        promisedTime: ptpTime,
        note: ptpNote.trim(),
      });
      setPtpStop(null);
      setPtpNote('');
      await fetchBeatSheet();
    } catch (err) {
      alert(err.message || 'Failed to save promise');
    } finally {
      setPtpSaving(false);
    }
  };

  const handleSendPtpWhatsApp = (stop) => {
    if (!stop.customerPhone) return;
    const name = parseCustomerName(stop.customerName).primary;
    const timePart = stop.latestPromise?.promisedTime ? ` (${stop.latestPromise.promisedTime})` : '';
    const msg =
      `வணக்கம் ${name},\n` +
      `உங்கள் கடன் எண் ${stop.loanNo} தவணைத் தொகை ₹${Number(stop.expectedAmount || stop.installmentAmount || 0).toLocaleString('en-IN')} இன்று${timePart} செலுத்துவதாக உறுதியளித்திருந்தீர்கள்.\n` +
      `தயவுசெய்து இன்று தவணையை செலுத்தவும். நன்றி!\n` +
      `- VK Bankers & Finance`;
    openWhatsApp(stop.customerPhone, msg);
  };

  const filteredStops = useMemo(() => {
    const q = search.trim().toLowerCase();
    return stops.filter((s) => {
      if (selectedArea !== 'all' && s.customerArea !== selectedArea) return false;
      if (statusFilter !== 'all') {
        if (statusFilter === 'pending') {
          if (!['pending', 'ptp_due'].includes(s.beatStatus)) return false;
        } else if (statusFilter === 'promised') {
          if (!['promised', 'ptp_due'].includes(s.beatStatus)) return false;
        } else if (s.beatStatus !== statusFilter) {
          return false;
        }
      }
      if (q) {
        const hay = `${s.customerName} ${s.loanNo} ${s.customerPhone} ${s.customerArea}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [stops, selectedArea, statusFilter, search]);

  const groupedByArea = useMemo(() => {
    const map = new Map();
    for (const s of filteredStops) {
      const area = s.customerArea || 'General';
      if (!map.has(area)) map.set(area, []);
      map.get(area).push(s);
    }
    return Array.from(map.entries());
  }, [filteredStops]);

  const openPaymentForStop = (stop) => {
    setPayLoanItem(
      stop.loanRef || {
        _id: stop.loanId,
        loanNo: stop.loanNo,
        customerName: stop.customerName,
        customerPhone: stop.customerPhone,
        customerArea: stop.customerArea,
        installmentAmount: stop.installmentAmount,
        remainingBalance: stop.remainingBalance,
        amountDue: stop.expectedAmount || stop.installmentAmount,
      }
    );
  };

  return (
    <div className="space-y-5 pb-16">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-2xl bg-gradient-to-br from-[#0878D1] to-emerald-500 text-white flex items-center justify-center shadow-md">
              <Route className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg sm:text-xl font-black text-[#183653] dark:text-white">
                {lang === 'ta' ? 'வசூல் பீட் & உறுதிப் பட்டியல்' : 'Vasool Beat Sheet & PTP Tracker'}
              </h1>
              <p className="text-xs text-[#647C95] dark:text-slate-400">
                {lang === 'ta'
                  ? 'பகுதி வாரியான இன்றைய வசூல் & வாக்குறுதி கண்காணிப்பு'
                  : 'Area-by-area daily collection route, shop status & Promise-to-Pay'}
              </p>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={fetchBeatSheet}
          disabled={loading}
          className="self-start sm:self-auto px-3.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-[#D5E9FA] dark:border-slate-700 text-xs font-black text-[#0878D1] flex items-center gap-1.5 shadow-xs active:scale-95 transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{lang === 'ta' ? 'புதுப்பி' : 'Refresh'}</span>
        </button>
      </div>

      {/* Live Field Progress Banner (Owner & Agent) */}
      {summary && (
        <div className="rounded-3xl bg-gradient-to-br from-[#064B8E] via-[#0878D1] to-[#1F6FC8] text-white p-4 sm:p-5 shadow-xl space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="text-[11px] font-bold uppercase tracking-wider text-sky-200 block">
                {isOwner
                  ? lang === 'ta'
                    ? 'நேரடி கள வசூல் முன்னேற்றம்'
                    : 'Live Field Collection Progress'
                  : lang === 'ta'
                    ? 'இன்றைய உங்கள் வசூல் இலக்கு'
                    : "Today's Field Route Progress"}
              </span>
              <div className="flex items-baseline gap-2 mt-0.5">
                <span className="text-2xl sm:text-3xl font-black tabular-nums">
                  {summary.visitedStops} / {summary.totalStops}
                </span>
                <span className="text-xs font-bold text-sky-100">
                  {lang === 'ta' ? 'கடைகள் பார்க்கப்பட்டது' : 'stops visited'} ({summary.completionPercent}%)
                </span>
              </div>
            </div>

            <div className="text-right">
              <span className="text-[11px] text-sky-200 font-bold uppercase block">
                {lang === 'ta' ? 'இன்றைய வசூல் / எதிர்பார்ப்பு' : 'Collected / Expected Today'}
              </span>
              <p className="text-base sm:text-lg font-black tabular-nums">
                <span className="text-emerald-300">{formatCurrency(summary.totalCollectedToday)}</span>
                <span className="text-white/60 mx-1">/</span>
                <span>{formatCurrency(summary.totalExpectedAmount)}</span>
              </p>
            </div>
          </div>

          {/* Progress Bar */}
          <div className="w-full h-2.5 rounded-full bg-white/20 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-300 to-teal-200 transition-all duration-500"
              style={{ width: `${summary.completionPercent}%` }}
            />
          </div>

          {/* Status Summary Pills */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="rounded-xl bg-white/15 px-3 py-2">
              <span className="text-[10px] text-sky-100 block">{lang === 'ta' ? 'வசூல்' : 'Collected'}</span>
              <span className="font-black text-emerald-300 text-sm">{summary.collectedStops}</span>
            </div>
            <div className="rounded-xl bg-white/15 px-3 py-2">
              <span className="text-[10px] text-sky-100 block">{lang === 'ta' ? 'உறுதி (PTP)' : 'Promised'}</span>
              <span className="font-black text-amber-200 text-sm">{summary.promisedStops}</span>
            </div>
            <div className="rounded-xl bg-white/15 px-3 py-2">
              <span className="text-[10px] text-sky-100 block">{lang === 'ta' ? 'கடை மூடல்' : 'Shop Closed'}</span>
              <span className="font-black text-white text-sm">{summary.shopClosedStops}</span>
            </div>
            <div className="rounded-xl bg-white/15 px-3 py-2">
              <span className="text-[10px] text-sky-100 block">{lang === 'ta' ? 'தொடர்பு இல்லை' : 'Unreachable'}</span>
              <span className="font-black text-rose-200 text-sm">{summary.notReachableStops}</span>
            </div>
            <div className="rounded-xl bg-white/15 px-3 py-2 col-span-2 sm:col-span-1">
              <span className="text-[10px] text-sky-100 block">{lang === 'ta' ? 'மீதமுள்ளது' : 'Pending'}</span>
              <span className="font-black text-white text-sm">{summary.pendingStops}</span>
            </div>
          </div>

          {/* Area Progress Breakdown */}
          {areaStats.length > 0 && (
            <div className="pt-2 border-t border-white/15 flex gap-2 overflow-x-auto pb-1">
              {areaStats.map((a) => (
                <button
                  key={a.area}
                  type="button"
                  onClick={() => setSelectedArea(selectedArea === a.area ? 'all' : a.area)}
                  className={`shrink-0 rounded-2xl px-3 py-2 text-left border transition min-w-[165px] ${
                    selectedArea === a.area
                      ? 'bg-white text-[#183653] border-white shadow-md'
                      : 'bg-white/10 hover:bg-white/20 text-white border-white/20'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-black truncate">{a.area}</span>
                    <span className="text-[10px] font-black">{a.completionPercent}%</span>
                  </div>
                  <p className={`text-[11px] font-bold mt-0.5 ${selectedArea === a.area ? 'text-[#0878D1]' : 'text-sky-100'}`}>
                    {a.visitedStops}/{a.totalStops} {lang === 'ta' ? 'கடைகள்' : 'shops'} · {formatCurrency(a.expectedAmount)}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Today's Promises (PTP) Priority Strip */}
      {todayPromises.length > 0 && (
        <div className="rounded-3xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/30 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarClock className="w-5 h-5 text-amber-600" />
              <div>
                <h2 className="text-sm font-black text-amber-900 dark:text-amber-200">
                  {lang === 'ta'
                    ? `இன்றைய வாக்குறுதி பட்டியல் (${todayPromises.length})`
                    : `Today's Promise-to-Pay Queue (${todayPromises.length})`}
                </h2>
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  {lang === 'ta'
                    ? 'இன்று பணம் தருவதாக உறுதியளித்த வாடிக்கையாளர்கள்'
                    : 'Borrowers who promised payment today — prioritized at the top'}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {todayPromises.map((stop) => {
              const name = parseCustomerName(stop.customerName).primary;
              return (
                <div
                  key={`ptp_${stop.loanId}`}
                  className="rounded-2xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800/70 p-3 flex items-center justify-between gap-3 shadow-xs"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-black text-sm text-[#183653] dark:text-white truncate">{name}</span>
                      <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-800">
                        {stop.loanNo}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#647C95] truncate">
                      {stop.customerArea}
                      {stop.latestPromise?.promisedTime ? ` · ⏰ ${stop.latestPromise.promisedTime}` : ''}
                      {stop.latestPromise?.note ? ` · "${stop.latestPromise.note}"` : ''}
                    </p>
                    <p className="text-xs font-black text-amber-700 dark:text-amber-300 mt-0.5">
                      Due: {formatCurrency(stop.expectedAmount)}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {stop.customerPhone && (
                      <button
                        type="button"
                        onClick={() => handleSendPtpWhatsApp(stop)}
                        title="Send Tamil PTP Reminder"
                        className="p-2 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 transition active:scale-95"
                      >
                        <MessageCircle className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openPaymentForStop(stop)}
                      className="px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black transition active:scale-95"
                    >
                      {lang === 'ta' ? 'வசூல்' : 'Collect'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[#647C95] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={lang === 'ta' ? 'பெயர், கடன் எண், பகுதி தேடுக...' : 'Search customer, loan #, area, phone...'}
            className="w-full pl-10 pr-4 py-2.5 rounded-2xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-800 text-xs font-semibold text-[#183653] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0878D1]"
          />
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {[
            { id: 'all', label: lang === 'ta' ? 'அனைத்தும்' : 'All' },
            { id: 'pending', label: lang === 'ta' ? 'நிலுவை' : 'Pending' },
            { id: 'promised', label: lang === 'ta' ? 'உறுதி' : 'Promised' },
            { id: 'shop_closed', label: lang === 'ta' ? 'கடை மூடல்' : 'Closed' },
            { id: 'not_reachable', label: lang === 'ta' ? 'தொடர்பில்லை' : 'Unreachable' },
            { id: 'collected', label: lang === 'ta' ? 'வசூல்' : 'Collected' },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setStatusFilter(f.id)}
              className={`shrink-0 px-3 py-2 rounded-xl text-xs font-bold border transition ${
                statusFilter === f.id
                  ? 'bg-[#0878D1] text-white border-[#0878D1]'
                  : 'bg-white dark:bg-slate-900 text-[#647C95] border-[#D5E9FA] dark:border-slate-800'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Beat Sheet Area Groups */}
      {loading && stops.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-800 p-10 text-center text-xs text-[#647C95]">
          {lang === 'ta' ? 'வசூல் பட்டியல் ஏற்றப்படுகிறது...' : 'Loading Beat Sheet...'}
        </div>
      ) : groupedByArea.length === 0 ? (
        <div className="rounded-3xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-800 p-10 text-center space-y-2">
          <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
          <p className="text-sm font-black text-[#183653] dark:text-white">
            {lang === 'ta' ? 'இந்த வடிப்பானில் இன்றைய வசூல் இல்லை!' : 'No stops match this filter today!'}
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {groupedByArea.map(([areaName, areaStops]) => (
            <div key={areaName} className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <div className="flex items-center gap-2">
                  <MapPin className="w-4 h-4 text-[#0878D1]" />
                  <h3 className="text-sm font-black text-[#183653] dark:text-white">{areaName}</h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black bg-[#EAF5FF] text-[#0878D1]">
                    {areaStops.length}
                  </span>
                </div>
                <span className="text-xs font-bold text-[#647C95]">
                  {formatCurrency(areaStops.reduce((s, x) => s + x.expectedAmount, 0))}
                </span>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {areaStops.map((stop) => {
                  const meta = STATUS_META[stop.beatStatus] || STATUS_META.pending;
                  const parsed = parseCustomerName(stop.customerName);
                  const isBusy = loggingId === stop.loanId;

                  return (
                    <div
                      key={stop.loanId}
                      className={`rounded-3xl bg-white dark:bg-slate-900 border ${meta.border} p-4 shadow-xs space-y-3`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => onViewLoan && onViewLoan(stop.loanId)}
                              className="font-black text-sm text-[#183653] dark:text-white hover:text-[#0878D1] truncate text-left"
                            >
                              {parsed.primary}
                            </button>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${meta.badge}`}>
                              {lang === 'ta' ? meta.labelTa : meta.label}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#647C95] font-mono mt-0.5">
                            <span className="font-bold text-[#0878D1]">{stop.loanNo}</span>
                            {' · '}
                            <span className="uppercase">{stop.financeType}</span>
                            {stop.overdueCount > 0 && (
                              <span className="text-rose-600 font-bold"> · {stop.overdueCount} overdue</span>
                            )}
                          </p>
                          {stop.customerAddress && (
                            <p className="text-[11px] text-[#647C95] truncate mt-0.5">{stop.customerAddress}</p>
                          )}
                          {stop.todayLog?.status === 'promised' && (
                            <p className="text-[11px] font-bold text-amber-700 dark:text-amber-300 mt-1">
                              ⏰ Promised: {stop.todayLog.promisedDate}
                              {stop.todayLog.promisedTime ? ` @ ${stop.todayLog.promisedTime}` : ''}
                              {stop.todayLog.note ? ` — ${stop.todayLog.note}` : ''}
                            </p>
                          )}
                        </div>

                        <div className="text-right shrink-0">
                          <span className="text-[10px] font-bold uppercase text-[#647C95] block">
                            {stop.beatStatus === 'collected'
                              ? lang === 'ta'
                                ? 'வசூலானது'
                                : 'Paid Today'
                              : lang === 'ta'
                                ? 'இன்றைய பாக்கி'
                                : 'Due'}
                          </span>
                          <p
                            className={`text-base font-black tabular-nums ${
                              stop.beatStatus === 'collected' ? 'text-emerald-600' : 'text-[#064B8E] dark:text-[#55B8F5]'
                            }`}
                          >
                            {stop.beatStatus === 'collected'
                              ? formatCurrency(stop.paidTodayAmount || stop.installmentAmount)
                              : formatCurrency(stop.expectedAmount)}
                          </p>
                        </div>
                      </div>

                      {/* Quick 1-Tap Field Outcome Buttons */}
                      <div className="grid grid-cols-4 gap-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => openPaymentForStop(stop)}
                          className="py-2 px-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black flex flex-col items-center justify-center gap-0.5 active:scale-95 transition"
                        >
                          <Banknote className="w-4 h-4" />
                          <span>{lang === 'ta' ? 'வசூல்' : 'Paid'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            const d = new Date();
                            d.setDate(d.getDate() + 1);
                            setPtpDate(formatDateForInput(d));
                            setPtpTime('17:00');
                            setPtpNote('');
                            setPtpStop(stop);
                          }}
                          className="py-2 px-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[11px] font-black flex flex-col items-center justify-center gap-0.5 active:scale-95 transition"
                        >
                          <Clock className="w-4 h-4" />
                          <span>{lang === 'ta' ? 'உறுதி' : 'Promise'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleQuickFieldLog(stop, 'shop_closed')}
                          className="py-2 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex flex-col items-center justify-center gap-0.5 active:scale-95 transition"
                        >
                          <Store className="w-4 h-4" />
                          <span>{lang === 'ta' ? 'மூடல்' : 'Closed'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleQuickFieldLog(stop, 'not_reachable')}
                          className="py-2 px-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold flex flex-col items-center justify-center gap-0.5 active:scale-95 transition"
                        >
                          <PhoneOff className="w-4 h-4" />
                          <span>{lang === 'ta' ? 'தொடர்பில்லா' : 'No Reply'}</span>
                        </button>
                      </div>

                      {/* Utility row: Call + WhatsApp + View */}
                      <div className="flex items-center justify-between text-[11px] pt-1">
                        <div className="flex items-center gap-2">
                          {stop.customerPhone && (
                            <>
                              <a
                                href={`tel:${stop.customerPhone}`}
                                className="px-2.5 py-1 rounded-lg bg-[#F3F9FF] text-[#0878D1] font-bold flex items-center gap-1"
                              >
                                <Phone className="w-3 h-3" />
                                <span>{stop.customerPhone}</span>
                              </a>
                              <button
                                type="button"
                                onClick={() => handleSendPtpWhatsApp(stop)}
                                className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-bold flex items-center gap-1"
                              >
                                <MessageCircle className="w-3 h-3" />
                                <span>WhatsApp</span>
                              </button>
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onViewLoan && onViewLoan(stop.loanId)}
                          className="font-bold text-[#647C95] hover:text-[#0878D1] flex items-center gap-0.5"
                        >
                          <span>{lang === 'ta' ? 'கடன் பார்' : 'Details'}</span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Promise-to-Pay Modal */}
      {ptpStop && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm"
          onClick={() => !ptpSaving && setPtpStop(null)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-3xl border border-[#D5E9FA] dark:border-slate-800 max-w-md w-full p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-black text-base text-[#183653] dark:text-white">
                  {lang === 'ta' ? 'உறுதியளித்த தேதி (Promise-to-Pay)' : 'Log Promise-to-Pay (PTP)'}
                </h3>
                <p className="text-xs text-[#647C95]">
                  {parseCustomerName(ptpStop.customerName).primary} · {ptpStop.loanNo}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPtpStop(null)}
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#647C95] hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSavePromise} className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-xs font-bold text-[#647C95] block mb-1">
                    {lang === 'ta' ? 'உறுதி தேதி' : 'Promised Date'}
                  </label>
                  <input
                    type="date"
                    required
                    value={ptpDate}
                    onChange={(e) => setPtpDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="text-xs font-bold text-[#647C95] block mb-1">
                    {lang === 'ta' ? 'நேரம்' : 'Time'}
                  </label>
                  <input
                    type="time"
                    value={ptpTime}
                    onChange={(e) => setPtpTime(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-[#647C95] block mb-1">
                  {lang === 'ta' ? 'குறிப்பு (விருப்பம்)' : 'Note (Optional)'}
                </label>
                <input
                  type="text"
                  value={ptpNote}
                  onChange={(e) => setPtpNote(e.target.value)}
                  placeholder={lang === 'ta' ? 'எ.கா: மாலை 5 மணிக்கு தருவதாகக் கூறினார்' : 'e.g. Will pay after 5 PM'}
                  className="w-full px-3 py-2 rounded-xl border border-[#D5E9FA] dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPtpStop(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#647C95]"
                >
                  {lang === 'ta' ? 'ரத்து' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={ptpSaving}
                  className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-black shadow-md"
                >
                  {ptpSaving ? 'Saving...' : lang === 'ta' ? 'உறுதியை சேமி' : 'Save Promise'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {payLoanItem && (
        <PaymentModal
          loanItem={payLoanItem}
          onClose={() => setPayLoanItem(null)}
          onSuccess={(payment) => {
            setPayLoanItem(null);
            if (payment) setReceiptPayment(payment);
            fetchBeatSheet();
          }}
        />
      )}

      {receiptPayment && (
        <ReceiptModal payment={receiptPayment} onClose={() => setReceiptPayment(null)} />
      )}
    </div>
  );
};

export default BeatSheet;
