import mongoose from 'mongoose';

const dailyClosingSchema = new mongoose.Schema(
  {
    clientId: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.Mixed,
      default: 'owner',
    },
    date: {
      type: String, // 'YYYY-MM-DD'
      required: true,
      index: true,
    },
    openingBalance: {
      type: Number,
      default: 0,
    },
    totalCollections: {
      type: Number,
      default: 0,
    },
    cashCollections: {
      type: Number,
      default: 0,
    },
    upiCollections: {
      type: Number,
      default: 0,
    },
    totalDisbursed: {
      type: Number,
      default: 0,
    },
    totalExpenses: {
      type: Number,
      default: 0,
    },
    closingBalance: {
      type: Number,
      default: 0,
    },
    cashInHand: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ['open', 'closed'],
      default: 'closed',
    },
    notes: {
      type: String,
      default: '',
    },
    agentBags: [
      {
        agentId: { type: String, default: '' },
        agentName: { type: String, default: 'Staff' },
        cashAmount: { type: Number, default: 0 },
        upiAmount: { type: Number, default: 0 },
        totalAmount: { type: Number, default: 0 },
        receiptsCount: { type: Number, default: 0 },
        visitedCount: { type: Number, default: 0 },
        promisedCount: { type: Number, default: 0 },
        shopClosedCount: { type: Number, default: 0 },
        submittedAt: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
  }
);

dailyClosingSchema.index({ date: -1 });

export const DailyClosing = mongoose.model('DailyClosing', dailyClosingSchema);
export default DailyClosing;

