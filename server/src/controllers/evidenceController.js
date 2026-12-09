import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import Evidence from '../models/Evidence.js';
import Loan from '../models/Loan.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const EVIDENCE_STORAGE_DIR = path.resolve(__dirname, '../../evidence');
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB strict cap

const MIME_TO_EXT = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

function normalizeMime(mime) {
  const m = String(mime || '').toLowerCase().trim();
  if (m === 'image/jpg') return 'image/jpeg';
  return m;
}

function hasValidMagicBytes(buf, mimeType) {
  if (!buf || buf.length < 4) return false;
  if (mimeType === 'application/pdf') {
    return buf.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (mimeType === 'image/jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  }
  if (mimeType === 'image/webp') {
    return (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function buildLoanScopeFilter(user) {
  if (!user) return { _id: null };
  if (user.role === 'client') {
    const clientCustIds = [user.customerId, user._id].filter(Boolean);
    const orList = [];
    if (clientCustIds.length) orList.push({ customerId: { $in: clientCustIds } });
    if (user.phone) orList.push({ customerPhone: user.phone });
    return orList.length ? { $or: orList } : { _id: null };
  }
  if (
    (user.role === 'loan_agent' || user.role === 'agent' || user.isLoanAgent) &&
    Array.isArray(user.assignedAreas) &&
    user.assignedAreas.length > 0
  ) {
    return { customerArea: { $in: user.assignedAreas } };
  }
  return {};
}

async function canAccessParentLoan(user, parentId) {
  if (!user) return false;
  if (user.isOwner || user.role === 'owner' || user.role === 'admin') return true;
  if (user.role === 'emi_agent' || user.isEmiAgent) return false;

  const scope = buildLoanScopeFilter(user);
  if (Object.keys(scope).length === 0) return true;

  const parentQuery = mongoose.Types.ObjectId.isValid(parentId)
    ? { $or: [{ _id: parentId }, { clientId: parentId }, { loanNo: parentId }] }
    : { $or: [{ clientId: parentId }, { loanNo: parentId }] };

  const loan = await Loan.findOne({ $and: [parentQuery, scope] }).select('_id').lean();
  return Boolean(loan);
}

export const listAllEvidence = async (req, res, next) => {
  try {
    if (req.user?.role === 'emi_agent' || req.user?.isEmiAgent) {
      return res.status(403).json({
        success: false,
        message: 'EMI agents are not authorized to access loan evidence.',
      });
    }

    const scope = buildLoanScopeFilter(req.user);
    const hasScope = Object.keys(scope).length > 0;

    let scopedLoans = null;
    if (hasScope) {
      scopedLoans = await Loan.find(scope)
        .select('_id clientId loanNo customerName customerPhone principal')
        .lean();
      const allowedParentIds = scopedLoans.flatMap((l) =>
        [String(l._id), l.clientId, l.loanNo].filter(Boolean)
      );
      if (allowedParentIds.length === 0) {
        return res.status(200).json({ success: true, count: 0, items: [] });
      }
      const items = await Evidence.find({ parent_id: { $in: allowedParentIds } })
        .sort({ created_at: -1 })
        .lean();
      const loanMap = new Map();
      scopedLoans.forEach((l) => {
        loanMap.set(String(l._id), l);
        if (l.clientId) loanMap.set(String(l.clientId), l);
        if (l.loanNo) loanMap.set(String(l.loanNo), l);
      });
      const enriched = items.map((it) => {
        const loan = loanMap.get(String(it.parent_id));
        return {
          ...it,
          loanNo: loan?.loanNo || '',
          customerName: loan?.customerName || '',
          customerPhone: loan?.customerPhone || '',
        };
      });
      return res.status(200).json({ success: true, count: enriched.length, items: enriched });
    }

    const items = await Evidence.find({}).sort({ created_at: -1 }).lean();
    const validIds = [
      ...new Set(
        items.map((i) => String(i.parent_id)).filter((id) => mongoose.Types.ObjectId.isValid(id))
      ),
    ];
    const loans = validIds.length
      ? await Loan.find({ _id: { $in: validIds } })
          .select('loanNo customerName customerPhone principal')
          .lean()
      : [];
    const loanMap = new Map(loans.map((l) => [String(l._id), l]));

    const enriched = items.map((it) => {
      const loan = loanMap.get(String(it.parent_id));
      return {
        ...it,
        loanNo: loan?.loanNo || '',
        customerName: loan?.customerName || '',
        customerPhone: loan?.customerPhone || '',
      };
    });

    res.status(200).json({ success: true, count: enriched.length, items: enriched });
  } catch (err) {
    next(err);
  }
};

export const listEvidence = async (req, res, next) => {
  try {
    const parentId = String(req.params.parentId || '').trim();
    if (!parentId) {
      return res.status(400).json({ success: false, message: 'parentId is required' });
    }

    const allowed = await canAccessParentLoan(req.user, parentId);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: You are not authorized to view evidence for this loan.',
      });
    }

    const items = await Evidence.find({ parent_id: parentId }).sort({ created_at: -1 }).lean();
    res.status(200).json({ success: true, count: items.length, items });
  } catch (err) {
    next(err);
  }
};

export const getEvidenceFile = async (req, res, next) => {
  try {
    const rawId = String(req.params.id || req.params.filename || '').trim();
    if (!rawId) {
      return res.status(400).json({ success: false, message: 'Evidence file identifier is required' });
    }

    const safeBase = path.basename(rawId);
    const idWithoutExt = safeBase.replace(/\.[^.]+$/, '');

    const doc = await Evidence.findOne({
      $or: [
        { id: rawId },
        { id: idWithoutExt },
        { file_url: `/evidence/${safeBase}` },
        { file_url: `/api/evidence/file/${idWithoutExt}` },
      ],
    }).select('+file_data');

    if (!doc) {
      return res.status(404).json({ success: false, message: 'Evidence file not found' });
    }

    const allowed = await canAccessParentLoan(req.user, String(doc.parent_id));
    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: You are not authorized to access this evidence file.',
      });
    }

    let fileBuffer = doc.file_data && doc.file_data.length ? doc.file_data : null;

    // Legacy fallback for records stored on disk before MongoDB persistence
    if (!fileBuffer && doc.file_url) {
      const legacyName = path.basename(doc.file_url);
      if (legacyName) {
        const legacyPath = path.join(EVIDENCE_STORAGE_DIR, legacyName);
        if (fs.existsSync(legacyPath)) {
          fileBuffer = fs.readFileSync(legacyPath);
        }
      }
    }

    if (!fileBuffer) {
      return res.status(404).json({ success: false, message: 'Evidence file content is unavailable' });
    }

    res.setHeader('Content-Type', doc.file_type || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.status(200).send(fileBuffer);
  } catch (err) {
    next(err);
  }
};

