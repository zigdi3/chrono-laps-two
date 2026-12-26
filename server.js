const http = require('http');
const fs = require('fs');
const path = require('path');
const cfgStore = require('./config-store');
const userStore = require('./user-store');
const auth = require('./server-auth');

// Load .env if present (Node >= 20.12); ignore when absent.
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { }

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

const DEFAULT_CONFIG = cfgStore.DEFAULTS;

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
  return cfgStore.getConfig();
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

// SSO is "live" only when we can verify Google tokens, sign JWTs and persist
// users. Any missing piece keeps the app ungated (static/Netlify parity).
function authEnabled() {
  return auth.isConfigured() && cfgStore.isConnected();
}

// Returns true when the request may proceed. When the gate is off we always
// allow; when it is on we require a valid Bearer token.
function requireAuth(req, res) {
  if (!authEnabled()) return true;
  const token = auth.bearer(req);
  if (!token) {
    sendJson(res, 401, { error: 'unauthorized' });
    return false;
  }
  try {
    auth.verifyToken(token);
    return true;
  } catch {
    sendJson(res, 401, { error: 'unauthorized' });
    return false;
  }
}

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
    if (p === '/auth/config' && req.method === 'GET') {
      const enabled = authEnabled();
      sendJson(res, 200, { enabled, googleClientId: enabled ? auth.googleClientId() : '' });
      return;
    }
    if (p === '/auth/google' && req.method === 'POST') {
      if (!authEnabled()) {
        sendJson(res, 503, { error: 'auth not configured' });
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(await readBody(req));
      } catch {
        sendJson(res, 400, { error: 'invalid JSON' });
        return;
      }
      let profile;
      try {
        profile = await auth.verifyGoogleCredential(parsed.credential);
      } catch {
        sendJson(res, 401, { error: 'invalid google credential' });
        return;
      }
      const user = userStore.strip(await userStore.findOrCreateGoogleUser(profile));
      const token = auth.signToken(user);
      sendJson(res, 200, {
        token,
        ssoid: user.userId,
        name: user.name,
        email: user.email,
        picture: user.picture,
      });
      return;
    }
    if (p === '/auth/validate') {
      const token = auth.bearer(req);
      if (!auth.isConfigured() || !token) {
        sendJson(res, 200, { valid: false });
        return;
      }
      try {
        const payload = auth.verifyToken(token);
        sendJson(res, 200, {
          valid: true,
          ssoid: payload.sub,
          name: payload.name,
          email: payload.email,
        });
      } catch {
        sendJson(res, 200, { valid: false });
      }
      return;
    }
    if (p === '/api/config' && req.method === 'GET') {
      sendJson(res, 200, await readConfig());
      return;
    }
    if (p === '/api/config' && req.method === 'POST') {
      if (!requireAuth(req, res)) return;
      const body = await readBody(req);
      const c = JSON.parse(body);
      const cfg = {
        ...(await readConfig()),
        ...c,
        laps: clampInt(c.laps, 1, 999, DEFAULT_CONFIG.laps),
        lapTimeMs: clampInt(c.lapTimeMs, 100, 86400000, DEFAULT_CONFIG.lapTimeMs),
        restMs: clampInt(c.restMs, 0, 86400000, DEFAULT_CONFIG.restMs),
        initCountdownMs: clampInt(c.initCountdownMs, 0, 86400000, DEFAULT_CONFIG.initCountdownMs),
        startSound: String(c.startSound || DEFAULT_CONFIG.startSound),
        endSound: String(c.endSound || DEFAULT_CONFIG.endSound),
      };
      sendJson(res, 200, await cfgStore.saveConfig(cfg));
      return;
    }
    if (p === '/api/upload' && req.method === 'POST') {
      if (!requireAuth(req, res)) return;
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

(async () => {
  await cfgStore.connect();
  server.listen(PORT, () => {
    console.log('chrono-laps running at http://localhost:' + PORT);
    console.log('config storage: ' + (cfgStore.isConnected() ? 'MongoDB (config_table)' : 'data/config.json'));
  });
})();
