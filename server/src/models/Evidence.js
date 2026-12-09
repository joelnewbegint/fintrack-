import crypto from 'crypto';
import mongoose from 'mongoose';

const evidenceSchema = new mongoose.Schema(
  {
    id: {
      type: String,
      required: true,
      unique: true,
      default: () => crypto.randomUUID(),
    },
    parent_id: {
      type: mongoose.Schema.Types.Mixed,
      required: [true, 'Parent record ID is required'],
      index: true,
    },
    file_url: {
      type: String,
      required: [true, 'File URL is required'],
      trim: true,
    },
    file_type: {
      type: String,
      required: [true, 'File type is required'],
      enum: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    },
    file_data: {
      type: Buffer,
      select: false,
      default: null,
    },
    note: {
      type: String,
      trim: true,
      default: '',
      maxlength: 500,
    },
    uploaded_by: {
      type: String,
      trim: true,
      default: 'Owner',
    },
    created_at: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'evidence',
    timestamps: false,
  }
);

evidenceSchema.index({ parent_id: 1, created_at: -1 });

export const Evidence = mongoose.model('Evidence', evidenceSchema);
export default Evidence;
