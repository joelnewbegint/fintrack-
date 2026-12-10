import mongoose from 'mongoose';
import Customer from '../models/Customer.js';
import Loan from '../models/Loan.js';
import EMICustomer from '../models/EMICustomer.js';
import EMILoan from '../models/EMILoan.js';
import Payment from '../models/Payment.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';
import { computeBorrowerTrustScore } from '../utils/trustScore.js';

const escapeRegex = (str = '') => String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const getCustomers = async (req, res, next) => {
  try {
    const { search, area, status } = req.query;
    const conditions = [];

    const isClient = req.user?.role === 'client';
    const isLoanAgent =
      req.user?.isLoanAgent || req.user?.role === 'loan_agent' || req.user?.role === 'agent';

    // Strict Role-Based User Isolation
    if (isClient) {
      if (req.user.customerId) {
        conditions.push({ _id: req.user.customerId });
      } else {
        const matchConditions = [];
        if (req.user._id) matchConditions.push({ userId: req.user._id });
        if (req.user.phone) matchConditions.push({ phone: req.user.phone });
        if (req.user.email) matchConditions.push({ email: req.user.email });
        conditions.push(matchConditions.length > 0 ? { $or: matchConditions } : { _id: null });
      }
    } else if (isLoanAgent && Array.isArray(req.user.assignedAreas) && req.user.assignedAreas.length > 0) {
      conditions.push({ area: { $in: req.user.assignedAreas } });
    }

    if (search) {
      const safeSearch = escapeRegex(search);
      conditions.push({
        $or: [
          { name: { $regex: safeSearch, $options: 'i' } },
          { phone: { $regex: safeSearch, $options: 'i' } },
          { area: { $regex: safeSearch, $options: 'i' } },
        ],
      });
    }

    if (area && area !== 'all') {
      conditions.push({ area });
    }

    if (status && status !== 'all') {
      conditions.push({ status });
    }

    const query = conditions.length > 0 ? { $and: conditions } : {};

    const customers = await Customer.find(query).sort({ createdAt: -1 });

    // Populate active loans count, total loans count, and total outstanding for each customer
    const customerIds = customers.flatMap((c) => [c._id, c.clientId, c._id.toString()].filter(Boolean));

    // Only query loans for these customer IDs, plus unlinked loans (where customerId is null/empty)
    const allCustomerLoans = await Loan.find({
      $or: [
        { customerId: { $in: customerIds } },
        { customerId: { $in: [null, undefined, ''] } },
      ],
    })
      .select(
        'customerId customerPhone customerName notes remainingBalance principal totalPayable financeType status totalPenalties schedule.status schedule.dueDate schedule.rescheduled_due_date'
      )
      .lean();

    const customerLoanMap = {};
    const unlinkedLoanMap = {};

    allCustomerLoans.forEach((loan) => {
      const cid = loan.customerId ? loan.customerId.toString() : '';
      const rem = Number(loan.remainingBalance != null ? loan.remainingBalance : loan.totalPayable || loan.principal) || 0;
      const statusLower = String(loan.status || '').toLowerCase();
      const isActive = statusLower === 'active' || statusLower === 'overdue' || (statusLower !== 'completed' && rem > 0);

      const bucket = {
        loanId: loan._id,
        rem,
        isActive,
        financeType: loan.financeType,
        loan,
      };

      if (cid) {
        if (!customerLoanMap[cid]) customerLoanMap[cid] = [];
        customerLoanMap[cid].push(bucket);
      } else {
        // Fallback ONLY for loans that do not have any customerId linked
        const pClean = (loan.customerPhone || '').replace(/[^0-9]/g, '');
        const nClean = (loan.customerName || '').toLowerCase().split('(')[0].trim().replace(/[^a-z0-9]/g, '');
        if (pClean && nClean) {
          const key = `${pClean}_${nClean}`;
          if (!unlinkedLoanMap[key]) unlinkedLoanMap[key] = [];
          unlinkedLoanMap[key].push(bucket);
        }
      }
    });

    const enrichedCustomers = customers.map((c) => {
      const cidStr = c._id.toString();
      const pClean = (c.phone || '').replace(/[^0-9]/g, '');
      const nClean = (c.name || '').toLowerCase().split('(')[0].trim().replace(/[^a-z0-9]/g, '');

      const seen = new Set();
      const matchedLoans = [];
      const addBuckets = (list) => {
        if (!list) return;
        for (const item of list) {
          const key = String(item.loanId);
          if (!seen.has(key)) {
            seen.add(key);
            matchedLoans.push(item);
          }
        }
      };

      // 1. Direct ID match (Exact loan owner)
      addBuckets(customerLoanMap[cidStr]);
      if (c.clientId) addBuckets(customerLoanMap[String(c.clientId)]);

      // 2. Fallback match ONLY for unlinked loans matching both phone and name
      if (pClean && nClean) {
        addBuckets(unlinkedLoanMap[`${pClean}_${nClean}`]);
      }

      let activeLoanCount = 0;
      let totalOutstanding = 0;
      const types = [];

      matchedLoans.forEach((b) => {
        if (b.isActive) {
          activeLoanCount += 1;
          totalOutstanding += b.rem;
        }
        if (b.financeType && !types.includes(b.financeType)) {
          types.push(b.financeType);
        }
      });

      const trustScore = computeBorrowerTrustScore({
        loans: matchedLoans.map((b) => b.loan).filter(Boolean),
      });

      return {
        ...c.toObject(),
        activeLoanCount,
        totalOutstanding,
        totalLoansCount: matchedLoans.length,
        types,
        trustScore,
      };
    });

    // Also get list of allowed unique areas for filter dropdown
    const allAreas = isClient
      ? [...new Set(enrichedCustomers.map((c) => c.area).filter(Boolean))]
      : isLoanAgent && Array.isArray(req.user.assignedAreas) && req.user.assignedAreas.length > 0
      ? req.user.assignedAreas
      : await Customer.distinct('area');

    res.status(200).json({
      success: true,
      count: enrichedCustomers.length,
      areas: allAreas,
      customers: enrichedCustomers,
    });
  } catch (error) {
    next(error);
  }
};

