import mongoose from 'mongoose';
import Customer from '../models/Customer.js';
import Loan from '../models/Loan.js';
import Payment from '../models/Payment.js';
import User from '../models/User.js';
import AuditLog from '../models/AuditLog.js';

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
    }).select('customerId customerPhone customerName notes remainingBalance principal totalPayable financeType status');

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

      return {
        ...c.toObject(),
        activeLoanCount,
        totalOutstanding,
        totalLoansCount: matchedLoans.length,
        types,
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

    res.status(200).json({
      success: true,
      customer,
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
