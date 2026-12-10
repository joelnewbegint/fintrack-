import mongoose from 'mongoose';
import Loan from '../models/Loan.js';
import Customer from '../models/Customer.js';
import Payment from '../models/Payment.js';
import AuditLog from '../models/AuditLog.js';
import {
  computeLoanStatusFromSchedule,
  computeNextPeriodDueDate,
  computeDueDateForStep,
  getEffectiveDueDate,
  getISTDateStr,
  getScheduleMaxDueDate,
  isInstallmentOverdue,
  isInstallmentPayable,
  normalizeDateMidnightUTC,
} from '../utils/installmentHelpers.js';
import { computeBorrowerTrustScore } from '../utils/trustScore.js';

export const createLoan = async (req, res, next) => {
  try {
    if (req.user?.role === 'client') {
      return res.status(403).json({ success: false, message: 'Access denied: Clients cannot issue loans.' });
    }
    const {
      customerId,
      principal,
      interestPercent,
      financeType,
      duration,
      startDate,
      latePenaltyRate,
      notes,
      borrowerPhoto,
    } = req.body;

    const targetCustId = typeof customerId === 'object' && customerId !== null
      ? (customerId._id || customerId.id || customerId.clientId)
      : customerId;
    if (!targetCustId) {
      return res.status(400).json({ success: false, message: 'Customer ID is required' });
    }
    const isObjId = mongoose.Types.ObjectId.isValid(targetCustId);
    const customer = isObjId
      ? await Customer.findById(targetCustId)
      : await Customer.findOne({ clientId: targetCustId });

    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const customerName = req.body.customerName || (customer ? customer.name : '');
    const customerPhone = req.body.customerPhone || (customer ? customer.phone : '');
    const customerArea = req.body.customerArea || (customer ? customer.area : '');

    const principalNum = Number(principal);
    const interestPercentNum = Number(interestPercent) || 0;
    const durationNum = Number(duration);
    const interestType = req.body.interestType || 'deduction';
    const fundingSource = req.body.fundingSource === 'investment' ? 'investment' : 'hand_cash';

    const calculatedInterest = Math.round((principalNum * interestPercentNum) / 100);
    const chargeAmountNum = req.body.chargeAmount !== undefined
      ? Number(req.body.chargeAmount)
      : calculatedInterest;

    // Disbursed (In-Hand Cash): Principal minus charge in deduction mode
    const disbursedAmount = interestType === 'deduction'
      ? Math.max(0, principalNum - chargeAmountNum)
      : principalNum;

    // Total Payable by borrower
    let totalPayable = req.body.totalPayable !== undefined
      ? Number(req.body.totalPayable)
      : (interestType === 'deduction' ? principalNum : principalNum + chargeAmountNum);

    let installmentAmount = req.body.installmentAmount !== undefined
      ? Number(req.body.installmentAmount)
      : Math.ceil(totalPayable / durationNum);

    const start = normalizeDateMidnightUTC(startDate || new Date());

    // Generate schedule
    const schedule = [];
    let currentDueDate = new Date(start);

    for (let i = 1; i <= durationNum; i++) {
      currentDueDate = computeNextPeriodDueDate(currentDueDate, financeType);

      // Adjust last installment for rounding if needed
      let instAmount = installmentAmount;
      if (i === durationNum) {
        const previousTotal = installmentAmount * (durationNum - 1);
        instAmount = totalPayable - previousTotal;
      }

      schedule.push({
        installmentNo: i,
        dueDate: new Date(currentDueDate),
        amount: instAmount,
        paidAmount: 0,
        status: 'pending',
        paidDate: null,
      });
    }

    const endDate = schedule[schedule.length - 1].dueDate;

    // Generate readable Loan Number
    const prefix = financeType === 'daily' ? 'D' : financeType === 'weekly' ? 'W' : 'M';
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const loanNo = req.body.loanNo || req.body.loanId || `LN-${prefix}${new Date().getFullYear().toString().slice(-2)}-${randomSuffix}`;
    const clientId = req.body.clientId || req.body._id || req.body.id || `loan_${Date.now()}`;
    const createdBy = req.user ? req.user._id : 'owner';

    // Idempotent sync check: If loan with clientId or loanNo already exists, return existing
    const existingLoan = await Loan.findOne({
      $or: [
        ...(clientId ? [{ clientId }] : []),
        ...(loanNo ? [{ loanNo }] : []),
      ],
    });
    if (existingLoan) {
      return res.status(200).json({
        success: true,
        loan: existingLoan,
        message: 'Loan already synced',
      });
    }

    const newLoan = await Loan.create({
      clientId,
      createdBy,
      loanNo,
      customerId: customer._id,
      customerName,
      customerPhone,
      customerArea,
      principal: principalNum,
      interestPercent: interestPercentNum,
      chargeAmount: chargeAmountNum,
      disbursedAmount,
      interestType,
      fundingSource,
      financeType,
      duration: durationNum,
      installmentAmount,
      totalPayable,
      startDate: start,
      endDate,
      status: 'active',
      latePenaltyRate: latePenaltyRate || 0,
      totalCollected: 0,
      remainingBalance: totalPayable,
      borrowerPhoto: borrowerPhoto || (customer ? customer.photoUrl : '') || '',
      schedule,
      notes: notes || '',
    });

    if (customer && borrowerPhoto && (!customer.photoUrl || customer.photoUrl !== borrowerPhoto)) {
      try {
        customer.photoUrl = borrowerPhoto;
        await customer.save();
      } catch (e) {
        console.warn('[LoanController] Could not update customer photoUrl:', e.message);
      }
    }

    await AuditLog.create({
      userId: req.user._id,
      userName: req.user.name,
      action: 'CREATE_LOAN',
      entity: 'Loan',
      entityId: newLoan._id.toString(),
      after: {
        loanNo: newLoan.loanNo,
        customer: customer?.name || customerName || 'Customer',
        principal: newLoan.principal,
        financeType: newLoan.financeType,
        fundingSource: newLoan.fundingSource,
        totalPayable: newLoan.totalPayable,
      },
    });

    await newLoan.populate('customerId', 'name phone area address photoUrl photo');

    res.status(201).json({
      success: true,
      message: 'Loan created successfully with installment schedule',
      loan: newLoan,
    });
  } catch (error) {
    next(error);
  }
};

// Helper calculation utilities ensuring identical formulas across views
export const calculateLoanProfit = (loan) => {
  if (!loan) return 0;

  const isClosed = loan.status === 'completed' || loan.status === 'closed' || (loan.remainingBalance != null && Number(loan.remainingBalance) <= 0);
  const interest = calculateLoanInterest(loan);
  const collected = Number(loan.totalCollected || 0);
  const payable = Number(loan.totalPayable || loan.principal || 0);

  // If loan is settled and completed, full interest/charge is realized profit
  if (isClosed) {
    if (Number(loan.profit) > 0) return Number(loan.profit);
    if (Number(loan.chargeAmount) > 0) return Number(loan.chargeAmount);
    return interest;
  }

  // For active loans: profit/charge earned and collected so far
  if (collected <= 0) return 0;
  if (payable > 0 && interest > 0) {
    return Math.min(interest, Math.round((collected / payable) * interest));
  }

  return 0;
};

export const calculateLoanInterest = (loan) => {
  if (!loan) return 0;
  if (Number(loan.chargeAmount) > 0) return Number(loan.chargeAmount);
  const pr = Number(loan.principal || 0);
  const payable = Number(loan.totalPayable || 0);
  if (payable > pr) return payable - pr;
  const disbursed = Number(loan.disbursedAmount || 0);
  if (disbursed > 0 && pr > disbursed) return pr - disbursed;
  if (Number(loan.interestPercent) > 0 && pr > 0) {
    return Math.round((pr * Number(loan.interestPercent)) / 100);
  }
  return 0;
};

// Detect legacy schedule mismatch where earlier non-final rows keep the standard amount (e.g. ₹200)
// while multiple subsequent non-final unpaid rows were lowered (e.g. ₹194) by prior extra-payment logic.
function needsLegacyScheduleRepair(loan) {
  if (!loan || !Array.isArray(loan.schedule) || loan.schedule.length < 3) return false;
  const firstAmt = Number(loan.schedule[0]?.amount) || 0;
  if (firstAmt <= 0) return false;

  const nonFinalRows = loan.schedule.slice(0, -1);
  const matchingFirstCount = nonFinalRows.filter((s) => Number(s.amount) === firstAmt).length;
  const mismatchedUnpaid = nonFinalRows.filter(
    (s) => s.status !== 'paid' && Number(s.amount) > 0 && Number(s.amount) !== firstAmt
  );
  const mismatchedAllUnpaid = loan.schedule.filter(
    (s) => s.status !== 'paid' && Number(s.amount) > 0 && Number(s.amount) !== firstAmt
  );

  return (
    matchingFirstCount >= 1 &&
    (mismatchedUnpaid.length >= 2 || (Number(loan.installmentAmount) !== firstAmt && mismatchedAllUnpaid.length >= 2))
  );
}

function rebalanceTailSchedule(loan, baseInstAmt, remainingBalance, excludedInstallmentNo = null) {
  const stepAmt = Math.max(1, Number(baseInstAmt) || 200);
  const targetRem = Math.max(0, Number(remainingBalance) || 0);
  const unpaidRows = (loan.schedule || [])
    .filter(
      (s) =>
        (excludedInstallmentNo === null || s.installmentNo !== excludedInstallmentNo) &&
        s.status !== 'paid' &&
        s.status !== 'holiday' &&
        s.status !== 'leave' &&
        s.status !== 'missed'
    )
    .sort((a, b) => a.installmentNo - b.installmentNo);

  let leftToAssign = targetRem;
  const keepNos = new Set();

  for (let i = 0; i < unpaidRows.length; i++) {
    const s = unpaidRows[i];
    if (leftToAssign <= 0) break;
    const alreadyPaid = Number(s.paidAmount) || 0;
    const normalDue = alreadyPaid > 0 ? Math.max(1, stepAmt - alreadyPaid) : stepAmt;
    const assignedDue = Math.min(leftToAssign, normalDue);
    s.amount = alreadyPaid + assignedDue;
    leftToAssign -= assignedDue;
    keepNos.add(s.installmentNo);
  }

  if (leftToAssign > 0 && keepNos.size > 0) {
    const lastKept = unpaidRows.filter((s) => keepNos.has(s.installmentNo)).pop();
    if (lastKept) {
      lastKept.amount = (Number(lastKept.amount) || 0) + leftToAssign;
    }
  }

  const dropNos = new Set(unpaidRows.filter((s) => !keepNos.has(s.installmentNo)).map((s) => s.installmentNo));
  if (dropNos.size > 0) {
    loan.schedule = loan.schedule.filter((s) => !dropNos.has(s.installmentNo));
  }

  loan.duration = loan.schedule.length;
  if (loan.schedule.length > 0) {
    loan.endDate = loan.schedule[loan.schedule.length - 1].dueDate;
  }
}

async function repairLegacyScheduleIfNeeded(loan) {
  if (!needsLegacyScheduleRepair(loan)) return false;

  const schedule = loan.schedule;
  const firstAmt = Number(schedule[0].amount);

  // Restore original principal and totalPayable if altered by prior logic
  const disbursed = Number(loan.disbursedAmount) || 0;
  const charge = Number(loan.chargeAmount) || 0;
  const it = loan.interestType || 'deduction';
  if (disbursed > 0) {
    const expectedPrincipal = it === 'deduction' ? disbursed + charge : disbursed;
    const expectedTotalPayable = it === 'deduction' ? expectedPrincipal : expectedPrincipal + charge;
    if (expectedPrincipal > 0) loan.principal = expectedPrincipal;
    if (expectedTotalPayable > 0) loan.totalPayable = expectedTotalPayable;
  } else {
    const expectedTotalPayable = schedule.length * firstAmt;
    if (expectedTotalPayable > 0) loan.totalPayable = expectedTotalPayable;
  }

  loan.installmentAmount = firstAmt;

  // Recompute collected amount from actual Payment documents (falling back to row sum if no Payment docs)
  const paymentQueryOr = [{ loanId: loan._id }];
  if (loan.clientId) paymentQueryOr.push({ loanId: loan.clientId });
  if (loan.loanNo) paymentQueryOr.push({ loanId: loan.loanNo });
  const payments = await Payment.find({ $or: paymentQueryOr }).select('amount notes paymentType');
  const sumPayments = payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0);
  const paidSumFromRows = schedule.reduce((acc, s) => acc + (Number(s.paidAmount) || 0), 0);

  // Sync any Principal extra payment note onto its paid installment row if it was previously capped at due
  for (const p of payments) {
    if (p.paymentType === 'Principal' || /principal\s*payment|extra\s*payment/i.test(p.notes || '')) {
      const m = (p.notes || '').match(/#(\d+)/);
      if (m) {
        const instNo = Number(m[1]);
        const targetInst = schedule.find((s) => s.installmentNo === instNo && s.status === 'paid');
        if (targetInst && Number(targetInst.paidAmount || 0) <= Number(targetInst.amount || 0)) {
          targetInst.paidAmount = (Number(targetInst.paidAmount) || 0) + (Number(p.amount) || 0);
        }
      }
    }
  }

  loan.totalCollected = payments.length > 0 ? Math.max(sumPayments, paidSumFromRows) : paidSumFromRows;
  const newRemaining = Math.max(0, (Number(loan.totalPayable) || 0) - (Number(loan.totalCollected) || 0));
  loan.remainingBalance = newRemaining;

  rebalanceTailSchedule(loan, firstAmt, newRemaining, null);

  const now = new Date();
  loan.status = computeLoanStatusFromSchedule(loan, now);

  await loan.save();
  return true;
}

