const { accountOrigin } = require('./desktop-account.cjs');

function createCharacterSync({ accountCookie, readSnapshot, fetchSync = globalThis.fetch, interval = 15000 }) {
  let session;
  let timer;
  let state = 'disabled';

  function disable() {
    session?.abort.abort();
    session = undefined;
    clearTimeout(timer);
    state = 'disabled';
  }

  async function sendSnapshot(snapshot, cookie, signal) {
    const body = JSON.stringify(snapshot);
    if (Buffer.byteLength(body) > 512 * 1024) return 'too-large';
    const response = await fetchSync(accountOrigin + '/api/sync', {
      method: 'POST', redirect: 'error', body,
      headers: { Cookie: cookie, Origin: accountOrigin, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])
    });
    if (response.status === 401) return 'sign-in';
    if (!response.ok) throw new Error('sync-failed');
    const result = await response.json().catch(() => null);
    return result?.stale ? 'newer-on-account' : 'synced';
  }

  async function syncOnce(signal) {
    const cookie = accountCookie();
    if (!cookie) return 'failed';
    try {
      const result = readSnapshot();
      if (!result?.snapshot) return 'character-unavailable';
      const sent = await sendSnapshot(result.snapshot, cookie, signal);
      return ['synced', 'newer-on-account'].includes(sent) ? 'accepted' : 'failed';
    } catch { return 'failed'; }
  }

  async function sync(current) {
    try {
      const result = readSnapshot(current.stamp);
      if (!result) state = 'no-character';
      else if (result.snapshot) {
        const sent = await sendSnapshot(result.snapshot, accountCookie() ?? '', current.abort.signal);
        if (session !== current) return;
        if (sent === 'sign-in') {
            disable();
            state = 'sign-in';
            return;
        }
        state = sent;
        if (sent !== 'too-large') {
          current.stamp = result.stamp;
          current.acceptedState = sent;
        }
      } else state = current.acceptedState ?? 'synced';
    } catch {
      if (session === current) state = 'failed';
    } finally {
      if (session === current) {
        timer = setTimeout(() => void sync(current), interval);
        timer.unref();
      }
    }
  }

  function enable() {
    if (session) return;
    if (!accountCookie()) {
      state = 'sign-in';
      return;
    }
    session = { abort: new AbortController(), stamp: undefined };
    state = 'syncing';
    void sync(session);
  }

  return { enable, disable, syncOnce, status: () => ({ active: !!session, state }) };
}

module.exports = { createCharacterSync };
