import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Paperclip,
  Upload,
  FileText,
  Image as ImageIcon,
  Eye,
  Trash2,
  X,
  RefreshCw,
  ExternalLink,
  AlertCircle,
  Search,
  ArrowUpRight,
} from 'lucide-react';
import api from '../services/api';
import { formatCurrency } from '../utils/currency';

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

export default function Evidence({ onSelectLoan }) {
  const [items, setItems] = useState([]);
  const [loans, setLoans] = useState([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState(null);
  const [previewItem, setPreviewItem] = useState(null);

  const [selectedLoanId, setSelectedLoanId] = useState('');
  const [selectedFile, setSelectedFile] = useState(null);
  const [note, setNote] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all'); // 'all' | 'image' | 'pdf'
  const [error, setError] = useState('');
  const fileInputRef = useRef(null);
  const [blobUrls, setBlobUrls] = useState({});
  const blobUrlsRef = useRef({});

  useEffect(() => {
    let cancelled = false;
    items.forEach((item) => {
      if (!item?.id || !item?.file_url || blobUrlsRef.current[item.id]) return;
      api
        .fetchEvidenceBlobUrl(item.file_url)
        .then((objUrl) => {
          if (cancelled || !objUrl) {
            if (objUrl && objUrl.startsWith('blob:')) URL.revokeObjectURL(objUrl);
            return;
          }
          blobUrlsRef.current[item.id] = objUrl;
          setBlobUrls((prev) => ({ ...prev, [item.id]: objUrl }));
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [items]);

  useEffect(() => {
    return () => {
      Object.values(blobUrlsRef.current).forEach((u) => {
        if (u && u.startsWith('blob:')) URL.revokeObjectURL(u);
      });
      blobUrlsRef.current = {};
    };
  }, []);

  const resolveFileUrl = (item) => {
    if (!item) return '';
    return blobUrls[item.id] || '';
  };

  const loadData = async () => {
    try {
      setLoading(true);
      setError('');
      const [evList, loansRes] = await Promise.all([
        api.getAllEvidence(),
        api.getLoans({ compact: true }),
      ]);
      setItems(Array.isArray(evList) ? evList : []);
      const loanArr = loansRes?.loans || [];
      setLoans(loanArr);
      if (!selectedLoanId && loanArr.length > 0) {
        setSelectedLoanId(String(loanArr[0]._id));
      }
    } catch (err) {
      setError(err.message || 'Failed to load evidence');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const loanMap = useMemo(() => {
    const map = new Map();
    loans.forEach((l) => map.set(String(l._id), l));
    return map;
  }, [loans]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((it) => {
      const isPdf = it.file_type === 'application/pdf';
      if (typeFilter === 'image' && isPdf) return false;
      if (typeFilter === 'pdf' && !isPdf) return false;
      if (!q) return true;
      const loan = loanMap.get(String(it.parent_id));
      const haystack = [
        it.note,
        it.uploaded_by,
        it.loanNo || loan?.loanNo,
        it.customerName || loan?.customerName,
        it.customerPhone || loan?.customerPhone,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, searchQuery, typeFilter, loanMap]);

  const handleFileChange = (e) => {
    setError('');
    const file = e.target.files?.[0];
    if (!file) {
      setSelectedFile(null);
      return;
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      setError('Only JPG, PNG, WEBP images and PDF files are supported (max 5 MB).');
      e.target.value = '';
      setSelectedFile(null);
      return;
    }
    if (file.size > MAX_BYTES) {
      setError('File size exceeds the 5 MB limit.');
      e.target.value = '';
      setSelectedFile(null);
      return;
    }
    setSelectedFile(file);
  };

  const handleUpload = async (e) => {
    e.preventDefault();
    if (!selectedLoanId || !selectedFile || uploading) return;

    setError('');
    setUploading(true);
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read file'));
        reader.readAsDataURL(selectedFile);
      });

      const created = await api.uploadEvidence(selectedLoanId, {
        fileData: dataUrl,
        fileType: selectedFile.type,
        note: note.trim(),
      });

      const linkedLoan = loanMap.get(String(selectedLoanId));
      const enrichedCreated = {
        ...created,
        loanNo: linkedLoan?.loanNo || '',
        customerName: linkedLoan?.customerName || '',
        customerPhone: linkedLoan?.customerPhone || '',
      };

      setItems((prev) => [enrichedCreated, ...prev]);
      setNote('');
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      setError(err.message || 'Upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteItem || deletingId) return;
    const targetId = confirmDeleteItem.id;
    setDeletingId(targetId);
    setError('');
    try {
      await api.deleteEvidence(targetId);
      setItems((prev) => prev.filter((item) => item.id !== targetId));
      if (previewItem?.id === targetId) setPreviewItem(null);
      setConfirmDeleteItem(null);
    } catch (err) {
      setError(err.message || 'Delete failed');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="p-4 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-800 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg sm:text-xl font-black text-[#183653] dark:text-white flex items-center space-x-2">
            <Paperclip className="w-5 h-5 text-[#0878D1]" />
            <span>Evidence / ஆவணங்கள்</span>
          </h1>
          <p className="text-xs text-[#647C95] dark:text-slate-400 mt-0.5">
            Upload, preview, and manage supporting loan images & PDFs (max 5 MB per file)
          </p>
        </div>
        <div className="flex items-center space-x-2">
          <span className="px-3 py-1 rounded-full bg-[#EAF5FF] dark:bg-slate-800 text-[#064B8E] dark:text-[#55B8F5] text-xs font-black">
            {items.length} {items.length === 1 ? 'document' : 'documents'}
          </span>
          <button
            type="button"
            onClick={loadData}
            className="p-2 rounded-xl border border-[#D5E9FA] dark:border-slate-700 text-[#0878D1] hover:bg-[#EAF5FF] dark:hover:bg-slate-800 transition"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center space-x-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Upload Form */}
      <form
        onSubmit={handleUpload}
        className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-800 shadow-xs grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
      >
        <div className="md:col-span-4">
          <label className="block text-[11px] font-bold text-[#647C95] dark:text-slate-300 mb-1">
            Loan / Borrower
          </label>
          <select
            value={selectedLoanId}
            onChange={(e) => setSelectedLoanId(e.target.value)}
            required
            className="w-full h-9 px-3 rounded-lg bg-[#F6FAFF] dark:bg-slate-800 border border-[#D5E9FA] dark:border-slate-700 text-xs font-semibold text-[#183653] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0878D1]/30"
          >
            {loans.length === 0 ? (
              <option value="">No loans available</option>
            ) : (
              loans.map((l) => (
                <option key={l._id} value={l._id}>
                  {l.loanNo} — {l.customerName} ({formatCurrency(l.principal || 0)})
                </option>
              ))
            )}
          </select>
        </div>

        <div className="md:col-span-3">
          <label className="block text-[11px] font-bold text-[#647C95] dark:text-slate-300 mb-1">
            Image or PDF (max 5 MB)
          </label>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={handleFileChange}
            className="block w-full text-xs text-[#183653] dark:text-slate-200 file:mr-2 file:py-1.5 file:px-2.5 file:rounded-lg file:border-0 file:text-xs file:font-bold file:bg-[#0878D1] file:text-white hover:file:bg-[#064B8E] cursor-pointer"
          />
        </div>

        <div className="md:col-span-3">
          <label className="block text-[11px] font-bold text-[#647C95] dark:text-slate-300 mb-1">
            Note (Optional)
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            placeholder="Signed agreement, Aadhaar, photo..."
            className="w-full h-9 px-3 rounded-lg bg-[#F6FAFF] dark:bg-slate-800 border border-[#D5E9FA] dark:border-slate-700 text-xs text-[#183653] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0878D1]/30"
          />
        </div>

        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={!selectedLoanId || !selectedFile || uploading}
            className="w-full h-9 px-3 rounded-lg bg-[#18A879] hover:bg-[#138861] text-white text-xs font-black flex items-center justify-center space-x-1.5 disabled:opacity-50 transition"
          >
            {uploading ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            <span>{uploading ? 'Uploading...' : 'Upload'}</span>
          </button>
        </div>
      </form>

      {/* Search & Filter */}
      <div className="p-3.5 rounded-2xl bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-800 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[#647C95] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by loan no, customer, note..."
              className="w-full h-9 pl-8 pr-3 rounded-xl bg-[#F6FAFF] dark:bg-slate-800 border border-[#D5E9FA] dark:border-slate-700 text-xs text-[#183653] dark:text-white focus:outline-none"
            />
          </div>
          <div className="flex items-center space-x-1.5">
            {['all', 'image', 'pdf'].map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTypeFilter(t)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase transition ${
                  typeFilter === t
                    ? 'bg-[#0878D1] text-white'
                    : 'bg-[#F6FAFF] dark:bg-slate-800 text-[#647C95] border border-[#D5E9FA] dark:border-slate-700'
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {/* List */}
        {loading ? (
          <div className="py-10 text-center text-xs text-[#647C95] flex items-center justify-center space-x-2">
            <RefreshCw className="w-4 h-4 animate-spin text-[#0878D1]" />
            <span>Loading evidence...</span>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#647C95] dark:text-slate-400">
            No evidence documents found.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {filteredItems.map((item) => {
              const isPdf = item.file_type === 'application/pdf';
              const fullUrl = resolveFileUrl(item);
              const linkedLoan = loanMap.get(String(item.parent_id));
              const loanNo = item.loanNo || linkedLoan?.loanNo || String(item.parent_id);
              const custName = item.customerName || linkedLoan?.customerName || '';

              return (
                <div
                  key={item.id}
                  className="p-3 rounded-xl bg-[#F6FAFF] dark:bg-slate-800/70 border border-[#D5E9FA] dark:border-slate-700 flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start space-x-2.5">
                    <button
                      type="button"
                      onClick={() => setPreviewItem(item)}
                      className="w-12 h-12 rounded-lg bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 flex items-center justify-center overflow-hidden shrink-0"
                      title="Preview"
                    >
                      {isPdf ? (
                        <FileText className="w-6 h-6 text-rose-600" />
                      ) : fullUrl ? (
                        <img
                          src={fullUrl}
                          alt={item.note || 'Evidence'}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="w-5 h-5 text-[#647C95]" />
                      )}
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center space-x-1.5 flex-wrap gap-y-0.5">
                        <span className="px-1.5 py-0.5 rounded bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 text-[10px] font-bold uppercase text-[#064B8E] dark:text-[#55B8F5]">
                          {isPdf ? 'PDF' : 'IMAGE'}
                        </span>
                        {onSelectLoan && linkedLoan ? (
                          <button
                            type="button"
                            onClick={() => onSelectLoan(linkedLoan._id)}
                            className="text-[11px] font-black text-[#0878D1] hover:underline inline-flex items-center space-x-0.5 truncate"
                          >
                            <span>{loanNo}</span>
                            <ArrowUpRight className="w-3 h-3" />
                          </button>
                        ) : (
                          <span className="text-[11px] font-bold text-[#0878D1] truncate">
                            {loanNo}
                          </span>
                        )}
                      </div>
                      {custName && (
                        <p className="text-[11px] font-semibold text-[#183653] dark:text-slate-200 truncate mt-0.5">
                          {custName}
                        </p>
                      )}
                      <p className="text-xs font-bold text-[#183653] dark:text-white truncate mt-0.5">
                        {item.note || 'No note'}
                      </p>
                      <p className="text-[10px] text-[#647C95] dark:text-slate-400 mt-0.5">
                        {item.uploaded_by || 'Owner'} ·{' '}
                        {item.created_at ? new Date(item.created_at).toLocaleString('en-IN') : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-end space-x-1.5 pt-2 border-t border-[#EAF5FF] dark:border-slate-700">
                    <button
                      type="button"
                      onClick={() => setPreviewItem(item)}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-[#D5E9FA] dark:border-slate-700 text-[11px] font-bold text-[#0878D1] hover:bg-[#EAF5FF] flex items-center space-x-1"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteItem(item)}
                      className="px-2.5 py-1 rounded-lg bg-rose-50 dark:bg-rose-950/60 border border-rose-200 dark:border-rose-900 text-[11px] font-bold text-rose-600 dark:text-rose-300 hover:bg-rose-100 flex items-center space-x-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Preview Modal */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPreviewItem(null)}
        >
          <div
            className="w-full max-w-3xl bg-white dark:bg-slate-900 rounded-2xl border border-[#D5E9FA] dark:border-slate-700 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[#EAF5FF] dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-black text-[#183653] dark:text-white truncate flex items-center space-x-1.5">
                  {previewItem.file_type === 'application/pdf' ? (
                    <FileText className="w-4 h-4 text-rose-600 shrink-0" />
                  ) : (
                    <ImageIcon className="w-4 h-4 text-[#0878D1] shrink-0" />
                  )}
                  <span>{previewItem.note || 'Evidence Preview'}</span>
                </p>
              </div>
              <div className="flex items-center space-x-2 shrink-0">
                <a
                  href={resolveFileUrl(previewItem) || '#'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 rounded-lg bg-[#EAF5FF] text-[#0878D1] text-xs font-bold flex items-center space-x-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open</span>
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewItem(null)}
                  className="p-1.5 rounded-lg text-[#647C95] hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 bg-slate-50 dark:bg-slate-950 flex items-center justify-center max-h-[75vh] overflow-auto">
              {!resolveFileUrl(previewItem) ? (
                <div className="py-10 text-xs text-[#647C95]">Loading preview...</div>
              ) : previewItem.file_type === 'application/pdf' ? (
                <iframe
                  src={resolveFileUrl(previewItem)}
                  title="Evidence PDF"
                  className="w-full h-[65vh] rounded-lg border border-[#D5E9FA] bg-white"
                />
              ) : (
                <img
                  src={resolveFileUrl(previewItem)}
                  alt={previewItem.note || 'Evidence'}
                  className="max-h-[68vh] w-auto rounded-lg object-contain"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDeleteItem && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => !deletingId && setConfirmDeleteItem(null)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 rounded-2xl border border-[#D5E9FA] dark:border-slate-700 p-5 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="text-sm font-black text-[#183653] dark:text-white">
              Delete Evidence?
            </h4>
            <p className="text-xs text-[#647C95] dark:text-slate-300">
              This will permanently remove{' '}
              <span className="font-bold text-[#183653] dark:text-white">
                {confirmDeleteItem.note || 'this file'}
              </span>{' '}
              from storage and the database.
            </p>
            <div className="flex items-center justify-end space-x-2">
              <button
                type="button"
                disabled={!!deletingId}
                onClick={() => setConfirmDeleteItem(null)}
                className="px-3 py-1.5 rounded-xl border border-[#D5E9FA] dark:border-slate-700 text-xs font-bold text-[#647C95]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!!deletingId}
                onClick={handleConfirmDelete}
                className="px-3.5 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black flex items-center space-x-1 disabled:opacity-50"
              >
                {deletingId ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>{deletingId ? 'Deleting...' : 'Confirm Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
