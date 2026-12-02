import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

/**
 * Create-only, reversible migration for the `evidence` collection.
 * Does NOT touch any existing collections, fields, or data.
 */
export async function up(db = mongoose.connection.db) {
  const existing = await db.listCollections({ name: 'evidence' }).toArray();
  if (existing.length === 0) {
    await db.createCollection('evidence');
    console.log('✅ Created collection: evidence');
  } else {
    console.log('ℹ️ Collection already exists: evidence');
  }

  const col = db.collection('evidence');
  await col.createIndex({ id: 1 }, { unique: true, name: 'idx_evidence_id_unique' });
  await col.createIndex({ parent_id: 1, created_at: -1 }, { name: 'idx_evidence_parent_created' });
  console.log('✅ Ensured indexes on evidence');
}

export async function down(db = mongoose.connection.db) {
  const existing = await db.listCollections({ name: 'evidence' }).toArray();
  if (existing.length > 0) {
    await db.collection('evidence').drop();
    console.log('↩️ Rolled back (dropped) collection: evidence');
  } else {
    console.log('ℹ️ Collection does not exist, nothing to roll back: evidence');
  }
}

// Allow running directly via CLI: node src/migrations/20261202_create_evidence_collection.js [--up|--down]
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const isDown = process.argv.includes('--down');
  connectDB()
    .then(async () => {
      if (isDown) {
        await down();
      } else {
        await up();
      }
      await mongoose.disconnect();
      process.exit(0);
    })
    .catch(async (err) => {
      console.error('❌ Migration error:', err);
      try {
        await mongoose.disconnect();
      } catch {}
      process.exit(1);
    });
}
