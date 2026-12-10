import mongoose from 'mongoose';

const installmentSchema = new mongoose.Schema({
  installmentNo: {
    type: Number,
    required: true,
  },
  dueDate: {
    type: Date,
    required: true,
  },
  amount: {
    type: Number,
    required: true,
  },
  paidAmount: {
    type: Number,
    default: 0,
  },
  status: {
    type: String,
    enum: ['pending', 'paid', 'partial', 'overdue', 'holiday', 'leave', 'missed'],
    default: 'pending',
  },
  holidayReason: {
    type: String,
    default: '',
  },
  original_due_date: {
    type: Date,
    default: null,
  },
  rescheduled_due_date: {
    type: Date,
    default: null,
  },
  holiday_reason: {
    type: String,
    default: '',
  },
  adjusted_by: {
    type: String,
    default: '',
  },
  adjusted_at: {
    type: Date,
    default: null,
  },
  appended_for_inst_no: {
    type: Number,
    default: null,
  },
  paidDate: {
    type: Date,
    default: null,
  },
});

const loanSchema = new mongoose.Schema(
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
    loanNo: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
    },
    customerId: {
      type: mongoose.Schema.Types.Mixed,
      ref: 'Customer',
      required: true,
      index: true,
    },
    customerName: {
      type: String,
      trim: true,
    },
    customerPhone: {
      type: String,
      trim: true,
    },
    customerArea: {
      type: String,
      trim: true,
    },
    principal: {
      type: Number,
      required: true,
      min: 100,
    },
    interestPercent: {
      type: Number,
      default: 0,
      min: 0,
    },
    chargeAmount: {
      type: Number,
      default: 0,
    },
    disbursedAmount: {
      type: Number,
      default: 0,
    },
    interestType: {
      type: String,
      enum: ['deduction', 'addon'],
      default: 'deduction',
    },
    fundingSource: {
      type: String,
      enum: ['investment', 'hand_cash'],
      default: 'investment',
      index: true,
    },
    financeType: {
      type: String,
      enum: ['daily', 'weekly', 'monthly'],
      required: true,
      index: true,
    },
    duration: {
      type: Number,
      required: true,
      min: 1,
    },
    installmentAmount: {
      type: Number,
      required: true,
    },
    totalPayable: {
      type: Number,
      required: true,
    },
    startDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    endDate: {
      type: Date,
      required: true,
    },
    status: {
      type: String,
      enum: ['active', 'completed', 'overdue', 'defaulted'],
      default: 'active',
      index: true,
    },
    latePenaltyRate: {
      type: Number,
      default: 0, // penalty percentage or daily flat fee
    },
    totalPenalties: {
      type: Number,
      default: 0,
    },
    totalCollected: {
      type: Number,
      default: 0,
    },
    remainingBalance: {
      type: Number,
      required: true,
    },
    borrowerPhoto: {
      type: String,
      default: '',
    },
    schedule: [installmentSchema],
    holidays: [
      {
        date: {
          type: String, // 'YYYY-MM-DD'
        },
        installmentNo: {
          type: Number,
        },
        type: {
          type: String,
          enum: ['holiday', 'missed', 'leave'],
          default: 'holiday',
        },
        skipOption: {
          type: String,
          default: '',
        },
        reason: {
          type: String,
          default: '',
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    fieldLogs: [
      {
        date: {
          type: String, // IST 'YYYY-MM-DD'
        },
        status: {
          type: String,
          enum: ['promised', 'shop_closed', 'not_reachable', 'collected', 'visited'],
          required: true,
        },
        promisedDate: {
          type: String,
          default: '',
        },
        promisedTime: {
          type: String,
          default: '',
        },
        note: {
          type: String,
          default: '',
        },
        loggedBy: {
          type: mongoose.Schema.Types.Mixed,
          default: 'owner',
        },
        loggedByName: {
          type: String,
          default: '',
        },
        createdAt: {
          type: Date,
          default: Date.now,
        },
      },
    ],
    notes: {
      type: String,
      default: '',
    },
    closedAt: {
      type: Date,
      default: null,
    },
    renewedFromLoanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Loan',
      default: null,
    },
    renewedToLoanId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Loan',
      default: null,
    },
    renewalRebate: {
      type: Number,
      default: 0,
    },
    renewalSettledBalance: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for high-speed dashboard and reporting queries
loanSchema.index({ createdAt: -1 });
loanSchema.index({ status: 1, createdAt: -1 });
loanSchema.index({ status: 1, financeType: 1, createdAt: -1 });
loanSchema.index({ customerId: 1, status: 1 });
loanSchema.index({ 'schedule.dueDate': 1, 'schedule.status': 1 });

export const Loan = mongoose.model('Loan', loanSchema);
export default Loan;
