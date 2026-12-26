(() => {
  const $ = (id) => document.getElementById(id);
  const fmt = (ms) => (ms / 1000).toFixed(3);
  const fmtInt = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms');

  let config = null;
  let audioEl = new Audio();
  let timerId = null;
  let API_BASE = '';
  let hasServer = false;

  const DEFAULTS = {
    laps: 4,
    lapTimeMs: 35000,
    restMs: 60000,
    initCountdownMs: 15000,
    startSound: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/blip.mp3',
    endSound: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/bell.mp3',
  };

  const CDN_SOUNDS = [
    { name: 'mystic.mp3 (cdn)', url: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/mystic.mp3' },
    { name: 'notice.mp3 (cdn)', url: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/notice.mp3' },
    { name: 'signal.mp3 (cdn)', url: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/signal.mp3' },
    { name: 'error.mp3 (cdn)', url: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/error.mp3' },
    { name: 'portal.mp3 (cdn)', url: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/portal.mp3' },
    { name: 'off.mp3 (cdn)', url: 'https://cdn.jsdelivr.net/gh/replit/kaboom@2000.2.9/assets/sounds/off.mp3' },
    { name: 'beep_short (google)', url: 'https://actions.google.com/sounds/v1/alarms/beep_short.ogg' },
  ];

  // Bundled sounds shipped in public/sounds — always listed, even without a server/manifest.
  const BUNDLED_SOUNDS = [
    { name: 'start.wav', url: '/sounds/start.wav' },
    { name: 'end.wav', url: '/sounds/end.wav' },
    { name: 'beep.wav', url: '/sounds/beep.wav' },
  ];

  async function resolveApiBase() {
    const cands = [];
    if (/^https?:$/.test(location.protocol)) cands.push(location.origin);
    cands.push('http://localhost:3000', 'http://127.0.0.1:3000');
    for (const c of cands) {
      try {
        const r = await fetch(c + '/api/config', { cache: 'no-store' });
        if (!r.ok) continue;
        const j = await r.json().catch(() => null);
        if (j && typeof j === 'object' && 'laps' in j) return c;
      } catch { }
    }
    return '';
  }

  function soundUrl(u) {
    if (!u || u === 'none' || u === 'beep') return u;
    if (/^https?:\/\//i.test(u)) return u;
    if (!API_BASE) return u;
    return API_BASE + (u.startsWith('/') ? u : '/' + u);
  }

  const LS_KEY = 'chrono-laps-config';

  function saveLocal(c) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(c)); } catch { }
  }

  function loadLocal() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || 'null'); } catch { return null; }
  }

  async function fetchConfig() {
    if (!API_BASE) return null;
    try { return await api('/api/config'); } catch { return null; }
  }

  const S = {
    phase: 'idle', // idle | countdown | lap | rest | done | paused
    pausedAt: 0,
    lapIndex: 0,
    lapStartAbs: 0,
    segmentStartAbs: 0,
    segmentDur: 0,
    totalMs: 0,
    lapLog: [],
  };

  function setStatus(txt, cls) {
    const st = $('status');
    st.textContent = txt;
    st.className = 'status ' + (cls || 'idle');
  }

  function msg(txt, cls) {
    const m = $('msg');
    m.textContent = txt;
    m.className = 'msg ' + (cls || '');
  }

  async function api(url, opts) {
    if (!API_BASE) throw new Error('server offline');
    const doFetch = (window.ChronoAuth && window.ChronoAuth.authFetch) || fetch;
    const r = await doFetch(API_BASE + url, opts);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
    return j;
  }

  // Login gate: when SSO is live and the user is not signed in, the timer is
  // blocked behind the paywall overlay.
  function gateOpen() {
    const A = window.ChronoAuth;
    return !A || !A.isEnabled() || A.isAuthenticated();
  }

  function playSound(url) {
    url = soundUrl(url);
    if (!url || url === 'none') return;
    if (url === 'beep') {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        const ctx = new Ctx();
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.4, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.2);
        o.start(); o.stop(ctx.currentTime + 0.2);
      } catch { }
      return;
    }
    const a = url === audioEl.src ? audioEl : new Audio(url);
    if (a === audioEl) { try { a.currentTime = 0; } catch { } }
    a.play().catch(() => { });
  }

  function loadCfgIntoForm() {
    if (!config) return;
    $('cfgLaps').value = config.laps;
    $('cfgLapTime').value = config.lapTimeMs;
    $('cfgRest').value = config.restMs;
    $('cfgInit').value = config.initCountdownMs;
    $('cfgStartSound').value = config.startSound;
    $('cfgEndSound').value = config.endSound;
    $('totalLaps').textContent = config.laps;
  }

  function cfgFromForm() {
    return {
      laps: parseInt($('cfgLaps').value, 10) || 1,
      lapTimeMs: parseInt($('cfgLapTime').value, 10) || 0,
      restMs: parseInt($('cfgRest').value, 10) || 0,
      initCountdownMs: parseInt($('cfgInit').value, 10) || 0,
      startSound: $('cfgStartSound').value,
      endSound: $('cfgEndSound').value,
    };
  }

  async function loadSounds() {
    const selStart = $('cfgStartSound');
    const selEnd = $('cfgEndSound');
    const curStart = selStart.value;
    const curEnd = selEnd.value;
    let files = [];
    if (API_BASE) {
      try { files = await api('/api/sounds'); } catch { files = []; }
    } else {
      // Static mode (e.g. Netlify): list bundled sounds from the manifest.
      try {
        const r = await fetch('sounds/manifest.json', { cache: 'no-store' });
        if (r.ok) files = await r.json();
      } catch { files = []; }
    }
    const list = [
      { name: 'none', url: 'none' },
      { name: 'beep (generated)', url: 'beep' },
      ...CDN_SOUNDS,
      ...BUNDLED_SOUNDS,
      ...files,
    ];
    const seen = new Set();
    const opts = list
      .filter((s) => (seen.has(s.url) ? false : seen.add(s.url)))
      .map((s) => `<option value="${s.url}">${s.name}</option>`);
    selStart.innerHTML = opts.join('');
    selEnd.innerHTML = opts.join('');
    const has = (v) => Array.from(selStart.options).some((o) => o.value === v);
    if (config) {
      if (!has(config.startSound)) config.startSound = DEFAULTS.startSound;
      if (!has(config.endSound)) config.endSound = DEFAULTS.endSound;
      if (!has(config.startSound)) config.startSound = 'beep';
      if (!has(config.endSound)) config.endSound = 'beep';
    }
    if (curStart && has(curStart)) selStart.value = curStart;
    else if (config) selStart.value = config.startSound;
    if (curEnd && has(curEnd)) selEnd.value = curEnd;
    else if (config) selEnd.value = config.endSound;
  }

  async function refreshSounds() {
    await loadSounds();
    if (config) {
      $('cfgStartSound').value = config.startSound;
      $('cfgEndSound').value = config.endSound;
    }
  }

  // ---- timer ----
  function stopLoop() {
    if (timerId) cancelAnimationFrame(timerId);
    timerId = null;
  }

  function totalMsInPhase() {
    if (S.phase === 'countdown') return config.initCountdownMs;
    if (S.phase === 'lap') return config.lapTimeMs;
    if (S.phase === 'rest') return config.restMs;
    return 0;
  }

  function tick(now) {
    const elapsed = now - S.segmentStartAbs;
    const total = S.segmentDur;
    const remain = Math.max(0, total - elapsed);
    renderClock(now);
    if (remain <= 0) {
      advance(now);
      return;
    }
    timerId = requestAnimationFrame(tick);
  }

  function advance(now) {
    if (S.phase === 'countdown') {
      S.phase = 'lap';
      S.segmentStartAbs = now;
      S.segmentDur = config.lapTimeMs;
      playSound(config.startSound);
      setStatus('running', 'running');
    } else if (S.phase === 'lap') {
      S.lapLog.push({ n: S.lapIndex + 1, dur: config.lapTimeMs, rest: config.restMs });
      S.lapIndex++;
      renderLog();
      if (S.lapIndex >= config.laps) {
        S.phase = 'done';
        playSound(config.endSound);
        setStatus('done', 'done');
        renderClock(now);
        return;
      }
      S.phase = 'rest';
      S.segmentStartAbs = now;
      S.segmentDur = config.restMs;
      playSound(config.endSound);
      setStatus('rest', 'rest');
    } else if (S.phase === 'rest') {
      S.phase = 'lap';
      S.segmentStartAbs = now;
      S.segmentDur = config.lapTimeMs;
      playSound(config.startSound);
      setStatus('running', 'running');
    }
    timerId = requestAnimationFrame(tick);
  }

  function renderClock(now) {
    const total = S.segmentDur;
    const elapsed = S.phase === 'paused' ? S.pausedAt - S.segmentStartAbs : now - S.segmentStartAbs;
    const remain = Math.max(0, total - elapsed);
    const pct = total > 0 ? Math.min(100, (elapsed / total) * 100) : 0;

    $('time').textContent = fmt(remain);
    $('curLap').textContent = S.phase === 'countdown' ? 0 : Math.min(S.lapIndex + 1, config.laps);
    $('totalElapsed').textContent = fmtInt(S.totalMs + Math.max(0, now - S.lapStartAbs)) + ' elapsed';
    $('phase').textContent = S.phase;
    $('phase').className = 'phase ' + S.phase;
    $('barFill').dataset.phase = S.phase;
    $('barFill').style.width = pct + '%';
  }

  function renderLog() {
    const body = $('logBody');
    let cum = 0;
    const rows = S.lapLog.map((l) => {
      cum += l.dur;
      const endCum = cum;
      return `<tr><td>${l.n}</td><td>${fmtInt(l.dur)}</td><td>${fmtInt(l.rest)}</td><td>${fmtInt(endCum)}</td></tr>`;
    });
    body.innerHTML = rows.join('');
  }

  function resetTimer() {
    stopLoop();
    S.phase = 'idle';
    S.lapIndex = 0;
    S.totalMs = 0;
    S.lapLog = [];
    S.lapStartAbs = performance.now();
    renderLog();
    $('time').textContent = '0.000';
    $('curLap').textContent = '0';
    $('totalElapsed').textContent = '0 s';
    $('phase').textContent = 'READY';
    $('phase').className = 'phase idle';
    $('barFill').style.width = '0%';
    setStatus('ready', 'idle');
  }

  function start() {
    if (S.phase === 'done') resetTimer();
    config = { ...(config || {}), ...cfgFromForm() };
    $('totalLaps').textContent = config.laps;
    stopLoop();
    S.lapIndex = 0;
    S.lapLog = [];
    S.lapStartAbs = performance.now();
    S.totalMs = 0;
    renderLog();
    if (config.initCountdownMs > 0) {
      S.phase = 'countdown';
      S.segmentStartAbs = performance.now();
      S.segmentDur = config.initCountdownMs;
      setStatus('countdown', 'countdown');
    } else {
      S.phase = 'lap';
      S.segmentStartAbs = performance.now();
      S.segmentDur = config.lapTimeMs;
      playSound(config.startSound);
      setStatus('running', 'running');
    }
    timerId = requestAnimationFrame(tick);
  }

  function pause() {
    if (S.phase !== 'lap' && S.phase !== 'rest' && S.phase !== 'countdown') return;
    S.pausedAt = performance.now();
    S.phase = 'paused';
    S.totalMs += S.pausedAt - S.lapStartAbs;
    stopLoop();
    setStatus('paused', 'rest');
  }

  function resume() {
    if (S.phase !== 'paused') return;
    const offset = S.pausedAt - S.segmentStartAbs;
    S.lapStartAbs = performance.now();
    S.segmentStartAbs = performance.now() - offset;
    S.phase = S.lastPhase || 'lap';
    setStatus(S.phase, S.phase === 'rest' ? 'rest' : 'running');
    timerId = requestAnimationFrame(tick);
  }

  // ---- buttons ----
  $('btnStart').onclick = () => {
    if (!gateOpen()) {
      if (window.ChronoAuth) window.ChronoAuth.showPaywall();
      return;
    }
    if (S.phase === 'paused') { resume(); return; }
    if (S.phase === 'idle' || S.phase === 'done') { start(); return; }
    pause();
  };

  $('btnPause').onclick = () => {
    if (S.phase === 'paused') resume();
    else pause();
  };

  $('btnReset').onclick = resetTimer;

  $('btnBeep').onclick = () => playSound($('cfgStartSound').value);

  const clockEl = document.querySelector('.clock');
  const wrapEl = document.querySelector('.wrap');

  function setClockMaximized(max) {
    clockEl.classList.toggle('maximized', max);
    $('btnMaximize').textContent = max ? 'Restore' : 'Maximize';
  }

  $('btnMaximize').onclick = () => setClockMaximized(!clockEl.classList.contains('maximized'));

  $('btnSizeReset').onclick = () => {
    setClockMaximized(false);
    clockEl.style.width = '50%';
    clockEl.style.margin = '0 auto';
    wrapEl.style.maxWidth = '760px';
  };

  $('btnSave').onclick = async () => {
    const c = cfgFromForm();
    config = c;
    saveLocal(c);
    if (!API_BASE) {
      loadCfgIntoForm();
      msg('Saved to this browser (localStorage) — no server detected', 'ok');
      return;
    }
    try {
      config = await api('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(c),
      });
      loadCfgIntoForm();
      msg('Config saved to server (data/config.json) + browser', 'ok');
    } catch (e) { msg('Saved to browser; server save failed: ' + e.message, 'err'); }
  };

  $('btnBackup').onclick = async () => {
    try {
      let j = config || cfgFromForm();
      if (API_BASE) { try { j = await api('/api/config'); } catch { } }
      const blob = new Blob([JSON.stringify(j, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'chrono-config-backup.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      msg('Backup downloaded', 'ok');
    } catch (e) { msg('Backup failed: ' + e.message, 'err'); }
  };

  $('btnLoad').onclick = async () => {
    if (!API_BASE) {
      config = loadLocal() || { ...DEFAULTS };
      loadCfgIntoForm();
      refreshSounds();
      msg('No server — loaded from browser storage', 'ok');
      return;
    }
    try {
      config = await api('/api/config');
      saveLocal(config);
      loadCfgIntoForm();
      refreshSounds();
      msg('Config loaded from server', 'ok');
    } catch (e) {
      config = loadLocal() || { ...DEFAULTS };
      loadCfgIntoForm();
      refreshSounds();
      msg('Server offline — loaded from browser storage', 'err');
    }
  };

  $('btnLoadFile').onclick = () => $('fileCfg').click();
  $('fileCfg').onchange = async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try {
      const c = JSON.parse(await f.text());
      config = { ...config, ...c };
      loadCfgIntoForm();
      refreshSounds();
      msg('Config loaded from file', 'ok');
    } catch (err) { msg('Invalid file: ' + err.message, 'err'); }
  };

  async function setupUpload(btnId, fileId, selId) {
    $(btnId).onclick = () => $(fileId).click();
    $(fileId).onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (!/\.(mp3|wav)$/i.test(f.name)) {
        msg('Only .mp3 or .wav', 'err');
        return;
      }
      const data = await new Promise((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.onerror = rej;
        r.readAsDataURL(f);
      });
      try {
        if (!API_BASE) {
          const blobUrl = URL.createObjectURL(f);
          await refreshSounds();
          const sel = $(selId);
          const o = document.createElement('option');
          o.value = blobUrl;
          o.textContent = f.name + ' (session)';
          sel.appendChild(o);
          sel.value = blobUrl;
          msg(f.name + ' loaded for this session (no server to store it)', 'ok');
          return;
        }
        const out = await api('/api/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: f.name, data }),
        });
        await refreshSounds();
        $(selId).value = out.url;
        msg('Uploaded ' + f.name, 'ok');
      } catch (err) { msg('Upload failed: ' + err.message, 'err'); }
    };
  }

  setupUpload('btnUpStart', 'fileStart', 'cfgStartSound');
  setupUpload('btnUpEnd', 'fileEnd', 'cfgEndSound');

  // ---- init ----
  (async () => {
    API_BASE = await resolveApiBase();
    hasServer = !!API_BASE;
    if (window.ChronoAuth) {
      window.ChronoAuth.setApiBase(API_BASE);
      try {
        await window.ChronoAuth.init(API_BASE);
      } catch { }
    }
    config = (await fetchConfig()) || loadLocal() || { ...DEFAULTS };
    saveLocal(config);
    loadCfgIntoForm();
    await loadSounds();
    resetTimer();
    if (!hasServer) msg('Static mode — no server detected; sounds come from CDN, config saved in browser', '');
  })();
})();
