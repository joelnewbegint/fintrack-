import React, { useEffect, useState } from 'react';
import { Pencil, X, AlertCircle } from 'lucide-react';
import api from '../../services/api';

const toDateInput = (d) => {
  if (!d) return '';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toISOString().split('T')[0];
};

export const EditEMIReceiptModal = ({ isOpen, payment, onClose, onSuccess }) => {
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState('');
  const [mode, setMode] = useState('cash');
  const [referenceNo, setReferenceNo] = useState('');
  const [penaltyPortion, setPenaltyPortion] = useState('0');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isOpen || !payment) return;
    setError('');
    setAmount(String(payment.amount ?? ''));
    setPaymentDate(toDateInput(payment.paymentDate || payment.createdAt));
    setMode(payment.mode || 'cash');
    setReferenceNo(payment.referenceNo || '');
    setPenaltyPortion(String(payment.penaltyPortion ?? 0));
    setNotes(payment.notes || '');
  }, [isOpen, payment]);

  if (!isOpen || !payment) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    const amtNum = Number(amount);
    if (!Number.isFinite(amtNum) || amtNum < 1) {
      setError('Amount must be at least ₹1');
      return;
    }

    try {
      setSaving(true);
      const res = await api.updateEMIPayment(payment._id, {
        amount: amtNum,
        paymentDate: paymentDate || undefined,
        mode,
        referenceNo: referenceNo.trim(),
        penaltyPortion: Number(penaltyPortion) || 0,
        notes,
      });
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:emi-updated'));
      }
      if (onSuccess) onSuccess(res);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to update receipt');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#064B8E]/45 backdrop-blur-sm"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="max-w-md w-full bg-white rounded-3xl p-6 shadow-2xl border border-[#D5E9FA] space-y-4"
      >
        <div className="flex items-center justify-between border-b border-[#EAF5FF] pb-3">
          <div className="flex items-center space-x-2">
            <div className="w-8 h-8 rounded-xl bg-[#EAF5FF] text-[#0878D1] flex items-center justify-center">
              <Pencil className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-black text-[#183653] text-sm">
                Edit EMI Receipt / ரசீதை திருத்து
              </h3>
              <p className="text-[11px] font-mono text-[#0878D1]">{payment.receiptNo}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded-lg text-[#647C95] hover:text-[#183653] hover:bg-[#EAF5FF] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-[#183653] mb-1">Amount (₹) *</label>
            <input
              type="number"
              min="1"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-bold text-[#183653] outline-none focus:border-[#0878D1]"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-[#183653] mb-1">Payment Date *</label>
            <input
              type="date"
              required
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-bold text-[#183653] outline-none focus:border-[#0878D1]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-bold text-[#183653] mb-1">Mode</label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-bold text-[#183653] outline-none focus:border-[#0878D1]"
            >
              <option value="cash">Cash / ரொக்கம்</option>
              <option value="upi">UPI / GPay</option>
              <option value="cheque">Cheque / Bank</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-bold text-[#183653] mb-1">Penalty Portion (₹)</label>
            <input
              type="number"
              min="0"
              value={penaltyPortion}
              onChange={(e) => setPenaltyPortion(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold text-[#183653] mb-1">Reference / UTR No</label>
          <input
            type="text"
            value={referenceNo}
            onChange={(e) => setReferenceNo(e.target.value)}
            placeholder="Optional transaction reference"
            className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs text-[#183653] outline-none focus:border-[#0878D1]"
          />
        </div>

        <div>
          <label className="block text-xs font-bold text-[#183653] mb-1">Notes</label>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Receipt remarks"
            className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs text-[#183653] outline-none focus:border-[#0878D1]"
          />
        </div>

        <div className="flex items-center space-x-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="flex-1 h-10 rounded-xl bg-[#F3F9FF] hover:bg-[#EAF5FF] text-xs font-bold text-[#647C95]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex-1 h-10 rounded-xl bg-gradient-to-r from-[#0878D1] to-[#064B8E] hover:brightness-105 text-xs font-bold text-white shadow-sm disabled:opacity-60"
          >
            {saving ? 'Updating...' : 'Save Receipt'}
          </button>
        </div>
      </form>
    </div>
  );
};

export default EditEMIReceiptModal;
