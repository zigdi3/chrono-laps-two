'use strict';

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const DATA = path.join(__dirname, 'data');
const CONFIG_FILE = path.join(DATA, 'config.json');

// Same defaults the app has always shipped with.
const DEFAULTS = {
  laps: 4,
  lapTimeMs: 60000,
  restMs: 30000,
  initCountdownMs: 5000,
  startSound: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/blip.mp3',
  endSound: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/bell.mp3',
};

// Single-row settings document stored in the "config_table" collection.
const configSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'default', index: true },
    laps: { type: Number, default: DEFAULTS.laps },
    lapTimeMs: { type: Number, default: DEFAULTS.lapTimeMs },
    restMs: { type: Number, default: DEFAULTS.restMs },
    initCountdownMs: { type: Number, default: DEFAULTS.initCountdownMs },
    startSound: { type: String, default: DEFAULTS.startSound },
    endSound: { type: String, default: DEFAULTS.endSound },
  },
  {
    collection: 'config_table',
    timestamps: true,
    minimize: false,
  }
);

const Config = mongoose.model('Config', configSchema);

let connected = false;

/**
 * Connect to MongoDB and make sure the singleton config row exists.
 * Returns true when Mongo is usable; on any failure the caller keeps the
 * file-based fallback so the server still boots.
 */
async function connect(uri = process.env.MONGODB_URI) {
  if (!uri) {
    console.warn('[config-store] MONGODB_URI not set — falling back to data/config.json');
    return false;
  }
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    connected = true;
    await Config.updateOne(
      { key: 'default' },
      { $setOnInsert: { key: 'default', ...DEFAULTS } },
      { upsert: true }
    );
    console.log('[config-store] MongoDB connected — storing config in collection "config_table"');
    return true;
  } catch (err) {
    connected = false;
    console.warn('[config-store] MongoDB unavailable (' + err.message + ') — falling back to data/config.json');
    return false;
  }
}

function readFileConfig() {
  try {
    return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) };
  } catch {
    return { ...DEFAULTS };
  }
}

function writeFileConfig(cfg) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
}

function strip(doc) {
  const { _id, __v, key, createdAt, updatedAt, ...rest } = doc;
  return { ...DEFAULTS, ...rest };
}

async function getConfig() {
  if (connected) {
    const doc = await Config.findOne({ key: 'default' }).lean();
    if (doc) return strip(doc);
  }
  return readFileConfig();
}

async function saveConfig(cfg) {
  if (connected) {
    const doc = await Config.findOneAndUpdate(
      { key: 'default' },
      { $set: cfg },
      { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
    ).lean();
    return strip(doc);
  }
  writeFileConfig(cfg);
  return cfg;
}

module.exports = {
  DEFAULTS,
  Config,
  connect,
  getConfig,
  saveConfig,
  isConnected: () => connected,
};