export const uploadEvidence = async (req, res, next) => {
  try {
    if (req.user?.role === 'client' || req.user?.role === 'emi_agent' || req.user?.isEmiAgent) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: You are not authorized to upload evidence.',
      });
    }

    const parentId = String(req.params.parentId || '').trim();
    if (!parentId) {
      return res.status(400).json({ success: false, message: 'parentId is required' });
    }

    const allowed = await canAccessParentLoan(req.user, parentId);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: You are not authorized to upload evidence for this loan.',
      });
    }

    const { fileData, fileType, note = '' } = req.body || {};
    if (!fileData || typeof fileData !== 'string') {
      return res.status(400).json({ success: false, message: 'File data is required' });
    }

    let detectedMime = normalizeMime(fileType);
    let base64Body = fileData;
    const dataUrlMatch = fileData.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUrlMatch) {
      if (!detectedMime) detectedMime = normalizeMime(dataUrlMatch[1]);
      base64Body = dataUrlMatch[2];
    }

    const ext = MIME_TO_EXT[detectedMime];
    if (!ext) {
      return res.status(400).json({
        success: false,
        message: 'Only JPG, PNG, WEBP images and PDF files are allowed.',
      });
    }

    const buffer = Buffer.from(base64Body, 'base64');
    if (!buffer.length) {
      return res.status(400).json({ success: false, message: 'Uploaded file is empty.' });
    }
    if (buffer.length > MAX_FILE_BYTES) {
      return res.status(413).json({
        success: false,
        message: 'File exceeds the 5 MB maximum limit.',
      });
    }
    if (!hasValidMagicBytes(buffer, detectedMime)) {
      return res.status(400).json({
        success: false,
        message: 'File content does not match the declared image or PDF format.',
      });
    }

    const id = crypto.randomUUID();
    const uploaderName =
      req.user?.name || req.user?.username || req.user?.email || 'Owner';

    const doc = await Evidence.create({
      id,
      parent_id: parentId,
      file_url: `/api/evidence/file/${id}`,
      file_type: detectedMime,
      file_data: buffer,
      note: String(note || '').trim().slice(0, 500),
      uploaded_by: uploaderName,
      created_at: new Date(),
    });

    const item = doc.toObject();
    delete item.file_data;

    res.status(201).json({ success: true, item });
  } catch (err) {
    next(err);
  }
};

export const deleteEvidence = async (req, res, next) => {
  try {
    if (req.user?.role === 'client' || req.user?.role === 'emi_agent' || req.user?.isEmiAgent) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: You are not authorized to delete evidence.',
      });
    }

    const idParam = String(req.params.id || '').trim();
    if (!idParam) {
      return res.status(400).json({ success: false, message: 'Evidence ID is required' });
    }

    const doc = await Evidence.findOne({ id: idParam });
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Evidence record not found' });
    }

    const allowed = await canAccessParentLoan(req.user, String(doc.parent_id));
    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'Access denied: You are not authorized to delete this evidence.',
      });
    }

    const safeFileName = path.basename(doc.file_url || '');
    if (safeFileName && doc.file_url?.startsWith('/evidence/')) {
      const targetPath = path.join(EVIDENCE_STORAGE_DIR, safeFileName);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
    }

    await Evidence.deleteOne({ id: doc.id });
    res.status(200).json({ success: true, message: 'Evidence deleted', id: doc.id });
  } catch (err) {
    next(err);
  }
};
