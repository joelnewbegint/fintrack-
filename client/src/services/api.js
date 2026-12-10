import * as XLSX from 'xlsx';
import {
  initialCustomers,
  initialLoans,
  initialPayments,
  initialSettings,
  initialInvestments,
  initialExpenses,
} from './mockData';
import { addToSyncQueue, clearSyncQueue as clearIdbSyncQueue } from './offlineQueue';
import { initSyncManager, getSyncStatus, flushOfflineQueue, clearStuckSyncQueue } from './syncManager';
import { computeBorrowerTrustScore } from '../utils/trustScore';

// Local Storage helpers for offline / static mode (Firebase Hosting, Vercel, etc.)
const STORAGE_KEYS = {
  CUSTOMERS: 'fintrack_local_customers',
  LOANS: 'fintrack_local_loans',
  PAYMENTS: 'fintrack_local_payments',
  SETTINGS: 'fintrack_local_settings',
  INVESTMENTS: 'fintrack_local_investments',
  EXPENSES: 'fintrack_local_expenses',
};

// Safe Local Cache Helpers (Read-only fallback; NEVER automatically purged or wiped)
export const getLocalCounts = () => {
  const c = getStored(STORAGE_KEYS.CUSTOMERS, []);
  const l = getStored(STORAGE_KEYS.LOANS, []);
  const p = getStored(STORAGE_KEYS.PAYMENTS, []);
  const e = getStored(STORAGE_KEYS.EXPENSES, []);
  const i = getStored(STORAGE_KEYS.INVESTMENTS, []);
  return {
    customers: c.length,
    loans: l.length,
    payments: p.length,
    expenses: e.length,
    investments: i.length,
  };
};

const getStored = (key, fallback = []) => {
  try {
    const data = localStorage.getItem(key);
    if (!data) {
      if (fallback !== undefined) {
        localStorage.setItem(key, JSON.stringify(fallback));
      }
      return fallback;
    }
    return JSON.parse(data);
  } catch {
    return fallback;
  }
};

const setStored = (key, data) => {
  try {
    localStorage.setItem(key, JSON.stringify(data));
  } catch (err) {
    console.warn('LocalStorage save error:', err);
  }
};

const getHeaders = () => {
  let token = null;
  try {
    const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
    if (isRemembered) {
      token = localStorage.getItem('fintrack_token');
    }
    if (!token) {
      token = sessionStorage.getItem('fintrack_token');
    }
  } catch (e) {}

  const headers = {
    'Content-Type': 'application/json',
  };
  if (token && token.trim() && token !== 'undefined' && token !== 'null') {
    headers['Authorization'] = `Bearer ${token.trim()}`;
  }
  return headers;
};

/**
 * Resolves the active Backend Server API base URL:
 * 1. User manual override stored in localStorage (allows switching backend on any device!)
 * 2. Build-time Vite env variable (VITE_API_BASE_URL)
 * 3. Default to http://localhost:5000 if running on local dev machine
 * 4. Production Render cloud backend default: https://fintrack-backend.onrender.com
 */
export const getApiBaseUrl = () => {
  try {
    const userUrl =
      localStorage.getItem('fintrack_api_base_url') ||
      localStorage.getItem('fintrack_api_url');
    if (userUrl && userUrl.trim()) {
      return userUrl.trim().replace(/\/+$/, '');
    }
  } catch (e) {}

  const envUrl = import.meta.env.VITE_API_BASE_URL;
  if (envUrl && envUrl.trim() && !envUrl.includes('YOUR-API')) {
    return envUrl.trim().replace(/\/+$/, '');
  }

  // If local development machine, default to port 5000
  if (
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
  ) {
    return 'http://localhost:5000';
  }

  // Production Render cloud backend
  return 'https://fintrack-30zs.onrender.com';
};

export const setApiBaseUrl = (url) => {
  try {
    if (!url || !url.trim()) {
      localStorage.removeItem('fintrack_api_base_url');
      localStorage.removeItem('fintrack_api_url');
    } else {
      const cleanUrl = url.trim().replace(/\/+$/, '');
      localStorage.setItem('fintrack_api_base_url', cleanUrl);
      localStorage.setItem('fintrack_api_url', cleanUrl);
    }
    // Check connection immediately
    api.checkBackendHealth();
  } catch (e) {
    console.warn('Could not save API base URL to localStorage:', e);
  }
};

// High-speed in-memory GET deduplication & short-TTL cache (invalidated on every mutation)
const API_CACHE_TTL_MS = 8000;
const apiReadCache = new Map();
const apiInFlight = new Map();

export const clearApiReadCache = () => {
  apiReadCache.clear();
  apiInFlight.clear();
};