export const getLoans = async (req, res, next) => {
  try {
    const { status, financeType, customerId, search, excludeClosed, view, compact } = req.query;
    const isCompact = compact === 'true' || compact === true;
    const conditions = [];

    // Role-based Client / Loan Agent Isolation
    if (req.user?.role === 'client') {
      const clientCustIds = [req.user.customerId, req.user._id].filter(Boolean);
      const orList = [];
      if (clientCustIds.length > 0) orList.push({ customerId: { $in: clientCustIds } });
      if (req.user.phone) orList.push({ customerPhone: req.user.phone });
      conditions.push(orList.length > 0 ? { $or: orList } : { _id: null });
    } else if (
      (req.user?.isLoanAgent || req.user?.role === 'loan_agent' || req.user?.role === 'agent') &&
      Array.isArray(req.user.assignedAreas) &&
      req.user.assignedAreas.length > 0
    ) {
      conditions.push({ customerArea: { $in: req.user.assignedAreas } });
    }

    if (view === 'closed' || status === 'closed' || status === 'completed') {
      conditions.push({
        $or: [
          { status: { $in: ['completed', 'closed'] } },
          { remainingBalance: { $lte: 0 } },
        ],
      });
    } else if (excludeClosed === 'true' || excludeClosed === true || view === 'active' || status === 'active') {
      conditions.push({
        status: { $nin: ['completed', 'closed'] },
        remainingBalance: { $gt: 0 },
      });
    } else if (status && status !== 'all') {
      conditions.push({ status });
    }

    if (financeType && financeType !== 'all') {
      conditions.push({ financeType });
    }

    if (customerId) {
      conditions.push({ customerId });
    }

    const query = conditions.length > 0 ? { $and: conditions } : {};

    let loansQuery = Loan.find(query);
    if (isCompact) {
      loansQuery = loansQuery
        .select('-schedule -holidays -borrowerPhoto')
        .populate('customerId', 'name phone area')
        .sort({ createdAt: -1 })
        .lean();
    } else {
      loansQuery = loansQuery
        .populate('customerId', 'name phone area photoUrl')
        .sort({ createdAt: -1 });
    }

    let loans = await loansQuery;

    // Auto-repair any loan whose schedule was split to lower installment amounts by legacy extra-payment logic
    if (!isCompact) {
      for (const l of loans) {
        if (needsLegacyScheduleRepair(l)) {
          await repairLegacyScheduleIfNeeded(l);
        }
      }
    }

    // Ensure customer details are always populated and never undefined/Unknown
    loans = loans.map((l) => {
      const doc = l.toObject ? l.toObject() : l;
      if (!doc.customerId || typeof doc.customerId !== 'object') {
        doc.customerId = {
          _id: doc.customerId,
          name: doc.customerName || 'Borrower',
          phone: doc.customerPhone || '',
          area: doc.customerArea || '',
          photoUrl: doc.borrowerPhoto || '',
        };
      } else {
        if (!doc.customerId.name && doc.customerName) {
          doc.customerId.name = doc.customerName;
        }
        if (!doc.customerId.phone && doc.customerPhone) {
          doc.customerId.phone = doc.customerPhone;
        }
        if (!doc.customerId.area && doc.customerArea) {
          doc.customerId.area = doc.customerArea;
        }
        if (!doc.customerId.photoUrl && doc.borrowerPhoto) {
          doc.customerId.photoUrl = doc.borrowerPhoto;
        }
      }

      // Add computed financial properties
      const isClosed = doc.status === 'completed' || doc.status === 'closed' || (doc.remainingBalance != null && doc.remainingBalance <= 0);
      doc.isClosed = isClosed;
      doc.isActive = !isClosed;
      doc.computedProfit = calculateLoanProfit(doc);
      doc.computedInterest = calculateLoanInterest(doc);

      return doc;
    });

    if (search) {
      const searchLower = search.toLowerCase();
      loans = loans.filter((l) => {
        const custName = (l.customerId?.name || l.customerName || '').toLowerCase();
        const custPhone = l.customerId?.phone || l.customerPhone || '';
        const loanNo = (l.loanNo || '').toLowerCase();
        return (
          custName.includes(searchLower) ||
          custPhone.includes(searchLower) ||
          loanNo.includes(searchLower)
        );
      });
    }

    res.status(200).json({
      success: true,
      count: loans.length,
      loans,
    });
  } catch (error) {
    next(error);
  }
};

export const getLoanSummary = async (req, res, next) => {
  try {
    const { type } = req.query; // 'daily' | 'weekly' | 'monthly'
    let query = {};

    if (type && type !== 'all') {
      query.financeType = type;
    }

    // Role-based Client / Loan Agent Isolation
    if (req.user?.role === 'client') {
      const clientCustIds = [req.user.customerId, req.user._id].filter(Boolean);
      const orList = [{ customerId: { $in: clientCustIds } }];
      if (req.user.phone) orList.push({ customerPhone: req.user.phone });
      query.$or = orList;
    } else if (
      (req.user?.role === 'loan_agent' || req.user?.role === 'agent') &&
      req.user.assignedAreas &&
      req.user.assignedAreas.length > 0
    ) {
      query.customerArea = { $in: req.user.assignedAreas };
    }

    const rawLoans = await Loan.find(query)
      .select('-schedule -holidays')
      .populate('customerId', 'name phone area photoUrl')
      .sort({ createdAt: -1 })
      .lean();

    const loans = rawLoans.map((l) => {
      const doc = l.toObject ? l.toObject() : l;
      if (!doc.customerId || typeof doc.customerId !== 'object') {
        doc.customerId = {
          _id: doc.customerId,
          name: doc.customerName || 'Borrower',
          phone: doc.customerPhone || '',
          area: doc.customerArea || '',
          photoUrl: doc.borrowerPhoto || '',
        };
      }
      doc.computedInterest = calculateLoanInterest(doc);
      doc.computedProfit = calculateLoanProfit(doc);
      const isClosed = doc.status === 'completed' || doc.status === 'closed' || (doc.remainingBalance != null && doc.remainingBalance <= 0);
      doc.isClosed = isClosed;
      doc.isActive = !isClosed;
      return doc;
    });

    const activeLoans = loans.filter((l) => l.isActive);
    const closedLoans = loans.filter((l) => l.isClosed);

    const totalLoanAmount = loans.reduce((acc, l) => acc + (Number(l.principal) || 0), 0);
    const totalInterest = loans.reduce((acc, l) => acc + (Number(l.computedInterest) || 0), 0);
    const totalProfit = loans.reduce((acc, l) => acc + (Number(l.computedProfit) || 0), 0);
    const totalCollected = loans.reduce((acc, l) => acc + (Number(l.totalCollected) || 0), 0);
    const outstandingBalance = activeLoans.reduce((acc, l) => acc + Math.max(0, Number(l.remainingBalance) || 0), 0);

    const summary = {
      financeType: type || 'all',
      totalLoanAmount,
      totalInterest,
      totalProfit,
      totalCollected,
      outstandingBalance,
      activeLoansCount: activeLoans.length,
      closedLoansCount: closedLoans.length,
      totalLoansCount: loans.length,
    };

    // Detailed breakdown lists for modal popups
    const breakdowns = {
      loanAmount: loans.map((l) => ({
        loanNo: l.loanNo,
        customerName: l.customerId?.name || l.customerName,
        phone: l.customerId?.phone || l.customerPhone,
        area: l.customerId?.area || l.customerArea,
        principal: Number(l.principal) || 0,
        status: l.status,
        isActive: l.isActive,
      })),
      interest: loans.map((l) => ({
        loanNo: l.loanNo,
        customerName: l.customerId?.name || l.customerName,
        phone: l.customerId?.phone || l.customerPhone,
        area: l.customerId?.area || l.customerArea,
        principal: Number(l.principal) || 0,
        interest: Number(l.computedInterest) || 0,
        status: l.status,
        isActive: l.isActive,
      })),
      profit: loans.map((l) => ({
        loanNo: l.loanNo,
        customerName: l.customerId?.name || l.customerName,
        phone: l.customerId?.phone || l.customerPhone,
        area: l.customerId?.area || l.customerArea,
        profit: Number(l.computedProfit) || 0,
        totalCollected: Number(l.totalCollected) || 0,
        status: l.status,
        isActive: l.isActive,
      })),
      collected: loans
        .filter((l) => Number(l.totalCollected) > 0)
        .map((l) => ({
          loanNo: l.loanNo,
          customerName: l.customerId?.name || l.customerName,
          phone: l.customerId?.phone || l.customerPhone,
          area: l.customerId?.area || l.customerArea,
          totalCollected: Number(l.totalCollected) || 0,
          totalPayable: Number(l.totalPayable) || 0,
          status: l.status,
          isActive: l.isActive,
        })),
      outstanding: activeLoans.map((l) => ({
        loanNo: l.loanNo,
        customerName: l.customerId?.name || l.customerName,
        phone: l.customerId?.phone || l.customerPhone,
        area: l.customerId?.area || l.customerArea,
        remainingBalance: Number(l.remainingBalance) || 0,
        totalPayable: Number(l.totalPayable) || 0,
        status: l.status,
      })),
      active: activeLoans,
    };

    res.status(200).json({
      success: true,
      summary,
      breakdowns,
      activeLoans,
      closedLoans,
    });
  } catch (error) {
    next(error);
  }
};

export const getLoanOverallSummary = async (req, res, next) => {
  try {
    let query = {};

    // Role-based Client / Loan Agent Isolation
    if (req.user?.role === 'client') {
      const clientCustIds = [req.user.customerId, req.user._id].filter(Boolean);
      const orList = [{ customerId: { $in: clientCustIds } }];
      if (req.user.phone) orList.push({ customerPhone: req.user.phone });
      query.$or = orList;
    } else if (
      (req.user?.role === 'loan_agent' || req.user?.role === 'agent') &&
      req.user.assignedAreas &&
      req.user.assignedAreas.length > 0
    ) {
      query.customerArea = { $in: req.user.assignedAreas };
    }

    const rawLoans = await Loan.find(query)
      .select('-schedule -holidays')
      .populate('customerId', 'name phone area photoUrl')
      .sort({ createdAt: -1 })
      .lean();

    const loans = rawLoans.map((l) => {
      const doc = l.toObject ? l.toObject() : l;
      if (!doc.customerId || typeof doc.customerId !== 'object') {
        doc.customerId = {
          _id: doc.customerId,
          name: doc.customerName || 'Borrower',
          phone: doc.customerPhone || '',
          area: doc.customerArea || '',
          photoUrl: doc.borrowerPhoto || '',
        };
      }
      doc.computedInterest = calculateLoanInterest(doc);
      doc.computedProfit = calculateLoanProfit(doc);
      const isClosed = doc.status === 'completed' || doc.status === 'closed' || (doc.remainingBalance != null && doc.remainingBalance <= 0);
      doc.isClosed = isClosed;
      doc.isActive = !isClosed;
      return doc;
    });

    const computeMetricsForType = (typeList) => {
      const active = typeList.filter((l) => l.isActive);
      const closed = typeList.filter((l) => l.isClosed);
      return {
        totalLoanAmount: typeList.reduce((acc, l) => acc + (Number(l.principal) || 0), 0),
        totalInterest: typeList.reduce((acc, l) => acc + (Number(l.computedInterest) || 0), 0),
        totalProfit: typeList.reduce((acc, l) => acc + (Number(l.computedProfit) || 0), 0),
        totalCollected: typeList.reduce((acc, l) => acc + (Number(l.totalCollected) || 0), 0),
        outstandingBalance: active.reduce((acc, l) => acc + Math.max(0, Number(l.remainingBalance) || 0), 0),
        activeLoansCount: active.length,
        closedLoansCount: closed.length,
        totalLoansCount: typeList.length,
      };
    };

    const dailyLoans = loans.filter((l) => l.financeType === 'daily');
    const weeklyLoans = loans.filter((l) => l.financeType === 'weekly');
    const monthlyLoans = loans.filter((l) => l.financeType === 'monthly');

    const byType = {
      daily: computeMetricsForType(dailyLoans),
      weekly: computeMetricsForType(weeklyLoans),
      monthly: computeMetricsForType(monthlyLoans),
    };

    const overall = {
      totalLoanAmount: byType.daily.totalLoanAmount + byType.weekly.totalLoanAmount + byType.monthly.totalLoanAmount,
      totalInterest: byType.daily.totalInterest + byType.weekly.totalInterest + byType.monthly.totalInterest,
      totalProfit: byType.daily.totalProfit + byType.weekly.totalProfit + byType.monthly.totalProfit,
      totalCollected: byType.daily.totalCollected + byType.weekly.totalCollected + byType.monthly.totalCollected,
      outstandingBalance: byType.daily.outstandingBalance + byType.weekly.outstandingBalance + byType.monthly.outstandingBalance,
      activeLoansCount: byType.daily.activeLoansCount + byType.weekly.activeLoansCount + byType.monthly.activeLoansCount,
      closedLoansCount: byType.daily.closedLoansCount + byType.weekly.closedLoansCount + byType.monthly.closedLoansCount,
      totalLoansCount: loans.length,
    };

    res.status(200).json({
      success: true,
      overall,
      byType,
      activeLoans: loans.filter((l) => l.isActive),
      closedLoans: loans.filter((l) => l.isClosed),
    });
  } catch (error) {
    next(error);
  }
};

