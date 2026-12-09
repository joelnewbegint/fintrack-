import React, { useEffect, useState } from 'react';
import { Pencil, X, User, Package, Calculator, AlertCircle } from 'lucide-react';
import api from '../../services/api';

const toDateInput = (d) => {
  if (!d) return '';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toISOString().split('T')[0];
};

export const EditEMILoanModal = ({
  isOpen,
  loan,
  initialSection = 'account',
  onClose,
  onSuccess,
}) => {
  const [section, setSection] = useState(initialSection);
  const [agents, setAgents] = useState([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const [form, setForm] = useState({
    customerName: '',
    customerPhone: '',
    customerArea: '',
    assignedAgentId: '',
    status: 'active',
    latePenaltyPerDay: 0,
    documentationCharges: 0,
    notes: '',
    productName: '',
    brandModel: '',
    category: '',
    serialImei: '',
    productPrice: 0,
    downPayment: 0,
    principal: 0,
    interestRatePercent: 0,
    interestCalculationType: 'reducing',
    interestMode: 'rate',
    interestAmount: 0,
    interestBasis: 'total',
    tenureMonths: 12,
    startDate: '',
  });

  useEffect(() => {
    if (!isOpen || !loan) return;
    setSection(initialSection || 'account');
    setError('');
    setForm({
      customerName: loan.customerName || '',
      customerPhone: loan.customerPhone || '',
      customerArea: loan.customerArea || '',
      assignedAgentId: loan.assignedAgentId?._id || loan.assignedAgentId || '',
      status: loan.status || 'active',
      latePenaltyPerDay: Number(loan.latePenaltyPerDay ?? 0),
      documentationCharges: Number(loan.totalCharges ?? loan.documentationCharges ?? 0),
      notes: loan.notes || '',
      productName: loan.product?.name || '',
      brandModel: loan.product?.brandModel || '',
      category: loan.product?.category || '',
      serialImei: loan.product?.serialImei || '',
      productPrice: Number(loan.product?.price ?? 0),
      downPayment: Number(loan.product?.downPayment ?? 0),
      principal: Number(loan.principal ?? 0),
      interestRatePercent: Number(loan.interestRatePercent ?? 0),
      interestCalculationType: loan.interestCalculationType || 'reducing',
      interestMode: loan.interestMode || 'rate',
      interestAmount: Number(loan.interestAmount ?? 0),
      interestBasis: loan.interestBasis || 'total',
      tenureMonths: Number(loan.tenureMonths ?? 12),
      startDate: toDateInput(loan.startDate),
    });

    api
      .getAgentsList()
      .then((res) => {
        if (res.success && Array.isArray(res.agents)) {
          setAgents(res.agents.filter((a) => a.role === 'emi_agent' || a.role === 'agent'));
        }
      })
      .catch(() => {});
  }, [isOpen, loan, initialSection]);

  if (!isOpen || !loan) return null;

  const hasCollections = Number(loan.totalCollected || 0) > 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');

    if (!form.customerName.trim()) {
      setError('Customer name is required');
      return;
    }

    const payload = {
      customerName: form.customerName.trim(),
      customerPhone: form.customerPhone.trim(),
      customerArea: form.customerArea.trim(),
      assignedAgentId: form.assignedAgentId || null,
      status: form.status,
      latePenaltyPerDay: Number(form.latePenaltyPerDay) || 0,
      documentationCharges: Number(form.documentationCharges) || 0,
      notes: form.notes,
      product: {
        name: form.productName.trim(),
        brandModel: form.brandModel.trim(),
        category: form.category.trim(),
        serialImei: form.serialImei.trim(),
        price: Number(form.productPrice) || 0,
        downPayment: Number(form.downPayment) || 0,
      },
    };

    if (!hasCollections) {
      payload.principal = Number(form.principal);
      payload.interestRatePercent = Number(form.interestRatePercent);
      payload.interestCalculationType = form.interestCalculationType;
      payload.interestMode = form.interestMode;
      payload.interestAmount = Number(form.interestAmount) || 0;
      payload.interestBasis = form.interestBasis;
      payload.tenureMonths = Number(form.tenureMonths);
      if (form.startDate) payload.startDate = form.startDate;
    }

    try {
      setSaving(true);
      const res = await api.updateEMILoan(loan._id, payload);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('fintrack:emi-updated'));
      }
      if (onSuccess) onSuccess(res.loan);
      onClose();
    } catch (err) {
      setError(err.message || 'Failed to update EMI loan');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#064B8E]/45 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="max-w-lg w-full bg-white rounded-3xl p-6 shadow-2xl border border-[#D5E9FA] space-y-4 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[#EAF5FF] pb-3">
          <div className="flex items-center space-x-2">
            <div className="w-8 h-8 rounded-xl bg-[#EAF5FF] text-[#0878D1] flex items-center justify-center">
              <Pencil className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-black text-[#183653] text-sm">
                Edit EMI Account / கணக்கை திருத்து
              </h3>
              <p className="text-[11px] font-mono text-[#0878D1]">{loan.emiNo}</p>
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

        {/* Section Tabs */}
        <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl bg-[#F3F9FF] border border-[#D5E9FA]">
          <button
            type="button"
            onClick={() => setSection('account')}
            className={`py-2 px-2 rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 transition ${
              section === 'account'
                ? 'bg-white text-[#0878D1] shadow-xs'
                : 'text-[#647C95] hover:text-[#183653]'
            }`}
          >
            <User className="w-3.5 h-3.5" />
            <span>Account</span>
          </button>
          <button
            type="button"
            onClick={() => setSection('product')}
            className={`py-2 px-2 rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 transition ${
              section === 'product'
                ? 'bg-white text-[#0878D1] shadow-xs'
                : 'text-[#647C95] hover:text-[#183653]'
            }`}
          >
            <Package className="w-3.5 h-3.5" />
            <span>Product</span>
          </button>
          <button
            type="button"
            onClick={() => setSection('terms')}
            className={`py-2 px-2 rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 transition ${
              section === 'terms'
                ? 'bg-white text-[#0878D1] shadow-xs'
                : 'text-[#647C95] hover:text-[#183653]'
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            <span>Loan Terms</span>
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold flex items-center space-x-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {section === 'account' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-[#183653] mb-1">
                  Customer Name *
                </label>
                <input
                  type="text"
                  required
                  value={form.customerName}
                  onChange={(e) => setForm({ ...form, customerName: e.target.value })}
                  className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Phone</label>
                  <input
                    type="text"
                    value={form.customerPhone}
                    onChange={(e) => setForm({ ...form, customerPhone: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Area</label>
                  <input
                    type="text"
                    value={form.customerArea}
                    onChange={(e) => setForm({ ...form, customerArea: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">
                    Assigned EMI Agent
                  </label>
                  <select
                    value={form.assignedAgentId}
                    onChange={(e) => setForm({ ...form, assignedAgentId: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  >
                    <option value="">Unassigned (Office)</option>
                    {agents.map((a) => (
                      <option key={a._id} value={a._id}>
                        {a.name} ({a.username})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Account Status</label>
                  <select
                    value={form.status}
                    onChange={(e) => setForm({ ...form, status: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  >
                    <option value="active">Active</option>
                    <option value="overdue">Overdue</option>
                    <option value="completed">Completed</option>
                    <option value="foreclosed">Foreclosed</option>
                    <option value="defaulted">Defaulted</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">
                    Late Penalty / Day (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.latePenaltyPerDay}
                    onChange={(e) => setForm({ ...form, latePenaltyPerDay: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">
                    Doc / Total Charges (₹)
                  </label>
                  <input
                    type="number"
                    min="0"
                    value={form.documentationCharges}
                    onChange={(e) => setForm({ ...form, documentationCharges: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#183653] mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  placeholder="Account remarks..."
                  className="w-full p-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs text-[#183653] outline-none focus:border-[#0878D1]"
                />
              </div>
            </div>
          )}

          {section === 'product' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Product Name</label>
                  <input
                    type="text"
                    value={form.productName}
                    onChange={(e) => setForm({ ...form, productName: e.target.value })}
                    placeholder="e.g. iPhone 15 / Honda Activa"
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Brand / Model</label>
                  <input
                    type="text"
                    value={form.brandModel}
                    onChange={(e) => setForm({ ...form, brandModel: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Category</label>
                  <input
                    type="text"
                    value={form.category}
                    onChange={(e) => setForm({ ...form, category: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Serial / IMEI</label>
                  <input
                    type="text"
                    value={form.serialImei}
                    onChange={(e) => setForm({ ...form, serialImei: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-mono text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Product Price (₹)</label>
                  <input
                    type="number"
                    min="0"
                    value={form.productPrice}
                    onChange={(e) => setForm({ ...form, productPrice: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Down Payment (₹)</label>
                  <input
                    type="number"
                    min="0"
                    value={form.downPayment}
                    onChange={(e) => setForm({ ...form, downPayment: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1]"
                  />
                </div>
              </div>
            </div>
          )}

          {section === 'terms' && (
            <div className="space-y-3">
              {hasCollections && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold">
                  Payments (₹{Number(loan.totalCollected || 0).toLocaleString('en-IN')}) have already been recorded. Core loan terms are locked; edit individual installments in the Schedule instead.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Principal (₹)</label>
                  <input
                    type="number"
                    min="1"
                    disabled={hasCollections}
                    value={form.principal}
                    onChange={(e) => setForm({ ...form, principal: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1] disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">Tenure (Months)</label>
                  <input
                    type="number"
                    min="1"
                    disabled={hasCollections}
                    value={form.tenureMonths}
                    onChange={(e) => setForm({ ...form, tenureMonths: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1] disabled:opacity-60"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">
                    Interest Calculation
                  </label>
                  <select
                    disabled={hasCollections}
                    value={form.interestCalculationType}
                    onChange={(e) => setForm({ ...form, interestCalculationType: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1] disabled:opacity-60"
                  >
                    <option value="reducing">Reducing Balance</option>
                    <option value="flat">Flat Interest</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-[#183653] mb-1">
                    Interest Rate (% p.a.)
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    disabled={hasCollections}
                    value={form.interestRatePercent}
                    onChange={(e) => setForm({ ...form, interestRatePercent: e.target.value })}
                    className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1] disabled:opacity-60"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#183653] mb-1">Start Date</label>
                <input
                  type="date"
                  disabled={hasCollections}
                  value={form.startDate}
                  onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                  className="w-full h-10 px-3 rounded-xl border border-[#D5E9FA] bg-[#F3F9FF]/60 text-xs font-semibold text-[#183653] outline-none focus:border-[#0878D1] disabled:opacity-60"
                />
              </div>
            </div>
          )}

          <div className="flex items-center space-x-2 pt-2 border-t border-[#EAF5FF]">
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
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default EditEMILoanModal;
