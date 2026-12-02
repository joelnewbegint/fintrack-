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

export const listAllEvidence = async (req, res, next) => {
  try {
    const items = await Evidence.find({}).sort({ created_at: -1 }).lean();
    const validIds = [...new Set(items.map((i) => String(i.parent_id)).filter((id) => mongoose.Types.ObjectId.isValid(id)))];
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
    const items = await Evidence.find({ parent_id: parentId }).sort({ created_at: -1 }).lean();
    res.status(200).json({ success: true, count: items.length, items });
  } catch (err) {
    next(err);
  }
};

export const uploadEvidence = async (req, res, next) => {
  try {
    const parentId = String(req.params.parentId || '').trim();
    if (!parentId) {
      return res.status(400).json({ success: false, message: 'parentId is required' });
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

    fs.mkdirSync(EVIDENCE_STORAGE_DIR, { recursive: true });
    const id = crypto.randomUUID();
    const storedName = `${id}${ext}`;
    const fullPath = path.join(EVIDENCE_STORAGE_DIR, storedName);
    fs.writeFileSync(fullPath, buffer);

    const uploaderName =
      req.user?.name || req.user?.username || req.user?.email || 'Owner';

    const doc = await Evidence.create({
      id,
      parent_id: parentId,
      file_url: `/evidence/${storedName}`,
      file_type: detectedMime,
      note: String(note || '').trim().slice(0, 500),
      uploaded_by: uploaderName,
      created_at: new Date(),
    });

    res.status(201).json({ success: true, item: doc });
  } catch (err) {
    next(err);
  }
};

export const deleteEvidence = async (req, res, next) => {
  try {
    const idParam = String(req.params.id || '').trim();
    if (!idParam) {
      return res.status(400).json({ success: false, message: 'Evidence ID is required' });
    }

    const doc = await Evidence.findOne({ id: idParam });
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Evidence record not found' });
    }

    const safeFileName = path.basename(doc.file_url || '');
    if (safeFileName) {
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