export const getCustomerById = async (req, res, next) => {
  try {
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const customer = isObjId ? await Customer.findById(id) : await Customer.findOne({ clientId: id });
    if (!customer) {
      return res.status(404).json({
        success: false,
        message: 'Customer not found',
      });
    }

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (req.user.customerId && String(customer._id) === String(req.user.customerId)) ||
        (customer.userId && String(customer.userId) === String(req.user._id)) ||
        (customer.phone && customer.phone === req.user.phone) ||
        (customer.email && customer.email === req.user.email);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own customer records.',
        });
      }
    }

    // Fetch customer's loans
    const loanConditions = [
      { customerId: customer._id },
      ...(customer.clientId ? [{ customerId: customer.clientId }] : []),
    ];
    // Fallback: match by phone and name ONLY if customerId is unlinked (null/empty) on the loan
    if (customer.phone && customer.name) {
      loanConditions.push({
        customerId: { $in: [null, undefined, ''] },
        customerPhone: customer.phone,
        customerName: new RegExp(`^${escapeRegex(customer.name)}$`, 'i'),
      });
    }
    const loans = await Loan.find({ $or: loanConditions }).sort({ createdAt: -1 });

    // Fetch customer's payments
    const payments = await Payment.find({
      $or: [
        { customerId: customer._id },
        ...(customer.clientId ? [{ customerId: customer.clientId }] : []),
        { loanId: { $in: loans.map((l) => l._id) } },
      ],
    })
      .populate('collectedBy', 'name role')
      .populate('loanId', 'loanNo financeType')
      .sort({ date: -1 });

    const trustScore = computeBorrowerTrustScore({ loans, payments });

    res.status(200).json({
      success: true,
      customer: {
        ...customer.toObject(),
        trustScore,
      },
      trustScore,
      loans,
      payments,
    });
  } catch (error) {
    next(error);
  }
};

