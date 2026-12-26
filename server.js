const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const CONFIG_FILE = path.join(DATA, 'config.json');
const SOUNDS_DIR = path.join(PUBLIC, 'sounds');
const PORT = process.env.PORT || 3000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const DEFAULT_CONFIG = {
  laps: 4,
  lapTimeMs: 60000,
  restMs: 30000,
  initCountdownMs: 5000,
  startSound: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/blip.mp3',
  endSound: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/bell.mp3',
};

function makeWav(freq, dur, vol) {
  const rate = 44100;
  const n = Math.floor(rate * dur);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const env = Math.min(1, t / 0.01) * Math.exp(-3 * t);
    const v = Math.sin(2 * Math.PI * freq * t) * env * vol;
    data.writeInt16LE(Math.max(-1, Math.min(1, v)) * 32767, i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function ensureDefaults() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.mkdirSync(SOUNDS_DIR, { recursive: true });
  if (!fs.existsSync(path.join(SOUNDS_DIR, 'start.wav')))
    fs.writeFileSync(path.join(SOUNDS_DIR, 'start.wav'), makeWav(880, 0.15, 0.4));
  if (!fs.existsSync(path.join(SOUNDS_DIR, 'end.wav')))
    fs.writeFileSync(path.join(SOUNDS_DIR, 'end.wav'), makeWav(440, 0.5, 0.5));
  if (!fs.existsSync(CONFIG_FILE))
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(DEFAULT_CONFIG, null, 2));
}

function readConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return { ...DEFAULT_CONFIG, ...c };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function send(res, code, body, mime) {
  res.writeHead(code, { 'Content-Type': mime || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...CORS });
  res.end(body);
}

function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 50 * 1024 * 1024) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function serveStatic(res, urlPath, root) {
  let filePath = path.normalize(path.join(root, urlPath));
  if (!filePath.startsWith(root)) {
    send(res, 403, 'Forbidden');
    return;
  }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      send(res, 404, 'Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const type = MIME[ext] || 'application/octet-stream';
    const stream = fs.createReadStream(filePath);
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-store', ...CORS });
    stream.pipe(res);
  });
}

async function handleUpload(body) {
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('invalid JSON');
  }
  const name = String(parsed.name || '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 60);
  if (!name || !/\.(mp3|wav)$/i.test(name)) throw new Error('only .mp3/.wav allowed');
  const b64 = String(parsed.data || '').replace(/^data:[^,]+,/, '');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length < 100) throw new Error('file too small');
  const dest = path.join(SOUNDS_DIR, name);
  fs.writeFileSync(dest, buf);
  return { url: '/sounds/' + name };
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = decodeURIComponent(u.pathname);

  try {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    if (p === '/api/config' && req.method === 'GET') {
      sendJson(res, 200, readConfig());
      return;
    }
    if (p === '/api/config' && req.method === 'POST') {
      const body = await readBody(req);
      const c = JSON.parse(body);
      const cfg = {
        ...readConfig(),
        ...c,
        laps: clampInt(c.laps, 1, 999, DEFAULT_CONFIG.laps),
        lapTimeMs: clampInt(c.lapTimeMs, 100, 86400000, DEFAULT_CONFIG.lapTimeMs),
        restMs: clampInt(c.restMs, 0, 86400000, DEFAULT_CONFIG.restMs),
        initCountdownMs: clampInt(c.initCountdownMs, 0, 86400000, DEFAULT_CONFIG.initCountdownMs),
        startSound: String(c.startSound || DEFAULT_CONFIG.startSound),
        endSound: String(c.endSound || DEFAULT_CONFIG.endSound),
      };
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
      sendJson(res, 200, cfg);
      return;
    }
    if (p === '/api/upload' && req.method === 'POST') {
      const body = await readBody(req);
      const out = await handleUpload(body);
      sendJson(res, 200, out);
      return;
    }
    if (p === '/api/sounds' && req.method === 'GET') {
      const files = fs
        .readdirSync(SOUNDS_DIR)
        .filter((f) => /\.(mp3|wav)$/i.test(f))
        .sort();
      sendJson(res, 200, files.map((f) => ({ name: f, url: '/sounds/' + f })));
      return;
    }
    if (p.startsWith('/sounds/')) {
      serveStatic(res, p.slice('/sounds/'.length), SOUNDS_DIR);
      return;
    }
    if (p === '/' || p === '/index.html') {
      serveStatic(res, 'index.html', PUBLIC);
      return;
    }
    serveStatic(res, p, PUBLIC);
  } catch (e) {
    sendJson(res, 500, { error: String(e.message || e) });
  }
});

function clampInt(v, min, max, dflt) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return dflt;
  return Math.max(min, Math.min(max, n));
}

ensureDefaults();
server.listen(PORT, () => {
  console.log('chrono-laps running at http://localhost:' + PORT);
});
