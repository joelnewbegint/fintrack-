import mongoose from 'mongoose';
import DailyClosing from '../models/DailyClosing.js';
import { getISTDateStr } from '../utils/installmentHelpers.js';

export const getDailyClosings = async (req, res, next) => {
  try {
    const { date, startDate, endDate } = req.query;
    let query = {};
    if (date) query.date = date;
    if (startDate && endDate) {
      query.date = { $gte: startDate, $lte: endDate };
    }
    const records = await DailyClosing.find(query).sort({ date: -1 });
    res.status(200).json({
      success: true,
      count: records.length,
      dailyClosings: records,
    });
  } catch (err) {
    next(err);
  }
};

export const getDailyClosingById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const record = isObjId
      ? await DailyClosing.findById(id)
      : await DailyClosing.findOne({ $or: [{ clientId: id }, { date: id }] });

    if (!record) {
      return res.status(404).json({ success: false, message: 'Daily closing record not found' });
    }
    res.status(200).json({ success: true, dailyClosing: record });
  } catch (err) {
    next(err);
  }
};

export const createDailyClosing = async (req, res, next) => {
  try {
    const data = { ...req.body };
    const clientId = data.clientId || data._id || data.id || `closing_${Date.now()}`;
    const date = data.date || getISTDateStr(new Date());
    const createdBy = req.user ? req.user._id : 'owner';

    // If agentBag is submitted from Field Collection Run, upsert that agent's bag entry on the day's DailyClosing
    if (data.agentBag && typeof data.agentBag === 'object') {
      const bag = {
        agentId: String(data.agentBag.agentId || req.user?._id || 'owner'),
        agentName: String(data.agentBag.agentName || req.user?.name || 'Staff'),
        cashAmount: Number(data.agentBag.cashAmount) || 0,
        upiAmount: Number(data.agentBag.upiAmount) || 0,
        totalAmount: Number(data.agentBag.totalAmount) || 0,
        receiptsCount: Number(data.agentBag.receiptsCount) || 0,
        visitedCount: Number(data.agentBag.visitedCount) || 0,
        promisedCount: Number(data.agentBag.promisedCount) || 0,
        shopClosedCount: Number(data.agentBag.shopClosedCount) || 0,
        submittedAt: new Date(),
      };

      let doc = await DailyClosing.findOne({ date });
      if (!doc) {
        doc = await DailyClosing.create({
          clientId,
          createdBy,
          date,
          cashCollections: bag.cashAmount,
          upiCollections: bag.upiAmount,
          totalCollections: bag.totalAmount,
          cashInHand: bag.cashAmount,
          status: 'open',
          agentBags: [bag],
        });
      } else {
        const existingBags = Array.isArray(doc.agentBags) ? doc.agentBags : [];
        const filtered = existingBags.filter((b) => String(b.agentId) !== bag.agentId);
        filtered.push(bag);
        doc.agentBags = filtered;
        doc.cashCollections = filtered.reduce((s, b) => s + (Number(b.cashAmount) || 0), 0);
        doc.upiCollections = filtered.reduce((s, b) => s + (Number(b.upiAmount) || 0), 0);
        doc.totalCollections = filtered.reduce((s, b) => s + (Number(b.totalAmount) || 0), 0);
        doc.cashInHand = doc.cashCollections;
        await doc.save();
      }
      return res.status(201).json({ success: true, dailyClosing: doc, agentBag: bag });
    }

    const record = await DailyClosing.findOneAndUpdate(
      { $or: [{ clientId }, { date }] },
      { $set: { ...data, clientId, date, createdBy } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );

    res.status(201).json({ success: true, dailyClosing: record });
  } catch (err) {
    next(err);
  }
};

export const updateDailyClosing = async (req, res, next) => {
  try {
    const { id } = req.params;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { $or: [{ clientId: id }, { date: id }] };

    const record = await DailyClosing.findOneAndUpdate(query, req.body, { new: true });
    if (!record) {
      return res.status(404).json({ success: false, message: 'Daily closing record not found' });
    }
    res.status(200).json({ success: true, dailyClosing: record });
  } catch (err) {
    next(err);
  }
};

export const deleteDailyClosing = async (req, res, next) => {
  try {
    const { id } = req.params;
    const isObjId = mongoose.Types.ObjectId.isValid(id);
    const query = isObjId ? { _id: id } : { clientId: id };

    await DailyClosing.findOneAndDelete(query);
    res.status(200).json({ success: true, message: 'Daily closing deleted' });
  } catch (err) {
    next(err);
  }
};

