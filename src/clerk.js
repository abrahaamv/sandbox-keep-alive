const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/149.0.0.0 Safari/537.36',
  'Accept': '*/*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-Fetch-Site': 'same-site',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
};

function qs(apiVersion) {
  return `__clerk_api_version=${apiVersion}&_clerk_js_version=5.127.0`;
}

function parseSetCookie(cookies, header) {
  if (!header) return;
  const parts = typeof header === 'string' ? [header] : header;
  for (const entry of parts) {
    const eqIdx = entry.indexOf('=');
    if (eqIdx === -1) continue;
    const name = entry.slice(0, eqIdx).trim();
    const semiIdx = entry.indexOf(';', eqIdx);
    const value = semiIdx === -1 ? entry.slice(eqIdx + 1) : entry.slice(eqIdx + 1, semiIdx);
    cookies[name] = value;
  }
}

function cookieString(cookies) {
  return Object.entries(cookies)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

export async function probeClerkUrl(apiVersion) {
  const candidates = [
    'https://clerk.orchids.app',
    'https://accounts.orchids.app',
  ];
  for (const url of candidates) {
    try {
      const res = await fetch(`${url}/v1/environment?${qs(apiVersion)}`, {
        headers: { ...HEADERS, 'Origin': 'https://www.orchids.app', 'Referer': 'https://www.orchids.app/' },
      });
      if (res.ok) return url;
    } catch {}
  }
  return candidates[0];
}

export class ClerkClient {
  constructor({ baseUrl, apiVersion, cookies, email, password }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiVersion = apiVersion;
    this.email = email;
    this.password = password;
    this.sessionId = '';
    this.userId = '';
    this.cookies = { ...cookies };
    this.clientId = '';
  }

  async _raw(method, path, headers, body) {
    const url = `${this.baseUrl}${path}?${qs(this.apiVersion)}`;
    const h = { ...HEADERS, ...headers };
    const cs = cookieString(this.cookies);
    if (cs) h['Cookie'] = cs;
    const res = await fetch(url, { method, headers: h, body });
    parseSetCookie(this.cookies, res.headers.getSetCookie?.() || res.headers.get('set-cookie'));
    const text = await res.text().catch(() => '');
    return { status: res.status, ok: res.ok, body: text };
  }

  async createClient() {
    const r = await this._raw('POST', '/v1/client', {
      'Origin': 'https://accounts.orchids.app',
      'Referer': 'https://accounts.orchids.app/sign-in',
      'Content-Type': 'application/json',
    }, '{}');
    if (!r.ok) throw new Error(`Create client ${r.status}: ${r.body.slice(0, 200)}`);
    try {
      const data = JSON.parse(r.body);
      this.clientId = data.client?.id || data.response?.id || '';
    } catch {}
    return r;
  }

  async signIn() {
    if (!this.cookies.__client) await this.createClient();

    const r = await this._raw('POST', '/v1/client/sign_ins', {
      'Origin': 'https://www.orchids.app',
      'Referer': 'https://www.orchids.app/',
      'Content-Type': 'application/x-www-form-urlencoded',
    }, new URLSearchParams({ strategy: 'password', identifier: this.email, password: this.password }));

    if (!r.ok) throw new Error(`Sign in ${r.status}: ${r.body.slice(0, 200)}`);

    const d = JSON.parse(r.body);
    const resp = d.response || d;
    const sid = resp.created_session_id || d.client?.sessions?.[0]?.id;
    if (sid) this.sessionId = sid;

    const jwt = d.client?.sessions?.[0]?.last_active_token?.jwt;
    if (jwt) {
      try {
        const payload = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
        this.userId = payload.sub || '';
      } catch {}
    }
    return { ...d, jwt };
  }

  async touch() {
    if (!this.sessionId) throw new Error('Not signed in');
    const r = await this._raw('POST', `/v1/client/sessions/${this.sessionId}/touch`, {
      'Origin': 'https://www.orchids.app',
      'Referer': 'https://www.orchids.app/',
      'Content-Type': 'application/x-www-form-urlencoded',
    }, new URLSearchParams({ active_organization_id: '', intent: 'focus' }));
    if (!r.ok) throw new Error(`Touch ${r.status}: ${r.body.slice(0, 200)}`);
    return r;
  }

  async refreshToken() {
    if (!this.sessionId) throw new Error('Not signed in');
    const r = await this._raw('POST', `/v1/client/sessions/${this.sessionId}/tokens`, {
      'Origin': 'https://www.orchids.app',
      'Referer': 'https://www.orchids.app/',
      'Content-Type': 'application/x-www-form-urlencoded',
    }, new URLSearchParams({ organization_id: '' }));
    if (!r.ok) throw new Error(`Token ${r.status}: ${r.body.slice(0, 200)}`);
    const data = JSON.parse(r.body);
    return data.jwt;
  }
}