// Check if response is valid JSON; returns { ok: true, data } or { ok: false, error, isOffline }
const safeFetchJson = async (url, options = {}, isRetry = false) => {
  const { timeoutMs, skipCache, ...fetchOptions } = options;
  const method = (fetchOptions.method || 'GET').toUpperCase();

  const baseUrl = getApiBaseUrl();
  const fullUrl = url.startsWith('http') ? url : `${baseUrl}${url}`;
  const headers = { ...getHeaders(), ...(fetchOptions.headers || {}) };

  const isCacheableGet =
    method === 'GET' &&
    !skipCache &&
    !isRetry &&
    !fetchOptions.signal &&
    !url.includes('/api/health') &&
    !url.includes('/api/auth/') &&
    !url.includes('/api/backup') &&
    !url.includes('/api/sync/');

  const cacheKey = isCacheableGet ? `${headers.Authorization || 'anon'}::${fullUrl}` : '';

  if (method !== 'GET') {
    apiReadCache.clear();
  }

  if (isCacheableGet) {
    const cached = apiReadCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < API_CACHE_TTL_MS) {
      return cached.value;
    }
    const existingPromise = apiInFlight.get(cacheKey);
    if (existingPromise) {
      return existingPromise;
    }
  }

  const executeFetch = async () => {
    const effectiveTimeout = Number(timeoutMs) || (method === 'GET' ? 25000 : 45000);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      try {
        controller.abort(new Error(`Request timed out after ${Math.round(effectiveTimeout / 1000)}s`));
      } catch {
        controller.abort();
      }
    }, effectiveTimeout);

    try {
      const res = await fetch(fullUrl, {
        ...fetchOptions,
        headers,
        signal: fetchOptions.signal || controller.signal,
      });

      // Central Auth Interceptor: If 401 Unauthorized, attempt refresh once
      if (res.status === 401 && !isRetry && !url.includes('/api/auth/login') && !url.includes('/api/auth/refresh')) {
        clearTimeout(timeoutId);
        try {
          const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
          const currentToken = isRemembered
            ? localStorage.getItem('fintrack_token')
            : sessionStorage.getItem('fintrack_token');
          if (currentToken) {
            const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${currentToken}`,
              },
              body: JSON.stringify({ token: currentToken }),
            });
            const refreshData = await refreshRes.json();
            if (refreshRes.ok && refreshData.success && refreshData.token) {
              if (isRemembered) {
                localStorage.setItem('fintrack_token', refreshData.token);
                if (refreshData.user) {
                  localStorage.setItem('fintrack_user', JSON.stringify(refreshData.user));
                }
              } else {
                sessionStorage.setItem('fintrack_token', refreshData.token);
                if (refreshData.user) {
                  sessionStorage.setItem('fintrack_user', JSON.stringify(refreshData.user));
                }
              }
              // Retry the original request once with the new fresh token
              const retryHeaders = {
                ...(fetchOptions.headers || {}),
                'Content-Type': 'application/json',
                Authorization: `Bearer ${refreshData.token}`,
              };
              return await safeFetchJson(url, { ...fetchOptions, headers: retryHeaders }, true);
            }
          }
        } catch (refreshErr) {
          console.warn('Central API token refresh attempt note:', refreshErr);
        }

        // If refresh failed: notify app & return user-friendly message
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('fintrack:session-expired', {
              detail: { url, message: 'Your session has expired. Please log in again.' },
            })
          );
        }
        return {
          ok: false,
          status: 401,
          isAuthError: true,
          error: 'Your session has expired. Please log in again to continue.',
        };
      }

      const contentType = res.headers.get('content-type') || '';
      const text = await res.text();

      if (contentType.includes('application/json') || (text.trim().startsWith('{') && !text.includes('<!DOCTYPE'))) {
        const json = JSON.parse(text);
        if (res.ok && json.success !== false) {
          const out = { ok: true, data: json, status: res.status };
          if (isCacheableGet) {
            apiReadCache.set(cacheKey, { ts: Date.now(), value: out });
          }
          return out;
        }
        const detailedError =
          Array.isArray(json.errors) && json.errors.length > 0
            ? `${json.message || 'Validation failed'}: ${json.errors.map((e) => e.message).join(', ')}`
            : json.message;
        return {
          ok: false,
          error: detailedError || `Request failed with status ${res.status}`,
          status: res.status,
          isAuthError: res.status === 401,
        };
      }
      // Server returned HTML (e.g. Firebase static hosting or 404/502)
      return { ok: false, isHtml: true, isOffline: true, status: res.status };
    } catch (err) {
      const isAborted =
        err?.name === 'AbortError' ||
        controller.signal.aborted ||
        /aborted/i.test(err?.message || '');

      if (isAborted && !fetchOptions.signal?.aborted) {
        return {
          ok: false,
          isTimeout: true,
          isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
          error: `Request timed out after ${Math.round(effectiveTimeout / 1000)}s. Server may be waking up — please try again.`,
        };
      }

      return {
        ok: false,
        isOffline: true,
        error: isAborted
          ? 'Request was cancelled. Please try again.'
          : (err?.message || 'Network request failed'),
      };
    } finally {
      clearTimeout(timeoutId);
    }
  };

  if (isCacheableGet) {
    const promise = executeFetch().finally(() => {
      apiInFlight.delete(cacheKey);
    });
    apiInFlight.set(cacheKey, promise);
    return promise;
  }

  return executeFetch();
};

export const api = {
  // Dashboard
  getDashboardStats: async () => {
    const result = await safeFetchJson('/api/dashboard/stats', { headers: getHeaders() });
    if (result.ok) return result.data;

    // Fallback: Calculate from local store
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);

    const activeLoans = loans.filter((l) => l.status === 'active' || l.status === 'overdue');
    const completedLoans = loans.filter((l) => l.status === 'completed' || l.status === 'closed');
    const totalActiveCapital = activeLoans.reduce((sum, l) => sum + (l.principalAmount || l.principal || 0), 0);
    const totalBalance = activeLoans.reduce((sum, l) => sum + (l.balanceAmount || l.remainingBalance || 0), 0);

    // Helper to calculate interest/profit for any loan:
    // Handles upfront deduction loans (chargeAmount) and addon loans (totalRepayable - principal)
    const getLoanInterest = (l) => {
      if (Number(l.chargeAmount) > 0) return Number(l.chargeAmount);
      const rep = Number(l.totalRepayable || l.totalPayable || 0);
      const pr = Number(l.principalAmount || l.principal || 0);
      const disb = Number(l.disbursedAmount || 0);
      if (rep > pr) return rep - pr;
      if (disb > 0 && pr > disb) return pr - disb;
      if (Number(l.interestPercent) > 0 && pr > 0) return Math.round((pr * Number(l.interestPercent)) / 100);
      return 0;
    };

    // Active interest = expected interest currently sitting in active/running loans.
    // When a loan settles/completes, it leaves active loans, which automatically decreases activeInterest
    // and transfers into profitFromSettled!
    const activeInterest = activeLoans.reduce((sum, l) => sum + getLoanInterest(l), 0);

    // Total Settled Amount = sum of total repayments/settled amount across all completed loans
    const settledAmount = completedLoans.reduce((sum, l) => {
      const paid = Number(l.totalPaid || l.totalCollected || l.totalRepayable || l.totalPayable || 0);
      return sum + paid;
    }, 0);

    // Profit from Settled = realized profit from completed loans
    const profitFromSettled = completedLoans.reduce((sum, l) => sum + getLoanInterest(l), 0);

    const todayStr = new Date().toISOString().slice(0, 10);
    const todayPayments = payments.filter((p) => (p.paymentDate || '').startsWith(todayStr));
    const collectedToday = todayPayments.reduce((sum, p) => sum + (p.amount || 0), 0);

    const expectedToday = activeLoans.reduce((sum, l) => sum + (l.installmentAmount || 0), 0);
    const isInstExempt = (inst) => inst?.status === 'holiday' || inst?.status === 'leave' || inst?.status === 'missed';
    const isInstPayable = (inst) => inst && inst.status !== 'paid' && !isInstExempt(inst);
    const getEffDueStr = (inst) => {
      const raw = inst?.rescheduled_due_date || inst?.dueDate;
      return raw ? String(raw).slice(0, 10) : '';
    };

    let fallbackTotalDue = 0;
    let fallbackOverdueCount = 0;
    let fallbackNextCollection = null;
    const todayDueFormatted = [];
    const derivedOverdueLoans = [];

    activeLoans.forEach((l) => {
      let hasOverdueInst = false;
      const sched = Array.isArray(l.schedule) ? l.schedule : [];
      if (sched.length > 0) {
        sched.forEach((inst) => {
          if (!isInstPayable(inst)) return;
          const effStr = getEffDueStr(inst);
          const pendingAmt = Math.max(0, (Number(inst.amount) || 0) - (Number(inst.paidAmount) || 0));
          const isOver = effStr && effStr < todayStr;
          const isToday = effStr === todayStr;

          if (!isOver && pendingAmt > 0 && effStr) {
            if (!fallbackNextCollection || effStr < String(fallbackNextCollection.dueDate).slice(0, 10)) {
              fallbackNextCollection = {
                loanId: l._id,
                loanNo: l.loanNo,
                customerName: l.customerName,
                installmentNo: inst.installmentNo,
                dueDate: inst.rescheduled_due_date || inst.dueDate,
                amount: pendingAmt,
              };
            }
          }
          if (isOver) {
            hasOverdueInst = true;
            fallbackOverdueCount += 1;
          }
          if (isToday || isOver) {
            fallbackTotalDue += pendingAmt;
            todayDueFormatted.push({
              loanId: l._id,
              loanNo: l.loanNo,
              customerName: l.customerName,
              customerPhone: l.customerPhone,
              customerArea: l.area,
              installmentNo: inst.installmentNo,
              installmentAmount: inst.amount || l.installmentAmount,
              dueAmount: pendingAmt,
              financeType: l.financeType || 'daily',
              status: inst.status,
              isOverdue: isOver,
              dueDate: inst.rescheduled_due_date || inst.dueDate,
            });
          }
        });
      } else {
        fallbackTotalDue += Number(l.installmentAmount) || 0;
        if ((l.overdueDays || 0) > 0) {
          hasOverdueInst = true;
          fallbackOverdueCount += 1;
        }
        todayDueFormatted.push({
          loanId: l._id,
          loanNo: l.loanNo,
          customerName: l.customerName,
          customerPhone: l.customerPhone,
          customerArea: l.area,
          installmentAmount: l.installmentAmount,
          dueAmount: l.installmentAmount,
          financeType: l.financeType || 'daily',
          status: l.status,
          isOverdue: (l.overdueDays || 0) > 0,
          isPaidToday: todayPayments.some((p) => p.loanId === l._id),
          dueDate: new Date().toISOString(),
        });
      }
      if (hasOverdueInst) derivedOverdueLoans.push(l);
    });

    const overdueLoans = derivedOverdueLoans;
    const overdueAmount = overdueLoans.reduce((sum, l) => sum + (l.installmentAmount || 0) * (l.overdueDays || 1), 0);

    const expenses = getStored(STORAGE_KEYS.EXPENSES, initialExpenses);
    const totalExpenses = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
    const todayExpenses = expenses
      .filter((e) => (e.date || '').startsWith(todayStr))
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

    const totalGrossCollected = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
    const netCollected = Math.max(0, totalGrossCollected - totalExpenses);

    // Build Daily Collections Breakdown (joining payments & daily expenses)
    const dailyMap = {};
    payments.forEach((p) => {
      const d = (p.paymentDate || p.date || todayStr).slice(0, 10);
      if (!dailyMap[d]) {
        dailyMap[d] = {
          date: d,
          totalCollected: 0,
          receiptsCount: 0,
          cashAmount: 0,
          upiAmount: 0,
          dailyScheme: 0,
          weeklyScheme: 0,
          monthlyScheme: 0,
          expenses: 0,
          netCollected: 0,
        };
      }
      const amt = Number(p.amount) || 0;
      dailyMap[d].totalCollected += amt;
      dailyMap[d].receiptsCount += 1;
      const mode = (p.paymentMode || p.mode || 'cash').toLowerCase();
      if (mode === 'cash') dailyMap[d].cashAmount += amt;
      else dailyMap[d].upiAmount += amt;

      const targetLoan = loans.find((l) => l._id === (p.loanId?._id || p.loanId));
      const scheme = (targetLoan?.financeType || 'daily').toLowerCase();
      if (scheme === 'daily') dailyMap[d].dailyScheme += amt;
      else if (scheme === 'weekly') dailyMap[d].weeklyScheme += amt;
      else if (scheme === 'monthly') dailyMap[d].monthlyScheme += amt;
    });

    expenses.forEach((e) => {
      const d = (e.date || todayStr).slice(0, 10);
      if (!dailyMap[d]) {
        dailyMap[d] = {
          date: d,
          totalCollected: 0,
          receiptsCount: 0,
          cashAmount: 0,
          upiAmount: 0,
          dailyScheme: 0,
          weeklyScheme: 0,
          monthlyScheme: 0,
          expenses: 0,
          netCollected: 0,
        };
      }
      dailyMap[d].expenses += Number(e.amount) || 0;
    });

    const dailyCollectionBreakdown = Object.values(dailyMap)
      .map((row) => ({
        ...row,
        netCollected: Math.max(0, row.totalCollected - row.expenses),
      }))
      .sort((a, b) => new Date(b.date) - new Date(a.date));

    // Compute Finance Types breakdown (Daily Thandal, Weekly, Monthly)
    const financeTypesMap = {
      daily: { type: 'daily', title: 'Daily Thandal (தினசரி)', activeLoans: 0, lent: 0, collected: 0, pending: 0, count: 0 },
      weekly: { type: 'weekly', title: 'Weekly Finance (வாரத்தவணை)', activeLoans: 0, lent: 0, collected: 0, pending: 0, count: 0 },
      monthly: { type: 'monthly', title: 'Monthly Finance (மாதத்தவணை)', activeLoans: 0, lent: 0, collected: 0, pending: 0, count: 0 },
    };

    loans.forEach((l) => {
      const type = (l.financeType || 'daily').toLowerCase();
      const target = financeTypesMap[type] || financeTypesMap.daily;
      target.count += 1;
      const rem = Number(l.balanceAmount != null ? l.balanceAmount : l.remainingBalance) || 0;
      const isActive = l.status === 'active' || l.status === 'overdue' || rem > 0;
      if (isActive) {
        target.activeLoans += 1;
      }
      const lent = Number(l.principalAmount || l.principal || 0);
      const collected = Number(l.totalPaid || l.totalCollected || 0);
      const pending = rem > 0 ? rem : Math.max(0, (l.totalRepayable || l.totalPayable || lent) - collected);
      target.lent += lent;
      target.collected += collected;
      target.pending += pending;
    });

    const localInvestments = getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments);
    let totalInvested = 0;
    let totalReturned = 0;
    localInvestments.forEach((inv) => {
      totalInvested += Number(inv.amount || 0);
      totalReturned += Number(inv.totalReturned || 0);
    });
    const activeWorkingCapital = Math.max(0, totalInvested - totalReturned);

    let lentFromInvestment = 0;
    let disbursedFromInvestment = 0;
    let investmentLoansCount = 0;
    let lentFromHandCash = 0;
    let disbursedFromHandCash = 0;
    let handCashLoansCount = 0;
    loans.forEach((l) => {
      const pr = Number(l.principalAmount || l.principal || 0);
      const disb = Number(l.disbursedAmount != null ? l.disbursedAmount : pr);
      if (l.fundingSource === 'hand_cash') {
        lentFromHandCash += pr;
        disbursedFromHandCash += disb;
        handCashLoansCount += 1;
      } else {
        lentFromInvestment += pr;
        disbursedFromInvestment += disb;
        investmentLoansCount += 1;
      }
    });

    const availableInvestment = Math.max(0, activeWorkingCapital - lentFromInvestment);
    const netHandCash = Math.max(0, totalGrossCollected - lentFromHandCash - totalExpenses);
    const netAvailableCapital = Math.max(
      0,
      activeWorkingCapital + totalGrossCollected - (totalActiveCapital + totalExpenses)
    );

    const expCatMap = {};
    expenses.forEach((e) => {
      const cat = e.category || 'miscellaneous';
      if (!expCatMap[cat]) expCatMap[cat] = { category: cat, total: 0, count: 0 };
      expCatMap[cat].total += Number(e.amount) || 0;
      expCatMap[cat].count += 1;
    });
    const expenseByCategory = Object.values(expCatMap).sort((a, b) => b.total - a.total);
    const sortedExpenses = [...expenses].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));

    return {
      success: true,
      cards: {
        totalInvested,
        activeWorkingCapital,
        availableInvestment,
        netAvailableCapital,
        netHandCash,
        lentFromInvestment,
        disbursedFromInvestment,
        investmentLoansCount,
        lentFromHandCash,
        disbursedFromHandCash,
        handCashLoansCount,
        totalLent: totalActiveCapital,
        totalCollected: totalGrossCollected,
        totalExpenses,
        netCollected,
        todayExpenses,
        totalOutstanding: totalBalance,
        activeInterest,
        settledAmount,
        profitFromSettled,
        profitEarned: profitFromSettled,
        totalLoans: loans.length,
        activeLoans: activeLoans.length,
        overdueLoans: overdueLoans.length,
        completedLoans: completedLoans.length,
        totalDue: fallbackTotalDue,
      },
      todayStats: {
        collectedToday,
        todayPaymentsCount: todayPayments.length,
        dueCount: todayDueFormatted.length,
        totalDue: fallbackTotalDue,
        overdueCount: fallbackOverdueCount,
        overdueLoansCount: overdueLoans.length,
        nextCollection: fallbackNextCollection,
      },
      financeTypes: financeTypesMap,
      financeTypeSplit: [
        { name: 'Daily (தினசரி)', key: 'daily', value: financeTypesMap.daily.lent, count: financeTypesMap.daily.activeLoans, color: '#f59e0b' },
        { name: 'Weekly (வாரத்தவணை)', key: 'weekly', value: financeTypesMap.weekly.lent, count: financeTypesMap.weekly.activeLoans, color: '#3b82f6' },
        { name: 'Monthly (மாதத்தவணை)', key: 'monthly', value: financeTypesMap.monthly.lent, count: financeTypesMap.monthly.activeLoans, color: '#10b981' },
      ],
      todayDueList: todayDueFormatted,
      expenseBreakdown: {
        totalExpenses,
        todayExpenses,
        byCategory: expenseByCategory,
        items: sortedExpenses,
      },
      overdueLoans: overdueLoans.map((l) => ({
        _id: l._id,
        loanNo: l.loanNo,
        customerId: {
          name: l.customerName,
          phone: l.customerPhone,
          area: l.area,
        },
        remainingBalance: l.balanceAmount,
        installmentAmount: l.installmentAmount,
        overdueDays: l.overdueDays || 3,
        financeType: l.financeType || 'daily',
        status: 'overdue',
      })),
      completedTodayList: todayPayments,
      completedLoansList: completedLoans.map((l) => ({
        _id: l._id,
        loanNo: l.loanNo,
        customerName: l.customerName,
        customerPhone: l.customerPhone,
        area: l.area,
        customerId: {
          name: l.customerName,
          phone: l.customerPhone,
          area: l.area,
        },
        principal: l.principalAmount || l.principal || 0,
        totalPayable: l.totalRepayable || l.totalPayable || 0,
        totalCollected: l.totalPaid || l.totalCollected || l.totalRepayable || 0,
        remainingBalance: 0,
        financeType: l.financeType || 'daily',
        status: 'completed',
        profit: getLoanInterest(l),
        settledDate: l.settledDate || l.endDate || new Date().toISOString(),
      })),
      dailyCollectionBreakdown,
      stats: {
        activeLoansCount: activeLoans.length,
        totalActiveCapital,
        totalOutstanding: totalBalance,
        collectedToday,
        expectedToday,
        collectionEfficiency: expectedToday > 0 ? Math.min(100, Math.round((collectedToday / expectedToday) * 100)) : 100,
        overdueCount: overdueLoans.length,
        overdueAmount,
        totalCustomers: customers.length,
        recentCollections: payments.slice(0, 5),
        todayDueList: todayDueFormatted,
      },
    };
  },

  // Cross-Module Risk Radar (Loans <-> EMI + Guarantor Exposure)
  checkRiskRadar: async (params = {}) => {
    const result = await safeFetchJson('/api/customers/risk-radar', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(params),
    });

    if (result.ok && result.data?.success) {
      return result.data;
    }

    // Local fallback when offline
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const normPhone = (p) => {
      const d = String(p || '').replace(/\D/g, '');
      return d.length >= 10 ? d.slice(-10) : d;
    };
    const targetPhone = normPhone(params.phone);
    const gPhone = normPhone(params.guarantorPhone);
    const matchedLoans = loans.filter((l) => {
      const st = String(l.status || '').toLowerCase();
      if (!['active', 'overdue', 'defaulted'].includes(st)) return false;
      const cid = String(l.customerId?._id || l.customerId || '');
      return (
        (params.customerId && cid === String(params.customerId)) ||
        (targetPhone && normPhone(l.customerPhone) === targetPhone)
      );
    });
    const backedCustomers = gPhone
      ? customers.filter((c) => normPhone(c.guarantor?.phone) === gPhone && String(c._id) !== String(params.customerId || ''))
      : [];
    const backedIds = new Set(backedCustomers.map((c) => String(c._id)));
    const backedLoans = loans.filter(
      (l) =>
        backedIds.has(String(l.customerId?._id || l.customerId || '')) &&
        ['active', 'overdue', 'defaulted'].includes(String(l.status || '').toLowerCase())
    );
    const warnings = [];
    const overdueCount = matchedLoans.filter((l) => ['overdue', 'defaulted'].includes(l.status)).length;
    if (overdueCount > 0) {
      warnings.push({
        code: 'SAME_MODULE_OVERDUE',
        severity: 'critical',
        title: `${overdueCount} Overdue account(s) already active`,
        titleTa: `ஏற்கனவே ${overdueCount} கடன் நிலுவையில் உள்ளது`,
        detail: `Outstanding ₹${matchedLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0).toLocaleString('en-IN')}`,
      });
    }
    if (backedLoans.length >= 2) {
      warnings.push({
        code: 'GUARANTOR_OVERLOADED',
        severity: 'high',
        title: `Guarantor already backs ${backedLoans.length} active loan(s)`,
        titleTa: `உத்தரவாததாரர் ஏற்கனவே ${backedLoans.length} கடன்களுக்கு பொறுப்பேற்றுள்ளார்`,
        detail: `Exposure ₹${backedLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0).toLocaleString('en-IN')}`,
      });
    }
    return {
      success: true,
      riskLevel: warnings.some((w) => w.severity === 'critical') ? 'critical' : warnings.length > 0 ? 'high' : 'low',
      warnings,
      borrowerExposure: {
        loansActiveCount: matchedLoans.length,
        loansOverdueCount: overdueCount,
        loansOutstanding: matchedLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0),
        emiActiveCount: 0,
        emiOverdueCount: 0,
        emiOutstanding: 0,
        totalOutstanding: matchedLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0),
        matchedAccounts: matchedLoans.map((l) => ({
          module: 'loans',
          refNo: l.loanNo,
          customerName: l.customerName,
          subLabel: l.financeType,
          remainingBalance: Number(l.remainingBalance) || 0,
          status: l.status,
        })),
      },
      guarantorExposure: {
        guarantorPhone: gPhone,
        backedBorrowersCount: backedCustomers.length,
        activeGuaranteedLoans: backedLoans.length,
        overdueGuaranteedLoans: backedLoans.filter((l) => l.status === 'overdue').length,
        totalGuaranteedExposure: backedLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0),
        isGuarantorSelfOverdue: false,
        backedAccounts: [],
      },
    };
  },

  // Customers
  getCustomers: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const result = await safeFetchJson(`/api/customers?${query}`, { headers: getHeaders() });
    if (result.ok && result.data && Array.isArray(result.data.customers)) {
      // Only cache full customer list to prevent filtered queries from truncating master local storage
      const hasFilter = Boolean(params.search || (params.area && params.area !== 'all') || (params.status && params.status !== 'all'));
      if (!hasFilter) {
        setStored(STORAGE_KEYS.CUSTOMERS, result.data.customers);
      }
      return result.data;
    }

    let customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);

    // Compute active loans count, total loans count, and total outstanding for each customer
    const loanMap = {};
    const unlinkedLoanMap = {};

    loans.forEach((loan) => {
      const cid = String(loan.customerId?._id || loan.customerId || '');
      const pClean = (loan.customerPhone || '').replace(/[^0-9]/g, '');
      const nClean = (loan.customerName || '').toLowerCase().split('(')[0].trim().replace(/[^a-z0-9]/g, '');

      const applyToBucket = (bucket) => {
        bucket.totalLoansCount += 1;
        bucket.loans.push(loan);
        const status = loan.status;
        const rem = Number(loan.remainingBalance != null ? loan.remainingBalance : loan.balanceAmount) || 0;
        if (status === 'active' || status === 'overdue' || rem > 0) {
          bucket.activeLoanCount += 1;
          bucket.totalOutstanding += rem;
        }
        const type = loan.financeType || 'daily';
        if (!bucket.types.includes(type)) {
          bucket.types.push(type);
        }
      };

      if (cid) {
        if (!loanMap[cid]) {
          loanMap[cid] = { activeLoanCount: 0, totalOutstanding: 0, totalLoansCount: 0, types: [], loans: [] };
        }
        applyToBucket(loanMap[cid]);
      } else if (pClean && nClean) {
        // Fallback ONLY for loans without a customerId
        const key = `${pClean}_${nClean}`;
        if (!unlinkedLoanMap[key]) {
          unlinkedLoanMap[key] = { activeLoanCount: 0, totalOutstanding: 0, totalLoansCount: 0, types: [], loans: [] };
        }
        applyToBucket(unlinkedLoanMap[key]);
      }
    });

    customers = customers.map((c) => {
      const pClean = (c.phone || '').replace(/[^0-9]/g, '');
      const nClean = (c.name || '').toLowerCase().split('(')[0].trim().replace(/[^a-z0-9]/g, '');

      // Check ID first
      let stats = loanMap[String(c._id)] || (c.clientId ? loanMap[String(c.clientId)] : null);
      if ((!stats || stats.totalLoansCount === 0) && pClean && nClean) {
        stats = unlinkedLoanMap[`${pClean}_${nClean}`];
      }

      stats = stats || {
        activeLoanCount: 0,
        totalOutstanding: 0,
        totalLoansCount: 0,
        types: [],
        loans: [],
      };

      const { loans: custLoans, ...summaryStats } = stats;
      const trustScore = computeBorrowerTrustScore({ loans: custLoans || [] });

      return {
        ...c,
        ...summaryStats,
        trustScore,
      };
    });

    const allAreas = Array.from(new Set(customers.map((c) => c.area).filter(Boolean)));

    if (params.area && params.area !== 'all') {
      customers = customers.filter((c) => c.area === params.area);
    }

    if (params.search) {
      const q = params.search.toLowerCase();
      customers = customers.filter(
        (c) =>
          (c.name && c.name.toLowerCase().includes(q)) ||
          (c.phone && c.phone.includes(q)) ||
          (c.area && c.area.toLowerCase().includes(q))
      );
    }
    return { success: true, count: customers.length, areas: allAreas, customers };
  },

  getCustomerById: async (id) => {
    const result = await safeFetchJson(`/api/customers/${id}`, { headers: getHeaders() });
    if (result.ok && result.data) return result.data;

    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const customer = customers.find((c) => String(c._id) === String(id));
    let loans = getStored(STORAGE_KEYS.LOANS, initialLoans).filter(
      (l) => String(l.customerId?._id || l.customerId) === String(id)
    );
    let payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments).filter(
      (p) => String(p.customerId?._id || p.customerId) === String(id)
    );

    // Name fallback for loans/payments if not linked by ID
    if (customer) {
      const cSimple = (customer.name || '').toLowerCase().split('(')[0].trim();
      if (loans.length === 0 && cSimple) {
        loans = getStored(STORAGE_KEYS.LOANS, initialLoans).filter(
          (l) =>
            !l.customerId &&
            ((l.notes && l.notes.toLowerCase().includes(cSimple)) ||
              (l.customerName && l.customerName.toLowerCase().includes(cSimple)))
        );
      }
      if (payments.length === 0 && cSimple) {
        payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments).filter(
          (p) => p.notes && p.notes.toLowerCase().includes(cSimple)
        );
      }
    }

    return { success: true, customer, loans, payments };
  },

  createCustomer: async (customerData) => {
    const clientId = customerData.clientId || customerData._id || customerData.id || `cust_${Date.now()}`;
    const payload = { ...customerData, clientId };

    const result = await safeFetchJson('/api/customers', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });

    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const savedCustomer =
      result.ok && result.data?.customer
        ? result.data.customer
        : { ...payload, _id: clientId, createdAt: new Date().toISOString() };

    const existingIdx = customers.findIndex(
      (c) => c._id === savedCustomer._id || (c.clientId && c.clientId === savedCustomer.clientId)
    );
    if (existingIdx !== -1) {
      customers[existingIdx] = savedCustomer;
    } else {
      customers.unshift(savedCustomer);
    }
    setStored(STORAGE_KEYS.CUSTOMERS, customers);

    if (!result.ok) {
      await addToSyncQueue({
        endpoint: '/api/customers',
        method: 'POST',
        data: savedCustomer,
        clientId,
      });
    }

    return { success: true, customer: savedCustomer, isOffline: !result.ok };
  },

  updateCustomer: async (id, customerData) => {
    const result = await safeFetchJson(`/api/customers/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(customerData),
    });

    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const index = customers.findIndex((c) => c._id === id || c.clientId === id);
    const updated = result.ok && result.data?.customer ? result.data.customer : { ...(customers[index] || {}), ...customerData };

    if (index !== -1) {
      customers[index] = updated;
      setStored(STORAGE_KEYS.CUSTOMERS, customers);
    }

    if (!result.ok) {
      await addToSyncQueue({
        endpoint: `/api/customers/${id}`,
        method: 'PUT',
        data: customerData,
        clientId: id,
      });
    }

    return { success: true, customer: updated, isOffline: !result.ok };
  },

  deleteCustomer: async (id) => {
    const result = await safeFetchJson(`/api/customers/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });

    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const filtered = customers.filter((c) => c._id !== id && c.clientId !== id);
    setStored(STORAGE_KEYS.CUSTOMERS, filtered);

    if (!result.ok) {
      await addToSyncQueue({
        endpoint: `/api/customers/${id}`,
        method: 'DELETE',
        data: {},
        clientId: id,
      });
    }

    return { success: true };
  },

  // Loans
  getLoans: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const result = await safeFetchJson(`/api/loans?${query}`, { headers: getHeaders() });
    if (result.ok && result.data && Array.isArray(result.data.loans)) {
      // Only cache full loans list to prevent filtered queries from truncating master local storage
      const hasFilter = Boolean(params.search || (params.financeType && params.financeType !== 'all') || (params.status && params.status !== 'all') || params.customerId || params.excludeClosed || params.view);
      if (!hasFilter) {
        setStored(STORAGE_KEYS.LOANS, result.data.loans);
      }
      return result.data;
    }

    let loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const customerMap = {};
    const customerNameMap = {};

    [...initialCustomers, ...customers].forEach((c) => {
      customerMap[String(c._id)] = c;
      const simple = (c.name || '').toLowerCase().split('(')[0].trim();
      if (simple) customerNameMap[simple] = c;
    });

    loans = loans.map((l) => {
      let cust = l.customerId;
      const rawCid = typeof cust === 'object' && cust !== null ? String(cust._id || '') : String(cust || '');

      // Resolve customer if missing or just an ID
      if (!cust || typeof cust !== 'object' || !cust.name) {
        if (rawCid && customerMap[rawCid]) {
          cust = customerMap[rawCid];
        } else if (l.notes) {
          for (const [key, val] of Object.entries(customerNameMap)) {
            if (l.notes.toLowerCase().includes(key)) {
              cust = val;
              break;
            }
          }
        }
      }

      const cName = (typeof cust === 'object' && cust ? cust.name : '') || l.customerName || 'Borrower';
      const cPhone = (typeof cust === 'object' && cust ? cust.phone : '') || l.customerPhone || '';
      const cArea = (typeof cust === 'object' && cust ? cust.area : '') || l.customerArea || '';

      const enrichedCust =
        typeof cust === 'object' && cust
          ? { ...cust, name: cName, phone: cPhone, area: cArea }
          : { _id: rawCid, name: cName, phone: cPhone, area: cArea };

      return {
        ...l,
        customerId: enrichedCust,
        customerName: cName,
        customerPhone: cPhone,
        customerArea: cArea,
        remainingBalance: Number(l.remainingBalance != null ? l.remainingBalance : l.balanceAmount) || 0,
      };
    });

    if (params.view === 'closed' || params.status === 'closed' || params.status === 'completed') {
      loans = loans.filter((l) => l.status === 'completed' || l.status === 'closed' || (l.remainingBalance != null && l.remainingBalance <= 0));
    } else if (params.excludeClosed === 'true' || params.excludeClosed === true || params.view === 'active' || params.status === 'active') {
      loans = loans.filter((l) => l.status !== 'completed' && l.status !== 'closed' && (l.remainingBalance != null ? l.remainingBalance > 0 : true));
    } else if (params.status && params.status !== 'all') {
      loans = loans.filter((l) => l.status === params.status);
    }

    if (params.financeType && params.financeType !== 'all') {
      loans = loans.filter((l) => l.financeType === params.financeType);
    }
    if (params.search) {
      const q = params.search.toLowerCase();
      loans = loans.filter(
        (l) =>
          (l.loanNo && l.loanNo.toLowerCase().includes(q)) ||
          (l.customerName && l.customerName.toLowerCase().includes(q)) ||
          (l.customerId?.name && l.customerId.name.toLowerCase().includes(q)) ||
          (l.customerPhone && l.customerPhone.includes(q))
      );
    }
    return { success: true, count: loans.length, loans };
  },

  getLoanSummary: async (type = 'daily') => {
    const result = await safeFetchJson(`/api/loans/summary?type=${type}`, { headers: getHeaders() });
    if (result.ok && result.data && result.data.summary) {
      try {
        localStorage.setItem(`fintrack_summary_${type}`, JSON.stringify(result.data));
      } catch (e) {}
      return result.data;
    }

    // Offline computation fallback
    const rawCache = localStorage.getItem(`fintrack_summary_${type}`);
    if (rawCache) {
      try { return JSON.parse(rawCache); } catch (e) {}
    }

    const loansRes = await api.getLoans({});
    const allLoans = Array.isArray(loansRes?.loans) ? loansRes.loans : [];
    const typeLoans = allLoans.filter((l) => !type || type === 'all' || l.financeType === type);

    const computeLoanInterest = (l) => {
      if (Number(l.chargeAmount) > 0) return Number(l.chargeAmount);
      const pr = Number(l.principal || 0);
      const pay = Number(l.totalPayable || 0);
      if (pay > pr) return pay - pr;
      const disb = Number(l.disbursedAmount || 0);
      if (disb > 0 && pr > disb) return pr - disb;
      if (Number(l.interestPercent) > 0 && pr > 0) return Math.round((pr * Number(l.interestPercent)) / 100);
      return 0;
    };

    const computeLoanProfit = (l) => {
      const isClosed = l.status === 'completed' || l.status === 'closed' || (l.remainingBalance != null && Number(l.remainingBalance) <= 0);
      const interest = computeLoanInterest(l);
      const col = Number(l.totalCollected || 0);
      const pay = Number(l.totalPayable || l.principal || 0);

      if (isClosed) {
        if (Number(l.profit) > 0) return Number(l.profit);
        if (Number(l.chargeAmount) > 0) return Number(l.chargeAmount);
        return interest;
      }

      if (col <= 0) return 0;
      if (pay > 0 && interest > 0) {
        return Math.min(interest, Math.round((col / pay) * interest));
      }
      return 0;
    };

    const loansWithCalc = typeLoans.map((l) => {
      const isClosed = l.status === 'completed' || l.status === 'closed' || (l.remainingBalance != null && l.remainingBalance <= 0);
      return {
        ...l,
        computedInterest: computeLoanInterest(l),
        computedProfit: computeLoanProfit(l),
        isClosed,
        isActive: !isClosed,
      };
    });

    const activeLoans = loansWithCalc.filter((l) => l.isActive);
    const closedLoans = loansWithCalc.filter((l) => l.isClosed);

    const totalLoanAmount = loansWithCalc.reduce((a, b) => a + (Number(b.principal) || 0), 0);
    const totalInterest = loansWithCalc.reduce((a, b) => a + (Number(b.computedInterest) || 0), 0);
    const totalProfit = loansWithCalc.reduce((a, b) => a + (Number(b.computedProfit) || 0), 0);
    const totalCollected = loansWithCalc.reduce((a, b) => a + (Number(b.totalCollected) || 0), 0);
    const outstandingBalance = activeLoans.reduce((a, b) => a + Math.max(0, Number(b.remainingBalance) || 0), 0);

    const summary = {
      financeType: type,
      totalLoanAmount,
      totalInterest,
      totalProfit,
      totalCollected,
      outstandingBalance,
      activeLoansCount: activeLoans.length,
      closedLoansCount: closedLoans.length,
      totalLoansCount: loansWithCalc.length,
    };

    const breakdowns = {
      loanAmount: loansWithCalc.map(l => ({ loanNo: l.loanNo, customerName: l.customerId?.name || l.customerName, phone: l.customerId?.phone, area: l.customerId?.area, principal: Number(l.principal) || 0, status: l.status, isActive: l.isActive })),
      interest: loansWithCalc.map(l => ({ loanNo: l.loanNo, customerName: l.customerId?.name || l.customerName, phone: l.customerId?.phone, area: l.customerId?.area, principal: Number(l.principal) || 0, interest: Number(l.computedInterest) || 0, status: l.status, isActive: l.isActive })),
      profit: loansWithCalc.map(l => ({ loanNo: l.loanNo, customerName: l.customerId?.name || l.customerName, phone: l.customerId?.phone, area: l.customerId?.area, profit: Number(l.computedProfit) || 0, totalCollected: Number(l.totalCollected) || 0, status: l.status, isActive: l.isActive })),
      collected: loansWithCalc.filter(l => Number(l.totalCollected) > 0).map(l => ({ loanNo: l.loanNo, customerName: l.customerId?.name || l.customerName, phone: l.customerId?.phone, area: l.customerId?.area, totalCollected: Number(l.totalCollected) || 0, totalPayable: Number(l.totalPayable) || 0, status: l.status, isActive: l.isActive })),
      outstanding: activeLoans.map(l => ({ loanNo: l.loanNo, customerName: l.customerId?.name || l.customerName, phone: l.customerId?.phone, area: l.customerId?.area, remainingBalance: Number(l.remainingBalance) || 0, totalPayable: Number(l.totalPayable) || 0, status: l.status })),
      active: activeLoans,
    };

    return { success: true, summary, breakdowns, activeLoans, closedLoans };
  },

  getLoanOverallSummary: async () => {
    const result = await safeFetchJson('/api/loans/summary/overall', { headers: getHeaders() });
    if (result.ok && result.data && result.data.overall) {
      try {
        localStorage.setItem('fintrack_summary_overall', JSON.stringify(result.data));
      } catch (e) {}
      return result.data;
    }

    const rawCache = localStorage.getItem('fintrack_summary_overall');
    if (rawCache) {
      try { return JSON.parse(rawCache); } catch (e) {}
    }

    const daily = await api.getLoanSummary('daily');
    const weekly = await api.getLoanSummary('weekly');
    const monthly = await api.getLoanSummary('monthly');

    const byType = {
      daily: daily.summary,
      weekly: weekly.summary,
      monthly: monthly.summary,
    };

    const overall = {
      totalLoanAmount: byType.daily.totalLoanAmount + byType.weekly.totalLoanAmount + byType.monthly.totalLoanAmount,
      totalInterest: byType.daily.totalInterest + byType.weekly.totalInterest + byType.monthly.totalInterest,
      totalProfit: byType.daily.totalProfit + byType.weekly.totalProfit + byType.monthly.totalProfit,
      totalCollected: byType.daily.totalCollected + byType.weekly.totalCollected + byType.monthly.totalCollected,
      outstandingBalance: byType.daily.outstandingBalance + byType.weekly.outstandingBalance + byType.monthly.outstandingBalance,
      activeLoansCount: byType.daily.activeLoansCount + byType.weekly.activeLoansCount + byType.monthly.activeLoansCount,
      closedLoansCount: byType.daily.closedLoansCount + byType.weekly.closedLoansCount + byType.monthly.closedLoansCount,
      totalLoansCount: byType.daily.totalLoansCount + byType.weekly.totalLoansCount + byType.monthly.totalLoansCount,
    };

    return {
      success: true,
      overall,
      byType,
      activeLoans: [...(daily.activeLoans || []), ...(weekly.activeLoans || []), ...(monthly.activeLoans || [])],
      closedLoans: [...(daily.closedLoans || []), ...(weekly.closedLoans || []), ...(monthly.closedLoans || [])],
    };
  },

  getLoanById: async (id) => {
    const result = await safeFetchJson(`/api/loans/${id}`, { headers: getHeaders() });
    if (result.ok && result.data) {
      if (result.data.loan) {
        const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
        const idx = loans.findIndex(
          (l) => String(l._id) === String(result.data.loan._id) || String(l._id) === String(id)
        );
        if (idx !== -1) {
          loans[idx] = { ...loans[idx], ...result.data.loan };
          setStored(STORAGE_KEYS.LOANS, loans);
        }
      }
      return result.data;
    }

    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const customerMap = {};
    const customerNameMap = {};

    [...initialCustomers, ...customers].forEach((c) => {
      customerMap[String(c._id)] = c;
      const simple = (c.name || '').toLowerCase().split('(')[0].trim();
      if (simple) customerNameMap[simple] = c;
    });

    let loan = loans.find((l) => String(l._id) === String(id));
    if (loan) {
      let cust = loan.customerId;
      const rawCid = typeof cust === 'object' && cust !== null ? String(cust._id || '') : String(cust || '');

      if (!cust || typeof cust !== 'object' || !cust.name) {
        if (rawCid && customerMap[rawCid]) {
          cust = customerMap[rawCid];
        } else if (loan.notes) {
          for (const [key, val] of Object.entries(customerNameMap)) {
            if (loan.notes.toLowerCase().includes(key)) {
              cust = val;
              break;
            }
          }
        }
      }

      const cName = (typeof cust === 'object' && cust ? cust.name : '') || loan.customerName || 'Borrower';
      const cPhone = (typeof cust === 'object' && cust ? cust.phone : '') || loan.customerPhone || '';
      const cArea = (typeof cust === 'object' && cust ? cust.area : '') || loan.customerArea || '';

      const enrichedCust =
        typeof cust === 'object' && cust
          ? { ...cust, name: cName, phone: cPhone, area: cArea }
          : { _id: rawCid, name: cName, phone: cPhone, area: cArea };

      loan = {
        ...loan,
        customerId: enrichedCust,
        customerName: cName,
        customerPhone: cPhone,
        customerArea: cArea,
      };
    }
    const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments).filter(
      (p) => String(p.loanId?._id || p.loanId) === String(id)
    );
    return { success: true, loan, payments };
  },

  createLoan: async (loanData) => {
    const payload = {
      ...loanData,
      interestPercent:
        loanData.interestPercent !== undefined
          ? Number(loanData.interestPercent)
          : loanData.principal && loanData.chargeAmount
          ? Number(((Number(loanData.chargeAmount) / Number(loanData.principal)) * 100).toFixed(2))
          : 0,
    };
    const result = await safeFetchJson('/api/loans', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });

    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    if (result.ok && result.data) {
      if (result.data.loan) {
        loans.unshift(result.data.loan);
        setStored(STORAGE_KEYS.LOANS, loans);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }
      return result.data;
    }

    // If server responded with a specific API/validation error, do not silently swallow it
    if (result.error && !result.isHtml) {
      throw new Error(result.error);
    }

    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const targetCust = customers.find((c) => c._id === loanData.customerId);
    const typePrefix = (loanData.financeType || 'daily')[0].toUpperCase();

    const principalNum = Number(loanData.principal || loanData.principalAmount || 0);
    const interestPercentNum = Number(loanData.interestPercent || 0);
    const chargeAmountNum = Number(
      loanData.chargeAmount !== undefined
        ? loanData.chargeAmount
        : Math.round((principalNum * interestPercentNum) / 100)
    );
    const interestType = loanData.interestType || 'deduction';
    const disbursedAmount = interestType === 'deduction'
      ? Math.max(0, principalNum - chargeAmountNum)
      : principalNum;
    const totalPayable = Number(
      loanData.totalPayable !== undefined
        ? loanData.totalPayable
        : (interestType === 'deduction' ? principalNum : principalNum + chargeAmountNum)
    );
    const installmentAmount = Number(
      loanData.installmentAmount !== undefined
        ? loanData.installmentAmount
        : Math.ceil(totalPayable / (loanData.duration || 1))
    );

    const newLoan = {
      ...loanData,
      _id: 'loan_' + Date.now(),
      loanNo: `LN-${typePrefix}26-${Math.floor(1000 + Math.random() * 9000)}`,
      customerId: targetCust || {
        _id: loanData.customerId,
        name: loanData.customerName || 'Borrower',
        phone: loanData.customerPhone || '',
        area: loanData.customerArea || '',
        photoUrl: loanData.borrowerPhoto || '',
      },
      borrowerPhoto: loanData.borrowerPhoto || targetCust?.photoUrl || '',
      customerName: targetCust?.name || loanData.customerName,
      customerPhone: targetCust?.phone || loanData.customerPhone,
      principal: principalNum,
      interestPercent: interestPercentNum,
      chargeAmount: chargeAmountNum,
      disbursedAmount,
      interestType,
      totalPayable,
      installmentAmount,
      balanceAmount: totalPayable,
      remainingBalance: totalPayable,
      totalCollected: 0,
      paidInstallments: 0,
      totalPaid: 0,
      status: 'active',
      overdueDays: 0,
      penaltyApplied: 0,
      createdAt: new Date().toISOString(),
    };
    loans.unshift(newLoan);
    setStored(STORAGE_KEYS.LOANS, loans);

    if (targetCust && loanData.borrowerPhoto) {
      targetCust.photoUrl = loanData.borrowerPhoto;
      setStored(STORAGE_KEYS.CUSTOMERS, customers);
    }

    // Queue offline sync
    await addToSyncQueue({
      endpoint: '/api/loans',
      method: 'POST',
      data: newLoan,
      clientId: newLoan._id,
    });

    return { success: true, loan: newLoan, isOffline: true };
  },

  renewLoan: async (loanId, renewalData) => {
    const result = await safeFetchJson(`/api/loans/${loanId}/renew`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(renewalData),
    });

    if (result.ok && result.data) {
      const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
      const oldIdx = loans.findIndex(
        (l) => String(l._id) === String(loanId) || String(l.clientId) === String(loanId) || String(l.loanNo) === String(loanId)
      );
      if (oldIdx !== -1 && result.data.oldLoan) {
        loans[oldIdx] = result.data.oldLoan;
      }
      if (result.data.newLoan) {
        loans.unshift(result.data.newLoan);
      }
      setStored(STORAGE_KEYS.LOANS, loans);
      if (result.data.settlementPayment) {
        const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
        payments.unshift(result.data.settlementPayment);
        setStored(STORAGE_KEYS.PAYMENTS, payments);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }
      return result.data;
    }

    if (result.error && !result.isHtml) {
      throw new Error(result.error);
    }

    throw new Error('Loan renewal requires server connection or could not reach API.');
  },

  getBeatSheet: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const result = await safeFetchJson(`/api/loans/beat-sheet?${query}`, { headers: getHeaders() });
    if (result.ok && result.data?.success) {
      return result.data;
    }

    // Local fallback using cached loans
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const stops = [];
    const areaMap = new Map();
    for (const loan of loans) {
      if (!['active', 'overdue'].includes(String(loan.status || '').toLowerCase()) || (Number(loan.remainingBalance) || 0) <= 0) {
        continue;
      }
      const custArea = (loan.customerId?.area || loan.customerArea || 'General').trim() || 'General';
      if (params.area && params.area !== 'all' && custArea !== params.area) continue;
      if (params.financeType && params.financeType !== 'all' && loan.financeType !== params.financeType) continue;

      const schedule = Array.isArray(loan.schedule) ? loan.schedule : [];
      let dueTodayAmount = 0;
      let overdueAmount = 0;
      let overdueCount = 0;
      let nextDueInst = null;
      for (const inst of schedule) {
        if (['paid', 'holiday', 'leave', 'missed'].includes(inst.status)) continue;
        const dStr = (inst.rescheduled_due_date || inst.dueDate || '').slice(0, 10);
        const pending = Math.max(0, (Number(inst.amount) || 0) - (Number(inst.paidAmount) || 0));
        if (!nextDueInst) nextDueInst = inst;
        if (dStr && dStr < todayStr) {
          overdueAmount += pending;
          overdueCount += 1;
        } else if (dStr === todayStr) {
          dueTodayAmount += pending;
        }
      }

      const logs = Array.isArray(loan.fieldLogs) ? loan.fieldLogs : [];
      const todayLog = logs.find((l) => l.date === todayStr) || null;
      const latestPromise = [...logs].reverse().find((l) => l.status === 'promised' && l.promisedDate);
      const isPromisedDueToday = Boolean(latestPromise) && latestPromise.promisedDate <= todayStr && todayLog?.status !== 'collected';
      if (dueTodayAmount === 0 && overdueAmount === 0 && !isPromisedDueToday && !todayLog) continue;

      const beatStatus = todayLog?.status || (isPromisedDueToday ? 'ptp_due' : 'pending');
      const expectedAmount = dueTodayAmount + overdueAmount;
      stops.push({
        loanId: loan._id,
        loanNo: loan.loanNo,
        financeType: loan.financeType,
        customerId: loan.customerId?._id || loan.customerId,
        customerName: loan.customerId?.name || loan.customerName || 'Borrower',
        customerPhone: loan.customerId?.phone || loan.customerPhone || '',
        customerArea: custArea,
        customerAddress: loan.customerId?.address || '',
        borrowerPhoto: loan.borrowerPhoto || loan.customerId?.photoUrl || '',
        installmentAmount: Number(loan.installmentAmount) || 0,
        remainingBalance: Number(loan.remainingBalance) || 0,
        dueTodayAmount,
        overdueAmount,
        overdueCount,
        expectedAmount,
        paidTodayAmount: 0,
        nextInstallmentNo: nextDueInst?.installmentNo || null,
        beatStatus,
        todayLog,
        latestPromise,
        isPromisedDueToday,
        loanRef: loan,
      });

      if (!areaMap.has(custArea)) {
        areaMap.set(custArea, {
          area: custArea,
          totalStops: 0,
          visitedStops: 0,
          collectedStops: 0,
          promisedStops: 0,
          shopClosedStops: 0,
          notReachableStops: 0,
          pendingStops: 0,
          expectedAmount: 0,
          collectedAmountToday: 0,
        });
      }
      const b = areaMap.get(custArea);
      b.totalStops += 1;
      b.expectedAmount += expectedAmount;
      if (beatStatus === 'collected') { b.collectedStops += 1; b.visitedStops += 1; }
      else if (beatStatus === 'promised') { b.promisedStops += 1; b.visitedStops += 1; }
      else if (beatStatus === 'shop_closed') { b.shopClosedStops += 1; b.visitedStops += 1; }
      else if (beatStatus === 'not_reachable') { b.notReachableStops += 1; b.visitedStops += 1; }
      else b.pendingStops += 1;
    }

    const areaStats = Array.from(areaMap.values()).map((a) => ({
      ...a,
      completionPercent: a.totalStops > 0 ? Math.round((a.visitedStops / a.totalStops) * 100) : 0,
    }));
    const todayPromises = stops.filter((s) => s.isPromisedDueToday || (s.todayLog?.status === 'promised' && s.todayLog?.promisedDate === todayStr));
    const visitedCount = stops.filter((s) => !['pending', 'ptp_due'].includes(s.beatStatus)).length;

    return {
      success: true,
      summary: {
        date: todayStr,
        totalStops: stops.length,
        visitedStops: visitedCount,
        collectedStops: stops.filter((s) => s.beatStatus === 'collected').length,
        promisedStops: stops.filter((s) => s.beatStatus === 'promised').length,
        ptpDueTodayCount: todayPromises.length,
        shopClosedStops: stops.filter((s) => s.beatStatus === 'shop_closed').length,
        notReachableStops: stops.filter((s) => s.beatStatus === 'not_reachable').length,
        pendingStops: stops.length - visitedCount,
        totalExpectedAmount: stops.reduce((s, x) => s + x.expectedAmount, 0),
        totalCollectedToday: 0,
        completionPercent: stops.length > 0 ? Math.round((visitedCount / stops.length) * 100) : 0,
      },
      areaStats,
      todayPromises,
      stops,
      isOffline: true,
    };
  },

  logFieldVisit: async (loanId, data) => {
    const result = await safeFetchJson(`/api/loans/${loanId}/field-log`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });

    if (result.ok && result.data?.success) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }
      return result.data;
    }

    if (result.error && !result.isHtml) {
      throw new Error(result.error);
    }

    // Local cache fallback + offline sync queue
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const idx = loans.findIndex((l) => String(l._id) === String(loanId) || String(l.loanNo) === String(loanId));
    const newLog = {
      date: todayStr,
      status: data.status,
      promisedDate: data.status === 'promised' ? data.promisedDate || '' : '',
      promisedTime: data.status === 'promised' ? data.promisedTime || '' : '',
      note: data.note || '',
      createdAt: new Date().toISOString(),
    };
    if (idx !== -1) {
      const prevLogs = Array.isArray(loans[idx].fieldLogs) ? loans[idx].fieldLogs : [];
      loans[idx].fieldLogs = [...prevLogs.filter((e) => e.date !== todayStr), newLog];
      setStored(STORAGE_KEYS.LOANS, loans);
    }
    await addToSyncQueue({
      endpoint: `/api/loans/${loanId}/field-log`,
      method: 'POST',
      data,
      clientId: `flog_${loanId}_${Date.now()}`,
    });
    return { success: true, fieldLog: newLog, isOffline: true };
  },

  updateLoan: async (id, loanData) => {
    const result = await safeFetchJson(`/api/loans/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(loanData),
    });

    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const loanIndex = loans.findIndex((l) => String(l._id) === String(id) || String(l.clientId) === String(id) || String(l.loanNo) === String(id));

    if (result.ok && result.data?.loan) {
      if (loanIndex !== -1) {
        loans[loanIndex] = result.data.loan;
      } else {
        loans.unshift(result.data.loan);
      }
      setStored(STORAGE_KEYS.LOANS, loans);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }
      return result.data;
    }

    if (result.error && !result.isHtml) {
      throw new Error(result.error);
    }

    if (loanIndex !== -1) {
      const existing = loans[loanIndex];
      const p = loanData.principal !== undefined ? Number(loanData.principal) : Number(existing.principal);
      const c = loanData.chargeAmount !== undefined ? Number(loanData.chargeAmount) : Number(existing.chargeAmount || 0);
      const it = loanData.interestType || existing.interestType || 'deduction';
      const tot = loanData.totalPayable !== undefined ? Number(loanData.totalPayable) : (it === 'deduction' ? p : p + c);
      const collected = Number(existing.totalCollected || 0);
      const rem = Math.max(0, tot - collected);
      const nextStartStr = loanData.startDate || existing.startDate;
      const nextFinanceType = loanData.financeType || existing.financeType || 'daily';
      let nextSchedule = Array.isArray(existing.schedule) ? [...existing.schedule] : [];
      if (nextSchedule.length > 0 && (loanData.startDate || loanData.financeType)) {
        const startIso = /^\d{4}-\d{2}-\d{2}$/.test(String(nextStartStr || '').trim())
          ? `${String(nextStartStr).trim()}T00:00:00.000Z`
          : nextStartStr;
        const baseD = new Date(startIso || Date.now());
        if (!isNaN(baseD.getTime())) {
          const stepDue = (stepNo) => {
            const d = new Date(baseD);
            const steps = Math.max(1, Number(stepNo) || 1);
            for (let k = 0; k < steps; k++) {
              if (nextFinanceType === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
              else if (nextFinanceType === 'monthly') {
                const origDay = d.getUTCDate();
                d.setUTCMonth(d.getUTCMonth() + 1);
                if (d.getUTCDate() < origDay) d.setUTCDate(0);
              } else d.setUTCDate(d.getUTCDate() + 1);
            }
            return d.toISOString();
          };
          nextSchedule = nextSchedule.map((row) => {
            if (row.appended_for_inst_no) return row;
            const newIso = stepDue(row.installmentNo);
            return {
              ...row,
              dueDate: row.status === 'holiday' && row.rescheduled_due_date ? row.rescheduled_due_date : newIso,
              ...(row.original_due_date ? { original_due_date: newIso } : {}),
            };
          });
        }
      }
      const updated = {
        ...existing,
        ...loanData,
        principal: p,
        chargeAmount: c,
        interestType: it,
        disbursedAmount: it === 'deduction' ? Math.max(0, p - c) : p,
        totalPayable: tot,
        remainingBalance: rem,
        balanceAmount: rem,
        schedule: nextSchedule,
        status: rem === 0 && collected > 0 ? 'completed' : (loanData.status || existing.status),
        updatedAt: new Date().toISOString(),
      };
      loans[loanIndex] = updated;
      setStored(STORAGE_KEYS.LOANS, loans);

      if (loanData.borrowerPhoto) {
        const custId = existing.customerId?._id || existing.customerId;
        const custIdx = customers.findIndex((c) => String(c._id) === String(custId));
        if (custIdx !== -1) {
          customers[custIdx].photoUrl = loanData.borrowerPhoto;
          setStored(STORAGE_KEYS.CUSTOMERS, customers);
        }
      }

      await addToSyncQueue({
        endpoint: `/api/loans/${id}`,
        method: 'PUT',
        data: loanData,
        clientId: id,
      });

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }

      return { success: true, loan: updated, isOffline: true };
    }
    throw new Error('Loan not found in local store');
  },

  updateLoanStatus: async (id, statusData) => {
    const result = await safeFetchJson(`/api/loans/${id}/status`, {
      method: 'PATCH',
      headers: getHeaders(),
      body: JSON.stringify(statusData),
    });

    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const index = loans.findIndex((l) => String(l._id) === String(id) || String(l.clientId) === String(id) || String(l.loanNo) === String(id));

    if (result.ok && result.data?.loan) {
      if (index !== -1) {
        loans[index] = result.data.loan;
      }
      setStored(STORAGE_KEYS.LOANS, loans);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }
      return result.data;
    }

    if (index !== -1) {
      loans[index] = { ...loans[index], ...statusData };
      setStored(STORAGE_KEYS.LOANS, loans);
      await addToSyncQueue({
        endpoint: `/api/loans/${id}/status`,
        method: 'PATCH',
        data: statusData,
        clientId: id,
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }
      return { success: true, loan: loans[index], isOffline: true };
    }
    return { success: true };
  },

  deleteLoan: async (id) => {
    const result = await safeFetchJson(`/api/loans/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });

    let loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    loans = loans.filter((l) => String(l._id) !== String(id) && String(l.clientId) !== String(id) && String(l.loanNo) !== String(id));
    setStored(STORAGE_KEYS.LOANS, loans);

    let payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
    payments = payments.filter((p) => String(p.loanId?._id || p.loanId) !== String(id));
    setStored(STORAGE_KEYS.PAYMENTS, payments);

    if (!result.ok) {
      await addToSyncQueue({
        endpoint: `/api/loans/${id}`,
        method: 'DELETE',
        data: {},
        clientId: id,
      });
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
    }

    return { success: true };
  },

  declareLoanHoliday: async (id, holidayData) => {
    const result = await safeFetchJson(`/api/loans/${id}/holiday`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(holidayData),
    });
    if (result.ok) return result.data;

    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const index = loans.findIndex((l) => String(l._id) === String(id));
    if (index !== -1) {
      if (!Array.isArray(loans[index].holidays)) loans[index].holidays = [];
      const item = {
        date: holidayData.date || new Date().toISOString().split('T')[0],
        installmentNo: holidayData.installmentNo,
        type: holidayData.type || 'holiday',
        reason: holidayData.reason || '',
      };
      const exIdx = loans[index].holidays.findIndex(
        (h) => (holidayData.installmentNo && Number(h.installmentNo) === Number(holidayData.installmentNo)) ||
               (h.date && h.date.split('T')[0] === item.date)
      );
      if (exIdx >= 0) loans[index].holidays[exIdx] = item;
      else loans[index].holidays.push(item);

      setStored(STORAGE_KEYS.LOANS, loans);
      return { success: true, loan: loans[index] };
    }
    return { success: true };
  },

  removeLoanHoliday: async (id, holidayData) => {
    const result = await safeFetchJson(`/api/loans/${id}/holiday`, {
      method: 'DELETE',
      headers: getHeaders(),
      body: JSON.stringify(holidayData),
    });
    if (result.ok) return result.data;

    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const index = loans.findIndex((l) => String(l._id) === String(id));
    if (index !== -1 && Array.isArray(loans[index].holidays)) {
      loans[index].holidays = loans[index].holidays.filter(
        (h) => !(holidayData.installmentNo && Number(h.installmentNo) === Number(holidayData.installmentNo)) &&
               !(holidayData.date && h.date && h.date.split('T')[0] === holidayData.date.split('T')[0])
      );
      setStored(STORAGE_KEYS.LOANS, loans);
      return { success: true, loan: loans[index] };
    }
    return { success: true };
  },

  recordInstallmentAction: async (loanId, data) => {
    let result = await safeFetchJson(`/api/loans/${loanId}/installment`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });

    // Retry once cleanly if Render was restarting / returning a transient 502-504 HTML gateway response
    if (!result.ok && result.isHtml && (result.status >= 500 || result.status === 0) && navigator.onLine) {
      await new Promise((r) => setTimeout(r, 2000));
      result = await safeFetchJson(`/api/loans/${loanId}/installment`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(data),
      });
    }

    if (result.ok && result.data?.success) {
      const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
      const index = loans.findIndex((l) => String(l._id) === String(loanId) || String(l.clientId) === String(loanId));
      if (index !== -1 && result.data.loan) {
        loans[index] = { ...loans[index], ...result.data.loan };
        setStored(STORAGE_KEYS.LOANS, loans);
      }
      return result.data;
    }

    if (!result.ok && !navigator.onLine) {
      await addToSyncQueue({
        endpoint: `/api/loans/${loanId}/installment`,
        method: 'POST',
        data,
        loanId,
      });
      if (data?.action === 'pay' && Number(data?.amount) > 0) {
        const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
        const index = loans.findIndex((l) => String(l._id) === String(loanId) || String(l.clientId) === String(loanId));
        if (index !== -1) {
          const targetLoan = loans[index];
          const curRem =
            targetLoan.remainingBalance !== undefined
              ? Number(targetLoan.remainingBalance)
              : Math.max(0, (Number(targetLoan.totalPayable) || Number(targetLoan.principal) || 0) - (Number(targetLoan.totalCollected) || 0));
          const payAmt = Number(data.amount) || 0;
          const newRem = Math.max(0, curRem - payAmt);
          targetLoan.totalCollected = (Number(targetLoan.totalCollected) || 0) + payAmt;
          targetLoan.remainingBalance = newRem;

          if (Array.isArray(targetLoan.schedule) && targetLoan.schedule.length > 0) {
            const targetInst =
              targetLoan.schedule.find((s) => Number(s.installmentNo) === Number(data.installmentNo)) ||
              targetLoan.schedule.find((s) => s.status !== 'paid');
            if (targetInst) {
              const instDue = Math.max(0, Number(targetInst.amount || 0) - Number(targetInst.paidAmount || 0));
              const effectiveDue = Math.min(instDue, curRem);
              targetInst.paidAmount = (Number(targetInst.paidAmount) || 0) + payAmt;
              if (targetInst.paidAmount >= targetInst.amount || newRem <= 0) {
                targetInst.status = 'paid';
              } else {
                targetInst.status = 'partial';
              }
              targetInst.paidDate = data.paidDate || new Date().toISOString();
              targetInst.isOffline = true;

              if (payAmt > effectiveDue) {
                const baseInstAmt = Math.max(1, Number(targetLoan.installmentAmount) || Number(targetInst.amount) || 200);
                const remainingUnpaid = targetLoan.schedule
                  .filter(
                    (s) =>
                      s.installmentNo !== targetInst.installmentNo &&
                      s.status !== 'paid' &&
                      s.status !== 'holiday' &&
                      s.status !== 'leave' &&
                      s.status !== 'missed'
                  )
                  .sort((a, b) => a.installmentNo - b.installmentNo);
                let leftToAssign = newRem;
                const keepNos = new Set();
                for (let i = 0; i < remainingUnpaid.length; i++) {
                  const s = remainingUnpaid[i];
                  if (leftToAssign <= 0) break;
                  const alreadyPaid = Number(s.paidAmount) || 0;
                  const normalDue = alreadyPaid > 0 ? Math.max(1, baseInstAmt - alreadyPaid) : baseInstAmt;
                  const assignedDue = Math.min(leftToAssign, normalDue);
                  s.amount = alreadyPaid + assignedDue;
                  leftToAssign -= assignedDue;
                  keepNos.add(s.installmentNo);
                }
                const dropNos = new Set(
                  remainingUnpaid.filter((s) => !keepNos.has(s.installmentNo)).map((s) => s.installmentNo)
                );
                if (dropNos.size > 0) {
                  targetLoan.schedule = targetLoan.schedule.filter((s) => !dropNos.has(s.installmentNo));
                }
                targetLoan.duration = targetLoan.schedule.length;
                if (targetLoan.schedule.length > 0) {
                  targetLoan.endDate = targetLoan.schedule[targetLoan.schedule.length - 1].dueDate;
                }
              }
            }
          }
          setStored(STORAGE_KEYS.LOANS, loans);
        }
      }
      return { success: true, isOffline: true, message: 'Saved offline / ஆஃப்லைனில் சேமிக்கப்பட்டது' };
    }

    if (!result.ok) {
      const errMsg =
        (typeof result.error === 'string' && result.error.trim()) ||
        result.error?.message ||
        result.data?.message ||
        (result.isHtml
          ? `Server is temporarily unavailable (HTTP ${result.status || 'gateway'}). Please retry in a few seconds.`
          : 'Failed to save installment action');
      throw new Error(errMsg);
    }

    return result.data;
  },

  reverseInstallment: async (loanId, installmentNo) => {
    const result = await safeFetchJson(`/api/loans/${loanId}/reverse-installment`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ action: 'reverse', installmentNo }),
    });

    if (result.ok && result.data?.success) {
      const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
      const index = loans.findIndex((l) => String(l._id) === String(loanId) || String(l.clientId) === String(loanId));
      if (index !== -1 && result.data.loan) {
        loans[index] = { ...loans[index], ...result.data.loan };
        setStored(STORAGE_KEYS.LOANS, loans);
      }
      return result.data;
    }

    if (!result.ok && !navigator.onLine) {
      await addToSyncQueue({
        endpoint: `/api/loans/${loanId}/reverse-installment`,
        method: 'POST',
        data: { action: 'reverse', installmentNo },
        loanId,
      });
      return { success: true, isOffline: true, message: 'Reversed offline / ஆஃப்லைனில் ரத்து செய்யப்பட்டது' };
    }

    if (!result.ok) {
      const errMsg =
        (typeof result.error === 'string' && result.error.trim()) ||
        result.error?.message ||
        result.data?.message ||
        'Failed to reverse installment';
      throw new Error(errMsg);
    }

    return result.data;
  },

  bulkReverseInstallments: async (loanId, { resetAll = true, installmentNos = [] } = {}) => {
    const payload = { action: 'bulk_reverse', resetAll, installmentNos };
    let result = await safeFetchJson(`/api/loans/${loanId}/reverse-installment`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(payload),
    });

    if (!result.ok && result.isHtml && (result.status >= 500 || result.status === 0) && navigator.onLine) {
      await new Promise((r) => setTimeout(r, 2000));
      result = await safeFetchJson(`/api/loans/${loanId}/reverse-installment`, {
        method: 'POST',
        headers: getHeaders(),
        body: JSON.stringify(payload),
      });
    }

    if (result.ok && result.data?.success) {
      const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
      const index = loans.findIndex((l) => String(l._id) === String(loanId) || String(l.clientId) === String(loanId));
      if (index !== -1 && result.data.loan) {
        loans[index] = { ...loans[index], ...result.data.loan };
        setStored(STORAGE_KEYS.LOANS, loans);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:data-updated'));
      }
      return result.data;
    }

    if (!result.ok && !navigator.onLine) {
      await addToSyncQueue({
        endpoint: `/api/loans/${loanId}/reverse-installment`,
        method: 'POST',
        data: payload,
        loanId,
      });
      return { success: true, isOffline: true, message: 'Queued offline / ஆஃப்லைனில் பதிவு செய்யப்பட்டது' };
    }

    if (!result.ok) {
      const errMsg =
        (typeof result.error === 'string' && result.error.trim()) ||
        result.error?.message ||
        result.data?.message ||
        (result.isHtml
          ? `Server is temporarily unavailable (HTTP ${result.status || 'gateway'}). Please retry in a few seconds.`
          : 'Failed to mark paid installments as unpaid');
      throw new Error(errMsg);
    }

    return result.data;
  },

  declareGlobalHoliday: async (holidayData) => {
    const result = await safeFetchJson('/api/settings/holiday', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(holidayData),
    });
    if (result.ok) return result.data;

    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const dateStr = holidayData.date || new Date().toISOString().split('T')[0];
    const item = {
      date: dateStr,
      type: holidayData.type || 'holiday',
      reason: holidayData.reason || 'General Holiday',
    };
    loans.forEach((l) => {
      if (!Array.isArray(l.holidays)) l.holidays = [];
      if (!l.holidays.some((h) => h.date && h.date.split('T')[0] === dateStr)) {
        l.holidays.push(item);
      }
    });
    setStored(STORAGE_KEYS.LOANS, loans);
    return { success: true };
  },

  // Payments
  getPayments: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const result = await safeFetchJson(`/api/payments?${query}`, { headers: getHeaders() });
    if (result.ok && result.data && Array.isArray(result.data.payments)) return result.data;

    let payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);

    const custMap = {};
    customers.forEach((c) => {
      custMap[String(c._id)] = c;
    });
    const loanMap = {};
    loans.forEach((l) => {
      loanMap[String(l._id)] = l;
    });

    payments = payments.map((p) => {
      const c = typeof p.customerId === 'object' && p.customerId !== null ? p.customerId : custMap[String(p.customerId)] || null;
      const l = typeof p.loanId === 'object' && p.loanId !== null ? p.loanId : loanMap[String(p.loanId)] || null;
      return {
        ...p,
        customerId: c || p.customerId,
        loanId: l || p.loanId,
        customerName: p.customerName || (c ? c.name : ''),
        loanNo: p.loanNo || (l ? l.loanNo : ''),
        paymentDate: p.paymentDate || p.date,
      };
    });

    if (params.search) {
      const q = params.search.toLowerCase();
      payments = payments.filter(
        (p) =>
          (p.receiptNo && p.receiptNo.toLowerCase().includes(q)) ||
          (p.customerName && p.customerName.toLowerCase().includes(q)) ||
          (p.loanNo && p.loanNo.toLowerCase().includes(q))
      );
    }
    return { success: true, count: payments.length, payments };
  },

  recordPayment: async (paymentData) => {
    const result = await safeFetchJson('/api/payments', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(paymentData),
    });

    const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);

    if (result.ok && result.data) {
      // Sync local storage mirror
      if (result.data.payment) {
        payments.unshift(result.data.payment);
        setStored(STORAGE_KEYS.PAYMENTS, payments);
      }
      return result.data;
    }

    const receiptNo = `REC-2026-${String(payments.length + 1).padStart(4, '0')}`;
    const newPayment = {
      ...paymentData,
      _id: 'pay_' + Date.now(),
      receiptNo,
      paymentDate: paymentData.date || new Date().toISOString(),
      collectedBy: 'Authorized FinTrack Agent',
    };
    payments.unshift(newPayment);
    setStored(STORAGE_KEYS.PAYMENTS, payments);

    // Queue offline sync
    await addToSyncQueue({
      endpoint: '/api/payments',
      method: 'POST',
      data: newPayment,
      clientId: receiptNo,
    });

    // Update loan balance
    const loanIndex = loans.findIndex((l) => l._id === paymentData.loanId || l.loanNo === paymentData.loanId);
    let updatedLoan = null;
    if (loanIndex !== -1) {
      const targetLoan = loans[loanIndex];
      const newTotalPaid = (targetLoan.totalPaid || 0) + Number(paymentData.amount);
      const newBalance = Math.max(0, (targetLoan.totalRepayable || 0) - newTotalPaid);
      const newPaidInstallments = (targetLoan.paidInstallments || 0) + 1;
      targetLoan.totalPaid = newTotalPaid;
      targetLoan.balanceAmount = newBalance;
      if (newBalance <= 0) {
        targetLoan.status = 'completed';
        targetLoan.settledDate = new Date().toISOString();
      }
      updatedLoan = targetLoan;
      setStored(STORAGE_KEYS.LOANS, loans);
    }

    return { success: true, payment: newPayment, loan: updatedLoan, isOffline: true };
  },

  updatePayment: async (id, data) => {
    const result = await safeFetchJson(`/api/payments/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (result.ok && result.data) {
      const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
      const idx = payments.findIndex((p) => p._id === id);
      if (idx !== -1) {
        payments[idx] = { ...payments[idx], ...data };
        setStored(STORAGE_KEYS.PAYMENTS, payments);
      }
      return result.data;
    }
    return result.data || { success: false };
  },

  deletePayment: async (id) => {
    const result = await safeFetchJson(`/api/payments/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (result.ok) return result.data;

    const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
    const filtered = payments.filter((p) => p._id !== id);
    setStored(STORAGE_KEYS.PAYMENTS, filtered);
    return { success: true };
  },

  // Reports & Daily Closing Register
  getDailyClosing: async function (date) {
    const query = date ? `?date=${date}` : '';
    const result = await safeFetchJson(`/api/reports/daily-closing${query}`, { headers: getHeaders() });
    if (result.ok && result.data && result.data.success) return result.data;

    // Robust offline / cached local storage calculation
    const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    let targetDate;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
      const [y, m, d] = date.split('-').map(Number);
      targetDate = new Date(y, m - 1, d);
    } else {
      targetDate = date ? new Date(date) : new Date();
    }
    const startOfDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate());
    const endOfDay = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate(), 23, 59, 59, 999);

    const dayPayments = payments.filter((p) => {
      const d = new Date(p.date || p.createdAt);
      return d >= startOfDay && d <= endOfDay;
    });

    const totalCollected = dayPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const cashCollected = dayPayments
      .filter((p) => p.mode === 'cash')
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const upiCollected = dayPayments
      .filter((p) => p.mode === 'upi')
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    const byFinanceType = {
      daily: { expected: 0, collected: 0, pending: 0, cash: 0, upi: 0, receiptsCount: 0, expectedCount: 0 },
      weekly: { expected: 0, collected: 0, pending: 0, cash: 0, upi: 0, receiptsCount: 0, expectedCount: 0 },
      monthly: { expected: 0, collected: 0, pending: 0, cash: 0, upi: 0, receiptsCount: 0, expectedCount: 0 },
    };

    dayPayments.forEach((p) => {
      const type = (p.loanId?.financeType || p.financeType || 'daily').toLowerCase();
      if (byFinanceType[type]) {
        byFinanceType[type].collected += Number(p.amount) || 0;
        byFinanceType[type].receiptsCount += 1;
        if (p.mode === 'cash') byFinanceType[type].cash += Number(p.amount) || 0;
        if (p.mode === 'upi') byFinanceType[type].upi += Number(p.amount) || 0;
      }
    });

    let totalExpected = 0;
    const expectedList = [];
    loans.forEach((loan) => {
      if (loan.status === 'active' || loan.status === 'overdue') {
        (loan.schedule || []).forEach((inst) => {
          const d = new Date(inst.dueDate);
          if (d >= startOfDay && d <= endOfDay) {
            const amt = Number(inst.amount) || 0;
            totalExpected += amt;
            const type = (loan.financeType || 'daily').toLowerCase();
            if (byFinanceType[type]) {
              byFinanceType[type].expected += amt;
              byFinanceType[type].expectedCount += 1;
            }
            expectedList.push({
              loanId: loan._id || loan.id,
              loanNo: loan.loanNo,
              customerName: loan.customerId?.name || loan.customerName,
              customerPhone: loan.customerId?.phone || loan.customerPhone,
              area: loan.customerId?.area || loan.customerArea,
              financeType: loan.financeType,
              installmentNo: inst.installmentNo,
              expectedAmount: amt,
              paidAmount: Number(inst.paidAmount) || 0,
              status: inst.status,
            });
          }
        });
      }
    });

    Object.keys(byFinanceType).forEach((k) => {
      byFinanceType[k].pending = Math.max(0, byFinanceType[k].expected - byFinanceType[k].collected);
    });

    return {
      success: true,
      reportDate: date || targetDate.toISOString().split('T')[0],
      summary: {
        totalExpected,
        totalCollected,
        pendingAmount: Math.max(0, totalExpected - totalCollected),
        cashCollected,
        upiCollected,
        totalReceiptsCount: dayPayments.length,
        byFinanceType,
      },
      payments: dayPayments,
      expectedList,
    };
  },

  getDailyClosingReport: async function (date) {
    return this.getDailyClosing(date);
  },

  downloadDatabaseBackup: async () => {
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers);
    const loans = getStored(STORAGE_KEYS.LOANS, initialLoans);
    const payments = getStored(STORAGE_KEYS.PAYMENTS, initialPayments);
    const settings = getStored(STORAGE_KEYS.SETTINGS, initialSettings);
    const investments = getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments);

    const blob = new Blob(
      [JSON.stringify({ customers, loans, payments, settings, investments }, null, 2)],
      { type: 'application/json' }
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `VK_BANKERS_BACKUP_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    return { success: true };
  },

  // Settings
  getSettings: async () => {
    const result = await safeFetchJson('/api/settings', { headers: getHeaders() });
    if (result.ok) {
      if (result.data?.settings?.address && /coimbatore/i.test(result.data.settings.address)) {
        result.data.settings.address = 'Madhanur, Tamil Nadu';
      }
      return result.data;
    }

    const settings = getStored(STORAGE_KEYS.SETTINGS, initialSettings);
    if (settings?.address && /coimbatore/i.test(settings.address)) {
      settings.address = 'Madhanur, Tamil Nadu';
      setStored(STORAGE_KEYS.SETTINGS, settings);
    }
    return { success: true, settings };
  },

  updateSettings: async (settingsData) => {
    const result = await safeFetchJson('/api/settings', {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(settingsData),
    });
    if (result.ok) return result.data;

    const settings = getStored(STORAGE_KEYS.SETTINGS, initialSettings);
    const updated = { ...settings, ...settingsData };
    setStored(STORAGE_KEYS.SETTINGS, updated);
    return { success: true, settings: updated };
  },

  getAuditLogs: async () => {
    const result = await safeFetchJson('/api/settings/audit-logs', { headers: getHeaders() });
    if (result.ok) return result.data;
    return { success: true, logs: [] };
  },

  // WhatsApp
  getWhatsAppStatus: async () => {
    const result = await safeFetchJson('/api/whatsapp/status', { headers: getHeaders() });
    if (result.ok) return result.data;
    return { success: true, status: 'ready', phone: '+91 98421 12345' };
  },

  generateWhatsAppCode: async (phone) => {
    const result = await safeFetchJson('/api/whatsapp/generate-code', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ phone }),
    });
    if (result.ok) return result.data;
    return { success: true, pairingCode: '3P5HDMVA' };
  },

  logoutWhatsApp: async () => {
    const result = await safeFetchJson('/api/whatsapp/logout', {
      method: 'POST',
      headers: getHeaders(),
    });
    if (result.ok) return result.data;
    return { success: true };
  },

  reconnectWhatsApp: async () => {
    const result = await safeFetchJson('/api/whatsapp/reconnect', {
      method: 'POST',
      headers: getHeaders(),
    });
    if (result.ok) return result.data;
    return { success: true };
  },

  sendWhatsAppReminder: async (data) => {
    const result = await safeFetchJson('/api/whatsapp/send-reminder', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (result.ok) return result.data;
    // Fallback: open WhatsApp web click to chat directly!
    const phone = (data.phone || '').replace(/[^0-9]/g, '');
    const cleanPhone = phone.startsWith('91') ? phone : '91' + phone;
    const encoded = encodeURIComponent(data.message || 'VK BANKER\'S & FINANCE payment reminder.');
    window.open(`https://wa.me/${cleanPhone}?text=${encoded}`, '_blank');
    return { success: true, sentDirectly: true };
  },

  // Investments
  getInvestments: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const result = await safeFetchJson(`/api/investments?${query}`, { headers: getHeaders() });
    if (result.ok) return result.data;

    const investments = getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments);
    let totalInvested = 0;
    let totalReturned = 0;
    for (const inv of investments) {
      totalInvested += Number(inv.amount) || 0;
      totalReturned += Number(inv.totalReturned) || 0;
    }
    const activeWorkingCapital = Math.max(0, totalInvested - totalReturned);

    const loans = getStored(STORAGE_KEYS.LOANS, []);
    let totalCashDisbursedAllLoans = 0;
    for (const l of loans) {
      const disb = Number(l.disbursedAmount);
      totalCashDisbursedAllLoans += disb > 0 ? disb : (Number(l.principal) || 0);
    }

    const payments = getStored(STORAGE_KEYS.PAYMENTS, []);
    let totalCollectedAllTime = 0;
    for (const p of payments) {
      totalCollectedAllTime += Number(p.amount) || 0;
    }

    const expenses = getStored(STORAGE_KEYS.EXPENSES, []);
    let totalExpensesAllTime = 0;
    for (const exp of expenses) {
      totalExpensesAllTime += Number(exp.amount) || 0;
    }

    const estimatedLiquidCash = Math.max(
      0,
      activeWorkingCapital + totalCollectedAllTime - totalCashDisbursedAllLoans - totalExpensesAllTime
    );

    return {
      success: true,
      investments,
      summary: {
        totalInvested,
        totalReturned,
        activeWorkingCapital,
        totalCollectedAllTime,
        estimatedLiquidCash,
        activeCount: investments.filter((i) => i.status !== 'closed').length,
      },
    };
  },

  createInvestment: async (data) => {
    const result = await safeFetchJson('/api/investments', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (result.ok) return result.data;

    const investments = getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments);
    const newInv = {
      ...data,
      _id: 'inv_' + Date.now(),
      status: 'active',
      totalReturned: 0,
      createdAt: new Date().toISOString(),
    };
    investments.unshift(newInv);
    setStored(STORAGE_KEYS.INVESTMENTS, investments);
    return { success: true, investment: newInv };
  },

  recordInvestmentReturn: async (id, data) => {
    const result = await safeFetchJson(`/api/investments/${id}/return`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (result.ok) return result.data;

    const investments = getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments);
    const index = investments.findIndex((i) => i._id === id);
    if (index !== -1) {
      investments[index].totalReturned = (investments[index].totalReturned || 0) + Number(data.amount);
      setStored(STORAGE_KEYS.INVESTMENTS, investments);
      return { success: true, investment: investments[index] };
    }
    return { success: true };
  },

  updateInvestment: async (id, data) => {
    const result = await safeFetchJson(`/api/investments/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (result.ok) return result.data;

    const investments = getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments);
    const index = investments.findIndex((i) => i._id === id);
    if (index !== -1) {
      investments[index] = {
        ...investments[index],
        ...data,
        updatedAt: new Date().toISOString(),
      };
      setStored(STORAGE_KEYS.INVESTMENTS, investments);
      return { success: true, investment: investments[index] };
    }
    return { success: false, message: 'Investment not found locally' };
  },

  deleteInvestment: async (id) => {
    const result = await safeFetchJson(`/api/investments/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (result.ok) return result.data;

    const investments = getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments);
    const filtered = investments.filter((i) => i._id !== id);
    setStored(STORAGE_KEYS.INVESTMENTS, filtered);
    return { success: true };
  },

  // Expenses Management
  getExpenses: async (params = {}) => {
    const query = new URLSearchParams(params).toString();
    const result = await safeFetchJson(`/api/expenses?${query}`, { headers: getHeaders() });
    if (result.ok) return result.data;

    let expenses = getStored(STORAGE_KEYS.EXPENSES, initialExpenses);
    if (params.category && params.category !== 'all') {
      expenses = expenses.filter((e) => e.category === params.category);
    }
    if (params.search) {
      const q = params.search.toLowerCase();
      expenses = expenses.filter(
        (e) =>
          (e.title && e.title.toLowerCase().includes(q)) ||
          (e.paidTo && e.paidTo.toLowerCase().includes(q)) ||
          (e.notes && e.notes.toLowerCase().includes(q)) ||
          (e.receiptNo && e.receiptNo.toLowerCase().includes(q))
      );
    }
    if (params.startDate) {
      expenses = expenses.filter((e) => (e.date || '').slice(0, 10) >= params.startDate);
    }
    if (params.endDate) {
      expenses = expenses.filter((e) => (e.date || '').slice(0, 10) <= params.endDate);
    }
    return { success: true, count: expenses.length, totalCount: expenses.length, expenses };
  },

  createExpense: async (data) => {
    const result = await safeFetchJson('/api/expenses', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (result.ok) return result.data;

    const expenses = getStored(STORAGE_KEYS.EXPENSES, initialExpenses);
    const receiptNo = `EXP-2026-${String(expenses.length + 1).padStart(4, '0')}`;
    const newExp = {
      ...data,
      _id: 'exp_' + Date.now(),
      receiptNo,
      date: data.date || new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    expenses.unshift(newExp);
    setStored(STORAGE_KEYS.EXPENSES, expenses);
    return { success: true, expense: newExp };
  },

  deleteExpense: async (id) => {
    const result = await safeFetchJson(`/api/expenses/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (result.ok) return result.data;

    const expenses = getStored(STORAGE_KEYS.EXPENSES, initialExpenses);
    const filtered = expenses.filter((e) => e._id !== id);
    setStored(STORAGE_KEYS.EXPENSES, filtered);
    return { success: true, expenseId: id };
  },

  getExpenseSummary: async () => {
    const result = await safeFetchJson('/api/expenses/summary', { headers: getHeaders() });
    if (result.ok) return result.data;

    const expenses = getStored(STORAGE_KEYS.EXPENSES, initialExpenses);
    const todayStr = new Date().toISOString().slice(0, 10);
    const monthStr = todayStr.slice(0, 7);

    const totalExpenses = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
    const todayExpenses = expenses
      .filter((e) => (e.date || '').startsWith(todayStr))
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
    const monthlyExpenses = expenses
      .filter((e) => (e.date || '').startsWith(monthStr))
      .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

    return {
      success: true,
      summary: {
        totalExpenses,
        totalExpensesCount: expenses.length,
        todayExpenses,
        monthlyExpenses,
      },
    };
  },

  // ----------------------------------------------------
  // Cloud Database & Cross-Device Sync Operations
  // ----------------------------------------------------
  getApiBaseUrl,
  setApiBaseUrl,

  getLocalCounts: () => {
    return {
      customers: getStored(STORAGE_KEYS.CUSTOMERS, initialCustomers).length,
      loans: getStored(STORAGE_KEYS.LOANS, initialLoans).length,
      payments: getStored(STORAGE_KEYS.PAYMENTS, initialPayments).length,
      investments: getStored(STORAGE_KEYS.INVESTMENTS, initialInvestments).length,
      expenses: getStored(STORAGE_KEYS.EXPENSES, initialExpenses).length,
    };
  },

  checkBackendHealth: async (overrideUrl) => {
    const baseUrl = overrideUrl !== undefined ? overrideUrl.trim().replace(/\/+$/, '') : getApiBaseUrl();
    if (!baseUrl) {
      return {
        online: false,
        reason: 'No backend server URL configured. App is operating in Local Device Storage mode.',
        isConfigured: false,
      };
    }

    const testUrl = `${baseUrl}/api/health`;
    const start = Date.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => {
      try {
        controller.abort(new Error('Connection timed out (15s)'));
      } catch {
        controller.abort();
      }
    }, 15000);
    try {
      const res = await fetch(testUrl, {
        method: 'GET',
        signal: controller.signal,
      });

      const latency = Date.now() - start;
      if (res.ok) {
        const json = await res.json().catch(() => ({}));
        return {
          online: true,
          status: json.status || 'online',
          latency,
          url: baseUrl,
          database: 'MongoDB Atlas',
          isConfigured: true,
        };
      }
      return {
        online: false,
        status: res.status,
        latency,
        reason: `Server responded with HTTP ${res.status}`,
        isConfigured: true,
      };
    } catch (err) {
      const isAborted = err?.name === 'AbortError' || controller.signal.aborted || /aborted/i.test(err?.message || '');
      return {
        online: false,
        latency: Date.now() - start,
        reason: isAborted ? 'Connection timed out (15s)' : err.message,
        isConfigured: true,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  },

  importLocalDataToCloud: async () => {
    const baseUrl = getApiBaseUrl();
    if (!baseUrl) {
      throw new Error('Please configure a valid Backend Server URL first before syncing to cloud.');
    }

    const health = await api.checkBackendHealth();
    if (!health.online) {
      throw new Error(`Cannot connect to backend server: ${health.reason || 'Server offline'}`);
    }

    const localCustomers = getStored(STORAGE_KEYS.CUSTOMERS, []);
    const localLoans = getStored(STORAGE_KEYS.LOANS, []);
    const localPayments = getStored(STORAGE_KEYS.PAYMENTS, []);
    const localExpenses = getStored(STORAGE_KEYS.EXPENSES, []);
    const localInvestments = getStored(STORAGE_KEYS.INVESTMENTS, []);
    const localSettings = getStored(STORAGE_KEYS.SETTINGS, null);

    const res = await safeFetchJson('/api/sync/import', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        customers: localCustomers,
        loans: localLoans,
        payments: localPayments,
        expenses: localExpenses,
        investments: localInvestments,
        settings: localSettings,
      }),
    });

    if (res.ok && res.data) {
      return res.data;
    }
    throw new Error(res.error || 'Failed to import local data to cloud database');
  },

  syncLocalDataToCloud: async () => {
    return api.importLocalDataToCloud();
  },

  exportBackupJSON: async () => {
    const data = {
      app: "VK BANKER'S & FINANCE",
      exportedAt: new Date().toISOString(),
      version: '2.0.0',
      customers: getStored(STORAGE_KEYS.CUSTOMERS, []),
      loans: getStored(STORAGE_KEYS.LOANS, []),
      payments: getStored(STORAGE_KEYS.PAYMENTS, []),
      settings: getStored(STORAGE_KEYS.SETTINGS, initialSettings),
      investments: getStored(STORAGE_KEYS.INVESTMENTS, []),
      expenses: getStored(STORAGE_KEYS.EXPENSES, []),
    };

    const json = JSON.stringify(data, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `VK_Bankers_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
    return { success: true };
  },

  exportBackupExcel: async () => {
    const customers = getStored(STORAGE_KEYS.CUSTOMERS, []);
    const loans = getStored(STORAGE_KEYS.LOANS, []);
    const payments = getStored(STORAGE_KEYS.PAYMENTS, []);
    const expenses = getStored(STORAGE_KEYS.EXPENSES, []);
    const investments = getStored(STORAGE_KEYS.INVESTMENTS, []);

    const wb = XLSX.utils.book_new();

    // 1. Customers Sheet
    const custData = customers.map((c) => ({
      'Customer ID': c.clientId || c._id,
      'Name': c.name,
      'Phone': c.phone,
      'Area': c.area,
      'Address': c.address,
      'ID Type': c.idProofType,
      'ID Number': c.idProofNumber,
      'Guarantor': c.guarantor?.name || '',
      'Guarantor Phone': c.guarantor?.phone || '',
      'Status': c.status || 'active',
      'Created At': c.createdAt || '',
    }));
    const wsCust = XLSX.utils.json_to_sheet(custData);
    XLSX.utils.book_append_sheet(wb, wsCust, 'Customers');

    // 2. Loans Sheet
    const loanData = loans.map((l) => ({
      'Loan No': l.loanNo,
      'Customer': l.customerName,
      'Phone': l.customerPhone,
      'Area': l.area || l.customerArea,
      'Scheme': l.financeType,
      'Principal': l.principalAmount || l.principal,
      'Upfront Charge': l.chargeAmount || 0,
      'Disbursed Amount': l.disbursedAmount || 0,
      'Total Payable': l.totalRepayable || l.totalPayable,
      'Installment Due': l.installmentAmount,
      'Tenure': l.durationDays || l.duration,
      'Total Paid': l.totalPaid || l.totalCollected || 0,
      'Balance Amount': l.balanceAmount != null ? l.balanceAmount : l.remainingBalance,
      'Status': l.status,
      'Start Date': l.startDate,
      'End Date': l.endDate,
    }));
    const wsLoans = XLSX.utils.json_to_sheet(loanData);
    XLSX.utils.book_append_sheet(wb, wsLoans, 'Loans');

    // 3. Payments Sheet
    const payData = payments.map((p) => ({
      'Receipt No': p.receiptNo,
      'Loan No': p.loanNo || p.loanId?.loanNo || '',
      'Customer': p.customerName || p.customerId?.name || '',
      'Amount': p.amount,
      'Payment Mode': p.paymentMode || p.mode || 'cash',
      'Date': p.paymentDate || p.date,
      'Notes': p.notes || '',
    }));
    const wsPayments = XLSX.utils.json_to_sheet(payData);
    XLSX.utils.book_append_sheet(wb, wsPayments, 'Payments');

    // 4. Expenses Sheet
    const expData = expenses.map((e) => ({
      'Date': e.date,
      'Category': e.category,
      'Amount': e.amount,
      'Payment Mode': e.mode || 'cash',
      'Notes': e.title || e.notes || '',
    }));
    const wsExp = XLSX.utils.json_to_sheet(expData);
    XLSX.utils.book_append_sheet(wb, wsExp, 'Expenses');

    // 5. Investments Sheet
    const invData = investments.map((i) => ({
      'Investor': i.investorName,
      'Amount': i.amount,
      'Type': i.investmentType,
      'Start Date': i.startDate,
      'Returned': i.totalReturned || 0,
      'Status': i.status,
    }));
    const wsInv = XLSX.utils.json_to_sheet(invData);
    XLSX.utils.book_append_sheet(wb, wsInv, 'Investments');

    // Download .xlsx file directly
    XLSX.writeFile(wb, `VK_Bankers_Ledger_${new Date().toISOString().slice(0, 10)}.xlsx`);
    return { success: true };
  },

  downloadBackup: async () => {
    return api.exportBackupJSON();
  },

  downloadExcelBackup: async () => {
    const baseUrl = getApiBaseUrl();
    const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
    const token = isRemembered
      ? localStorage.getItem('fintrack_token')
      : sessionStorage.getItem('fintrack_token');
    const headers = {};
    if (token && token.trim() && token !== 'undefined' && token !== 'null') {
      headers['Authorization'] = `Bearer ${token.trim()}`;
    }

    const res = await fetch(`${baseUrl}/api/backup/excel`, {
      method: 'GET',
      headers,
    });

    if (!res.ok) {
      if (res.status === 403) {
        throw new Error('Access denied: Only the owner account can download database backups.');
      }
      if (res.status === 401) {
        throw new Error('Session expired or unauthorized. Please log in again.');
      }
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.message || `Failed to download backup (HTTP ${res.status})`);
    }

    return await res.blob();
  },

  sendBackupEmailNow: async () => {
    const baseUrl = getApiBaseUrl();
    const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
    const token = isRemembered
      ? localStorage.getItem('fintrack_token')
      : sessionStorage.getItem('fintrack_token');
    const headers = { 'Content-Type': 'application/json' };
    if (token && token.trim() && token !== 'undefined' && token !== 'null') {
      headers['Authorization'] = `Bearer ${token.trim()}`;
    }

    const res = await fetch(`${baseUrl}/api/backup/email-now`, {
      method: 'POST',
      headers,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
      if (res.status === 403) {
        throw new Error('Access denied: Only owner accounts can trigger email backups.');
      }
      throw new Error(data.message || `Failed to send email backup (HTTP ${res.status})`);
    }

    return data;
  },

  getFullBackupData: async () => {
    const baseUrl = getApiBaseUrl();
    const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
    const token = isRemembered
      ? localStorage.getItem('fintrack_token')
      : sessionStorage.getItem('fintrack_token');
    const headers = {};
    if (token && token.trim() && token !== 'undefined' && token !== 'null') {
      headers['Authorization'] = `Bearer ${token.trim()}`;
    }

    try {
      const res = await fetch(`${baseUrl}/api/backup/data`, {
        method: 'GET',
        headers,
      });

      if (res.ok) {
        const json = await res.json();
        if (json.success && json.data) {
          return json.data;
        }
      }
    } catch (e) {
      console.warn('Backend /api/backup/data error, using aggregated client collections:', e);
    }

    // Fallback: compile from existing client API queries / local storage
    const [customersRes, loansRes, paymentsRes, investmentsRes, expensesRes] = await Promise.all([
      api.getCustomers().catch(() => ({ customers: [] })),
      api.getLoans({ limit: 10000 }).catch(() => ({ loans: [] })),
      api.getPayments({ limit: 20000 }).catch(() => ({ payments: [] })),
      api.getInvestments().catch(() => ({ investments: [] })),
      api.getExpenses().catch(() => ({ expenses: [] })),
    ]);

    return {
      customers: customersRes?.customers || getStored(STORAGE_KEYS.CUSTOMERS, []),
      loans: loansRes?.loans || getStored(STORAGE_KEYS.LOANS, []),
      payments: paymentsRes?.payments || getStored(STORAGE_KEYS.PAYMENTS, []),
      investments: investmentsRes?.investments || getStored(STORAGE_KEYS.INVESTMENTS, []),
      expenses: expensesRes?.expenses || getStored(STORAGE_KEYS.EXPENSES, []),
      exportedAt: new Date().toISOString(),
    };
  },

  restoreBackup: async (jsonOrObject) => {
    let data = jsonOrObject;
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data);
      } catch (err) {
        throw new Error('Invalid JSON backup file: Could not parse text');
      }
    }

    if (!data || typeof data !== 'object') {
      throw new Error('Invalid backup file format');
    }

    const payload = data.data && typeof data.data === 'object' ? data.data : data;

    const customers = Array.isArray(payload.customers) ? payload.customers : [];
    const loans = Array.isArray(payload.loans) ? payload.loans : [];
    const payments = Array.isArray(payload.payments) ? payload.payments : [];
    const expenses = Array.isArray(payload.expenses) ? payload.expenses : [];
    const investments = Array.isArray(payload.investments) ? payload.investments : [];
    const dailyClosings = Array.isArray(payload.dailyClosings) ? payload.dailyClosings : [];
    const settings = payload.settings && typeof payload.settings === 'object' ? payload.settings : null;

    if (Array.isArray(payload.customers)) {
      setStored(STORAGE_KEYS.CUSTOMERS, customers);
    }
    if (Array.isArray(payload.loans)) {
      setStored(STORAGE_KEYS.LOANS, loans);
    }
    if (Array.isArray(payload.payments)) {
      setStored(STORAGE_KEYS.PAYMENTS, payments);
    }
    if (settings) {
      setStored(STORAGE_KEYS.SETTINGS, settings);
    }
    if (Array.isArray(payload.investments)) {
      setStored(STORAGE_KEYS.INVESTMENTS, investments);
    }
    if (Array.isArray(payload.expenses)) {
      setStored(STORAGE_KEYS.EXPENSES, expenses);
    }

    const res = await safeFetchJson('/api/sync/import', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({
        customers,
        loans,
        payments,
        expenses,
        investments,
        dailyClosings,
        settings,
      }),
    });

    if (!res.ok || !res.data?.success) {
      throw new Error(res.error || res.data?.message || 'Failed to upload restored backup to cloud server');
    }

    return {
      success: true,
      imported: res.data.imported || {
        customers: customers.length,
        loans: loans.length,
        payments: payments.length,
        expenses: expenses.length,
        investments: investments.length,
        dailyClosings: dailyClosings.length,
      },
    };
  },

  clearAllData: async () => {
    if (typeof window !== 'undefined' && window.localStorage) {
      localStorage.setItem(STORAGE_KEYS.CUSTOMERS, JSON.stringify([]));
      localStorage.setItem(STORAGE_KEYS.LOANS, JSON.stringify([]));
      localStorage.setItem(STORAGE_KEYS.PAYMENTS, JSON.stringify([]));
      localStorage.setItem(STORAGE_KEYS.INVESTMENTS, JSON.stringify([]));
      localStorage.setItem(STORAGE_KEYS.EXPENSES, JSON.stringify([]));
      localStorage.removeItem('fintrack_loan_form_draft');
    }
    if (typeof window !== 'undefined' && 'caches' in window) {
      try {
        const names = await caches.keys();
        await Promise.all(names.map((n) => caches.delete(n)));
      } catch (e) {}
    }
    try {
      await safeFetchJson('/api/settings/clear-all-data', {
        method: 'POST',
        headers: getHeaders(),
      });
    } catch (e) {}
    return { success: true };
  },

  getUserProfile: async () => {
    const result = await safeFetchJson('/api/auth/me', { headers: getHeaders() });
    if (result.ok && result.data?.user) return result.data.user;
    const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
    const local = isRemembered
      ? localStorage.getItem('fintrack_user')
      : sessionStorage.getItem('fintrack_user');
    return local ? JSON.parse(local) : null;
  },

  getAgents: async () => {
    try {
      const res = await safeFetchJson('/api/auth/agents', { headers: getHeaders() });
      if (res.ok && Array.isArray(res.data?.agents)) {
        return res.data.agents;
      }
    } catch (e) {}
    return [];
  },

  updateUserProfile: async (profileData) => {
    const result = await safeFetchJson('/api/auth/profile', {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(profileData),
    });
    const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
    if (result.ok && result.data?.user) {
      if (isRemembered) {
        localStorage.setItem('fintrack_user', JSON.stringify(result.data.user));
      } else {
        sessionStorage.setItem('fintrack_user', JSON.stringify(result.data.user));
      }
      return result.data.user;
    }
    const local = isRemembered
      ? localStorage.getItem('fintrack_user')
      : sessionStorage.getItem('fintrack_user');
    if (local) {
      try {
        const u = JSON.parse(local);
        const merged = { ...u, ...profileData };
        if (isRemembered) {
          localStorage.setItem('fintrack_user', JSON.stringify(merged));
        } else {
          sessionStorage.setItem('fintrack_user', JSON.stringify(merged));
        }
        return merged;
      } catch (e) {}
    }
    throw new Error(result.error || 'Failed to update profile');
  },

  refreshToken: async () => {
    const isRemembered = localStorage.getItem('fintrack_remember') === 'true';
    const currentToken = isRemembered
      ? localStorage.getItem('fintrack_token')
      : sessionStorage.getItem('fintrack_token');
    if (!currentToken) return null;
    const res = await safeFetchJson('/api/auth/refresh', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ token: currentToken }),
    });
    if (res.ok && res.data?.token) {
      if (isRemembered) {
        localStorage.setItem('fintrack_token', res.data.token);
        if (res.data.user) {
          localStorage.setItem('fintrack_user', JSON.stringify(res.data.user));
        }
      } else {
        sessionStorage.setItem('fintrack_token', res.data.token);
        if (res.data.user) {
          sessionStorage.setItem('fintrack_user', JSON.stringify(res.data.user));
        }
      }
      return res.data;
    }
    return null;
  },

  // ==========================================
  // EMI MODULE CLIENT API
  // ==========================================
  getEMIDashboardStats: async (agentId) => {
    const q = agentId && agentId !== 'all' ? `?agentId=${encodeURIComponent(agentId)}` : '';
    const res = await safeFetchJson(`/api/emi/dashboard${q}`, { headers: getHeaders() });
    if (res.ok && res.data?.stats) {
      return { success: true, stats: res.data.stats };
    }
    return { success: false, stats: null, error: res.error };
  },

  getEMILoans: async (params = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.append('status', params.status);
    if (params.search) query.append('search', params.search);
    if (params.area) query.append('area', params.area);
    if (params.agentId) query.append('agentId', params.agentId);
    if (params.page) query.append('page', params.page);

    const res = await safeFetchJson(`/api/emi/loans?${query.toString()}`, { headers: getHeaders() });
    if (res.ok && res.data?.loans) {
      return { success: true, loans: res.data.loans, count: res.data.count, total: res.data.total };
    }
    return { success: false, loans: [], error: res.error };
  },

  getEMILoanById: async (id) => {
    const res = await safeFetchJson(`/api/emi/loans/${id}`, { headers: getHeaders() });
    if (res.ok && res.data?.loan) {
      return { success: true, loan: res.data.loan, payments: res.data.payments || [] };
    }
    return { success: false, loan: null, error: res.error };
  },

  getEMIProducts: async () => {
    const res = await safeFetchJson('/api/emi/products', { headers: getHeaders() });
    if (res.ok && Array.isArray(res.data?.products)) {
      try {
        localStorage.setItem('fintrack_emi_products', JSON.stringify(res.data.products));
      } catch (e) {}
      return { success: true, products: res.data.products };
    }
    try {
      const cached = JSON.parse(localStorage.getItem('fintrack_emi_products') || '[]');
      return { success: true, products: Array.isArray(cached) ? cached : [] };
    } catch (e) {
      return { success: false, products: [] };
    }
  },

  saveEMIProduct: async (productData) => {
    const res = await safeFetchJson('/api/emi/products', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(productData),
    });
    if (res.ok && res.data?.product) {
      return { success: true, product: res.data.product };
    }
    throw new Error(res.error || res.data?.message || 'Failed to save product');
  },

  updateEMIProduct: async (id, productData) => {
    const res = await safeFetchJson(`/api/emi/products/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(productData),
    });
    if (res.ok && res.data?.product) {
      return { success: true, product: res.data.product, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to update product');
  },

  deleteEMIProduct: async (id) => {
    const res = await safeFetchJson(`/api/emi/products/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) {
      return { success: true, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to delete product');
  },

  createEMILoan: async (loanData) => {
    const res = await safeFetchJson('/api/emi/loans', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(loanData),
    });
    if (res.ok && res.data?.loan) {
      if (loanData.saveProduct && loanData.product?.name) {
        try {
          const cached = JSON.parse(localStorage.getItem('fintrack_emi_products') || '[]');
          const next = [
            {
              _id: `prod_${Date.now()}`,
              name: loanData.product.name,
              brandModel: loanData.product.brandModel || '',
              category: loanData.product.category || '',
              price: Number(loanData.product.price) || 0,
            },
            ...(Array.isArray(cached) ? cached : []).filter(
              (p) => (p.name || '').toLowerCase() !== loanData.product.name.toLowerCase()
            ),
          ];
          localStorage.setItem('fintrack_emi_products', JSON.stringify(next.slice(0, 200)));
        } catch (e) {}
      }
      return { success: true, loan: res.data.loan, customer: res.data.customer, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to create EMI loan');
  },

  recordEMIPayment: async (paymentData) => {
    const res = await safeFetchJson('/api/emi/payments', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(paymentData),
    });
    if (res.ok && res.data?.receipt) {
      return { success: true, receipt: res.data.receipt, loan: res.data.loan, message: res.data.message };
    }
    try {
      await addToSyncQueue({
        type: 'CREATE_EMI_PAYMENT',
        endpoint: '/api/emi/payments',
        method: 'POST',
        data: paymentData,
      });
      return {
        success: true,
        offline: true,
        receipt: {
          receiptNo: `OFFLINE-EMI-${Date.now().toString().slice(-4)}`,
          amount: paymentData.amount,
          mode: paymentData.mode || 'cash',
          paymentDate: new Date(),
        },
      };
    } catch (e) {
      throw new Error(res.error || 'Failed to record EMI payment');
    }
  },

  updateEMIPayment: async (paymentId, paymentData) => {
    const res = await safeFetchJson(`/api/emi/payments/${paymentId}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(paymentData),
    });
    if (res.ok && res.data?.success) {
      return { success: true, payment: res.data.payment, loan: res.data.loan, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to update EMI payment');
  },

  reverseEMIPayment: async (paymentId, reason) => {
    const res = await safeFetchJson(`/api/emi/payments/${paymentId}/reverse`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ reason }),
    });
    if (res.ok && res.data?.success) {
      return { success: true, message: res.data.message, loan: res.data.loan };
    }
    throw new Error(res.error || res.data?.message || 'Failed to reverse payment');
  },

  getForeclosureQuote: async (loanId) => {
    const res = await safeFetchJson(`/api/emi/loans/${loanId}/foreclosure-quote`, { headers: getHeaders() });
    if (res.ok && res.data?.quote) {
      return { success: true, quote: res.data.quote };
    }
    return { success: false, error: res.error };
  },

  forecloseEMILoan: async (loanId, settlementData) => {
    const res = await safeFetchJson(`/api/emi/loans/${loanId}/foreclose`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(settlementData),
    });
    if (res.ok && res.data?.loan) {
      return { success: true, loan: res.data.loan, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to foreclose EMI loan');
  },

  rescheduleEMIInstallment: async (loanId, rescheduleData) => {
    const res = await safeFetchJson(`/api/emi/loans/${loanId}/reschedule`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(rescheduleData),
    });
    if (res.ok && res.data?.loan) {
      return { success: true, loan: res.data.loan, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to reschedule installment');
  },

  updateEMIInstallment: async (loanId, installmentNo, data) => {
    const res = await safeFetchJson(`/api/emi/loans/${loanId}/installments/${installmentNo}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (res.ok && res.data?.loan) {
      return { success: true, loan: res.data.loan, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to update installment');
  },

  getEMICustomers: async (params = {}) => {
    const query = new URLSearchParams();
    if (params.search) query.append('search', params.search);
    if (params.area) query.append('area', params.area);

    const res = await safeFetchJson(`/api/emi/customers?${query.toString()}`, { headers: getHeaders() });
    if (res.ok && res.data?.customers) {
      return { success: true, customers: res.data.customers };
    }
    return { success: false, customers: [], error: res.error };
  },

  createEMICustomer: async (customerData) => {
    const res = await safeFetchJson('/api/emi/customers', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(customerData),
    });
    if (res.ok && res.data?.customer) {
      return { success: true, customer: res.data.customer, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to register customer');
  },

  updateEMICustomer: async (id, customerData) => {
    const res = await safeFetchJson(`/api/emi/customers/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(customerData),
    });
    if (res.ok && res.data?.customer) {
      return { success: true, customer: res.data.customer, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to update borrower');
  },

  deleteEMICustomer: async (id, force = false) => {
    const res = await safeFetchJson(`/api/emi/customers/${id}${force ? '?force=true' : ''}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) {
      return { success: true, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to delete borrower');
  },

  updateEMILoan: async (id, data) => {
    const res = await safeFetchJson(`/api/emi/loans/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(data),
    });
    if (res.ok && res.data?.loan) {
      return { success: true, loan: res.data.loan, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to update EMI loan');
  },

  deleteEMILoan: async (id) => {
    const res = await safeFetchJson(`/api/emi/loans/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) {
      return { success: true, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to delete EMI loan');
  },

  getEMIPayments: async (params = {}) => {
    const query = new URLSearchParams();
    if (params.loanId) query.append('loanId', params.loanId);
    if (params.mode && params.mode !== 'all') query.append('mode', params.mode);
    if (params.status && params.status !== 'all') query.append('status', params.status);
    if (params.search) query.append('search', params.search);

    const res = await safeFetchJson(`/api/emi/payments?${query.toString()}`, { headers: getHeaders() });
    if (res.ok && Array.isArray(res.data?.payments)) {
      return { success: true, payments: res.data.payments };
    }
    return { success: false, payments: [], error: res.error };
  },

  clearEMIData: async () => {
    const res = await safeFetchJson('/api/emi/clear-all-data', {
      method: 'POST',
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) {
      return { success: true, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to clear EMI data');
  },

  exportEMIExcel: async () => {
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `VK_Bankers_EMI_Report_${dateStr}.xlsx`;
    try {
      const baseUrl = getApiBaseUrl();
      if (baseUrl) {
        const resp = await fetch(`${baseUrl}/api/emi/export/excel`, {
          method: 'GET',
          headers: getHeaders(),
        });
        if (resp.ok) {
          const blob = await resp.blob();
          const url = window.URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.URL.revokeObjectURL(url);
          return { success: true };
        }
      }
    } catch (e) {
      console.warn('Backend EMI Excel export fallback:', e.message);
    }

    // Client-side fallback using SheetJS (XLSX)
    const loansRes = await api.getEMILoans({});
    const loans = loansRes?.loans || [];
    const rows = loans.map((l) => ({
      'EMI No': l.emiNo,
      'Customer Name': l.customerName,
      Phone: l.customerPhone || '',
      Area: l.customerArea || '',
      'Principal (₹)': l.principal || 0,
      'Interest %': l.interestRatePercent || 0,
      'Tenure (Months)': l.tenureMonths || 0,
      'Monthly EMI (₹)': l.installmentAmount || 0,
      'Total Payable (₹)': l.totalPayable || 0,
      'Collected (₹)': l.totalCollected || 0,
      'Pending Balance (₹)': l.remainingBalance || 0,
      Status: (l.status || 'active').toUpperCase(),
    }));
    const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Info: 'No EMI loans recorded yet' }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'EMI Portfolio');
    XLSX.writeFile(wb, filename);
    return { success: true };
  },

  // ==========================================
  // AGENT MANAGEMENT (Owner only)
  // ==========================================
  getAgentsList: async () => {
    const res = await safeFetchJson('/api/auth/agents', { headers: getHeaders() });
    if (res.ok && res.data?.agents) {
      return { success: true, agents: res.data.agents };
    }
    return { success: false, agents: [], error: res.error };
  },

  createAgent: async (agentData) => {
    const res = await safeFetchJson('/api/auth/agents', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify(agentData),
    });
    if (res.ok && res.data?.agent) {
      return { success: true, agent: res.data.agent, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to create agent');
  },

  updateAgent: async (id, agentData) => {
    const res = await safeFetchJson(`/api/auth/agents/${id}`, {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(agentData),
    });
    if (res.ok && res.data?.agent) {
      return { success: true, agent: res.data.agent, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to update agent');
  },

  toggleAgentStatus: async (id) => {
    const res = await safeFetchJson(`/api/auth/agents/${id}/status`, {
      method: 'PATCH',
      headers: getHeaders(),
    });
    if (res.ok && res.data?.agent) {
      return { success: true, agent: res.data.agent, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to toggle status');
  },

  resetAgentPassword: async (id, newPassword) => {
    const res = await safeFetchJson(`/api/auth/agents/${id}/reset-password`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ newPassword }),
    });
    if (res.ok && res.data?.success) {
      return { success: true, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to reset password');
  },

  deleteAgent: async (id) => {
    const res = await safeFetchJson(`/api/auth/agents/${id}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) {
      return { success: true, message: res.data.message };
    }
    throw new Error(res.error || res.data?.message || 'Failed to delete agent');
  },

  getSyncStatus,
  flushOfflineQueue: (forceClear = false) => flushOfflineQueue(safeFetchJson, getHeaders, forceClear),
  clearSyncQueue: clearStuckSyncQueue,
  cleanseDumpData: () => {},
  getLocalCounts,
  getApiBaseUrl,
  setApiBaseUrl,

  // Evidence feature (additive endpoints)
  getAllEvidence: async () => {
    const res = await safeFetchJson('/api/evidence', {
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) return res.data.items || [];
    throw new Error(res.error || res.data?.message || 'Failed to load evidence');
  },

  getEvidence: async (parentId) => {
    const res = await safeFetchJson(`/api/evidence/${encodeURIComponent(parentId)}`, {
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) return res.data.items || [];
    throw new Error(res.error || res.data?.message || 'Failed to load evidence');
  },

  uploadEvidence: async (parentId, { fileData, fileType, note }) => {
    const res = await safeFetchJson(`/api/evidence/${encodeURIComponent(parentId)}`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ fileData, fileType, note }),
    });
    if (res.ok && res.data?.success) return res.data.item;
    throw new Error(res.error || res.data?.message || 'Failed to upload evidence');
  },

  deleteEvidence: async (id) => {
    const res = await safeFetchJson(`/api/evidence/item/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: getHeaders(),
    });
    if (res.ok && res.data?.success) return res.data;
    throw new Error(res.error || res.data?.message || 'Failed to delete evidence');
  },

  fetchEvidenceBlobUrl: async (fileUrl) => {
    if (!fileUrl) return '';
    if (/^(data|blob):/i.test(fileUrl)) return fileUrl;
    const baseUrl = getApiBaseUrl();
    const fullUrl = /^https?:\/\//i.test(fileUrl)
      ? fileUrl
      : `${baseUrl}${fileUrl.startsWith('/') ? '' : '/'}${fileUrl}`;
    const headers = getHeaders();
    delete headers['Content-Type'];
    const res = await fetch(fullUrl, { headers });
    if (!res.ok) {
      throw new Error(`Failed to load evidence file (${res.status})`);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
};

if (typeof window !== 'undefined') {
  // Start background sync polling every 5s with offline IndexedDB queue processor
  setTimeout(() => {
    initSyncManager({
      checkBackendHealth: api.checkBackendHealth,
      safeFetchJson,
      getHeaders,
    });
  }, 1000);
}

export default api;
