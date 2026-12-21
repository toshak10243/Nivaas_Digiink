// Talks to the Node/Postgres server.
let token = (() => {
  try {
    return localStorage.getItem('nv_token') || sessionStorage.getItem('nv_token');
  } catch {
    return null;
  }
})();

let refreshToken = (() => {
  try {
    return localStorage.getItem('nv_refresh_token') || sessionStorage.getItem('nv_refresh_token');
  } catch {
    return null;
  }
})();
let refreshPromise = null;
let sessionVersion = 0;

function assertCurrentSession(version) {
  if (version !== sessionVersion) throw new Error('Session changed. Please try again.');
}

const save = (t, r, replaceSession = true) => {
  if (replaceSession) {
    sessionVersion++;
    refreshPromise = null;
  }
  token = t;
  refreshToken = t ? r || refreshToken : null;
  try {
    if (t) {
      localStorage.setItem('nv_token', t);
      if (r) {
        localStorage.setItem('nv_refresh_token', r);
      }
      sessionStorage.removeItem('nv_token');
      sessionStorage.removeItem('nv_refresh_token');
    } else {
      localStorage.removeItem('nv_token');
      localStorage.removeItem('nv_refresh_token');
      sessionStorage.removeItem('nv_token');
      sessionStorage.removeItem('nv_refresh_token');
    }
  } catch {
    try {
      if (t) {
        sessionStorage.setItem('nv_token', t);
        if (r) sessionStorage.setItem('nv_refresh_token', r);
      } else {
        sessionStorage.removeItem('nv_token');
        sessionStorage.removeItem('nv_refresh_token');
      }
    } catch {
      /* private mode */
    }
  }
};

async function send(method, path, body, accessToken = token) {
  const isForm = body instanceof FormData;
  return fetch(path, {
    method,
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(body && !isForm ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
}

async function refreshAccessToken() {
  if (!refreshToken) return null;
  if (!refreshPromise) {
    const version = sessionVersion;
    const credential = refreshToken;
    refreshPromise = (async () => {
      const response = await fetch('/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: credential }),
      });
      const data = await response.json().catch(() => ({}));
      assertCurrentSession(version);
      if (response.status === 401 || response.status === 403) return null;
      if (!response.ok || !data.token || !data.refreshToken)
        throw new Error('Unable to renew your session right now. Please try again.');
      save(data.token, data.refreshToken, false);
      return data.token;
    })();
  }
  const pending = refreshPromise;
  try {
    return await pending;
  } finally {
    if (refreshPromise === pending) refreshPromise = null;
  }
}

async function req(method, path, body, responseType) {
  const version = sessionVersion;
  const requestToken = token;
  let res = await send(method, path, body);
  assertCurrentSession(version);
  if (res.status === 401 && path.startsWith('/api') && refreshToken) {
    // Another concurrent request may already have completed the refresh.
    const renewedToken = token !== requestToken ? token : await refreshAccessToken();
    assertCurrentSession(version);
    if (renewedToken) res = await send(method, path, body, renewedToken);
  }
  assertCurrentSession(version);
  if (res.status === 401 && path.startsWith('/api')) {
    save(null);
    try {
      sessionStorage.setItem('nivaas_session_expired', 'Session expired. Please log in again.');
    } catch {}
    window.dispatchEvent(
      new CustomEvent('nivaas:session-expired', {
        detail: { message: 'Session expired. Please log in again.' },
      }),
    );
  }
  if (res.status === 204) return null;
  if (res.ok && responseType === 'blob') {
    const blob = await res.blob();
    assertCurrentSession(version);
    return blob;
  }
  const data = await res.json().catch(() => ({}));
  // The 401 branch above intentionally ends the current session.
  if (res.status !== 401) assertCurrentSession(version);
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

export const realApi = {
  mode: 'real',
  isLoggedIn: () => !!token,
  async login(email, password) {
    const r = await req('POST', '/auth/login', { email, password });
    save(r.token, r.refreshToken);
    return r.user;
  },
  async setup(body) {
    const r = await req('POST', '/auth/setup', body);
    save(r.token, r.refreshToken);
    return r.user;
  },
  logout: () => save(null),
  get: (p) => req('GET', p),
  getBlob: (p) => req('GET', p, undefined, 'blob'),
  post: (p, b) => req('POST', p, b),
  put: (p, b) => req('PUT', p, b),
  patch: (p, b) => req('PATCH', p, b),
  del: (p) => req('DELETE', p),
  media: (url) => url,
  shareUrl: (token) => `${location.origin}/s/${token}`,
};

export default realApi;
