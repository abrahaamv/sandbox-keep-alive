const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/149.0.0.0 Safari/537.36',
  'Accept': 'application/json',
  'Accept-Language': 'en-US,en;q=0.9',
  'Origin': 'https://www.orchids.app',
  'Referer': 'https://www.orchids.app/',
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Dest': 'empty',
};

export class SandboxClient {
  constructor({ apiUrl, projectId, sandboxId, template }) {
    this.apiUrl = apiUrl.replace(/\/$/, '');
    this.projectId = projectId || '';
    this.sandboxId = sandboxId || '';
    this.template = template || 'any';
    this._jwt = '';
  }

  setJWT(token) {
    this._jwt = token;
  }

  _authHeaders() {
    return {
      ...HEADERS,
      'Authorization': `Bearer ${this._jwt}`,
    };
  }

  async createProject(name, userId) {
    const body = { name };
    if (userId) body.userId = userId;
    const res = await fetch(`${this.apiUrl}/projects/create-with-name`, {
      method: 'POST',
      headers: { ...this._authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 401) return { __expired: true };
    if (!res.ok) throw new Error(`Create project ${res.status}`);
    const data = await res.json();
    this.projectId = data.id || data.projectId || data.project?.id || '';
    this.sandboxId = this.sandboxId || data.sandboxId || data.sandbox?.id || data.workspaceId || data.workspace?.id || '';
    return data;
  }

  async getCodebaseManifest(sandboxId) {
    const sid = sandboxId || this.sandboxId;
    if (!sid) throw new Error('sandboxId required');
    const res = await fetch(`${this.apiUrl}/sandbox/get-codebase-manifest`, {
      method: 'POST',
      headers: { ...this._authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ sandboxId: sid }),
    });
    if (res.status === 401) return { __expired: true };
    if (!res.ok) throw new Error(`Manifest ${res.status}`);
    return res.json();
  }

  async navigateToProject(webUrl, cookieStr) {
    const url = `${webUrl}/projects/${this.projectId}?_rsc=nav`;
    const res = await fetch(url, {
      headers: {
        ...HEADERS,
        'Accept': '*/*',
        'Cookie': cookieStr,
        'rsc': '1',
        'next-url': '/',
        'Referer': `${webUrl}/`,
      },
    });
    if (!res.ok) throw new Error(`RSC nav ${res.status}`);
    const text = await res.text();
    const m = text.match(/sandboxId":"([^"]+)"/);
    if (m) this.sandboxId = m[1];
    return this.sandboxId || '';
  }

  async startCodeServer(sandboxId) {
    const sid = sandboxId || this.sandboxId;
    if (!sid) throw new Error('sandboxId required');
    const res = await fetch(`${this.apiUrl}/sandbox/code-server/start`, {
      method: 'POST',
      headers: { ...this._authHeaders(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ sandboxId: sid, projectId: this.projectId }),
    });
    if (res.status === 401) return { __expired: true };
    if (!res.ok) throw new Error(`Code-server ${res.status}`);
    return res.json();
  }

  async pollPorts(sandboxId) {
    const sid = sandboxId || this.sandboxId;
    if (!sid) throw new Error('sandboxId required');
    const res = await fetch(`${this.apiUrl}/sandbox/listening-ports/${sid}`, {
      headers: this._authHeaders(),
    });
    if (res.status === 401) return { __expired: true };
    if (!res.ok) throw new Error(`Poll ${res.status}`);
    return res.json();
  }

  async connectSSE(onEvent, onError) {
    const url = `${this.apiUrl}/sandbox/sse/sandbox-status/${this.sandboxId}?projectId=${this.projectId}&template=${this.template}`;
    const res = await fetch(url, {
      headers: {
        ...this._authHeaders(),
        'Accept': 'text/event-stream',
        'Cache-Control': 'no-cache',
      },
    });
    if (res.status === 401) {
      onError?.('token_expired');
      return;
    }
    if (!res.ok) {
      onError?.(`http_${res.status}`);
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      let result;
      try {
        result = await reader.read();
      } catch (err) {
        onError?.(err.message || 'read_error');
        return;
      }
      const { done, value } = result;
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parts = buffer.split('\n');
      buffer = parts.pop() || '';
      for (const line of parts) {
        if (line.startsWith('data: ')) {
          onEvent?.(line.slice(6));
        }
      }
    }
  }
}
