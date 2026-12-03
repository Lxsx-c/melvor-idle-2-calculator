const accountOrigin = 'https://melvor2calc.pages.dev';
const sessionCookie = '__Secure-melvor2calc.session_token';
const bodyLimit = 8192;
const actions = new Map([
  ['GET session', 'get-session'],
  ['POST restore', 'get-session'],
  ['POST login', 'sign-in/username'],
  ['POST register', 'sign-up/username'],
  ['POST claim', 'claim-username'],
  ['POST logout', 'sign-out'],
  ['GET preferences', 'preferences'],
  ['POST preferences', 'preferences']
]);

async function readAccountJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? '')) return;
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > bodyLimit) {
      request.resume();
      return;
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return; }
}

async function accountFields(request, route) {
  const fields = await readAccountJson(request);
  const body = validatedFields(fields, route);
  return body && { body, remember: fields.remember === true };
}

function validatedFields(fields, route) {
  const username = typeof fields?.username === 'string' ? fields.username.trim() : '';
  if (!username || username.length > 254) return;
  if (route === 'claim') return { username };
  const password = fields?.password;
  if (typeof password !== 'string' || !password.length || password.length > 128 || route === 'register' && password.length < 8) return;
  return route === 'login' && username.includes('@') ? { email: username, password } : { username, password };
}

function createDesktopAccount(fetchAccount = globalThis.fetch, onAccountChange = () => {}, credentials) {
  let cookie;
  let pending = false;
  let autoRestore = true;
  async function revokeSession(session, attempt = 0) {
    if (cookie === session) return;
    try {
      const response = await fetchAccount(accountOrigin + '/api/auth/sign-out', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Cookie: session, Origin: accountOrigin, 'Content-Type': 'application/json' }, body: '{}'
      });
      if (response.ok || response.status === 401) return;
    } catch { /* The local session has already been cleared. */ }
    if (attempt < 7) setTimeout(() => void revokeSession(session, attempt + 1), Math.min(60000, 5000 * 2 ** attempt)).unref();
  }

  async function handleAccount(route, host, request, response, json) {
    let remoteRoute = actions.get(request.method + ' ' + route);
    if (!remoteRoute) return json(response, { error: 'not-found' }, 404);
    const origin = 'http://' + host;
    if (request.headers['x-calculator-account'] !== '1' ||
        (request.method === 'POST' || request.headers.origin) && request.headers.origin !== origin) {
      return json(response, { error: 'origin' }, 403);
    }
    if (pending) return json(response, { error: 'busy' }, 429);
    if (!cookie && route === 'session') return json(response, { user: null });
    if (route === 'logout') {
      request.resume();
      const session = cookie;
      cookie = undefined;
      autoRestore = false;
      onAccountChange();
      if (session) void revokeSession(session);
      pending = true;
      try {
        await credentials?.clear();
        return json(response, { ok: true });
      } catch {
        return json(response, { ok: true, credentialWarning: 'clear-failed' });
      } finally { pending = false; }
    }
    if (route === 'preferences') {
      const session = cookie;
      if (!session) return json(response, { error: 'sign-in' }, 401);
      try {
        const body = request.method === 'POST' ? await readAccountJson(request) : undefined;
        if (request.method === 'POST' && !body) return json(response, { error: 'invalid' }, 400);
        if (cookie !== session) return json(response, { error: 'sign-in' }, 401);
        const upstream = await fetchAccount(accountOrigin + '/api/preferences', {
          method: request.method,
          headers: { Cookie: session, ...(body ? { Origin: accountOrigin, 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(10000)
        });
        const result = await upstream.json().catch(() => null);
        if (cookie !== session) return json(response, { error: 'sign-in' }, 401);
        if (!upstream.ok) return json(response, { error: 'preferences-unavailable' }, upstream.status);
        return json(response, { account: result?.account, settings: result?.settings ?? {} });
      } catch {
        return json(response, { error: 'unavailable' }, 503);
      }
    }

    pending = true;
    try {
      let body;
      let remember = false;
      let restoring = false;
      if (['login', 'register', 'claim'].includes(route)) {
        const fields = await accountFields(request, route);
        if (!fields) return json(response, { error: 'invalid' }, 400);
        ({ body, remember } = fields);
        if (route === 'login' && body.email) remoteRoute = 'sign-in/email';
      }
      if (route === 'restore') request.resume();
      if (!cookie && route === 'restore') {
        if (!autoRestore) return json(response, { user: null });
        try { body = validatedFields(await credentials?.read(), 'login'); }
        catch { return json(response, { user: null, credentialWarning: 'read-failed' }); }
        if (!body) return json(response, { user: null });
        restoring = true;
        remoteRoute = body.email ? 'sign-in/email' : 'sign-in/username';
      }
      const upstream = await fetchAccount(accountOrigin + '/api/auth/' + remoteRoute, {
        method: restoring ? 'POST' : route === 'restore' ? 'GET' : request.method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body ? { Origin: accountOrigin, 'Content-Type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(10000)
      });
      const data = await upstream.json().catch(() => null);
      if (!upstream.ok) {
        if (restoring && [400, 401].includes(upstream.status)) {
          autoRestore = false;
          try { await credentials.clear(); }
          catch { return json(response, { user: null, credentialWarning: 'clear-failed' }); }
          return json(response, { user: null, credentialWarning: 'sign-in-required' });
        }
        if (upstream.status === 401 && route !== 'login' && route !== 'register') {
          onAccountChange();
          cookie = undefined;
        }
        return json(response, { code: typeof data?.code === 'string' ? data.code : undefined }, upstream.status);
      }
      if (data === null && route !== 'session') return json(response, { error: 'unavailable' }, 503);
      const setCookie = upstream.headers.get('set-cookie') ?? '';
      const session = setCookie.split(/,(?=\s*[^;,=\s]+=)/).map(part => part.trim().split(';')[0])
        .find(pair => pair.startsWith(sessionCookie + '='));
      if (session) cookie = session.length > sessionCookie.length + 1 ? session : undefined;
      const user = data?.user;
      if (!user) {
        if (cookie) onAccountChange();
        cookie = undefined;
      }
      if ((restoring || route !== 'session') && (!cookie || !user)) {
        return json(response, { error: 'unavailable' }, 503);
      }
      let credentialWarning;
      if (route === 'login' || route === 'register') {
        onAccountChange();
        try {
          if (remember && credentials) await credentials.save({ username: body.email ?? body.username, password: body.password });
          else if (remember) credentialWarning = 'save-failed';
          else await credentials?.clear();
        } catch { credentialWarning = remember ? 'save-failed' : 'clear-failed'; }
      }
      return json(response, { user: user ? { username: user.username ?? null, name: user.name } : null, credentialWarning });
    } catch {
      return json(response, { error: 'unavailable' }, 503);
    } finally {
      pending = false;
    }
  }
  handleAccount.cookie = () => cookie;
  return handleAccount;
}

module.exports = { accountOrigin, createDesktopAccount, readAccountJson };