export const createCustomer = async (req, res, next) => {
  try {
    const {
      name,
      phone,
      address,
      area,
      photoUrl,
      idProofUrl,
      idProofType,
      idProofNumber,
      guarantor,
      notes,
    } = req.body;

    const clientId = req.body.clientId || req.body._id || req.body.id || `cust_${Date.now()}`;
    const createdBy = req.user ? req.user._id : 'owner';

    // If customer with same clientId already exists, update and return it
    const existing = await Customer.findOne({ $or: [{ clientId }, { phone, name }] });
    if (existing) {
      existing.name = name || existing.name;
      existing.phone = phone || existing.phone;
      existing.address = address || existing.address;
      existing.area = area || existing.area;
      if (guarantor) existing.guarantor = guarantor;
      if (idProofType) existing.idProofType = idProofType;
      if (idProofNumber) existing.idProofNumber = idProofNumber;
      await existing.save();
      return res.status(200).json({
        success: true,
        message: 'Customer updated successfully',
        customer: existing,
      });
    }

    const newCustomer = await Customer.create({
      clientId,
      createdBy,
      name,
      phone,
      address,
      area,
      photoUrl: photoUrl || '',
      idProofUrl: idProofUrl || '',
      idProofType: idProofType || 'Aadhaar',
      idProofNumber: idProofNumber || '',
      guarantor: guarantor || {},
      notes: notes || '',
    });

    if (req.user) {
      await AuditLog.create({
        userId: req.user._id,
        userName: req.user.name,
        action: 'CREATE_CUSTOMER',
        entity: 'Customer',
        entityId: newCustomer._id.toString(),
        after: newCustomer.toObject(),
      });
    }

    res.status(201).json({
      success: true,
      message: 'Customer created successfully',
      customer: newCustomer,
    });
  } catch (error) {
    next(error);
  }
};

export const updateCustomer = async (req, res, next) => {
  try {
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { clientId: id };

    const customer = await Customer.findOne(query);
    if (!customer) {
      return res.status(404).json({
        success: false,
        message: 'Customer not found',
      });
    }

    // Role-based Client Isolation
    if (req.user?.role === 'client') {
      const isOwner =
        (req.user.customerId && String(customer._id) === String(req.user.customerId)) ||
        (customer.userId && String(customer.userId) === String(req.user._id)) ||
        (customer.phone && customer.phone === req.user.phone) ||
        (customer.email && customer.email === req.user.email);
      if (!isOwner) {
        return res.status(403).json({
          success: false,
          message: 'Access denied: You can only view your own customer records.',
        });
      }
    }

    const before = customer.toObject();
    const updated = await Customer.findOneAndUpdate(query, req.body, {
      new: true,
      runValidators: true,
    });

    // Synchronize linked User account personal info if customer was updated
    if (updated.userId) {
      try {
        await User.findByIdAndUpdate(updated.userId, {
          ...(req.body.name && { name: req.body.name.trim() }),
          ...(req.body.phone && { phone: req.body.phone.trim() }),
          ...(req.body.address && { address: req.body.address.trim() }),
          ...(req.body.email && { email: req.body.email.toLowerCase().trim() }),
        });
      } catch (uErr) {
        console.warn('[CustomerController] User profile sync warning:', uErr.message);
      }
    }

    try {
      if (req.user) {
        await AuditLog.create({
          userId: req.user._id,
          userName: req.user.name,
          action: 'UPDATE_CUSTOMER',
          entity: 'Customer',
          entityId: updated._id.toString(),
          before,
          after: updated.toObject(),
        });
      }
    } catch (aErr) {
      console.warn('[CustomerController] AuditLog error:', aErr.message);
    }

    res.status(200).json({
      success: true,
      message: 'Customer updated successfully',
      customer: updated,
    });
  } catch (error) {
    next(error);
  }
};

