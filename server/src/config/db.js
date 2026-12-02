import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Ensure .env is loaded from server/.env or root .env
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'server/.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config();

let memServer = null;

export const connectDB = async () => {
  const useLocalDb =
    String(process.env.USE_LOCAL_DB || '').toLowerCase() === 'true' &&
    process.env.NODE_ENV !== 'production';

  if (useLocalDb) {
    const localUri = process.env.LOCAL_MONGO_URI || 'mongodb://127.0.0.1:27017/fintrack';
    try {
      const conn = await mongoose.connect(localUri, {
        serverSelectionTimeoutMS: 1500,
      });
      console.log(`✅ Connected to existing Local MongoDB: ${conn.connection.host}`);
      return conn;
    } catch {
      const fs = await import('fs');
      const path = await import('path');
      const { fileURLToPath } = await import('url');
      const { MongoMemoryServer } = await import('mongodb-memory-server');

      const __dirname = path.dirname(fileURLToPath(import.meta.url));
      const dbPath = path.resolve(__dirname, '../../.local-db');
      fs.mkdirSync(dbPath, { recursive: true });

      // Prefer valid workspace-cached mongod binary (>10 MB) over any corrupt global user cache
      const cacheDir = path.resolve(__dirname, '../../node_modules/.cache/mongodb-memory-server');
      let systemBinary;
      if (fs.existsSync(cacheDir)) {
        const files = fs.readdirSync(cacheDir);
        const match = files.find((f) => /mongod/i.test(f) && fs.statSync(path.join(cacheDir, f)).size > 10 * 1024 * 1024);
        if (match) systemBinary = path.join(cacheDir, match);
      }

      const port = Number(process.env.LOCAL_MONGO_PORT || 27017);
      console.log(`💾 Starting Persistent Local MongoDB at 127.0.0.1:${port} (${dbPath})...`);
      memServer = await MongoMemoryServer.create({
        ...(systemBinary ? { binary: { systemBinary } } : {}),
        instance: {
          dbName: 'fintrack',
          dbPath,
          storageEngine: 'wiredTiger',
          port,
        },
      });
      const memUri = memServer.getUri('fintrack');
      const conn = await mongoose.connect(memUri, { dbName: 'fintrack' });
      console.log(`✅ Persistent Local MongoDB ready: ${memUri}`);
      return conn;
    }
  }

  const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://localhost:27017/fintrack';

  try {
    // Attempt standard connection (Atlas or local mongod)
    console.log(`Connecting to MongoDB at: ${uri.replace(/\/\/([^:]+):([^@]+)@/, '//$1:****@')}...`);
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10000,
    });
    console.log(`✅ MongoDB Connected successfully: ${conn.connection.host}`);
    return conn;
  } catch (err) {
    console.warn(`⚠️ Could not connect to primary MongoDB (${err.message}).`);
    if (uri.includes('mongodb.net')) {
      console.warn('💡 Tip: In MongoDB Atlas, ensure your current IP or 0.0.0.0/0 is added under "Network Access".');
    }
    
    // Fallback to in-memory MongoDB for local development if primary cannot be reached
    if (process.env.NODE_ENV !== 'production' || !uri) {
      console.log('🔄 Initializing embedded in-memory MongoDB server for seamless zero-config setup...');
      try {
        const { MongoMemoryServer } = await import('mongodb-memory-server');
        memServer = await MongoMemoryServer.create({
          instance: {
            dbName: 'fintrack'
          }
        });
        const memUri = memServer.getUri();
        const conn = await mongoose.connect(memUri);
        console.log(`✅ Embedded MongoDB ready and connected at: ${memUri}`);
        return conn;
      } catch (memErr) {
        console.error('❌ Failed to start in-memory MongoDB:', memErr.message);
        throw err;
      }
    } else {
      throw err;
    }
  }
};

export const closeDB = async () => {
  await mongoose.disconnect();
  if (memServer) {
    await memServer.stop();
  }
};
