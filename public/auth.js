/*
 * ChronoAuth — vanilla-JS SSO interceptor + login gate.
 *
 * Mirrors the moon-card-reader-web pattern in plain JS:
 *   - token (+ ssoid) kept in localStorage
 *   - authFetch() = the "interceptor": adds `Authorization: Bearer <token>`
 *   - /auth/validate used to check a stored token (the "guard")
 *   - Google Identity Services renders the sign-in button
 *   - showPaywall()/hidePaywall() drive the login gate
 *
 * The gate only engages when the server reports `enabled: true` (i.e. Google
 * client id + JWT secret configured and Mongo reachable). Static/Netlify mode
 * stays ungated.
 */
(() => {
  const LS_TOKEN = 'chrono_token';
  const LS_SSOID = 'chrono_ssoid';
  const LS_USER = 'chrono_user';

  let apiBase = '';
  let enabled = false;
  let googleClientId = '';
  let token = '';
  let user = null;
  let initialized = false;
  let gsiPromise = null;
  const listeners = [];

  function $(id) {
    return document.getElementById(id);
  }

  function snapshot() {
    return { enabled, token, user, authenticated: !!token };
  }

  function emit() {
    const s = snapshot();
    for (const fn of listeners.slice()) {
      try {
        fn(s);
      } catch {}
    }
  }

  function readUser() {
    try {
      return JSON.parse(localStorage.getItem(LS_USER) || 'null');
    } catch {
      return null;
    }
  }

  function persist() {
    try {
      if (token) localStorage.setItem(LS_TOKEN, token);
      else localStorage.removeItem(LS_TOKEN);
      if (user) localStorage.setItem(LS_USER, JSON.stringify(user));
      else localStorage.removeItem(LS_USER);
      if (user && user.ssoid) localStorage.setItem(LS_SSOID, user.ssoid);
      else localStorage.removeItem(LS_SSOID);
    } catch {}
  }

  function setSession(tok, u) {
    token = tok || '';
    user = u || null;
    persist();
    renderChrome();
    emit();
  }

  // ---- "interceptor" ----
  function authFetch(url, opts) {
    opts = opts || {};
    const headers = Object.assign({}, opts.headers || {});
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(url, Object.assign({}, opts, { headers }));
  }

  // ---- GSI ----
  function loadGsi() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      return Promise.resolve();
    }
    if (gsiPromise) return gsiPromise;
    gsiPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('could not load Google sign-in'));
      document.head.appendChild(s);
    });
    return gsiPromise;
  }

  async function renderSignInButton(target) {
    const el = typeof target === 'string' ? $(target) : target;
    if (!el) return;
    if (!enabled || !googleClientId) {
      el.innerHTML = '<div class="auth-note">Sign-in is not configured.</div>';
      return;
    }
    try {
      await loadGsi();
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: (resp) => {
          loginWithCredential(resp.credential).catch((err) => setPaywallError(err.message));
        },
      });
      window.google.accounts.id.renderButton(el, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
      });
    } catch (err) {
      el.innerHTML = '<div class="auth-note">' + escapeHtml(err.message) + '</div>';
    }
  }

  async function loginWithCredential(credential) {
    setPaywallError('');
    const r = await fetch(apiBase + '/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'sign-in failed');
    setSession(j.token, {
      ssoid: j.ssoid,
      name: j.name || j.email || 'Signed in',
      email: j.email || '',
      picture: j.picture || '',
    });
    hidePaywall();
  }

  async function validate() {
    if (!token) return false;
    try {
      const r = await fetch(apiBase + '/auth/validate', {
        headers: { Authorization: 'Bearer ' + token },
      });
      const j = await r.json().catch(() => ({}));
      if (j && j.valid) {
        user = Object.assign({}, user || {}, {
          ssoid: j.ssoid || (user && user.ssoid),
          name: j.name || (user && user.name),
          email: j.email || (user && user.email),
        });
        persist();
        emit();
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  // ---- paywall + header chrome ----
  function showPaywall() {
    const el = $('paywall');
    if (el) el.classList.remove('hidden');
  }

  function hidePaywall() {
    const el = $('paywall');
    if (el) el.classList.add('hidden');
  }

  function setPaywallError(msg) {
    const el = $('paywallMsg');
    if (el) el.textContent = msg || '';
  }

  function renderChrome() {
    const chip = $('userChip');
    if (!chip) return;
    if (enabled && token && user) {
      const name = user.name || user.email || 'Signed in';
      chip.innerHTML =
        (user.picture ? '<img class="avatar" src="' + escapeAttr(user.picture) + '" alt="" />' : '') +
        '<span class="uname">' + escapeHtml(name) + '</span>' +
        '<button id="btnLogout" class="mini" type="button">Sign out</button>';
      chip.classList.remove('hidden');
      const out = $('btnLogout');
      if (out) out.onclick = logout;
    } else {
      chip.innerHTML = '';
      chip.classList.add('hidden');
    }
  }

  function logout() {
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch {}
    setSession('', null);
    if (enabled) {
      showPaywall();
      renderSignInButton('paywallGsi');
    }
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escapeAttr(s) {
    return escapeHtml(s);
  }

  // ---- init ----
  async function init(base) {
    if (base != null) apiBase = base || '';
    token = (() => {
      try {
        return localStorage.getItem(LS_TOKEN) || '';
      } catch {
        return '';
      }
    })();
    user = readUser();

    if (apiBase) {
      try {
        const r = await fetch(apiBase + '/auth/config', { cache: 'no-store' });
        if (r.ok) {
          const j = await r.json();
          enabled = !!j.enabled;
          googleClientId = j.googleClientId || '';
        }
      } catch {
        enabled = false;
      }
    } else {
      enabled = false;
    }

    initialized = true;

    if (enabled && token) {
      const ok = await validate();
      if (!ok) token = '';
    }

    renderChrome();
    emit();

    if (enabled && !token) {
      showPaywall();
      renderSignInButton('paywallGsi');
    } else {
      hidePaywall();
    }
    return snapshot();
  }

  window.ChronoAuth = {
    init,
    setApiBase(b) {
      apiBase = b || '';
    },
    isEnabled: () => enabled,
    isAuthenticated: () => !!token,
    getUser: () => user,
    getState: snapshot,
    authFetch,
    validate,
    logout,
    showPaywall,
    renderSignInButton,
    onChange(fn) {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
})();
