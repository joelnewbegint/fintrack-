import cron from 'node-cron';
import Loan from '../models/Loan.js';
import Settings from '../models/Settings.js';
import { emailBackup } from '../services/backupService.js';
import { getWhatsAppStatus, sendMessage as sendWhatsAppMessage } from '../services/whatsapp.service.js';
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

export const sendMorningPtpReminders = async () => {
  try {
    const waStatus = getWhatsAppStatus();
    if (waStatus?.status !== 'connected') return;

    const todayStr = getISTDateStr(new Date());
    const loans = await Loan.find({
      status: { $in: ['active', 'overdue'] },
      remainingBalance: { $gt: 0 },
      'fieldLogs.promisedDate': todayStr,
    }).lean();

    let sentCount = 0;
    for (const loan of loans) {
      const logs = Array.isArray(loan.fieldLogs) ? loan.fieldLogs : [];
      const latestPromise = [...logs].reverse().find((l) => l.status === 'promised' && l.promisedDate === todayStr);
      if (!latestPromise || !loan.customerPhone) continue;

      const timeNote = latestPromise.promisedTime ? ` (${latestPromise.promisedTime})` : '';
      const msg =
        `வணக்கம் ${loan.customerName || ''},\n` +
        `உங்கள் கடன் எண் ${loan.loanNo} தவணைத் தொகை ₹${Number(loan.installmentAmount || 0).toLocaleString('en-IN')} இன்று${timeNote} செலுத்துவதாக உறுதியளித்திருந்தீர்கள்.\n` +
        `தயவுசெய்து இன்று தவணையை செலுத்தவும். நன்றி!\n` +
        `- VK Bankers & Finance`;
      try {
        await sendWhatsAppMessage(loan.customerPhone, msg);
        sentCount++;
      } catch (err) {
        console.warn(`[PTP Cron] Failed for ${loan.loanNo}:`, err.message);
      }
    }
    if (sentCount > 0) {
      console.log(`📲 [PTP Cron] Sent ${sentCount} morning Tamil PTP reminder(s).`);
    }
  } catch (error) {
    console.warn('⚠️ [PTP Cron] Error:', error.message);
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

  // Run everyday at 08:30 AM IST - Morning Tamil Promise-to-Pay (PTP) WhatsApp reminders
  cron.schedule(
    '30 8 * * *',
    async () => {
      await sendMorningPtpReminders();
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
