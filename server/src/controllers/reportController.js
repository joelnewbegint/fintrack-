import Payment from '../models/Payment.js';
import Loan from '../models/Loan.js';
import Customer from '../models/Customer.js';
import Settings from '../models/Settings.js';
import DailyClosing from '../models/DailyClosing.js';
import { getEffectiveDueDate, getISTDateStr } from '../utils/installmentHelpers.js';

export const getDailyClosingReport = async (req, res, next) => {
  try {
    const { date } = req.query;
    let reportDateStr;
    if (date && /^\d{4}-\d{2}-\d{2}$/.test(date.trim())) {
      reportDateStr = date.trim();
    } else {
      reportDateStr = getISTDateStr(date ? new Date(date) : new Date()) || getISTDateStr(new Date());
    }

    const startOfDay = new Date(`${reportDateStr}T00:00:00.000+05:30`);
    const endOfDay = new Date(`${reportDateStr}T23:59:59.999+05:30`);

    const isLoanAgent =
      req.user?.isLoanAgent || req.user?.role === 'loan_agent' || req.user?.role === 'agent';

    // 1. Payments collected on this date with role isolation
    const paymentQuery = {
      date: { $gte: startOfDay, $lte: endOfDay },
    };
    if (isLoanAgent && req.user.assignedAreas?.length > 0) {
      paymentQuery.collectedBy = req.user._id;
    }

    const payments = await Payment.find(paymentQuery)
      .populate('customerId', 'name phone area')
      .populate('loanId', 'loanNo financeType')
      .populate('collectedBy', 'name role')
      .sort({ date: -1 });

    const totalCollected = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const cashCollected = payments
      .filter((p) => p.mode === 'cash')
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
    const upiCollected = payments
      .filter((p) => p.mode === 'upi')
      .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    // 2. Installments scheduled for this date across active loans with role isolation
    const loanQuery = {
      status: { $in: ['active', 'overdue'] },
    };
    if (isLoanAgent && req.user.assignedAreas?.length > 0) {
      loanQuery.customerArea = { $in: req.user.assignedAreas };
    }
    const loans = await Loan.find(loanQuery).populate('customerId', 'name phone area');

    let totalExpected = 0;
    const expectedList = [];

    loans.forEach((loan) => {
      (loan.schedule || []).forEach((inst) => {
        const effDue = getEffectiveDueDate(inst);
        if (effDue && getISTDateStr(effDue) === reportDateStr) {
          const amt = Number(inst.amount) || 0;
          totalExpected += amt;
          expectedList.push({
            loanId: loan._id,
            loanNo: loan.loanNo,
            customerId: loan.customerId?._id,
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
    });

    const pendingAmount = Math.max(0, totalExpected - totalCollected);

    // 3. Compute distinct breakdown by Finance Type (Daily, Weekly, Monthly)
    const byFinanceType = {
      daily: {
        expected: 0,
        collected: 0,
        pending: 0,
        cash: 0,
        upi: 0,
        receiptsCount: 0,
        expectedCount: 0,
      },
      weekly: {
        expected: 0,
        collected: 0,
        pending: 0,
        cash: 0,
        upi: 0,
        receiptsCount: 0,
        expectedCount: 0,
      },
      monthly: {
        expected: 0,
        collected: 0,
        pending: 0,
        cash: 0,
        upi: 0,
        receiptsCount: 0,
        expectedCount: 0,
      },
    };

    payments.forEach((p) => {
      const type = p.loanId?.financeType || 'daily';
      if (byFinanceType[type]) {
        byFinanceType[type].collected += p.amount;
        byFinanceType[type].receiptsCount += 1;
        if (p.mode === 'cash') byFinanceType[type].cash += p.amount;
        if (p.mode === 'upi') byFinanceType[type].upi += p.amount;
      }
    });

    expectedList.forEach((inst) => {
      const type = inst.financeType || 'daily';
      if (byFinanceType[type]) {
        byFinanceType[type].expected += inst.expectedAmount;
        byFinanceType[type].expectedCount += 1;
      }
    });

    Object.keys(byFinanceType).forEach((k) => {
      byFinanceType[k].pending = Math.max(
        0,
        byFinanceType[k].expected - byFinanceType[k].collected
      );
    });

    // 4. Live Agent Bag Counter breakdown (from day's payments + any submitted DailyClosing bags)
    const bagMap = new Map();
    payments.forEach((p) => {
      const agentObj = p.collectedBy && typeof p.collectedBy === 'object' ? p.collectedBy : null;
      const agentId = String(agentObj?._id || p.collectedBy || 'owner');
      const agentName = agentObj?.name || 'Owner';
      if (!bagMap.has(agentId)) {
        bagMap.set(agentId, {
          agentId,
          agentName,
          cashAmount: 0,
          upiAmount: 0,
          totalAmount: 0,
          receiptsCount: 0,
          visitedCount: 0,
          promisedCount: 0,
          shopClosedCount: 0,
          submittedAt: null,
        });
      }
      const entry = bagMap.get(agentId);
      const amt = Number(p.amount) || 0;
      entry.totalAmount += amt;
      entry.receiptsCount += 1;
      if (p.mode === 'cash') entry.cashAmount += amt;
      if (p.mode === 'upi') entry.upiAmount += amt;
    });

    const closingDoc = await DailyClosing.findOne({ date: reportDateStr }).lean();
    if (closingDoc && Array.isArray(closingDoc.agentBags)) {
      closingDoc.agentBags.forEach((sb) => {
        const key = String(sb.agentId || sb.agentName || 'owner');
        const existing = bagMap.get(key) || {
          agentId: key,
          agentName: sb.agentName || 'Staff',
          cashAmount: sb.cashAmount || 0,
          upiAmount: sb.upiAmount || 0,
          totalAmount: sb.totalAmount || 0,
          receiptsCount: sb.receiptsCount || 0,
        };
        bagMap.set(key, {
          ...existing,
          visitedCount: sb.visitedCount || existing.visitedCount || 0,
          promisedCount: sb.promisedCount || existing.promisedCount || 0,
          shopClosedCount: sb.shopClosedCount || existing.shopClosedCount || 0,
          submittedAt: sb.submittedAt || null,
        });
      });
    }

    const agentBags = Array.from(bagMap.values()).sort((a, b) => b.totalAmount - a.totalAmount);

    res.status(200).json({
      success: true,
      reportDate: reportDateStr,
      summary: {
        totalExpected,
        totalCollected,
        pendingAmount,
        cashCollected,
        upiCollected,
        totalReceiptsCount: payments.length,
        byFinanceType,
      },
      agentBags,
      payments,
      expectedList,
    });
  } catch (error) {
    next(error);
  }
};

export const getFullBackup = async (req, res, next) => {
  try {
    const customers = await Customer.find({});
    const loans = await Loan.find({});
    const payments = await Payment.find({});
    const settings = await Settings.findOne({});

    const backupData = {
      app: 'FinTrack',
      version: '1.0.0',
      exportedAt: new Date().toISOString(),
      counts: {
        customers: customers.length,
        loans: loans.length,
        payments: payments.length,
      },
      data: {
        customers,
        loans,
        payments,
        settings,
      },
    };

    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename=fintrack-backup-${getISTDateStr(new Date())}.json`
    );

    res.status(200).json(backupData);
  } catch (error) {
    next(error);
  }
};