export const getLoanById = async (req, res, next) => {
  try {
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] };
    const loan = await Loan.findOne(query).populate(
      'customerId',
      'name phone address area photoUrl guarantor'
    );

    if (!loan) {
      return res.status(404).json({
        success: false,
        message: 'Loan not found',
      });
    }

    await repairLegacyScheduleIfNeeded(loan);

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (loan.customerId && (String(loan.customerId._id || loan.customerId) === String(req.user.customerId) || String(loan.customerId._id || loan.customerId) === String(req.user._id))) ||
        (loan.customerPhone && loan.customerPhone === req.user.phone);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own loan details.',
        });
      }
    }

    const payments = await Payment.find({
      $or: [{ loanId: loan._id }, { loanId: loan.clientId }, { loanId: loan.loanNo }],
    })
      .populate('collectedBy', 'name role')
      .sort({ date: -1 });

    // Compute Borrower Trust Score across all historical loans for this borrower
    const custIdRef = loan.customerId?._id || loan.customerId;
    const borrowerLoanFilter = [];
    if (custIdRef) borrowerLoanFilter.push({ customerId: custIdRef });
    if (loan.customerPhone) borrowerLoanFilter.push({ customerPhone: loan.customerPhone });
    const borrowerLoans =
      borrowerLoanFilter.length > 0
        ? await Loan.find({ $or: borrowerLoanFilter })
            .select('principal remainingBalance totalPayable status totalPenalties schedule.status schedule.dueDate schedule.rescheduled_due_date')
            .lean()
        : [loan];
    const trustScore = computeBorrowerTrustScore({ loans: borrowerLoans, payments });

    res.status(200).json({
      success: true,
      loan,
      payments,
      trustScore,
    });
  } catch (error) {
    next(error);
  }
};

export const updateLoanStatus = async (req, res, next) => {
  try {
    if (req.user?.role === 'client') {
      return res.status(403).json({ success: false, message: 'Access denied: Clients cannot modify loan status.' });
    }
    const { status, notes } = req.body;
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] };
    const loan = await Loan.findOne(query);

    if (!loan) {
      return res.status(404).json({
        success: false,
        message: 'Loan not found',
      });
    }

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (loan.customerId && (String(loan.customerId._id || loan.customerId) === String(req.user.customerId) || String(loan.customerId._id || loan.customerId) === String(req.user._id))) ||
        (loan.customerPhone && loan.customerPhone === req.user.phone);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own loan details.',
        });
      }
    }

    const before = loan.toObject();
    loan.status = status || loan.status;
    if (notes) loan.notes = notes;
    await loan.save();

    await AuditLog.create({
      userId: req.user._id,
      userName: req.user.name,
      action: 'UPDATE_LOAN_STATUS',
      entity: 'Loan',
      entityId: loan._id.toString(),
      before: { status: before.status },
      after: { status: loan.status },
    });

    res.status(200).json({
      success: true,
      message: 'Loan status updated',
      loan,
    });
  } catch (error) {
    next(error);
  }
};

export const updateLoan = async (req, res, next) => {
  try {
    if (req.user?.role === 'client') {
      return res.status(403).json({ success: false, message: 'Access denied: Clients cannot update loan terms.' });
    }
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] };
    const loan = await Loan.findOne(query);
    if (!loan) {
      return res.status(404).json({
        success: false,
        message: 'Loan not found',
      });
    }

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (loan.customerId && (String(loan.customerId._id || loan.customerId) === String(req.user.customerId) || String(loan.customerId._id || loan.customerId) === String(req.user._id))) ||
        (loan.customerPhone && loan.customerPhone === req.user.phone);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own loan details.',
        });
      }
    }

    const before = loan.toObject();
    const {
      principal,
      interestPercent,
      chargeAmount,
      interestType,
      fundingSource,
      financeType,
      duration,
      installmentAmount,
      totalPayable,
      startDate,
      endDate,
      status,
      borrowerPhoto,
      notes,
      latePenaltyRate,
    } = req.body;

    const beforeStartStr = getISTDateStr(before.startDate);
    const schemeChanged = financeType !== undefined && financeType !== before.financeType;
    const financialTermsChanged =
      (principal !== undefined && Number(principal) !== Number(before.principal)) ||
      (chargeAmount !== undefined && Number(chargeAmount) !== Number(before.chargeAmount)) ||
      (interestType !== undefined && interestType !== before.interestType) ||
      (duration !== undefined && Number(duration) !== Number(before.duration)) ||
      (installmentAmount !== undefined && Number(installmentAmount) !== Number(before.installmentAmount)) ||
      (totalPayable !== undefined && Number(totalPayable) !== Number(before.totalPayable)) ||
      schemeChanged;

    if (principal !== undefined) loan.principal = Number(principal);
    if (interestPercent !== undefined) loan.interestPercent = Number(interestPercent);
    if (chargeAmount !== undefined) loan.chargeAmount = Number(chargeAmount);
    if (interestType !== undefined) loan.interestType = interestType;
    if (fundingSource === 'investment' || fundingSource === 'hand_cash') loan.fundingSource = fundingSource;
    if (financeType !== undefined) loan.financeType = financeType;
    if (duration !== undefined) loan.duration = Number(duration);
    if (latePenaltyRate !== undefined) loan.latePenaltyRate = Number(latePenaltyRate);
    if (notes !== undefined && notes !== null) loan.notes = notes;
    if (borrowerPhoto !== undefined && borrowerPhoto !== null) loan.borrowerPhoto = borrowerPhoto;
    if (req.body.customerName !== undefined && req.body.customerName !== null) loan.customerName = req.body.customerName;
    if (req.body.customerPhone !== undefined && req.body.customerPhone !== null) loan.customerPhone = req.body.customerPhone;
    if (req.body.customerArea !== undefined && req.body.customerArea !== null) loan.customerArea = req.body.customerArea;

    // Recalculate financial amounts
    const p = Number(loan.principal) || 0;
    const c = Number(loan.chargeAmount) || 0;
    const it = loan.interestType || 'deduction';

    // Disbursed
    loan.disbursedAmount = it === 'deduction' ? Math.max(0, p - c) : p;

    // Total payable
    if (totalPayable !== undefined) {
      loan.totalPayable = Number(totalPayable);
    } else {
      loan.totalPayable = it === 'deduction' ? p : p + c;
    }

    // Installment amount
    if (installmentAmount !== undefined) {
      loan.installmentAmount = Math.max(1, Number(installmentAmount) || 1);
    } else if (loan.duration > 0) {
      loan.installmentAmount = Math.max(1, Math.ceil(loan.totalPayable / loan.duration));
    }

    // Recalculate remaining balance accurately using existing repayments
    const collected = Number(loan.totalCollected || 0);
    loan.remainingBalance = Math.max(0, loan.totalPayable - collected);

    // Dates
    if (startDate) {
      const parsedStart = normalizeDateMidnightUTC(startDate);
      if (!Number.isNaN(parsedStart.getTime())) {
        loan.startDate = parsedStart;
      }
    }

    const afterStartStr = getISTDateStr(loan.startDate);
    const baseStart = normalizeDateMidnightUTC(loan.startDate || new Date());
    const fType = loan.financeType || 'daily';

    const firstNonAppended = Array.isArray(loan.schedule)
      ? loan.schedule.find((s) => !s.appended_for_inst_no)
      : null;
    const expectedFirstDue = firstNonAppended
      ? computeDueDateForStep(baseStart, fType, Number(firstNonAppended.installmentNo) || 1)
      : computeNextPeriodDueDate(baseStart, fType);
    const expectedFirstStr = getISTDateStr(expectedFirstDue);
    const firstCompareRaw = firstNonAppended
      ? (firstNonAppended.original_due_date || (!firstNonAppended.rescheduled_due_date ? firstNonAppended.dueDate : null))
      : null;
    const actualFirstOrigStr = firstCompareRaw ? getISTDateStr(firstCompareRaw) : '';
    const datesDidChange =
      beforeStartStr !== afterStartStr ||
      schemeChanged ||
      (startDate !== undefined && Boolean(expectedFirstStr && actualFirstOrigStr && actualFirstOrigStr !== expectedFirstStr));

    // Phase 1: Synchronize schedule due dates (including paid/holiday/leave/appended rows) when Start Date or Scheme changes
    if (datesDidChange && Array.isArray(loan.schedule) && loan.schedule.length > 0) {
      const todayStr = getISTDateStr(new Date());
      const sortedAll = [...loan.schedule].sort((a, b) => Number(a.installmentNo) - Number(b.installmentNo));
      let maxRegularDue = new Date(baseStart);

      for (const row of sortedAll) {
        if (!row.appended_for_inst_no) {
          const newBaseDue = computeDueDateForStep(baseStart, fType, Number(row.installmentNo) || 1);
          const oldBaseRaw = row.original_due_date || row.dueDate || newBaseDue;
          const oldBaseDue = normalizeDateMidnightUTC(oldBaseRaw);
          const deltaMs = newBaseDue.getTime() - oldBaseDue.getTime();

          if (row.status === 'holiday' && row.rescheduled_due_date) {
            row.original_due_date = new Date(newBaseDue);
            const shiftedResched = normalizeDateMidnightUTC(
              new Date(normalizeDateMidnightUTC(row.rescheduled_due_date).getTime() + deltaMs)
            );
            row.rescheduled_due_date = shiftedResched;
            row.dueDate = new Date(shiftedResched);
          } else {
            row.dueDate = new Date(newBaseDue);
            if (row.original_due_date) {
              row.original_due_date = new Date(newBaseDue);
            }
            if (row.rescheduled_due_date) {
              row.rescheduled_due_date = normalizeDateMidnightUTC(
                new Date(normalizeDateMidnightUTC(row.rescheduled_due_date).getTime() + deltaMs)
              );
            }
          }

          if (newBaseDue.getTime() > maxRegularDue.getTime()) {
            maxRegularDue = new Date(newBaseDue);
          }
        }
      }

      // Shift appended Leave installments cleanly after the final regular period
      let extCursor = new Date(maxRegularDue);
      for (const row of sortedAll) {
        if (row.appended_for_inst_no) {
          extCursor = computeNextPeriodDueDate(extCursor, fType);
          row.dueDate = new Date(extCursor);
          if (row.original_due_date) {
            row.original_due_date = new Date(extCursor);
          }
        }
      }

      // Refresh pending vs overdue state for unpaid non-exempt rows
      for (const row of sortedAll) {
        if (!['paid', 'partial', 'holiday', 'leave', 'missed'].includes(row.status)) {
          const effStr = getISTDateStr(row.rescheduled_due_date || row.dueDate);
          row.status = effStr && effStr < todayStr ? 'overdue' : 'pending';
        }
      }
      loan.markModified('schedule');
    }

    // Phase 2: Rebuild unpaid schedule amounts / slots only when financial terms or duration changed
    if (financialTermsChanged && Array.isArray(loan.schedule)) {
      const durNum = Math.max(1, Number(loan.duration) || loan.schedule.length || 1);
      const instAmt = Math.max(1, Number(loan.installmentAmount) || Math.ceil(loan.totalPayable / durNum));

      const preservedRows = loan.schedule
        .filter((s) => s.status === 'paid' || s.status === 'partial' || s.status === 'holiday' || s.status === 'leave' || s.status === 'missed')
        .sort((a, b) => Number(a.installmentNo) - Number(b.installmentNo));

      if (preservedRows.length === 0) {
        const todayStr = getISTDateStr(new Date());
        const rebuilt = [];
        let cursor = new Date(baseStart);
        for (let i = 1; i <= durNum; i++) {
          cursor = computeNextPeriodDueDate(cursor, fType);
          const rowAmt = i === durNum
            ? Math.max(0, loan.totalPayable - instAmt * (durNum - 1))
            : instAmt;
          const dueStr = getISTDateStr(cursor);
          rebuilt.push({
            installmentNo: i,
            dueDate: new Date(cursor),
            amount: rowAmt,
            paidAmount: 0,
            status: dueStr && dueStr < todayStr ? 'overdue' : 'pending',
            paidDate: null,
          });
        }
        loan.schedule = rebuilt;
      } else {
        const existingPendingDates = loan.schedule
          .filter((s) => s.status === 'pending' || s.status === 'overdue')
          .sort((a, b) => Number(a.installmentNo) - Number(b.installmentNo))
          .map((s) => s.rescheduled_due_date || s.dueDate);

        const partialRemaining = preservedRows.reduce((acc, r) => {
          if (r.status === 'partial') {
            return acc + Math.max(0, (Number(r.amount) || 0) - (Number(r.paidAmount) || 0));
          }
          return acc;
        }, 0);
        const remainingForNewSlots = Math.max(0, loan.remainingBalance - partialRemaining);

        const maxPreservedNo = preservedRows.reduce((m, r) => Math.max(m, Number(r.installmentNo) || 0), 0);
        const unpaidSlotCount = remainingForNewSlots <= 0
          ? 0
          : Math.max(1, Math.ceil(remainingForNewSlots / instAmt));

        let cursor = computeDueDateForStep(baseStart, fType, Math.max(0, maxPreservedNo));
        if (maxPreservedNo === 0) cursor = new Date(baseStart);
        const schedMaxPreserved = getScheduleMaxDueDate(preservedRows);
        if (schedMaxPreserved && schedMaxPreserved.getTime() > cursor.getTime()) {
          cursor = schedMaxPreserved;
        }
        const todayStr = getISTDateStr(new Date());
        const tailRows = [];

        for (let i = 0; i < unpaidSlotCount; i++) {
          let dueD;
          if (!datesDidChange && existingPendingDates[i]) {
            dueD = new Date(existingPendingDates[i]);
            cursor = dueD;
          } else {
            cursor = computeNextPeriodDueDate(cursor, fType);
            dueD = new Date(cursor);
          }
          const isLast = i === unpaidSlotCount - 1;
          const rowAmt = isLast
            ? Math.max(0, remainingForNewSlots - instAmt * (unpaidSlotCount - 1))
            : instAmt;
          if (rowAmt <= 0 && tailRows.length > 0) continue;
          const dueStr = getISTDateStr(dueD);
          tailRows.push({
            installmentNo: maxPreservedNo + i + 1,
            dueDate: dueD,
            amount: rowAmt,
            paidAmount: 0,
            status: dueStr && dueStr < todayStr ? 'overdue' : 'pending',
            paidDate: null,
          });
        }

        loan.schedule = [...preservedRows, ...tailRows];
        loan.duration = loan.schedule.length;
      }
      loan.markModified('schedule');
    }

    if (endDate) {
      const parsedEnd = normalizeDateMidnightUTC(endDate);
      if (!Number.isNaN(parsedEnd.getTime())) {
        loan.endDate = parsedEnd;
      }
    } else {
      const schedMax = getScheduleMaxDueDate(loan.schedule);
      if (schedMax) {
        loan.endDate = schedMax;
      } else if (loan.startDate && loan.duration) {
        loan.endDate = computeDueDateForStep(loan.startDate, loan.financeType || 'daily', Number(loan.duration));
      }
    }

    // Status synchronization (map 'closed' -> 'completed' for MongoDB enum safety)
    const normalizedStatus = status === 'closed' ? 'completed' : status;
    if (normalizedStatus === 'completed' || normalizedStatus === 'defaulted') {
      loan.status = normalizedStatus;
    } else if (loan.remainingBalance === 0 && collected > 0) {
      loan.status = 'completed';
    } else {
      loan.status = computeLoanStatusFromSchedule(loan);
    }

    // If borrowerPhoto was updated, sync to customer record
    if (borrowerPhoto && loan.customerId) {
      try {
        await Customer.findByIdAndUpdate(loan.customerId, { photoUrl: borrowerPhoto });
      } catch (e) {
        console.warn('Could not update customer photo on loan edit:', e.message);
      }
    }

    await loan.save();

    await AuditLog.create({
      userId: req.user?._id || null,
      userName: req.user?.name || 'Owner',
      action: 'UPDATE_LOAN',
      entity: 'Loan',
      entityId: loan._id.toString(),
      before: {
        principal: before.principal,
        totalPayable: before.totalPayable,
        fundingSource: before.fundingSource,
        status: before.status,
      },
      after: {
        principal: loan.principal,
        totalPayable: loan.totalPayable,
        fundingSource: loan.fundingSource,
        status: loan.status,
      },
    });

    await loan.populate('customerId', 'name phone area address photoUrl photo');

    res.status(200).json({
      success: true,
      message: 'Loan updated successfully',
      loan,
    });
  } catch (error) {
    next(error);
  }
};

