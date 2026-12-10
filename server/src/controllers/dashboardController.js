import mongoose from 'mongoose';
import Loan from '../models/Loan.js';
import Payment from '../models/Payment.js';
import Customer from '../models/Customer.js';
import Expense from '../models/Expense.js';
import Investment from '../models/Investment.js';
import EMILoan from '../models/EMILoan.js';
import {
  getEffectiveDueDate,
  getISTDateStr,
  isInstallmentPayable,
} from '../utils/installmentHelpers.js';

export const getDashboardStats = async (req, res, next) => {
  try {
    const today = new Date();
    const todayStr = getISTDateStr(today);
    const startOfToday = new Date(`${todayStr}T00:00:00.000+05:30`);
    const endOfToday = new Date(`${todayStr}T23:59:59.999+05:30`);

    // 1. Overall Loan Aggregate (Separating Active Loans vs Settled Loans)
    // Robust per-loan interest expression supporting upfront deduction, addon, disbursed difference, and interest percentage
    const loanInterestExpr = {
      $cond: [
        { $gt: ['$chargeAmount', 0] },
        '$chargeAmount',
        {
          $cond: [
            { $gt: ['$totalPayable', '$principal'] },
            { $subtract: ['$totalPayable', '$principal'] },
            {
              $cond: [
                {
                  $and: [
                    { $gt: ['$disbursedAmount', 0] },
                    { $lt: ['$disbursedAmount', '$principal'] },
                  ],
                },
                { $subtract: ['$principal', '$disbursedAmount'] },
                {
                  $round: [
                    {
                      $multiply: [
                        { $ifNull: ['$principal', 0] },
                        { $divide: [{ $ifNull: ['$interestPercent', 0] }, 100] },
                      ],
                    },
                    0,
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const isClient = req.user?.role === 'client';
    const clientCustIds = isClient ? [req.user.customerId, req.user._id].filter(Boolean) : [];
    const clientFilter = isClient
      ? {
          $or: [
            ...(clientCustIds.length > 0 ? [{ customerId: { $in: clientCustIds } }] : []),
            ...(req.user.phone ? [{ customerPhone: req.user.phone }] : []),
          ],
        }
      : {};
    if (isClient && clientFilter.$or.length === 0) {
      clientFilter.$or.push({ _id: null });
    }

    const validLoanIds = isClient ? await Loan.find(clientFilter).distinct('_id') : [];
    const paymentScopeFilter = isClient ? { loanId: { $in: validLoanIds } } : {};

    const loanMatchPipeline = Object.keys(clientFilter).length > 0 ? [{ $match: clientFilter }] : [];

    const loanAggregate = await Loan.aggregate([
      ...loanMatchPipeline,
      {
        $group: {
          _id: null,
          totalPrincipal: { $sum: '$principal' },
          totalPayable: { $sum: '$totalPayable' },
          totalCollected: { $sum: '$totalCollected' },
          totalRemaining: { $sum: '$remainingBalance' },
          totalLoans: { $sum: 1 },
          activeLoans: {
            $sum: {
              $cond: [{ $in: ['$status', ['active', 'overdue', 'Active', 'Overdue']] }, 1, 0],
            },
          },
          overdueLoans: {
            $sum: {
              $cond: [{ $in: ['$status', ['overdue', 'Overdue']] }, 1, 0],
            },
          },
          completedLoans: {
            $sum: {
              $cond: [{ $in: ['$status', ['completed', 'closed', 'Completed', 'Closed']] }, 1, 0],
            },
          },
          // Active loans principal and totalPayable
          activePrincipal: {
            $sum: {
              $cond: [{ $in: ['$status', ['active', 'overdue', 'Active', 'Overdue']] }, '$principal', 0],
            },
          },
          activeTotalPayable: {
            $sum: {
              $cond: [{ $in: ['$status', ['active', 'overdue', 'Active', 'Overdue']] }, '$totalPayable', 0],
            },
          },
          activeChargeAmount: {
            $sum: {
              $cond: [{ $in: ['$status', ['active', 'overdue', 'Active', 'Overdue']] }, { $ifNull: ['$chargeAmount', 0] }, 0],
            },
          },
          activeInterest: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $in: ['$status', ['active', 'overdue', 'Active', 'Overdue']] },
                    {
                      $and: [
                        { $not: [{ $in: ['$status', ['completed', 'closed', 'Completed', 'Closed']] }] },
                        { $gt: [{ $ifNull: ['$remainingBalance', '$principal'] }, 0] },
                      ],
                    },
                  ],
                },
                loanInterestExpr,
                0,
              ],
            },
          },
          activeCollected: {
            $sum: {
              $cond: [{ $in: ['$status', ['active', 'overdue', 'Active', 'Overdue']] }, '$totalCollected', 0],
            },
          },
          // Settled loans principal and totalCollected/totalPayable
          settledPrincipal: {
            $sum: {
              $cond: [{ $in: ['$status', ['completed', 'closed', 'Completed', 'Closed']] }, '$principal', 0],
            },
          },
          settledTotalPayable: {
            $sum: {
              $cond: [{ $in: ['$status', ['completed', 'closed', 'Completed', 'Closed']] }, '$totalPayable', 0],
            },
          },
          settledChargeAmount: {
            $sum: {
              $cond: [{ $in: ['$status', ['completed', 'closed', 'Completed', 'Closed']] }, { $ifNull: ['$chargeAmount', 0] }, 0],
            },
          },
          settledInterest: {
            $sum: {
              $cond: [
                { $in: ['$status', ['completed', 'closed', 'Completed', 'Closed']] },
                loanInterestExpr,
                0,
              ],
            },
          },
          settledAmount: {
            $sum: {
              $cond: [{ $in: ['$status', ['completed', 'closed', 'Completed', 'Closed']] }, '$totalCollected', 0],
            },
          },
          lentFromInvestment: {
            $sum: {
              $cond: [{ $ne: ['$fundingSource', 'hand_cash'] }, '$principal', 0],
            },
          },
          disbursedFromInvestment: {
            $sum: {
              $cond: [{ $ne: ['$fundingSource', 'hand_cash'] }, { $ifNull: ['$disbursedAmount', '$principal'] }, 0],
            },
          },
          investmentLoansCount: {
            $sum: {
              $cond: [{ $ne: ['$fundingSource', 'hand_cash'] }, 1, 0],
            },
          },
          lentFromHandCash: {
            $sum: {
              $cond: [{ $eq: ['$fundingSource', 'hand_cash'] }, '$principal', 0],
            },
          },
          disbursedFromHandCash: {
            $sum: {
              $cond: [{ $eq: ['$fundingSource', 'hand_cash'] }, { $ifNull: ['$disbursedAmount', '$principal'] }, 0],
            },
          },
          handCashLoansCount: {
            $sum: {
              $cond: [{ $eq: ['$fundingSource', 'hand_cash'] }, 1, 0],
            },
          },
        },
      },
    ]);

    const totalStats = loanAggregate[0] || {
      totalPrincipal: 0,
      totalPayable: 0,
      totalCollected: 0,
      totalRemaining: 0,
      totalLoans: 0,
      activeLoans: 0,
      overdueLoans: 0,
      completedLoans: 0,
      activePrincipal: 0,
      activeTotalPayable: 0,
      activeChargeAmount: 0,
      activeInterest: 0,
      activeCollected: 0,
      settledPrincipal: 0,
      settledTotalPayable: 0,
      settledChargeAmount: 0,
      settledInterest: 0,
      settledAmount: 0,
      lentFromInvestment: 0,
      disbursedFromInvestment: 0,
      investmentLoansCount: 0,
      lentFromHandCash: 0,
      disbursedFromHandCash: 0,
      handCashLoansCount: 0,
    };

    // 1. Settled Amount: Total overall amount from 100% completed accounts
    const settledAmount = totalStats.settledAmount || totalStats.settledTotalPayable || 0;

    // 2. Profit from Settled: Pure profit/interest realized exclusively from completed loans
    // Supports upfront deduction loans (settledInterest / settledChargeAmount) and addon loans
    const profitFromSettled = Math.max(
      totalStats.settledInterest || 0,
      totalStats.settledChargeAmount || 0,
      Math.max(0, (totalStats.settledTotalPayable || totalStats.settledAmount) - totalStats.settledPrincipal)
    );

    // 3. Active Interest: Expected interest currently sitting in active/running loans.
    // When a loan completes, it automatically leaves active loans, which reduces activeInterest and transfers into profitFromSettled!
    // Supports upfront deduction loans (activeInterest / activeChargeAmount) and addon loans
    const activeInterest = Math.max(
      totalStats.activeInterest || 0,
      totalStats.activeChargeAmount || 0,
      Math.max(0, totalStats.activeTotalPayable - totalStats.activePrincipal)
    );

    // Keep profitEarned mapped to profitFromSettled for consistency
    const profitEarned = profitFromSettled;

    // 2. Finance Type Breakdown (Daily, Weekly, Monthly)
    const typeBreakdown = await Loan.aggregate([
      ...loanMatchPipeline,
      {
        $group: {
          _id: { $toLower: { $ifNull: ['$financeType', 'daily'] } },
          count: { $sum: 1 },
          activeLoans: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $in: ['$status', ['active', 'overdue', 'Active', 'Overdue']] },
                    { $gt: [{ $ifNull: ['$remainingBalance', 0] }, 0] },
                  ],
                },
                1,
                0,
              ],
            },
          },
          lent: { $sum: '$principal' },
          totalPayable: { $sum: '$totalPayable' },
          collected: { $sum: '$totalCollected' },
          pending: { $sum: '$remainingBalance' },
        },
      },
    ]);

    const financeTypesMap = {
      daily: { type: 'daily', title: 'Daily (தினசரி/தண்டல்)', activeLoans: 0, lent: 0, collected: 0, pending: 0, count: 0 },
      weekly: { type: 'weekly', title: 'Weekly (வாரத்தவணை)', activeLoans: 0, lent: 0, collected: 0, pending: 0, count: 0 },
      monthly: { type: 'monthly', title: 'Monthly (மாதத்தவணை)', activeLoans: 0, lent: 0, collected: 0, pending: 0, count: 0 },
    };

    typeBreakdown.forEach((item) => {
      let key = String(item._id || '').toLowerCase().trim();
      if (key.includes('daily')) key = 'daily';
      else if (key.includes('week')) key = 'weekly';
      else if (key.includes('month')) key = 'monthly';
      else key = 'daily';

      if (financeTypesMap[key]) {
        financeTypesMap[key] = {
          ...financeTypesMap[key],
          count: (financeTypesMap[key].count || 0) + (item.count || 0),
          activeLoans: (financeTypesMap[key].activeLoans || 0) + (item.activeLoans || 0),
          lent: (financeTypesMap[key].lent || 0) + (item.lent || 0),
          collected: (financeTypesMap[key].collected || 0) + (item.collected || 0),
          pending: (financeTypesMap[key].pending || 0) + (item.pending || 0),
        };
      }
    });

    // 3. Today's Collections (Payments already received today)
    const todayPaymentQuery = {
      date: { $gte: startOfToday, $lte: endOfToday },
      ...paymentScopeFilter,
    };
    const todayPayments = await Payment.find(todayPaymentQuery)
      .populate('customerId', 'name phone area')
      .populate('loanId', 'loanNo financeType')
      .populate('collectedBy', 'name role')
      .sort({ createdAt: -1, date: -1 })
      .lean();

    const todayCollectedAmount = todayPayments.reduce((acc, p) => acc + p.amount, 0);

    // 3b. Fully Completed / Settled Loans (100% Repaid) with accurate realized profit
    const completedLoanQuery = {
      status: 'completed',
      ...(Object.keys(clientFilter).length > 0 ? clientFilter : {}),
    };
    const completedLoansRaw = await Loan.find(completedLoanQuery)
      .populate('customerId', 'name phone area photoUrl')
      .sort({ updatedAt: -1 })
      .limit(30)
      .lean();

    const completedLoansList = completedLoansRaw.map((l) => {
      let profit = 0;
      if (Number(l.chargeAmount) > 0) {
        profit = Number(l.chargeAmount);
      } else if (l.interestType === 'deduction' && Number(l.disbursedAmount) > 0 && Number(l.principal) > Number(l.disbursedAmount)) {
        profit = Number(l.principal) - Number(l.disbursedAmount);
      } else if (Number(l.totalPayable) > Number(l.principal)) {
        profit = Number(l.totalPayable) - Number(l.principal);
      } else if (Number(l.totalCollected) > Number(l.principal)) {
        profit = Number(l.totalCollected) - Number(l.principal);
      } else if (Number(l.interestPercent) > 0 && Number(l.principal) > 0) {
        profit = Math.round((Number(l.principal) * Number(l.interestPercent)) / 100);
      }
      return {
        ...l,
        profit,
      };
    });

    // 4. Today's Due Installments
    // Active/Overdue loans with schedule items due on or before today and not fully paid
    const activeLoanQuery = {
      status: { $in: ['active', 'overdue'] },
      ...(Object.keys(clientFilter).length > 0 ? clientFilter : {}),
    };
    const activeLoans = await Loan.find(activeLoanQuery)
      .select('loanNo customerId customerName customerPhone customerArea financeType principal totalPayable totalCollected remainingBalance duration schedule fieldLogs status updatedAt')
      .populate('customerId', 'name phone area photoUrl')
      .lean();

    const todayDueList = [];
    const derivedOverdueLoans = [];
    let totalDueAmount = 0;
    let overdueInstallmentCount = 0;
    let nextCollection = null;

    const day7Str = getISTDateStr(new Date(startOfToday.getTime() + 7 * 24 * 60 * 60 * 1000));
    const day30Str = getISTDateStr(new Date(startOfToday.getTime() + 30 * 24 * 60 * 60 * 1000));
    let loanInflows7d = 0;
    let loanInflows30d = 0;

    activeLoans.forEach((loan) => {
      let loanHasOverdueInst = false;
      const logs = Array.isArray(loan.fieldLogs) ? loan.fieldLogs : [];
      const todayFieldLog =
        logs.find((l) => l.date === todayStr) ||
        logs.find((l) => l.status === 'promised' && l.promisedDate && l.promisedDate >= todayStr) ||
        null;

      // Find installments due today or overdue using rescheduled_due_date when present; ignore holiday/leave
      loan.schedule.forEach((inst) => {
        if (!isInstallmentPayable(inst)) return;

        const dueDate = getEffectiveDueDate(inst);
        if (!dueDate) return;
        const dueStr = getISTDateStr(dueDate);
        const isDueToday = dueStr === todayStr;
        const isOverdue = dueStr < todayStr;
        const pendingAmt = Math.max(0, (Number(inst.amount) || 0) - (Number(inst.paidAmount) || 0));

        if (!isClient && pendingAmt > 0 && dueStr >= todayStr && dueStr <= day30Str) {
          loanInflows30d += pendingAmt;
          if (dueStr <= day7Str) {
            loanInflows7d += pendingAmt;
          }
        }

        if (!isOverdue && pendingAmt > 0) {
          if (!nextCollection || dueDate.getTime() < new Date(nextCollection.dueDate).getTime()) {
            nextCollection = {
              loanId: loan._id,
              loanNo: loan.loanNo,
              customerName: loan.customerId?.name || loan.customerName || 'Unknown',
              installmentNo: inst.installmentNo,
              dueDate,
              amount: pendingAmt,
            };
          }
        }

        if (isOverdue) {
          loanHasOverdueInst = true;
          overdueInstallmentCount += 1;
        }
        if (isDueToday || isOverdue) {
          totalDueAmount += pendingAmt;
        }

        if (isDueToday || isOverdue) {
            todayDueList.push({
              loanId: loan._id,
              loanNo: loan.loanNo,
              customerId: loan.customerId?._id,
              customerName: loan.customerId?.name || loan.customerName || 'Unknown',
              customerPhone: loan.customerId?.phone || loan.customerPhone || '',
              customerArea: loan.customerId?.area || loan.customerArea || 'General',
              photoUrl: loan.customerId?.photoUrl || '',
              financeType: loan.financeType,
              principal: loan.principal,
              totalPayable: loan.totalPayable,
              totalCollected: loan.totalCollected || 0,
              remainingBalance: loan.remainingBalance,
              duration: loan.duration,
              installmentNo: inst.installmentNo,
              installmentAmount: inst.amount,
              paidAmount: inst.paidAmount || 0,
              dueAmount: inst.amount - (inst.paidAmount || 0),
              dueDate,
              originalDueDate: inst.original_due_date || inst.dueDate,
              rescheduledDueDate: inst.rescheduled_due_date || null,
              isOverdue,
              status: inst.status,
              todayFieldLog,
            });
          }
      });

      if (loanHasOverdueInst) {
        derivedOverdueLoans.push(loan);
      }
    });

    // Sort today's list: overdue first, then by customer name
    todayDueList.sort((a, b) => {
      if (a.isOverdue && !b.isOverdue) return -1;
      if (!a.isOverdue && b.isOverdue) return 1;
      return new Date(a.dueDate) - new Date(b.dueDate);
    });

    // 5. Overdue Loans Alerts List (Computed dynamically ignoring Holiday/Leave & using rescheduled_due_date)
    const overdueLoans = derivedOverdueLoans
      .sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))
      .slice(0, 25);

    // 6. Collection Trend Chart (Last 30 Days in IST)
    const thirtyDaysAgo = new Date(startOfToday.getTime() - 29 * 24 * 60 * 60 * 1000);

    const trendMatch = {
      date: { $gte: thirtyDaysAgo },
      ...(isClient ? { loanId: { $in: validLoanIds } } : {}),
    };

    const trendAggregate = await Payment.aggregate([
      {
        $match: trendMatch,
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: 'Asia/Kolkata' },
          },
          total: { $sum: '$amount' },
          count: { $sum: 1 },
          cashTotal: {
            $sum: { $cond: [{ $eq: ['$mode', 'cash'] }, '$amount', 0] },
          },
          upiTotal: {
            $sum: { $cond: [{ $eq: ['$mode', 'upi'] }, '$amount', 0] },
          },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    // Build complete 30-day timeline with 0s for missing days
    const trendMap = {};
    trendAggregate.forEach((item) => {
      trendMap[item._id] = item;
    });

    const collectionTrend = [];
    let trendTotal30Days = 0;
    let peakCollection = { amount: 0, date: '', displayDate: '' };

    for (let i = 29; i >= 0; i--) {
      const d = new Date(startOfToday.getTime() - i * 24 * 60 * 60 * 1000);
      const dateStr = getISTDateStr(d);
      const [, monthNum, dayNum] = dateStr.split('-').map(Number);
      const entry = trendMap[dateStr];
      const amount = entry ? entry.total : 0;
      const displayDate = `${dayNum}/${monthNum}`;

      trendTotal30Days += amount;
      if (amount > peakCollection.amount) {
        peakCollection = { amount, date: dateStr, displayDate };
      }

      collectionTrend.push({
        date: dateStr,
        displayDate,
        amount,
        cash: entry ? entry.cashTotal : 0,
        upi: entry ? entry.upiTotal : 0,
        count: entry ? entry.count : 0,
      });
    }

    const avgDailyCollection = Math.round(trendTotal30Days / 30);

    // 7. Finance-Type Split (For Donut Chart)
    const financeTypeSplit = [
      { name: 'Daily (தினசரி)', key: 'daily', value: financeTypesMap.daily.lent, count: financeTypesMap.daily.activeLoans, color: '#f59e0b' },
      { name: 'Weekly (வாரத்தவணை)', key: 'weekly', value: financeTypesMap.weekly.lent, count: financeTypesMap.weekly.activeLoans, color: '#3b82f6' },
      { name: 'Monthly (மாதத்தவணை)', key: 'monthly', value: financeTypesMap.monthly.lent, count: financeTypesMap.monthly.activeLoans, color: '#10b981' },
    ];

    // 8. Monthly Profit / Collections Bar Chart (Last 6 months in IST)
    const [curYearIST, curMonthIST] = todayStr.split('-').map(Number);
    const sixMonthStartUTC = new Date(Date.UTC(curYearIST, curMonthIST - 1 - 5, 1));
    const sixMonthsAgo = new Date(`${sixMonthStartUTC.toISOString().slice(0, 10)}T00:00:00.000+05:30`);

    const monthlyAggregate = await Payment.aggregate([
      {
        $match: {
          date: { $gte: sixMonthsAgo },
          ...paymentScopeFilter,
        },
      },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m', date: '$date', timezone: 'Asia/Kolkata' },
          },
          collected: { $sum: '$amount' },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthlyMap = {};
    monthlyAggregate.forEach((m) => {
      monthlyMap[m._id] = m.collected;
    });

    const monthlyChartData = [];
    for (let i = 5; i >= 0; i--) {
      const mDate = new Date(Date.UTC(curYearIST, curMonthIST - 1 - i, 1));
      const y = mDate.getUTCFullYear();
      const m = mDate.getUTCMonth();
      const key = `${y}-${String(m + 1).padStart(2, '0')}`;
      const collected = monthlyMap[key] || 0;
      // Est profit proportion approx 12-15% of collection
      const profit = Math.round(collected * 0.15);
      monthlyChartData.push({
        monthKey: key,
        month: `${monthNames[m]} ${y.toString().slice(-2)}`,
        collected,
        profit,
      });
    }

    // 9. Aggregate Total, Today, Category Breakdown & Full List of Expenses (Owner/Agent only — hidden from client)
    const [expenseTotalAgg, todayExpenseAgg, dailyExpensesAgg, expenseByCategoryAgg, allExpensesList] = isClient
      ? [[], [], [], [], []]
      : await Promise.all([
          Expense.aggregate([{ $group: { _id: null, total: { $sum: '$amount' } } }]),
          Expense.aggregate([
            { $match: { date: { $gte: startOfToday, $lte: endOfToday } } },
            { $group: { _id: null, total: { $sum: '$amount' } } },
          ]),
          Expense.aggregate([
            {
              $match: { date: { $gte: thirtyDaysAgo } },
            },
            {
              $group: {
                _id: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: 'Asia/Kolkata' } },
                total: { $sum: '$amount' },
              },
            },
          ]),
          Expense.aggregate([
            {
              $group: {
                _id: { $ifNull: ['$category', 'miscellaneous'] },
                total: { $sum: '$amount' },
                count: { $sum: 1 },
              },
            },
            { $sort: { total: -1 } },
          ]),
          Expense.find({}).sort({ date: -1, createdAt: -1 }).limit(150).lean(),
        ]);

    const totalExpenses = expenseTotalAgg[0]?.total || 0;
    const todayExpenses = todayExpenseAgg[0]?.total || 0;
    const netCollected = Math.max(0, totalStats.totalCollected - totalExpenses);
    const expenseByCategory = (expenseByCategoryAgg || []).map((row) => ({
      category: row._id || 'miscellaneous',
      total: Number(row.total) || 0,
      count: Number(row.count) || 0,
    }));

    const expenseDailyMap = {};
    dailyExpensesAgg.forEach((e) => {
      expenseDailyMap[e._id] = e.total;
    });

    // 10. Daily Collection Breakdown (Grouped by Day and joining loan finance types & expenses)
    const dailyPaymentsDetailed = await Payment.aggregate([
      {
        $match: {
          date: { $gte: thirtyDaysAgo },
          ...paymentScopeFilter,
        },
      },
      {
        $lookup: {
          from: 'loans',
          localField: 'loanId',
          foreignField: '_id',
          as: 'loan',
        },
      },
      {
        $unwind: { path: '$loan', preserveNullAndEmptyArrays: true },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: 'Asia/Kolkata' } },
          totalCollected: { $sum: '$amount' },
          receiptsCount: { $sum: 1 },
          cashAmount: {
            $sum: { $cond: [{ $eq: ['$mode', 'cash'] }, '$amount', 0] },
          },
          upiAmount: {
            $sum: { $cond: [{ $eq: ['$mode', 'upi'] }, '$amount', 0] },
          },
          dailyScheme: {
            $sum: { $cond: [{ $eq: ['$loan.financeType', 'daily'] }, '$amount', 0] },
          },
          weeklyScheme: {
            $sum: { $cond: [{ $eq: ['$loan.financeType', 'weekly'] }, '$amount', 0] },
          },
          monthlyScheme: {
            $sum: { $cond: [{ $eq: ['$loan.financeType', 'monthly'] }, '$amount', 0] },
          },
        },
      },
      { $sort: { _id: -1 } },
    ]);

    const dailyCollectionBreakdown = dailyPaymentsDetailed.map((row) => {
      const expenses = expenseDailyMap[row._id] || 0;
      return {
        date: row._id,
        totalCollected: row.totalCollected,
        receiptsCount: row.receiptsCount,
        cashAmount: row.cashAmount,
        upiAmount: row.upiAmount,
        dailyScheme: row.dailyScheme,
        weeklyScheme: row.weeklyScheme,
        monthlyScheme: row.monthlyScheme,
        expenses,
        netCollected: Math.max(0, row.totalCollected - expenses),
      };
    });

    // 10. Investment Capital Calculation (Owner/Agent only — hidden from client)
    const allInvestments = isClient ? [] : await Investment.find().lean();
    let totalInvested = 0;
    let totalReturned = 0;
    for (const inv of allInvestments) {
      totalInvested += Number(inv.amount || 0);
      totalReturned += Number(inv.totalReturned || 0);
    }
    const activeWorkingCapital = Math.max(0, totalInvested - totalReturned);

    // Total Lent split by Funding Source (Investment vs Hand Cash)
    const totalPrincipalLent = Number(totalStats.totalPrincipal || 0);
    const lentFromInvestment = Number(totalStats.lentFromInvestment ?? totalPrincipalLent) || 0;
    const disbursedFromInvestment = Number(totalStats.disbursedFromInvestment ?? lentFromInvestment) || 0;
    const investmentLoansCount = Number(totalStats.investmentLoansCount ?? totalStats.totalLoans) || 0;
    const lentFromHandCash = Number(totalStats.lentFromHandCash || 0);
    const disbursedFromHandCash = Number(totalStats.disbursedFromHandCash || 0);
    const handCashLoansCount = Number(totalStats.handCashLoansCount || 0);

    const availableInvestment = isClient ? 0 : Math.max(0, activeWorkingCapital - lentFromInvestment);
    const netHandCash = isClient ? 0 : Math.max(0, Number(totalStats.totalCollected || 0) - lentFromHandCash - Number(totalExpenses || 0));
    const netAvailableCapital = isClient
      ? 0
      : Math.max(
          0,
          activeWorkingCapital + Number(totalStats.totalCollected || 0) - (totalPrincipalLent + Number(totalExpenses || 0))
        );

    // 11. "Safe to Lend Today" & Break-Even Runway (combines Investment, Expense, Loan & EMILoan inflows)
    let emiInflows7d = 0;
    let emiInflows30d = 0;
    if (!isClient) {
      const activeEmiLoans = await EMILoan.find({ status: { $in: ['active', 'overdue'] } })
        .select('schedule.dueDate schedule.amount schedule.paidAmount schedule.status')
        .lean();
      for (const emiLoan of activeEmiLoans) {
        for (const inst of emiLoan.schedule || []) {
          if (inst.status === 'paid') continue;
          const dueStr = getISTDateStr(inst.dueDate);
          const pendingAmt = Math.max(0, (Number(inst.amount) || 0) - (Number(inst.paidAmount) || 0));
          if (pendingAmt > 0 && dueStr && dueStr >= todayStr && dueStr <= day30Str) {
            emiInflows30d += pendingAmt;
            if (dueStr <= day7Str) {
              emiInflows7d += pendingAmt;
            }
          }
        }
      }
    }

    const totalExpenses30d = (dailyExpensesAgg || []).reduce((sum, e) => sum + (Number(e.total) || 0), 0);
    const avgDailyExpense = Math.round(totalExpenses30d / 30);
    const reserveBuffer7d = avgDailyExpense * 7;
    const liquidPool = isClient ? 0 : availableInvestment + netHandCash;
    const safeToLendToday = isClient ? 0 : Math.max(0, liquidPool - reserveBuffer7d);
    const scheduledInflows7d = loanInflows7d + emiInflows7d;
    const scheduledInflows30d = loanInflows30d + emiInflows30d;
    const runwayDays = isClient
      ? 0
      : avgDailyExpense > 0
      ? Math.min(365, Math.round((liquidPool + scheduledInflows30d) / avgDailyExpense))
      : 365;

    const lendingRunway = isClient
      ? null
      : {
          safeToLendToday,
          liquidPool,
          availableInvestment,
          netHandCash,
          scheduledInflows7d,
          scheduledInflows30d,
          loanInflows7d,
          loanInflows30d,
          emiInflows7d,
          emiInflows30d,
          totalExpenses30d,
          avgDailyExpense,
          reserveBuffer7d,
          runwayDays,
        };

    res.status(200).json({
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
        totalLent: totalStats.totalPrincipal,
        totalCollected: totalStats.totalCollected,
        totalExpenses,
        netCollected,
        todayExpenses,
        totalOutstanding: totalStats.totalRemaining,
        activeInterest,
        settledAmount,
        profitFromSettled,
        profitEarned,
        totalLoans: totalStats.totalLoans,
        activeLoans: totalStats.activeLoans,
        overdueLoans: derivedOverdueLoans.length,
        completedLoans: totalStats.completedLoans,
        totalDue: totalDueAmount,
      },
      financeTypes: financeTypesMap,
      todayStats: {
        collectedToday: todayCollectedAmount,
        todayPaymentsCount: todayPayments.length,
        dueCount: todayDueList.length,
        totalDue: totalDueAmount,
        overdueCount: overdueInstallmentCount,
        overdueLoansCount: derivedOverdueLoans.length,
        nextCollection,
      },
      todayDueList,
      completedTodayList: todayPayments,
      completedLoansList,
      overdueLoans,
      collectionTrend,
      trendSummary: {
        total30Days: trendTotal30Days,
        avgDaily: avgDailyCollection,
        peakAmount: peakCollection.amount,
        peakDate: peakCollection.displayDate,
      },
      financeTypeSplit,
      monthlyChartData,
      dailyCollectionBreakdown,
      expenseBreakdown: {
        totalExpenses,
        todayExpenses,
        byCategory: expenseByCategory,
        items: allExpensesList || [],
      },
      lendingRunway,
    });
  } catch (error) {
    next(error);
  }
};
