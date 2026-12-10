/**
 * Client-side mirror of Borrower Trust Score (0-100) for offline/local-cache mode
 * and UI rendering when server-enriched trustScore is absent.
 */
export const computeBorrowerTrustScore = ({ loans = [], payments = [] } = {}) => {
  const loanList = Array.isArray(loans) ? loans : [];
  const paymentList = Array.isArray(payments) ? payments : [];

  if (loanList.length === 0) {
    return {
      score: 65,
      tier: 'fair',
      label: 'Fair',
      labelTa: 'நடுத்தரம்',
      suggestedSafeLimit: 15000,
      renewalEligible: true,
      completedLoans: 0,
      activeLoans: 0,
      overdueInstallments: 0,
      totalLoans: 0,
      summary: 'New borrower · Starter limit ₹15,000',
    };
  }

  const todayStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

  let completedLoans = 0;
  let activeLoans = 0;
  let overdueLoans = 0;
  let defaultedLoans = 0;
  let totalInstallments = 0;
  let paidInstallments = 0;
  let overdueInstallments = 0;
  let totalPenalties = 0;
  let totalOutstanding = 0;
  let maxPrevPrincipal = 0;

  for (const loan of loanList) {
    const status = String(loan.status || '').toLowerCase();
    const rem = Number(loan.remainingBalance != null ? loan.remainingBalance : loan.totalPayable || loan.principal) || 0;
    const principal = Number(loan.principal) || 0;
    if (principal > maxPrevPrincipal) maxPrevPrincipal = principal;
    totalPenalties += Number(loan.totalPenalties) || 0;

    if (status === 'completed' || status === 'closed' || rem <= 0) {
      completedLoans += 1;
    } else {
      activeLoans += 1;
      totalOutstanding += Math.max(0, rem);
      if (status === 'overdue') overdueLoans += 1;
      if (status === 'defaulted') defaultedLoans += 1;
    }

    const schedule = Array.isArray(loan.schedule) ? loan.schedule : [];
    for (const inst of schedule) {
      totalInstallments += 1;
      if (inst.status === 'paid') {
        paidInstallments += 1;
      } else if (!['holiday', 'leave', 'missed'].includes(inst.status)) {
        const rawDue = inst.rescheduled_due_date || inst.dueDate;
        if (rawDue) {
          const d = new Date(rawDue);
          if (!Number.isNaN(d.getTime())) {
            const dueStr = new Intl.DateTimeFormat('en-CA', {
              timeZone: 'Asia/Kolkata',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            }).format(d);
            if (dueStr < todayStr) overdueInstallments += 1;
          }
        }
      }
    }
  }

  let score = 60;
  score += Math.min(25, completedLoans * 10);
  if (totalInstallments > 0) {
    score += Math.round((paidInstallments / totalInstallments) * 20);
  } else if (completedLoans > 0) {
    score += 15;
  }
  if (paymentList.length >= 5) score += 5;

  score -= Math.min(32, overdueInstallments * 8);
  if (overdueLoans > 0) score -= 10;
  if (defaultedLoans > 0) score -= 25;
  if (totalPenalties > 0) score -= 8;

  score = Math.max(0, Math.min(100, Math.round(score)));

  let tier = 'fair';
  let label = 'Fair';
  let labelTa = 'நடுத்தரம்';
  if (score >= 75) {
    tier = 'trusted';
    label = 'Trusted';
    labelTa = 'நம்பகமானவர்';
  } else if (score < 45) {
    tier = 'watchlist';
    label = 'Watchlist';
    labelTa = 'கவனிக்கத்தக்கவர்';
  }

  const baseRef = Math.max(10000, maxPrevPrincipal);
  const roundTo1k = (v) => Math.max(5000, Math.round(v / 1000) * 1000);

  let suggestedSafeLimit;
  let renewalEligible = false;
  if (tier === 'trusted') {
    suggestedSafeLimit = roundTo1k(Math.max(25000, baseRef * 1.25));
    renewalEligible = true;
  } else if (tier === 'fair') {
    suggestedSafeLimit = roundTo1k(baseRef);
    renewalEligible = totalOutstanding <= baseRef * 0.6;
  } else {
    suggestedSafeLimit = roundTo1k(baseRef * 0.5);
    renewalEligible = false;
  }

  return {
    score,
    tier,
    label,
    labelTa,
    suggestedSafeLimit,
    renewalEligible,
    completedLoans,
    activeLoans,
    overdueInstallments,
    totalLoans: loanList.length,
    summary:
      tier === 'trusted'
        ? `${completedLoans} settled · Top-up eligible up to ₹${suggestedSafeLimit.toLocaleString('en-IN')}`
        : tier === 'fair'
        ? `${overdueInstallments} overdue · Safe limit ₹${suggestedSafeLimit.toLocaleString('en-IN')}`
        : `${overdueInstallments} overdue · Cautious limit ₹${suggestedSafeLimit.toLocaleString('en-IN')}`,
  };
};