export const declareLoanHoliday = async (req, res, next) => {
  try {
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] };
    const loan = await Loan.findOne(query);
    if (!loan) {
      return res.status(404).json({
        success: false,
        message: 'Loan not found',
      });
    }

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (loan.customerId && (String(loan.customerId._id || loan.customerId) === String(req.user.customerId) || String(loan.customerId._id || loan.customerId) === String(req.user._id))) ||
        (loan.customerPhone && loan.customerPhone === req.user.phone);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own loan details.',
        });
      }
    }

    const { date, installmentNo, type = 'holiday', reason = '' } = req.body;
    const dateStr = date ? new Date(date).toISOString().split('T')[0] : new Date().toISOString().split('T')[0];

    if (!Array.isArray(loan.holidays)) {
      loan.holidays = [];
    }

    const existingIndex = loan.holidays.findIndex((h) => {
      if (installmentNo && h.installmentNo === Number(installmentNo)) return true;
      if (h.date && h.date.split('T')[0] === dateStr) return true;
      return false;
    });

    const newHolidayItem = {
      date: dateStr,
      installmentNo: installmentNo ? Number(installmentNo) : undefined,
      type: type === 'missed' ? 'missed' : 'holiday',
      reason: reason || (type === 'missed' ? 'Missed Collection / தவறிய நாள்' : 'Holiday / விடுமுறை'),
      createdAt: new Date(),
    };

    if (existingIndex >= 0) {
      loan.holidays[existingIndex] = newHolidayItem;
    } else {
      loan.holidays.push(newHolidayItem);
    }

    if (Array.isArray(loan.schedule)) {
      loan.schedule.forEach((inst) => {
        const instDate = inst.dueDate ? new Date(inst.dueDate).toISOString().split('T')[0] : '';
        if ((installmentNo && inst.installmentNo === Number(installmentNo)) || instDate === dateStr) {
          if (inst.status !== 'paid') {
            inst.status = newHolidayItem.type;
            inst.holidayReason = newHolidayItem.reason;
          }
        }
      });
    }

    await loan.save();

    await AuditLog.create({
      userId: req.user._id,
      userName: req.user.name,
      action: 'DECLARE_HOLIDAY',
      entity: 'Loan',
      entityId: loan._id.toString(),
      after: newHolidayItem,
    });

    await loan.populate('customerId', 'name phone area address photoUrl photo');

    res.status(200).json({
      success: true,
      message: `${newHolidayItem.type === 'missed' ? 'Missed Day' : 'Holiday'} recorded successfully`,
      loan,
    });
  } catch (error) {
    next(error);
  }
};

export const removeLoanHoliday = async (req, res, next) => {
  try {
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] };
    const loan = await Loan.findOne(query);
    if (!loan) {
      return res.status(404).json({
        success: false,
        message: 'Loan not found',
      });
    }

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (loan.customerId && (String(loan.customerId._id || loan.customerId) === String(req.user.customerId) || String(loan.customerId._id || loan.customerId) === String(req.user._id))) ||
        (loan.customerPhone && loan.customerPhone === req.user.phone);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own loan details.',
        });
      }
    }

    const { date, installmentNo } = req.body;
    const dateStr = date ? new Date(date).toISOString().split('T')[0] : '';

    if (Array.isArray(loan.holidays)) {
      loan.holidays = loan.holidays.filter((h) => {
        if (installmentNo && h.installmentNo === Number(installmentNo)) return false;
        if (dateStr && h.date && h.date.split('T')[0] === dateStr) return false;
        return true;
      });
    }

    if (Array.isArray(loan.schedule)) {
      const now = new Date();
      loan.schedule.forEach((inst) => {
        const instDate = inst.dueDate ? new Date(inst.dueDate).toISOString().split('T')[0] : '';
        if ((installmentNo && inst.installmentNo === Number(installmentNo)) || instDate === dateStr) {
          if (inst.status === 'holiday' || inst.status === 'leave' || inst.status === 'missed') {
            if (inst.original_due_date) {
              inst.dueDate = inst.original_due_date;
            }
            const effStr = getISTDateStr(getEffectiveDueDate(inst));
            const todayStr = getISTDateStr(now);
            inst.status = effStr && effStr < todayStr ? 'overdue' : 'pending';
            inst.holidayReason = '';
            inst.holiday_reason = '';
            inst.original_due_date = null;
            inst.rescheduled_due_date = null;
            inst.adjusted_by = '';
            inst.adjusted_at = null;
          }
        }
      });
    }

    await loan.save();

    await loan.populate('customerId', 'name phone area address photoUrl photo');

    res.status(200).json({
      success: true,
      message: 'Holiday/Missed declaration removed',
      loan,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteLoan = async (req, res, next) => {
  try {
    if (req.user?.role === 'client') {
      return res.status(403).json({ success: false, message: 'Access denied: Clients cannot delete loans.' });
    }
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] };
    const loan = await Loan.findOne(query);
    if (!loan) {
      return res.status(404).json({
        success: false,
        message: 'Loan not found',
      });
    }

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (loan.customerId && (String(loan.customerId._id || loan.customerId) === String(req.user.customerId) || String(loan.customerId._id || loan.customerId) === String(req.user._id))) ||
        (loan.customerPhone && loan.customerPhone === req.user.phone);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own loan details.',
        });
      }
    }

    const before = loan.toObject();

    // Remove associated payments
    await Payment.deleteMany({
      $or: [{ loanId: loan._id }, { loanId: loan.clientId }, { loanId: loan.loanNo }],
    });

    // Delete the loan
    await Loan.findOneAndDelete(query);

    // Audit log
    await AuditLog.create({
      userId: req.user._id,
      userName: req.user.name,
      action: 'DELETE_LOAN',
      entity: 'Loan',
      entityId: loan._id.toString(),
      before: {
        loanNo: before.loanNo,
        customerId: before.customerId,
        principal: before.principal,
        totalPayable: before.totalPayable,
        status: before.status,
      },
    });

    res.status(200).json({
      success: true,
      message: `Loan ${before.loanNo} successfully deleted`,
    });
  } catch (error) {
    next(error);
  }
};

