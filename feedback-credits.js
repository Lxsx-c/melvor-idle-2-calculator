let feedbackCredits;
let feedbackCreditsRequest;
let feedbackCreditsChecked = 0;
let feedbackCreditsUnavailable = false;
let feedbackCreditsSession = 0;

function renderFeedbackCredits() {
  const list = byId('feedbackCreditsList');
  list.replaceChildren(...(feedbackCredits ?? []).map(({ name, entries }) => {
    const card = create('li', undefined, 'credits-card');
    const initial = create('span', name ? Array.from(name.trim())[0]?.toUpperCase() : '♡', 'credits-initial');
    initial.setAttribute('aria-hidden', 'true');
    const content = create('div');
    content.append(create('strong', name ?? t('匿名反馈')));
    for (const { note, received, fixedVersion } of entries) {
      const summary = note?.[uiLanguage] ?? (uiLanguage === 'zh-Hant' && note?.zh
        ? traditionalText(note.zh) : note?.zh ?? note?.en);
      const date = new Date(received);
      const entry = create('div', undefined, 'credits-entry');
      entry.append(create('p', summary, 'muted'));
      const time = Number.isFinite(received) ? t('反馈于 {time}', {
        time: date.toLocaleString(uiLocale(), { dateStyle: 'short', timeStyle: 'short' })
      }) : '';
      const version = fixedVersion ? t('修复于 v{version}', { version: fixedVersion }) : t('待发布');
      entry.append(create('small', [time, version].filter(Boolean).join(' · ')));
      content.append(entry);
    }
    card.append(initial, content);
    return card;
  }));
  list.hidden = !feedbackCredits?.length;
  const status = byId('feedbackCreditsEmpty');
  status.hidden = !list.hidden;
  status.textContent = t(feedbackCredits ? '名单将在确认后更新' : feedbackCreditsUnavailable
    ? '暂时无法读取鸣谢名单' : '正在读取鸣谢名单…');
}

function setFeedbackCredits(data) {
  const changed = Boolean(feedbackCredits) !== Boolean(data);
  feedbackCredits = data;
  byId('feedbackCreditsLink').hidden = !data;
  renderFeedbackCredits();
  if (changed && location.hash === '#feedback-credits') window.dispatchEvent(new Event('feedback-credits-access'));
}

function refreshFeedbackCredits(force = false) {
  if (!force && (document.hidden || byId('feedbackCreditsPage').hidden ||
      Date.now() - feedbackCreditsChecked < 5000)) return;
  if (feedbackCreditsRequest) return;
  feedbackCreditsChecked = Date.now();
  const session = feedbackCreditsSession;
  feedbackCreditsRequest = fetch(window.calculatorWeb ? 'api/feedback-credits' : 'feedback-credits', {
    cache: 'no-store', credentials: window.calculatorWeb ? 'same-origin' : 'omit', signal: AbortSignal.timeout(10000)
  }).then(async response => {
    if (session !== feedbackCreditsSession) return;
    if (response.status === 401 || response.status === 403) {
      setFeedbackCredits(undefined);
      return;
    }
    if (!response.ok) throw Error('unavailable');
    const { credits } = await response.json();
    if (!Array.isArray(credits)) throw Error('invalid');
    if (session !== feedbackCreditsSession) return;
    feedbackCreditsUnavailable = false;
    setFeedbackCredits(credits.filter(row => (typeof row?.name === 'string' || row?.name === null) &&
      Array.isArray(row.entries) && row.entries.length));
  }).catch(() => {
    if (session === feedbackCreditsSession) feedbackCreditsUnavailable = true;
  }).finally(() => {
    if (session === feedbackCreditsSession) {
      feedbackCreditsRequest = undefined;
      renderFeedbackCredits();
    }
  });
}

setInterval(refreshFeedbackCredits, 60000);
document.addEventListener('visibilitychange', () => refreshFeedbackCredits());
window.addEventListener('online', () => refreshFeedbackCredits(true));
function feedbackCreditsAccountChanged() {
  feedbackCreditsSession++;
  feedbackCreditsRequest = undefined;
  setFeedbackCredits(undefined);
  void refreshFeedbackCredits(true);
}
window.addEventListener('melvor2-feedback-account-change', feedbackCreditsAccountChanged);
window.addEventListener('storage', event => {
  if (event.key === 'melvor2-feedback-account-change') feedbackCreditsAccountChanged();
});