export const deleteCustomer = async (req, res, next) => {
  try {
    const id = req.params.id;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { clientId: id };

    const customer = await Customer.findOne(query);
    if (!customer) {
      return res.status(404).json({
        success: false,
        message: 'Customer not found',
      });
    }

    // Role-based Client Isolation: clients cannot delete customer profiles
    if (req.user?.role === 'client') {
      return res.status(403).json({
        success: false,
        message: 'Access denied: Clients cannot delete customer accounts.',
      });
    }

    // Check if customer has active loans
    const activeLoans = await Loan.countDocuments({
      $or: [{ customerId: customer._id }, { customerId: customer.clientId }],
      status: { $in: ['active', 'overdue'] },
    });

    if (activeLoans > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete customer with ${activeLoans} active or overdue loan(s). Settle all loans first.`,
      });
    }

    await Customer.findOneAndDelete(query);

    if (req.user) {
      await AuditLog.create({
        userId: req.user._id,
        userName: req.user.name,
        action: 'DELETE_CUSTOMER',
        entity: 'Customer',
        entityId: String(customer._id),
        before: customer.toObject(),
      });
    }

    res.status(200).json({
      success: true,
      message: 'Customer deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Cross-Module Risk Radar:
 * Detects borrower loan-stacking across Loans <-> EMI and guarantor exposure overload.
 */
export const checkCrossModuleRiskRadar = async (req, res, next) => {
  try {
    const payload = { ...(req.query || {}), ...(req.body || {}) };
    const {
      customerId = '',
      emiCustomerId = '',
      phone = '',
      idProofNumber = '',
      guarantorPhone = '',
      guarantorName = '',
      currentModule = 'loans',
    } = payload;

    const normPhone = (p) => {
      const digits = String(p || '').replace(/\D/g, '');
      return digits.length >= 10 ? digits.slice(-10) : digits;
    };
    const normId = (v) => String(v || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();

    let targetPhone = normPhone(phone);
    let targetIdProof = normId(idProofNumber);
    let targetGuarantorPhone = normPhone(guarantorPhone);
    let targetGuarantorName = String(guarantorName || '').trim();

    if (customerId && mongoose.Types.ObjectId.isValid(customerId)) {
      const c = await Customer.findById(customerId).lean();
      if (c) {
        if (!targetPhone) targetPhone = normPhone(c.phone);
        if (!targetIdProof) targetIdProof = normId(c.idProofNumber);
        if (!targetGuarantorPhone) targetGuarantorPhone = normPhone(c.guarantor?.phone);
        if (!targetGuarantorName) targetGuarantorName = String(c.guarantor?.name || '').trim();
      }
    }

    if (emiCustomerId && mongoose.Types.ObjectId.isValid(emiCustomerId)) {
      const ec = await EMICustomer.findById(emiCustomerId).lean();
      if (ec) {
        if (!targetPhone) targetPhone = normPhone(ec.phone);
        if (!targetIdProof) targetIdProof = normId(ec.idProofNumber);
        if (!targetGuarantorPhone) targetGuarantorPhone = normPhone(ec.guarantor?.phone);
        if (!targetGuarantorName) targetGuarantorName = String(ec.guarantor?.name || '').trim();
      }
    }

    const phoneRegex = targetPhone.length >= 6 ? new RegExp(`${escapeRegex(targetPhone)}$`) : null;
    const idRegex = targetIdProof.length >= 4 ? new RegExp(`^${escapeRegex(targetIdProof)}$`, 'i') : null;
    const gPhoneRegex = targetGuarantorPhone.length >= 6 ? new RegExp(`${escapeRegex(targetGuarantorPhone)}$`) : null;

    // 1. Find matching borrower profiles across Loans & EMI
    const custOr = [];
    if (customerId && mongoose.Types.ObjectId.isValid(customerId)) custOr.push({ _id: customerId });
    if (phoneRegex) custOr.push({ phone: phoneRegex });
    if (idRegex) custOr.push({ idProofNumber: idRegex });

    const emiCustOr = [];
    if (emiCustomerId && mongoose.Types.ObjectId.isValid(emiCustomerId)) emiCustOr.push({ _id: emiCustomerId });
    if (phoneRegex) emiCustOr.push({ phone: phoneRegex });
    if (idRegex) emiCustOr.push({ idProofNumber: idRegex });

    const [matchedLoanCustomers, matchedEmiCustomers] = await Promise.all([
      custOr.length > 0 ? Customer.find({ $or: custOr }).lean() : Promise.resolve([]),
      emiCustOr.length > 0 ? EMICustomer.find({ $or: emiCustOr }).lean() : Promise.resolve([]),
    ]);

    const loanCustIds = matchedLoanCustomers.map((c) => c._id);
    const emiCustIds = matchedEmiCustomers.map((c) => c._id);

    const loanFilterOr = [];
    if (loanCustIds.length > 0) loanFilterOr.push({ customerId: { $in: loanCustIds } });
    if (phoneRegex) loanFilterOr.push({ customerPhone: phoneRegex });

    const emiLoanFilterOr = [];
    if (emiCustIds.length > 0) emiLoanFilterOr.push({ customerId: { $in: emiCustIds } });
    if (phoneRegex) emiLoanFilterOr.push({ customerPhone: phoneRegex });

    const [borrowerLoans, borrowerEmiLoans] = await Promise.all([
      loanFilterOr.length > 0
        ? Loan.find({ $or: loanFilterOr, status: { $in: ['active', 'overdue', 'defaulted'] } })
            .select('loanNo customerName customerPhone financeType principal remainingBalance status')
            .lean()
        : Promise.resolve([]),
      emiLoanFilterOr.length > 0
        ? EMILoan.find({ $or: emiLoanFilterOr, status: { $in: ['active', 'overdue', 'defaulted'] } })
            .select('emiNo customerName customerPhone product principal remainingBalance status')
            .lean()
        : Promise.resolve([]),
    ]);

    const loansOutstanding = borrowerLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0);
    const loansOverdueCount = borrowerLoans.filter((l) => ['overdue', 'defaulted'].includes(l.status)).length;
    const emiOutstanding = borrowerEmiLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0);
    const emiOverdueCount = borrowerEmiLoans.filter((l) => ['overdue', 'defaulted'].includes(l.status)).length;

    const matchedAccounts = [
      ...borrowerLoans.map((l) => ({
        module: 'loans',
        refNo: l.loanNo,
        customerName: l.customerName,
        subLabel: `${l.financeType} loan`,
        remainingBalance: Number(l.remainingBalance) || 0,
        status: l.status,
      })),
      ...borrowerEmiLoans.map((l) => ({
        module: 'emi',
        refNo: l.emiNo,
        customerName: l.customerName,
        subLabel: l.product?.name || 'Product EMI',
        remainingBalance: Number(l.remainingBalance) || 0,
        status: l.status,
      })),
    ];

    // 2. Guarantor Exposure & Overload across Loans & EMI
    let guarantorExposure = {
      guarantorName: targetGuarantorName,
      guarantorPhone: targetGuarantorPhone,
      backedBorrowersCount: 0,
      activeGuaranteedLoans: 0,
      overdueGuaranteedLoans: 0,
      totalGuaranteedExposure: 0,
      isGuarantorSelfOverdue: false,
      selfOverdueAmount: 0,
      backedAccounts: [],
    };

    if (gPhoneRegex) {
      const [gLoanCustomers, gEmiCustomers, gSelfLoans, gSelfEmiLoans] = await Promise.all([
        Customer.find({ 'guarantor.phone': gPhoneRegex }).select('_id name phone guarantor').lean(),
        EMICustomer.find({ 'guarantor.phone': gPhoneRegex }).select('_id name phone guarantor').lean(),
        Loan.find({ customerPhone: gPhoneRegex, status: { $in: ['overdue', 'defaulted'] } })
          .select('loanNo remainingBalance status')
          .lean(),
        EMILoan.find({ customerPhone: gPhoneRegex, status: { $in: ['overdue', 'defaulted'] } })
          .select('emiNo remainingBalance status')
          .lean(),
      ]);

      // Exclude current customer record itself so we measure *existing* guaranteed burden
      const otherLoanCusts = gLoanCustomers.filter((c) => String(c._id) !== String(customerId));
      const otherEmiCusts = gEmiCustomers.filter((c) => String(c._id) !== String(emiCustomerId));

      const [gBackedLoans, gBackedEmiLoans] = await Promise.all([
        otherLoanCusts.length > 0
          ? Loan.find({
              customerId: { $in: otherLoanCusts.map((c) => c._id) },
              status: { $in: ['active', 'overdue', 'defaulted'] },
            })
              .select('loanNo customerName remainingBalance status financeType')
              .lean()
          : Promise.resolve([]),
        otherEmiCusts.length > 0
          ? EMILoan.find({
              customerId: { $in: otherEmiCusts.map((c) => c._id) },
              status: { $in: ['active', 'overdue', 'defaulted'] },
            })
              .select('emiNo customerName remainingBalance status product')
              .lean()
          : Promise.resolve([]),
      ]);

      const backedAccounts = [
        ...gBackedLoans.map((l) => ({
          module: 'loans',
          refNo: l.loanNo,
          customerName: l.customerName,
          remainingBalance: Number(l.remainingBalance) || 0,
          status: l.status,
        })),
        ...gBackedEmiLoans.map((l) => ({
          module: 'emi',
          refNo: l.emiNo,
          customerName: l.customerName,
          remainingBalance: Number(l.remainingBalance) || 0,
          status: l.status,
        })),
      ];

      const selfOverdueAmount =
        gSelfLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0) +
        gSelfEmiLoans.reduce((s, l) => s + (Number(l.remainingBalance) || 0), 0);

      guarantorExposure = {
        guarantorName:
          targetGuarantorName ||
          otherLoanCusts[0]?.guarantor?.name ||
          otherEmiCusts[0]?.guarantor?.name ||
          '',
        guarantorPhone: targetGuarantorPhone,
        backedBorrowersCount: new Set([
          ...otherLoanCusts.map((c) => String(c._id)),
          ...otherEmiCusts.map((c) => String(c._id)),
        ]).size,
        activeGuaranteedLoans: backedAccounts.length,
        overdueGuaranteedLoans: backedAccounts.filter((a) => ['overdue', 'defaulted'].includes(a.status)).length,
        totalGuaranteedExposure: backedAccounts.reduce((s, a) => s + a.remainingBalance, 0),
        isGuarantorSelfOverdue: gSelfLoans.length + gSelfEmiLoans.length > 0,
        selfOverdueAmount,
        backedAccounts,
      };
    }

    // 3. Build structured warnings
    const warnings = [];

    // Cross-module overdue / active overlap
    if (currentModule === 'loans' && borrowerEmiLoans.length > 0) {
      warnings.push({
        code: 'CROSS_MODULE_EMI_ACTIVE',
        severity: emiOverdueCount > 0 ? 'critical' : 'high',
        title:
          emiOverdueCount > 0
            ? `Borrower has ${emiOverdueCount} OVERDUE Product EMI(s)`
            : `Borrower also has ${borrowerEmiLoans.length} active Product EMI(s)`,
        titleTa:
          emiOverdueCount > 0
            ? `இந்த வாடிக்கையாளருக்கு ${emiOverdueCount} தவணை (EMI) நிலுவையில் உள்ளது`
            : `இவருக்கு ஏற்கனவே ${borrowerEmiLoans.length} EMI கடன் உள்ளது`,
        detail: `EMI Outstanding: ₹${emiOutstanding.toLocaleString('en-IN')} across ${borrowerEmiLoans.map((l) => l.emiNo).join(', ')}`,
      });
    }

    if (currentModule === 'emi' && borrowerLoans.length > 0) {
      warnings.push({
        code: 'CROSS_MODULE_LOAN_ACTIVE',
        severity: loansOverdueCount > 0 ? 'critical' : 'high',
        title:
          loansOverdueCount > 0
            ? `Borrower has ${loansOverdueCount} OVERDUE Finance Loan(s)`
            : `Borrower also has ${borrowerLoans.length} active Finance Loan(s)`,
        titleTa:
          loansOverdueCount > 0
            ? `இந்த வாடிக்கையாளருக்கு ${loansOverdueCount} தண்டல்/வார கடன் நிலுவையில் உள்ளது`
            : `இவருக்கு ஏற்கனவே ${borrowerLoans.length} நிதி கடன் உள்ளது`,
        detail: `Loans Outstanding: ₹${loansOutstanding.toLocaleString('en-IN')} across ${borrowerLoans.map((l) => l.loanNo).join(', ')}`,
      });
    }

    // Same-module stacking
    const sameModuleLoans = currentModule === 'emi' ? borrowerEmiLoans : borrowerLoans;
    const sameModuleOverdue = currentModule === 'emi' ? emiOverdueCount : loansOverdueCount;
    if (sameModuleOverdue > 0) {
      warnings.push({
        code: 'SAME_MODULE_OVERDUE',
        severity: 'critical',
        title: `${sameModuleOverdue} Overdue account(s) already active in this module`,
        titleTa: `ஏற்கனவே ${sameModuleOverdue} கடன் தவணை தவறியுள்ளது`,
        detail: `Total outstanding: ₹${(currentModule === 'emi' ? emiOutstanding : loansOutstanding).toLocaleString('en-IN')}`,
      });
    } else if (sameModuleLoans.length >= 2) {
      warnings.push({
        code: 'SAME_MODULE_STACKING',
        severity: 'medium',
        title: `Loan stacking: ${sameModuleLoans.length} active loans already open`,
        titleTa: `ஏற்கனவே ${sameModuleLoans.length} கடன்கள் செயலில் உள்ளன`,
        detail: `Active balance: ₹${(currentModule === 'emi' ? emiOutstanding : loansOutstanding).toLocaleString('en-IN')}`,
      });
    }

    // Guarantor checks
    if (guarantorExposure.isGuarantorSelfOverdue) {
      warnings.push({
        code: 'GUARANTOR_SELF_OVERDUE',
        severity: 'critical',
        title: `Guarantor is themselves overdue (₹${guarantorExposure.selfOverdueAmount.toLocaleString('en-IN')})`,
        titleTa: `உத்தரவாததாரரே கடன் தவணையில் நிலுவையில் உள்ளார் (₹${guarantorExposure.selfOverdueAmount.toLocaleString('en-IN')})`,
        detail: `Guarantor phone ${guarantorExposure.guarantorPhone} has overdue debt of their own.`,
      });
    }

    if (guarantorExposure.overdueGuaranteedLoans > 0) {
      warnings.push({
        code: 'GUARANTOR_HAS_OVERDUE_BACKED',
        severity: 'critical',
        title: `Guarantor backs ${guarantorExposure.overdueGuaranteedLoans} OVERDUE loan(s)`,
        titleTa: `இந்த உத்தரவாததாரர் பொறுப்பேற்ற ${guarantorExposure.overdueGuaranteedLoans} கடன் நிலுவையில் உள்ளது`,
        detail: `Total guaranteed exposure: ₹${guarantorExposure.totalGuaranteedExposure.toLocaleString('en-IN')} across ${guarantorExposure.activeGuaranteedLoans} loan(s).`,
      });
    } else if (guarantorExposure.activeGuaranteedLoans >= 2 || guarantorExposure.totalGuaranteedExposure >= 50000) {
      warnings.push({
        code: 'GUARANTOR_OVERLOADED',
        severity: 'high',
        title: `Guarantor already backs ${guarantorExposure.activeGuaranteedLoans} active loan(s)`,
        titleTa: `உத்தரவாததாரர் ஏற்கனவே ${guarantorExposure.activeGuaranteedLoans} கடன்களுக்கு பொறுப்பேற்றுள்ளார்`,
        detail: `Existing guaranteed exposure: ₹${guarantorExposure.totalGuaranteedExposure.toLocaleString('en-IN')}`,
      });
    }

    const severities = warnings.map((w) => w.severity);
    const riskLevel = severities.includes('critical')
      ? 'critical'
      : severities.includes('high')
        ? 'high'
        : severities.includes('medium')
          ? 'medium'
          : 'low';

    res.status(200).json({
      success: true,
      riskLevel,
      warnings,
      borrowerExposure: {
        loansActiveCount: borrowerLoans.length,
        loansOverdueCount,
        loansOutstanding,
        emiActiveCount: borrowerEmiLoans.length,
        emiOverdueCount,
        emiOutstanding,
        totalOutstanding: loansOutstanding + emiOutstanding,
        matchedAccounts,
      },
      guarantorExposure,
    });
  } catch (error) {
    next(error);
  }
};