export const recordInstallmentAction = async (req, res, next) => {
  try {
    if (req.user?.role === 'client') {
      return res.status(403).json({ success: false, message: 'Access denied: Clients cannot perform installment actions.' });
    }

    const { id } = req.params;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const loan = isObjId
      ? await Loan.findById(id)
      : await Loan.findOne({ $or: [{ clientId: id }, { loanNo: id }] });

    if (!loan) {
      return res.status(404).json({ success: false, message: 'Loan not found / கடன் கணக்கு கிடைக்கவில்லை' });
    }

    const safePopulateCustomer = async () => {
      try {
        if (loan.customerId && mongoose.Types.ObjectId.isValid(String(loan.customerId._id || loan.customerId))) {
          await loan.populate('customerId', 'name phone area address photoUrl photo');
        }
      } catch (e) {
        // Keep raw customerId if Customer record is missing or non-ObjectId
      }
      return loan;
    };

    await repairLegacyScheduleIfNeeded(loan);

    const {
      action = 'pay', // 'pay' | 'holiday' | 'leave' | 'reverse' | 'undo_holiday_leave'
      installmentNo,
      amount,
      mode = 'cash',
      paidDate,
      notes = '',
      skipOption = 'move_next', // 'move_next' | 'extend_end' | 'skip_only'
      reason = '',
    } = req.body;

    // Safely resolve paidDate (support YYYY-MM-DD, ISO timestamps, or empty)
    let paymentDate = new Date();
    if (paidDate) {
      const normalizedPaid = normalizeDateMidnightUTC(paidDate);
      if (!Number.isNaN(normalizedPaid.getTime())) {
        paymentDate = normalizedPaid;
      }
    }
    const paymentDateStr = getISTDateStr(paymentDate) || getISTDateStr(new Date());

    // Helper: find target installment (skip paid/exempt rows unless targeted explicitly)
    let inst = null;
    if (installmentNo !== undefined && installmentNo !== null) {
      inst = loan.schedule.find((s) => Number(s.installmentNo) === Number(installmentNo));
    }
    if (!inst && paidDate) {
      const pDateStr = getISTDateStr(paidDate);
      if (pDateStr) {
        inst = loan.schedule.find((s) => {
          const d = getEffectiveDueDate(s);
          return s.status !== 'paid' && !['holiday', 'leave', 'missed'].includes(s.status) && d && getISTDateStr(d) === pDateStr;
        });
      }
    }
    if (!inst) {
      inst = loan.schedule.find((s) => s.status !== 'paid' && !['holiday', 'leave', 'missed'].includes(s.status))
        || loan.schedule.find((s) => s.status !== 'paid');
    }

    if (!inst && action !== 'reverse' && action !== 'bulk_reverse') {
      return res.status(400).json({ success: false, message: 'No pending installment found for this loan' });
    }

    // ---------------------------------------------------------------------------
    // ACTION: BULK REVERSE / WHOLE PAID -> UNPAID (Owner only)
    // ---------------------------------------------------------------------------
    if (action === 'bulk_reverse') {
      const isOwnerRole = req.user?.isOwner || req.user?.role === 'owner' || req.user?.role === 'admin';
      if (!isOwnerRole) {
        return res.status(403).json({
          success: false,
          message: 'Only owner can revert paid installments to unpaid.',
        });
      }

      const { resetAll = false, installmentNos = [] } = req.body;
      const paidOrPartialRows = (loan.schedule || []).filter(
        (s) => s.status === 'paid' || s.status === 'partial'
      );

      if (paidOrPartialRows.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No paid installments found to mark unpaid / கட்டிய தவணைகள் எதுவும் இல்லை',
        });
      }

      let targetRows = [];
      if (resetAll) {
        targetRows = paidOrPartialRows;
      } else if (Array.isArray(installmentNos) && installmentNos.length > 0) {
        const noSet = new Set(installmentNos.map((n) => Number(n)));
        targetRows = paidOrPartialRows.filter((s) => noSet.has(Number(s.installmentNo)));
      }

      if (targetRows.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Please select at least one paid installment / குறைந்தது ஒரு தவணையைத் தேர்ந்தெடுக்கவும்',
        });
      }

      const isFullReset = Boolean(resetAll) || targetRows.length === paidOrPartialRows.length;
      const beforeSnapshot = {
        totalCollected: loan.totalCollected,
        remainingBalance: loan.remainingBalance,
        paidCount: paidOrPartialRows.length,
        revertedCount: targetRows.length,
        duration: loan.duration,
      };
      const todayStr = getISTDateStr(new Date());

      const paymentQueryOr = [{ loanId: loan._id }];
      if (loan.clientId) paymentQueryOr.push({ loanId: loan.clientId });
      if (loan.loanNo) paymentQueryOr.push({ loanId: loan.loanNo });

      if (isFullReset) {
        await Payment.deleteMany({ $or: paymentQueryOr });
        for (const s of targetRows) {
          const effDue = getEffectiveDueDate(s);
          const effStr = getISTDateStr(effDue);
          s.status = effStr && effStr < todayStr ? 'overdue' : 'pending';
          s.paidAmount = 0;
          s.paidDate = null;
        }
        loan.totalCollected = 0;
        loan.remainingBalance = Math.max(
          0,
          Number(loan.totalPayable) || Number(loan.principal) || 0
        );
      } else {
        let totalRevAmt = 0;
        const matchingPayments = await Payment.find({ $or: paymentQueryOr }).sort({ date: -1, createdAt: -1 });
        const deletedPaymentIds = new Set();

        for (const r of targetRows) {
          const revAmt = Number(r.paidAmount || r.amount || 0);
          totalRevAmt += revAmt;

          let remainingToRevert = revAmt;
          let matchedByNote = false;
          const noteRegex = new RegExp(`(?:installment|inst)\\s*#?${r.installmentNo}\\b|#${r.installmentNo}\\b`, 'i');

          for (const p of matchingPayments) {
            if (remainingToRevert <= 0) break;
            if (deletedPaymentIds.has(String(p._id))) continue;
            if (noteRegex.test(p.notes || '')) {
              const pAmt = Number(p.amount) || 0;
              if (pAmt <= remainingToRevert) {
                await Payment.findByIdAndDelete(p._id);
                deletedPaymentIds.add(String(p._id));
                remainingToRevert -= pAmt;
                matchedByNote = true;
              } else {
                p.amount = pAmt - remainingToRevert;
                await p.save();
                remainingToRevert = 0;
                matchedByNote = true;
              }
            }
          }

          if (!matchedByNote && revAmt > 0) {
            for (const p of matchingPayments) {
              if (deletedPaymentIds.has(String(p._id))) continue;
              if (Number(p.amount) === revAmt) {
                await Payment.findByIdAndDelete(p._id);
                deletedPaymentIds.add(String(p._id));
                break;
              }
            }
          }

          const effDue = getEffectiveDueDate(r);
          const effStr = getISTDateStr(effDue);
          r.status = effStr && effStr < todayStr ? 'overdue' : 'pending';
          r.paidAmount = 0;
          r.paidDate = null;
        }

        loan.totalCollected = Math.max(0, (Number(loan.totalCollected) || 0) - totalRevAmt);
        const totalPay = Number(loan.totalPayable) || Number(loan.principal) || 0;
        loan.remainingBalance = Math.max(0, Math.min(totalPay, totalPay - loan.totalCollected));
      }

      // Restore any tail installments previously truncated by extra payments so unpaid sum matches remainingBalance
      const baseInstAmt = Math.max(1, Number(loan.installmentAmount) || Number(targetRows[0]?.amount) || 200);
      const unpaidRows = loan.schedule
        .filter((s) => s.status !== 'paid' && s.status !== 'holiday' && s.status !== 'leave' && s.status !== 'missed')
        .sort((a, b) => Number(a.installmentNo) - Number(b.installmentNo));
      const unpaidSum = unpaidRows.reduce(
        (acc, s) => acc + Math.max(0, (Number(s.amount) || 0) - (Number(s.paidAmount) || 0)),
        0
      );
      let deficit = Math.max(0, loan.remainingBalance - unpaidSum);

      if (deficit > 0) {
        for (const s of unpaidRows) {
          if (deficit <= 0) break;
          const curDue = Math.max(0, (Number(s.amount) || 0) - (Number(s.paidAmount) || 0));
          if (curDue < baseInstAmt) {
            const topUp = Math.min(deficit, baseInstAmt - curDue);
            s.amount = (Number(s.amount) || 0) + topUp;
            deficit -= topUp;
          }
        }
      }

      while (deficit > 0) {
        const lastRow = loan.schedule[loan.schedule.length - 1];
        const nextNo = (Number(lastRow?.installmentNo) || loan.schedule.length) + 1;
        const nextDue = computeNextPeriodDueDate(lastRow?.dueDate || loan.startDate || new Date(), loan.financeType);
        const nextDueStr = getISTDateStr(nextDue);
        const slotAmt = Math.min(deficit, baseInstAmt);
        loan.schedule.push({
          installmentNo: nextNo,
          dueDate: nextDue,
          amount: slotAmt,
          paidAmount: 0,
          status: nextDueStr && nextDueStr < todayStr ? 'overdue' : 'pending',
          paidDate: null,
        });
        deficit -= slotAmt;
      }

      loan.duration = loan.schedule.length;
      const maxDate = getScheduleMaxDueDate(loan.schedule);
      if (maxDate) loan.endDate = maxDate;
      loan.status = computeLoanStatusFromSchedule(loan);

      loan.markModified('schedule');
      await loan.save();

      try {
        await AuditLog.create({
          userId: req.user?._id || null,
          userName: req.user?.name || 'Owner',
          action: isFullReset ? 'RESET_ALL_PAID_TO_UNPAID' : 'BULK_REVERSE_INSTALLMENTS',
          entity: 'Loan',
          entityId: loan._id.toString(),
          before: beforeSnapshot,
          after: {
            loanNo: loan.loanNo,
            revertedCount: targetRows.length,
            totalCollected: loan.totalCollected,
            remainingBalance: loan.remainingBalance,
            duration: loan.duration,
          },
        });
      } catch (e) {}

      await safePopulateCustomer();
      return res.status(200).json({
        success: true,
        message: `${targetRows.length} paid installment(s) marked unpaid / நிலுவையாக்கப்பட்டது`,
        loan,
      });
    }

    // ---------------------------------------------------------------------------
    // ACTION: REVERSE (Correct / undo a previously paid installment)
    // ---------------------------------------------------------------------------
    if (action === 'reverse') {
      if (!inst || inst.status !== 'paid') {
        return res.status(400).json({ success: false, message: 'Target installment is not marked as paid / இத்தவணை செலுத்தப்படவில்லை' });
      }

      const revAmt = Number(inst.paidAmount || inst.amount || 0);

      // Revert installment fields
      const isPastDue = new Date(inst.dueDate) < new Date();
      inst.status = isPastDue ? 'overdue' : 'pending';
      inst.paidAmount = 0;
      inst.paidDate = null;

      // Find and delete/adjust matching payment document(s) (handles split Installment + Principal rows)
      const matchingPayments = await Payment.find({
        loanId: loan._id,
      }).sort({ date: -1, createdAt: -1 });

      let remainingToRevert = revAmt;
      let anyDeleted = false;
      for (const p of matchingPayments) {
        if (remainingToRevert <= 0) break;
        const pNotes = p.notes || '';
        const matchesInst = new RegExp(`(?:installment|inst)\\s*#?${inst.installmentNo}\\b|#${inst.installmentNo}\\b`, 'i').test(pNotes);
        if (matchesInst) {
          const pAmt = Number(p.amount) || 0;
          if (pAmt <= remainingToRevert) {
            await Payment.findByIdAndDelete(p._id);
            remainingToRevert -= pAmt;
            anyDeleted = true;
          } else {
            p.amount = pAmt - remainingToRevert;
            await p.save();
            remainingToRevert = 0;
            anyDeleted = true;
          }
        }
      }

      // If no notes match, find by amount
      if (!anyDeleted) {
        for (const p of matchingPayments) {
          if (Number(p.amount) === revAmt) {
            await Payment.findByIdAndDelete(p._id);
            anyDeleted = true;
            break;
          }
        }
      }

      loan.totalCollected = Math.max(0, (loan.totalCollected || 0) - revAmt);
      loan.remainingBalance = Math.min(loan.totalPayable, (loan.totalPayable || 0) - loan.totalCollected);

      // Restore any reduced tail dates so unpaid schedule sum matches remainingBalance at the same installment amount
      const baseInstAmt = Math.max(1, Number(loan.installmentAmount) || Number(inst.amount) || 200);
      const unpaidRows = loan.schedule.filter(
        (s) => s.status !== 'paid' && s.status !== 'holiday' && s.status !== 'leave' && s.status !== 'missed'
      );
      const unpaidSum = unpaidRows.reduce(
        (acc, s) => acc + Math.max(0, (Number(s.amount) || 0) - (Number(s.paidAmount) || 0)),
        0
      );
      let deficit = Math.max(0, loan.remainingBalance - unpaidSum);

      if (deficit > 0) {
        for (const s of unpaidRows) {
          if (deficit <= 0) break;
          const curDue = Math.max(0, (Number(s.amount) || 0) - (Number(s.paidAmount) || 0));
          if (curDue < baseInstAmt) {
            const topUp = Math.min(deficit, baseInstAmt - curDue);
            s.amount = (Number(s.amount) || 0) + topUp;
            deficit -= topUp;
          }
        }
      }

      const getNextDueDate = (prevDate, type) => {
        const d = new Date(prevDate);
        if (type === 'weekly') d.setDate(d.getDate() + 7);
        else if (type === 'monthly') d.setMonth(d.getMonth() + 1);
        else d.setDate(d.getDate() + 1);
        return d;
      };

      while (deficit > 0) {
        const lastRow = loan.schedule[loan.schedule.length - 1];
        const nextNo = (lastRow?.installmentNo || loan.schedule.length) + 1;
        const nextDue = getNextDueDate(lastRow?.dueDate || new Date(), loan.financeType);
        const slotAmt = Math.min(deficit, baseInstAmt);
        loan.schedule.push({
          installmentNo: nextNo,
          dueDate: nextDue,
          amount: slotAmt,
          paidAmount: 0,
          status: nextDue < new Date() ? 'overdue' : 'pending',
          paidDate: null,
        });
        deficit -= slotAmt;
      }

      loan.duration = loan.schedule.length;
      if (loan.schedule.length > 0) {
        loan.endDate = loan.schedule[loan.schedule.length - 1].dueDate;
      }

      loan.status = loan.remainingBalance <= 0
        ? 'completed'
        : computeLoanStatusFromSchedule(loan);

      loan.markModified('schedule');
      await loan.save();

      try {
        await AuditLog.create({
          userId: req.user?._id || 'owner',
          userName: req.user?.name || 'Owner',
          action: 'REVERSE_INSTALLMENT',
          entity: 'Loan',
          entityId: loan._id.toString(),
          after: {
            installmentNo: inst.installmentNo,
            revertedAmount: revAmt,
            remainingBalance: loan.remainingBalance,
          },
        });
      } catch (e) {}

      await safePopulateCustomer();
      return res.status(200).json({
        success: true,
        message: 'Installment reversed successfully / தவணை ரத்து செய்யப்பட்டது',
        loan,
      });
    }

    // ---------------------------------------------------------------------------
    // ACTION: UNDO HOLIDAY / LEAVE
    // ---------------------------------------------------------------------------
    if (action === 'undo_holiday_leave') {
      if (inst.status !== 'holiday' && inst.status !== 'leave') {
        return res.status(400).json({
          success: false,
          message: `Installment #${inst.installmentNo} is not marked as Holiday or Leave.`,
        });
      }

      const prevStatus = inst.status;
      const beforeSnapshot = {
        installmentNo: inst.installmentNo,
        status: inst.status,
        dueDate: inst.dueDate,
        original_due_date: inst.original_due_date || null,
        rescheduled_due_date: inst.rescheduled_due_date || null,
        holiday_reason: inst.holiday_reason || inst.holidayReason || '',
        duration: loan.duration,
        scheduleLength: loan.schedule.length,
      };

      if (prevStatus === 'leave') {
        const linkedIdx = loan.schedule.findIndex(
          (s) => Number(s.appended_for_inst_no) === Number(inst.installmentNo)
        );
        if (linkedIdx !== -1) {
          if (loan.schedule[linkedIdx].status === 'paid') {
            return res.status(400).json({
              success: false,
              message: `Cannot undo Leave: appended installment #${loan.schedule[linkedIdx].installmentNo} has already been paid.`,
            });
          }
          loan.schedule.splice(linkedIdx, 1);
        } else if (loan.schedule.length > 1) {
          const lastIdx = loan.schedule.length - 1;
          const lastItem = loan.schedule[lastIdx];
          if (
            lastItem.installmentNo !== inst.installmentNo &&
            lastItem.status !== 'paid' &&
            Number(lastItem.amount) === Number(inst.amount)
          ) {
            loan.schedule.splice(lastIdx, 1);
          }
        }
        loan.duration = loan.schedule.length;
        const maxDateAfter = getScheduleMaxDueDate(loan.schedule);
        if (maxDateAfter) loan.endDate = maxDateAfter;
      }

      if (inst.original_due_date) {
        inst.dueDate = inst.original_due_date;
      }
      inst.original_due_date = null;
      inst.rescheduled_due_date = null;
      inst.holiday_reason = '';
      inst.holidayReason = '';
      inst.adjusted_by = '';
      inst.adjusted_at = null;

      const todayStr = getISTDateStr(new Date());
      const restoredStr = getISTDateStr(inst.dueDate);
      inst.status = restoredStr && restoredStr < todayStr
        ? 'overdue'
        : Number(inst.paidAmount) > 0
        ? 'partial'
        : 'pending';

      const maxDate = getScheduleMaxDueDate(loan.schedule);
      if (maxDate) loan.endDate = maxDate;
      loan.status = computeLoanStatusFromSchedule(loan);

      loan.markModified('schedule');
      await loan.save();

      try {
        await AuditLog.create({
          userId: req.user?._id || null,
          userName: req.user?.name || 'Owner',
          action: 'INSTALLMENT_HOLIDAY_LEAVE_UNDO',
          entity: 'Loan',
          entityId: loan._id.toString(),
          before: beforeSnapshot,
          after: {
            installmentNo: inst.installmentNo,
            status: inst.status,
            dueDate: inst.dueDate,
            duration: loan.duration,
            scheduleLength: loan.schedule.length,
          },
        });
      } catch (auditErr) {
        console.warn('AuditLog create warning (undo_holiday_leave):', auditErr.message);
      }

      await safePopulateCustomer();
      return res.status(200).json({
        success: true,
        message: `Installment #${inst.installmentNo} restored (${prevStatus} undone).`,
        loan,
      });
    }

    // ---------------------------------------------------------------------------
    // ACTION: PER-INSTALLMENT HOLIDAY (NEW DUE DATE) OR LEAVE (APPEND AT END)
    // ---------------------------------------------------------------------------
    const reqNewDueDate = req.body.newDueDate;
    const reqRescheduleMode = req.body.rescheduleMode;
    if (
      (action === 'holiday' && reqNewDueDate !== undefined) ||
      reqRescheduleMode === 'single_holiday' ||
      (action === 'leave' && reqRescheduleMode === 'leave_append')
    ) {
      if (inst.status === 'paid') {
        return res.status(400).json({
          success: false,
          message: 'Cannot apply Holiday / Leave on an already Paid installment.',
        });
      }

      const noteReason = (reason || notes || '').trim();
      const actorName = req.user?.name || String(req.user?._id || 'Owner');
      const nowTime = new Date();
      const todayStr = getISTDateStr(nowTime);
      const origDue = inst.original_due_date || inst.dueDate;
      const beforeSnapshot = {
        installmentNo: inst.installmentNo,
        status: inst.status,
        dueDate: inst.dueDate,
        duration: loan.duration,
        scheduleLength: loan.schedule.length,
      };

      if (action === 'holiday') {
        if (!reqNewDueDate) {
          return res.status(400).json({
            success: false,
            message: 'New due date is required for Holiday.',
          });
        }
        const parsedNewDue = normalizeDateMidnightUTC(reqNewDueDate);
        if (Number.isNaN(parsedNewDue.getTime())) {
          return res.status(400).json({
            success: false,
            message: 'Invalid new due date.',
          });
        }

        const newDueStr = getISTDateStr(parsedNewDue);
        const origStr = getISTDateStr(origDue);

        if (newDueStr < todayStr) {
          return res.status(400).json({
            success: false,
            message: 'New due date cannot be earlier than today.',
          });
        }
        if (origStr && newDueStr <= origStr) {
          return res.status(400).json({
            success: false,
            message: 'New due date must be after the original due date.',
          });
        }

        inst.original_due_date = origDue;
        inst.rescheduled_due_date = parsedNewDue;
        inst.dueDate = parsedNewDue;
        inst.status = 'holiday';
        inst.holiday_reason = noteReason;
        inst.holidayReason = noteReason;
        inst.adjusted_by = actorName;
        inst.adjusted_at = nowTime;

        const maxDate = getScheduleMaxDueDate(loan.schedule);
        if (maxDate) loan.endDate = maxDate;
        loan.status = computeLoanStatusFromSchedule(loan, nowTime);

        loan.markModified('schedule');
        await loan.save();

        try {
          await AuditLog.create({
            userId: req.user?._id || null,
            userName: actorName,
            action: 'INSTALLMENT_HOLIDAY_APPLY',
            entity: 'Loan',
            entityId: loan._id.toString(),
            before: beforeSnapshot,
            after: {
              installmentNo: inst.installmentNo,
              status: inst.status,
              original_due_date: inst.original_due_date,
              rescheduled_due_date: inst.rescheduled_due_date,
              holiday_reason: inst.holiday_reason,
              adjusted_by: actorName,
              adjusted_at: nowTime,
            },
          });
        } catch (auditErr) {
          console.warn('AuditLog create warning (holiday):', auditErr.message);
        }

        await safePopulateCustomer();
        return res.status(200).json({
          success: true,
          message: `Installment #${inst.installmentNo} marked Holiday & moved to ${newDueStr}.`,
          loan,
        });
      }

      // action === 'leave' (append new installment at end of schedule)
      if (inst.status === 'leave') {
        return res.status(400).json({
          success: false,
          message: `Installment #${inst.installmentNo} is already marked as Leave.`,
        });
      }

      inst.original_due_date = origDue;
      inst.rescheduled_due_date = null;
      inst.status = 'leave';
      inst.holiday_reason = noteReason;
      inst.holidayReason = noteReason;
      inst.adjusted_by = actorName;
      inst.adjusted_at = nowTime;

      const maxInstNo = loan.schedule.reduce((m, s) => Math.max(m, Number(s.installmentNo) || 0), 0);
      const lastScheduleDue = getScheduleMaxDueDate(loan.schedule) || inst.dueDate || nowTime;
      const appendedDue = computeNextPeriodDueDate(lastScheduleDue, loan.financeType);

      loan.schedule.push({
        installmentNo: maxInstNo + 1,
        dueDate: appendedDue,
        amount: inst.amount,
        paidAmount: 0,
        status: 'pending',
        appended_for_inst_no: inst.installmentNo,
      });

      loan.duration = loan.schedule.length;
      loan.endDate = appendedDue;
      loan.status = computeLoanStatusFromSchedule(loan, nowTime);

      loan.markModified('schedule');
      await loan.save();

      try {
        await AuditLog.create({
          userId: req.user?._id || null,
          userName: actorName,
          action: 'INSTALLMENT_LEAVE_APPLY',
          entity: 'Loan',
          entityId: loan._id.toString(),
          before: beforeSnapshot,
          after: {
            installmentNo: inst.installmentNo,
            status: inst.status,
            holiday_reason: inst.holiday_reason,
            adjusted_by: actorName,
            adjusted_at: nowTime,
            appendedInstallmentNo: maxInstNo + 1,
            appendedDueDate: appendedDue,
            duration: loan.duration,
          },
        });
      } catch (auditErr) {
        console.warn('AuditLog create warning (leave):', auditErr.message);
      }

      await safePopulateCustomer();
      return res.status(200).json({
        success: true,
        message: `Installment #${inst.installmentNo} marked Leave & installment #${maxInstNo + 1} added at end of schedule.`,
        loan,
      });
    }

    // ---------------------------------------------------------------------------
    // ACTION: HOLIDAY / LEAVE (LEGACY PENCIL MODAL FLOW)
    // ---------------------------------------------------------------------------
    if (action === 'holiday' || action === 'leave') {
      const modeType = action; // 'holiday' or 'leave'
      const noteReason = (reason || notes || '').trim();

      if (modeType === 'leave' && !noteReason) {
        return res.status(400).json({
          success: false,
          message: 'Reason is required in notes for Leave / விடுப்பிற்கு காரணம் தேவை',
        });
      }

      const holidayReasonText = noteReason || (modeType === 'holiday' ? 'Shop / Area Holiday / விடுமுறை' : 'Customer Leave / விடுப்பு');

      inst.original_due_date = inst.original_due_date || inst.dueDate;
      inst.status = modeType;
      inst.holiday_reason = holidayReasonText;
      inst.holidayReason = holidayReasonText;
      inst.adjusted_by = req.user?.name || String(req.user?._id || 'Owner');
      inst.adjusted_at = new Date();

      const targetInstNo = inst.installmentNo;

      if (skipOption === 'move_next' || skipOption === 'extend_end') {
        for (let i = 0; i < loan.schedule.length; i++) {
          const s = loan.schedule[i];
          if (Number(s.installmentNo) > Number(targetInstNo) && s.status !== 'paid') {
            s.dueDate = computeNextPeriodDueDate(s.dueDate || new Date(), loan.financeType);
            if (s.original_due_date) {
              s.original_due_date = computeNextPeriodDueDate(s.original_due_date, loan.financeType);
            }
            if (s.rescheduled_due_date) {
              s.rescheduled_due_date = computeNextPeriodDueDate(s.rescheduled_due_date, loan.financeType);
            }
          }
        }
        const schedMax = getScheduleMaxDueDate(loan.schedule);
        if (schedMax) {
          loan.endDate = schedMax;
        } else if (loan.endDate) {
          loan.endDate = computeNextPeriodDueDate(loan.endDate, loan.financeType);
        }
      }

      // Record in loan.holidays
      if (!Array.isArray(loan.holidays)) {
        loan.holidays = [];
      }
      loan.holidays.push({
        installmentNo: targetInstNo,
        date: paymentDateStr,
        reason: holidayReasonText,
        type: modeType,
        skipOption,
      });

      // Status check (excluding holiday/leave from overdue)
      loan.status = computeLoanStatusFromSchedule(loan);

      loan.markModified('schedule');
      loan.markModified('holidays');
      await loan.save();

      try {
        await AuditLog.create({
          userId: req.user?._id || null,
          userName: req.user?.name || 'Owner',
          action: modeType === 'holiday' ? 'DECLARE_HOLIDAY' : 'DECLARE_LEAVE',
          entity: 'Loan',
          entityId: loan._id.toString(),
          after: {
            loanNo: loan.loanNo,
            installmentNo: targetInstNo,
            date: paymentDateStr,
            mode: modeType,
            skipOption,
            reason: holidayReasonText,
          },
        });
      } catch (e) {}

      await safePopulateCustomer();
      return res.status(200).json({
        success: true,
        message: 'Saved / சேமிக்கப்பட்டது',
        loan,
      });
    }

    // ---------------------------------------------------------------------------
    // ACTION: PAY (With Extra Amount to Principal Rule)
    // ---------------------------------------------------------------------------
    if (inst.status === 'paid') {
      return res.status(400).json({
        success: false,
        message: `Installment #${inst.installmentNo} is already paid / இத்தவணை ஏற்கனவே செலுத்தப்பட்டது`,
      });
    }

    const payNum = Number(amount);
    if (isNaN(payNum) || payNum < 1) {
      return res.status(400).json({
        success: false,
        message: 'Payment amount must be at least ₹1 / சரியான தொகை தேவை',
      });
    }

    const currentPendingDue = Math.max(
      0,
      loan.remainingBalance !== undefined && loan.remainingBalance !== null
        ? Number(loan.remainingBalance)
        : (Number(loan.totalPayable) || Number(loan.principal) || 0) - (Number(loan.totalCollected) || 0)
    );
    const instDue = Math.max(0, Number(inst.amount) - (Number(inst.paidAmount) || 0));
    const effectiveInstDue = Math.min(instDue, currentPendingDue);

    if (payNum > currentPendingDue) {
      return res.status(400).json({
        success: false,
        message: `Amount cannot exceed pending due (₹${currentPendingDue}) / தொகை நிலுவைத் தொகை ₹${currentPendingDue}-க்கு மேல் இருக்கக் கூடாது`,
      });
    }

    const createdBy = req.user ? req.user._id : 'owner';
    const custId = (loan.customerId && (loan.customerId._id || loan.customerId)) || req.body.customerId;
    if (!custId) {
      return res.status(400).json({
        success: false,
        message: 'Customer reference is missing for this loan / வாடிக்கையாளர் தகவல் இல்லை',
      });
    }

    const safeMode = String(mode || 'cash').toLowerCase() === 'upi' ? 'upi' : 'cash';
    const makeReceiptNo = () =>
      `RCP-${new Date().getFullYear().toString().slice(-2)}-${Math.floor(100000 + Math.random() * 900000)}${Math.floor(10 + Math.random() * 89)}`;
    const createdPayments = [];

    const extra = payNum - effectiveInstDue;
    const canSplit = payNum > effectiveInstDue && effectiveInstDue >= 1 && extra >= 1;

    if (payNum <= effectiveInstDue || !canSplit) {
      // Single Installment Payment (covers normal pay and cases where split part < ₹1)
      const p1 = await Payment.create({
        clientId: `pay_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        createdBy,
        receiptNo: makeReceiptNo(),
        loanId: loan._id,
        customerId: custId,
        amount: payNum,
        date: paymentDate,
        mode: safeMode,
        paymentType: 'Installment',
        collectedBy: req.user?._id || 'owner',
        notes: notes ? `${notes} (Installment #${inst.installmentNo})` : `Installment #${inst.installmentNo} collection`,
      });
      createdPayments.push(p1);

      inst.paidAmount = (Number(inst.paidAmount) || 0) + payNum;
      if (inst.paidAmount >= inst.amount || currentPendingDue - payNum <= 0) {
        inst.status = 'paid';
        inst.paidDate = paymentDate;
      } else {
        inst.status = 'partial';
        inst.paidDate = paymentDate;
      }

      loan.totalCollected = (Number(loan.totalCollected) || 0) + payNum;
      const newRemainingBalance = Math.max(0, currentPendingDue - payNum);
      loan.remainingBalance = newRemainingBalance;

      if (payNum > effectiveInstDue) {
        const baseInstAmt = Math.max(1, Number(loan.installmentAmount) || Number(inst.amount) || 200);
        rebalanceTailSchedule(loan, baseInstAmt, newRemainingBalance, inst.installmentNo);
      }
    } else {
      // Extra Amount > Due: Split into Installment + Principal/Extra Payment and deduct BOTH from Pending Due
      const r1 = makeReceiptNo();
      const p1 = await Payment.create({
        clientId: `pay_${Date.now()}_${Math.random().toString(36).substring(2, 6)}_inst`,
        createdBy,
        receiptNo: r1,
        loanId: loan._id,
        customerId: custId,
        amount: effectiveInstDue,
        date: paymentDate,
        mode: safeMode,
        paymentType: 'Installment',
        collectedBy: req.user?._id || 'owner',
        notes: notes ? `${notes} (Installment #${inst.installmentNo})` : `Installment #${inst.installmentNo} collection`,
      });
      createdPayments.push(p1);

      let r2 = makeReceiptNo();
      if (r2 === r1) r2 = `${r1}X`;
      const p2 = await Payment.create({
        clientId: `pay_${Date.now()}_${Math.random().toString(36).substring(2, 6)}_prin`,
        createdBy,
        receiptNo: r2,
        loanId: loan._id,
        customerId: custId,
        amount: extra,
        date: paymentDate,
        mode: safeMode,
        paymentType: 'Principal',
        collectedBy: req.user?._id || 'owner',
        notes: notes ? `${notes} (Extra / Principal payment)` : `Extra payment for Installment #${inst.installmentNo}`,
      });
      createdPayments.push(p2);

      // Show full collected amount (installment + extra) on this corresponding date's row
      inst.paidAmount = (Number(inst.paidAmount) || 0) + payNum;
      inst.status = 'paid';
      inst.paidDate = paymentDate;

      // Subtract both installment amount and extra amount from pending due
      loan.totalCollected = (Number(loan.totalCollected) || 0) + payNum;
      const newRemainingBalance = Math.max(0, currentPendingDue - payNum);
      loan.remainingBalance = newRemainingBalance;

      // Keep installment amount the same and reduce remaining tail dates from the end of schedule
      const baseInstAmt = Math.max(1, Number(loan.installmentAmount) || Number(inst.amount) || 200);
      rebalanceTailSchedule(loan, baseInstAmt, newRemainingBalance, inst.installmentNo);
    }

    // Sync loan status
    if (loan.remainingBalance === 0) {
      loan.status = 'completed';
    } else {
      loan.status = computeLoanStatusFromSchedule(loan);
    }

    // Sync today's Beat Sheet field log as collected
    const logTodayStr = getISTDateStr(new Date());
    if (!Array.isArray(loan.fieldLogs)) loan.fieldLogs = [];
    loan.fieldLogs = loan.fieldLogs.filter((entry) => entry.date !== logTodayStr);
    loan.fieldLogs.push({
      date: logTodayStr,
      status: 'collected',
      promisedDate: '',
      promisedTime: '',
      note: `Collected ₹${payNum} (${mode || 'cash'})`,
      loggedBy: req.user?._id || 'owner',
      loggedByName: req.user?.name || 'Staff',
      createdAt: new Date(),
    });

    loan.markModified('schedule');
    await loan.save();

    try {
      await AuditLog.create({
        userId: req.user?._id || 'owner',
        userName: req.user?.name || 'Owner',
        action: 'RECORD_INSTALLMENT_PAYMENT',
        entity: 'Loan',
        entityId: loan._id.toString(),
        after: {
          loanNo: loan.loanNo,
          installmentNo: inst.installmentNo,
          paidAmount: payNum,
          remainingBalance: loan.remainingBalance,
          newPrincipal: loan.principal,
          paymentsCount: createdPayments.length,
        },
      });
    } catch (e) {}

    await safePopulateCustomer();
    res.status(200).json({
      success: true,
      message: 'Saved / சேமிக்கப்பட்டது',
      loan,
      payments: createdPayments,
    });
  } catch (error) {
    next(error);
  }
};

