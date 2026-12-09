import cron from 'node-cron';
import Loan from '../models/Loan.js';
import Settings from '../models/Settings.js';
import { emailBackup } from '../services/backupService.js';
import { getEffectiveDueDate, getISTDateStr, isInstallmentPayable, normalizeDateMidnightUTC } from '../utils/installmentHelpers.js';

export const checkOverdueLoans = async () => {
  try {
    console.log('⏰ Running daily overdue & late penalty inspection...');
    const todayStr = getISTDateStr(new Date());

    const settings = await Settings.findOne({});
    const graceDays = settings?.graceDays ?? 1;
    const defaultPenaltyPercent = settings?.defaultPenaltyPercent ?? 2;

    const activeLoans = await Loan.find({
      status: { $in: ['active', 'overdue'] },
    });

    let updatedCount = 0;
    let penaltyTotal = 0;

    for (const loan of activeLoans) {
      let isLoanOverdue = false;
      let loanPenalties = 0;

      for (const inst of loan.schedule) {
        if (isInstallmentPayable(inst)) {
          const dueDate = getEffectiveDueDate(inst);
          if (!dueDate) continue;
          const graceDueDate = normalizeDateMidnightUTC(dueDate);
          graceDueDate.setUTCDate(graceDueDate.getUTCDate() + graceDays);
          const graceDueStr = graceDueDate.toISOString().slice(0, 10);

          if (graceDueStr < todayStr) {
            inst.status = 'overdue';
            isLoanOverdue = true;

            // Apply penalty if not already calculated
            const penaltyRate = loan.latePenaltyRate > 0 ? loan.latePenaltyRate : defaultPenaltyPercent;
            const penalty = Math.round((inst.amount * penaltyRate) / 100);
            loanPenalties += penalty;
          }
        }
      }

      if (isLoanOverdue && loan.status !== 'overdue') {
        loan.status = 'overdue';
      } else if (!isLoanOverdue && loan.status === 'overdue') {
        loan.status = 'active';
      }

      if (loanPenalties > (loan.totalPenalties || 0)) {
        loan.totalPenalties = loanPenalties;
        penaltyTotal += loanPenalties;
      }

      if (loan.isModified()) {
        await loan.save();
        updatedCount++;
      }
    }

    console.log(
      `✅ Overdue check completed: ${updatedCount} loan(s) updated, total penalty applied: ₹${penaltyTotal}`
    );
  } catch (error) {
    console.error('❌ Error during overdue cron check:', error.message);
  }
};

export const initCronJobs = () => {
  // Run everyday at 00:05 AM IST
  cron.schedule(
    '5 0 * * *',
    async () => {
      await checkOverdueLoans();
    },
    { timezone: 'Asia/Kolkata' }
  );

  // Run everyday at 23:55 (11:55 PM IST) - Daily automated database email backup
  cron.schedule(
    '55 23 * * *',
    async () => {
      try {
        console.log('⏰ [Cron] Running automated nightly email backup to configured recipient...');
        const result = await emailBackup();
        console.log('✅ [Cron] Nightly email backup completed successfully:', result);
      } catch (err) {
        console.error('❌ [Cron] Error running automated nightly email backup:', err.message);
      }
    },
    { timezone: 'Asia/Kolkata' }
  );

  // Also run 10 seconds after server startup
  setTimeout(() => {
    checkOverdueLoans();
  }, 10000);
};