export const logFieldVisit = async (req, res, next) => {
  try {
    if (req.user?.role === 'client') {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Clients cannot log field visits.',
      });
    }

    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] };
    const loan = await Loan.findOne(query);

    if (!loan) {
      return res.status(404).json({ success: false, message: 'Loan not found' });
    }

    const isLoanAgent =
      req.user?.isLoanAgent || req.user?.role === 'loan_agent' || req.user?.role === 'agent';
    if (
      isLoanAgent &&
      Array.isArray(req.user.assignedAreas) &&
      req.user.assignedAreas.length > 0 &&
      loan.customerArea &&
      !req.user.assignedAreas.includes(loan.customerArea)
    ) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Loan is outside your assigned areas.',
      });
    }

    const { status, promisedDate = '', promisedTime = '', note = '' } = req.body || {};
    if (!['promised', 'shop_closed', 'not_reachable', 'collected', 'visited'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'status must be promised, shop_closed, not_reachable, collected, or visited',
      });
    }

    if (status === 'promised' && !/^\d{4}-\d{2}-\d{2}$/.test(String(promisedDate).trim())) {
      return res.status(400).json({
        success: false,
        message: 'promisedDate (YYYY-MM-DD) is required when status is promised',
      });
    }

    const todayStr = getISTDateStr(new Date());
    if (!Array.isArray(loan.fieldLogs)) loan.fieldLogs = [];

    // Replace any existing log for today so repeat taps update cleanly
    loan.fieldLogs = loan.fieldLogs.filter((entry) => entry.date !== todayStr);
    const newLog = {
      date: todayStr,
      status,
      promisedDate: status === 'promised' ? String(promisedDate).trim() : '',
      promisedTime: status === 'promised' ? String(promisedTime || '').trim().slice(0, 20) : '',
      note: String(note || '').trim().slice(0, 300),
      loggedBy: req.user?._id || 'owner',
      loggedByName: req.user?.name || 'Staff',
      createdAt: new Date(),
    };
    loan.fieldLogs.push(newLog);
    await loan.save();

    res.status(200).json({
      success: true,
      message: status === 'promised' ? `Promised on ${newLog.promisedDate}` : 'Field visit logged',
      fieldLog: newLog,
      loanId: loan._id,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Vasool Beat Sheet & Promise-to-Pay (PTP) Tracker
 * Groups today's dues and promised borrowers by area, with live Field Progress stats.
 */
export const getBeatSheet = async (req, res, next) => {
  try {
    const todayStr = getISTDateStr(new Date());
    const { area = 'all', financeType = 'all' } = req.query || {};

    const conditions = [
      { status: { $in: ['active', 'overdue'] } },
      { remainingBalance: { $gt: 0 } },
    ];

    const isLoanAgent =
      req.user?.isLoanAgent || req.user?.role === 'loan_agent' || req.user?.role === 'agent';
    if (isLoanAgent && Array.isArray(req.user.assignedAreas) && req.user.assignedAreas.length > 0) {
      conditions.push({ customerArea: { $in: req.user.assignedAreas } });
    }
    if (area && area !== 'all') {
      conditions.push({ customerArea: area });
    }
    if (financeType && financeType !== 'all') {
      conditions.push({ financeType });
    }

    const loans = await Loan.find({ $and: conditions })
      .populate('customerId', 'name phone area address photoUrl')
      .sort({ customerArea: 1, customerName: 1 })
      .lean();

    const stops = [];
    const areaMap = new Map();

    for (const loan of loans) {
      const custName = loan.customerId?.name || loan.customerName || 'Borrower';
      const custPhone = loan.customerId?.phone || loan.customerPhone || '';
      const custArea = (loan.customerId?.area || loan.customerArea || 'General').trim() || 'General';
      const custAddress = loan.customerId?.address || '';
      const custPhoto = loan.borrowerPhoto || loan.customerId?.photoUrl || '';

      const schedule = Array.isArray(loan.schedule) ? loan.schedule : [];
      let dueTodayAmount = 0;
      let overdueAmount = 0;
      let overdueCount = 0;
      let nextDueInst = null;
      let paidTodayAmount = 0;

      for (const inst of schedule) {
        const effDate = getEffectiveDueDate(inst);
        const effStr = effDate ? getISTDateStr(effDate) : '';
        if (inst.status === 'paid' && inst.paidDate && getISTDateStr(inst.paidDate) === todayStr) {
          paidTodayAmount += Number(inst.paidAmount || inst.amount) || 0;
        }
        if (isInstallmentPayable(inst)) {
          const pendingAmt = Math.max(0, (Number(inst.amount) || 0) - (Number(inst.paidAmount) || 0));
          if (!nextDueInst) nextDueInst = inst;
          if (effStr && effStr < todayStr) {
            overdueAmount += pendingAmt;
            overdueCount += 1;
          } else if (effStr === todayStr) {
            dueTodayAmount += pendingAmt;
          }
        }
      }

      const logs = Array.isArray(loan.fieldLogs) ? loan.fieldLogs : [];
      const todayLog = logs.find((l) => l.date === todayStr) || null;
      const latestPromise = [...logs]
        .reverse()
        .find((l) => l.status === 'promised' && l.promisedDate);

      const isPromisedDueToday =
        Boolean(latestPromise) &&
        latestPromise.promisedDate <= todayStr &&
        todayLog?.status !== 'collected';

      const isDueOrOverdue = dueTodayAmount > 0 || overdueAmount > 0;
      const wasLoggedToday = Boolean(todayLog) || paidTodayAmount > 0;

      if (!isDueOrOverdue && !isPromisedDueToday && !wasLoggedToday) {
        continue;
      }

      let beatStatus = 'pending';
      if (todayLog?.status === 'collected' || (paidTodayAmount > 0 && dueTodayAmount === 0)) {
        beatStatus = 'collected';
      } else if (todayLog?.status && ['promised', 'shop_closed', 'not_reachable', 'visited'].includes(todayLog.status)) {
        beatStatus = todayLog.status;
      } else if (isPromisedDueToday) {
        beatStatus = 'ptp_due';
      }

      const expectedAmount = Math.max(
        dueTodayAmount + overdueAmount,
        isPromisedDueToday ? Number(loan.installmentAmount) || 0 : 0
      );

      const stop = {
        loanId: loan._id,
        loanNo: loan.loanNo,
        financeType: loan.financeType,
        customerId: loan.customerId?._id || loan.customerId,
        customerName: custName,
        customerPhone: custPhone,
        customerArea: custArea,
        customerAddress: custAddress,
        borrowerPhoto: custPhoto,
        installmentAmount: Number(loan.installmentAmount) || 0,
        remainingBalance: Number(loan.remainingBalance) || 0,
        dueTodayAmount,
        overdueAmount,
        overdueCount,
        expectedAmount,
        paidTodayAmount,
        nextInstallmentNo: nextDueInst?.installmentNo || null,
        nextDueDate: nextDueInst ? getEffectiveDueDate(nextDueInst) : null,
        beatStatus,
        todayLog,
        latestPromise: latestPromise || null,
        isPromisedDueToday,
        loanRef: loan,
      };

      stops.push(stop);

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
      const bucket = areaMap.get(custArea);
      bucket.totalStops += 1;
      bucket.expectedAmount += expectedAmount;
      bucket.collectedAmountToday += paidTodayAmount;
      if (beatStatus === 'collected') {
        bucket.collectedStops += 1;
        bucket.visitedStops += 1;
      } else if (beatStatus === 'promised') {
        bucket.promisedStops += 1;
        bucket.visitedStops += 1;
      } else if (beatStatus === 'shop_closed') {
        bucket.shopClosedStops += 1;
        bucket.visitedStops += 1;
      } else if (beatStatus === 'not_reachable') {
        bucket.notReachableStops += 1;
        bucket.visitedStops += 1;
      } else if (beatStatus === 'visited') {
        bucket.visitedStops += 1;
      } else {
        bucket.pendingStops += 1;
      }
    }

    // Priority sort: PTP due today first, then overdue, then pending, then logged/collected
    const priorityRank = (s) => {
      if (s.beatStatus === 'ptp_due') return 0;
      if (s.beatStatus === 'pending' && s.overdueCount > 0) return 1;
      if (s.beatStatus === 'pending') return 2;
      if (s.beatStatus === 'promised') return 3;
      if (s.beatStatus === 'shop_closed' || s.beatStatus === 'not_reachable') return 4;
      return 5;
    };
    stops.sort((a, b) => priorityRank(a) - priorityRank(b) || b.overdueAmount - a.overdueAmount);

    const areaStats = Array.from(areaMap.values()).map((a) => ({
      ...a,
      completionPercent: a.totalStops > 0 ? Math.round((a.visitedStops / a.totalStops) * 100) : 0,
    }));

    const todayPromises = stops.filter(
      (s) => s.isPromisedDueToday || (s.todayLog?.status === 'promised' && s.todayLog?.promisedDate === todayStr)
    );

    const summary = {
      date: todayStr,
      totalStops: stops.length,
      visitedStops: stops.filter((s) => !['pending', 'ptp_due'].includes(s.beatStatus)).length,
      collectedStops: stops.filter((s) => s.beatStatus === 'collected').length,
      promisedStops: stops.filter((s) => s.beatStatus === 'promised').length,
      ptpDueTodayCount: todayPromises.length,
      shopClosedStops: stops.filter((s) => s.beatStatus === 'shop_closed').length,
      notReachableStops: stops.filter((s) => s.beatStatus === 'not_reachable').length,
      pendingStops: stops.filter((s) => ['pending', 'ptp_due'].includes(s.beatStatus)).length,
      totalExpectedAmount: stops.reduce((sum, s) => sum + s.expectedAmount, 0),
      totalCollectedToday: stops.reduce((sum, s) => sum + s.paidTodayAmount, 0),
      completionPercent:
        stops.length > 0
          ? Math.round(
              (stops.filter((s) => !['pending', 'ptp_due'].includes(s.beatStatus)).length / stops.length) * 100
            )
          : 0,
    };

    res.status(200).json({
      success: true,
      summary,
      areaStats,
      todayPromises,
      stops,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 1-Tap Loan Top-Up & Net-Renewal Engine
 * Atomically settles an active/overdue loan (with optional early-closure rebate)
 * and opens a fresh loan for the same customer.
 */
export const renewLoan = async (req, res, next) => {
  try {
    if (req.user?.role === 'client') {
      return res.status(403).json({ success: false, message: 'Access denied.' });
    }

    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const oldLoan = await Loan.findOne(
      isObjId ? { _id: id } : { $or: [{ clientId: id }, { loanNo: id }] }
    );

    if (!oldLoan) {
      return res.status(404).json({ success: false, message: 'Original loan not found' });
    }

    const oldStatus = String(oldLoan.status || '').toLowerCase();
    const oldRemainingBalance = Math.max(0, Number(oldLoan.remainingBalance) || 0);
    if (['completed', 'closed'].includes(oldStatus) || oldRemainingBalance <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Loan is already closed or has zero remaining balance.',
      });
    }

    const {
      principal,
      interestPercent,
      chargeAmount,
      interestType = 'deduction',
      fundingSource = oldLoan.fundingSource || 'hand_cash',
      financeType = oldLoan.financeType || 'daily',
      duration,
      startDate,
      interestRebate = 0,
      latePenaltyRate = oldLoan.latePenaltyRate || 0,
      notes = '',
    } = req.body || {};

    const principalNum = Number(principal);
    const interestPercentNum = Number(interestPercent) || 0;
    const durationNum = Number(duration);
    if (!principalNum || principalNum < 100 || !durationNum || durationNum < 1) {
      return res.status(400).json({
        success: false,
        message: 'Valid principal (>= 100) and duration (>= 1) are required.',
      });
    }

    const calculatedInterest = Math.round((principalNum * interestPercentNum) / 100);
    const chargeAmountNum = chargeAmount !== undefined ? Number(chargeAmount) : calculatedInterest;

    const disbursedAmount =
      interestType === 'deduction'
        ? Math.max(0, principalNum - chargeAmountNum)
        : principalNum;

    const totalPayable =
      req.body.totalPayable !== undefined
        ? Number(req.body.totalPayable)
        : interestType === 'deduction'
          ? principalNum
          : principalNum + chargeAmountNum;

    const installmentAmount =
      req.body.installmentAmount !== undefined
        ? Number(req.body.installmentAmount)
        : Math.ceil(totalPayable / durationNum);

    const rebate = Math.min(oldRemainingBalance, Math.max(0, Number(interestRebate) || 0));
    const settlementAmount = Math.max(0, oldRemainingBalance - rebate);
    const netCashToDisburse = disbursedAmount - settlementAmount;

    if (netCashToDisburse < 0) {
      return res.status(400).json({
        success: false,
        message: `New disbursed amount (₹${disbursedAmount}) must cover old loan settlement (₹${settlementAmount}). Increase principal or rebate.`,
      });
    }

    const start = normalizeDateMidnightUTC(startDate || new Date());
    const schedule = [];
    let currentDueDate = new Date(start);

    for (let i = 1; i <= durationNum; i++) {
      currentDueDate = computeNextPeriodDueDate(currentDueDate, financeType);
      let instAmount = installmentAmount;
      if (i === durationNum) {
        instAmount = totalPayable - installmentAmount * (durationNum - 1);
      }
      schedule.push({
        installmentNo: i,
        dueDate: new Date(currentDueDate),
        amount: instAmount,
        paidAmount: 0,
        status: 'pending',
        paidDate: null,
      });
    }

    const endDate = schedule[schedule.length - 1].dueDate;
    const prefix = financeType === 'daily' ? 'D' : financeType === 'weekly' ? 'W' : 'M';
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const newLoanNo = `LN-${prefix}${new Date().getFullYear().toString().slice(-2)}-${randomSuffix}`;
    const now = new Date();

    const oldSnapshot = {
      status: oldLoan.status,
      remainingBalance: oldLoan.remainingBalance,
      totalCollected: oldLoan.totalCollected,
    };

    // Create new loan first
    const newLoan = await Loan.create({
      clientId: `loan_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
      createdBy: req.user?._id || 'owner',
      loanNo: newLoanNo,
      customerId: oldLoan.customerId,
      customerName: oldLoan.customerName,
      customerPhone: oldLoan.customerPhone,
      customerArea: oldLoan.customerArea,
      principal: principalNum,
      interestPercent: interestPercentNum,
      chargeAmount: chargeAmountNum,
      disbursedAmount,
      interestType,
      fundingSource: fundingSource === 'investment' ? 'investment' : 'hand_cash',
      financeType,
      duration: durationNum,
      installmentAmount,
      totalPayable,
      startDate: start,
      endDate,
      status: 'active',
      latePenaltyRate: Number(latePenaltyRate) || 0,
      totalCollected: 0,
      remainingBalance: totalPayable,
      borrowerPhoto: oldLoan.borrowerPhoto || '',
      schedule,
      notes: notes || `Top-Up / Renewed from ${oldLoan.loanNo} (Settled ₹${settlementAmount}, Rebate ₹${rebate})`,
      renewedFromLoanId: oldLoan._id,
      renewalRebate: rebate,
      renewalSettledBalance: settlementAmount,
    });

    // Settle & close old loan
    for (const inst of oldLoan.schedule) {
      if (isInstallmentPayable(inst)) {
        inst.paidAmount = inst.amount;
        inst.status = 'paid';
        inst.paidDate = now;
      }
    }
    oldLoan.totalCollected = (Number(oldLoan.totalCollected) || 0) + settlementAmount;
    oldLoan.remainingBalance = 0;
    oldLoan.status = 'completed';
    oldLoan.closedAt = now;
    oldLoan.renewedToLoanId = newLoan._id;
    oldLoan.renewalRebate = rebate;
    oldLoan.renewalSettledBalance = settlementAmount;
    oldLoan.notes = [
      oldLoan.notes,
      `Closed via Top-Up Renewal into ${newLoanNo} (Settled ₹${settlementAmount}, Rebate ₹${rebate})`,
    ]
      .filter(Boolean)
      .join(' | ');
    await oldLoan.save();

    // Record settlement payment on old loan
    let settlementPayment = null;
    if (settlementAmount > 0) {
      const receiptNo = `RCP-${new Date().getFullYear().toString().slice(-2)}-${Math.floor(100000 + Math.random() * 900000)}`;
      settlementPayment = await Payment.create({
        clientId: `pay_renew_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
        createdBy: req.user?._id || 'owner',
        receiptNo,
        loanId: oldLoan._id,
        customerId: oldLoan.customerId,
        amount: settlementAmount,
        date: now,
        mode: 'cash',
        collectedBy: req.user?._id || 'owner',
        notes: `Loan Renewal Settlement -> ${newLoanNo}${rebate > 0 ? ` (Rebate ₹${rebate})` : ''}`,
        paymentType: 'Principal',
      });
    }

    await AuditLog.create({
      userId: req.user?._id || 'owner',
      userName: req.user?.name || 'Owner',
      action: 'RENEW_LOAN',
      entity: 'Loan',
      entityId: newLoan._id.toString(),
      before: oldSnapshot,
      after: {
        oldLoanNo: oldLoan.loanNo,
        newLoanNo: newLoan.loanNo,
        oldRemainingBalance,
        rebate,
        settlementAmount,
        newPrincipal: principalNum,
        newDisbursed: disbursedAmount,
        netCashToDisburse,
      },
    });

    res.status(201).json({
      success: true,
      message: `Loan renewed! Net cash to disburse: ₹${netCashToDisburse}`,
      oldLoan,
      newLoan,
      settlementPayment,
      summary: {
        oldLoanNo: oldLoan.loanNo,
        newLoanNo: newLoan.loanNo,
        oldRemainingBalance,
        rebate,
        settlementAmount,
        newDisbursed: disbursedAmount,
        netCashToDisburse,
      },
    });
  } catch (error) {
    next(error);
  }
};
