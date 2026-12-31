const NV_TASKS_KEY = 'nvBrowserTasks';
const NV_PENDING_KEY = 'nvPendingBrowserSteps';
const NV_OBSERVATIONS_KEY = 'nvPendingBrowserObservations';
const NV_PAGE_CONTEXT_KEY = 'nvPendingPageContext';

async function getStorage(key, fallback) {
  const result = await chrome.storage.local.get(key);
  return result[key] ?? fallback;
}

async function syncTaskState() {
  try {
    const context = (await chrome.storage.session.get(NV_PAGE_CONTEXT_KEY))[NV_PAGE_CONTEXT_KEY];
    if (context) {
      await chrome.storage.session.remove(NV_PAGE_CONTEXT_KEY);
      if (Number.isFinite(context.preparedAt)
        && Date.now() >= context.preparedAt
        && Date.now() - context.preparedAt < 10 * 60 * 1000
        && /^[a-z0-9.-]{1,253}$/i.test(context.hostname)
        && typeof context.text === 'string'
        && context.text.length <= 6000) {
        window.dispatchEvent(new CustomEvent('naturvitale-page-context', {
          detail: JSON.stringify({ hostname: context.hostname, text: context.text })
        }));
      }
    }

    const csrf = document.cookie.split('; ').find(value => value.startsWith('nv_portal_csrf='))?.slice(15) || '';
    const response = await fetch('/api/workspace/browser/tasks', { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    await chrome.storage.local.set({ [NV_TASKS_KEY]: data.tasks || [] });

    const pending = await getStorage(NV_PENDING_KEY, []);
    const completed = [];
    for (const item of pending) {
      const result = await fetch(`/api/workspace/browser/tasks/${encodeURIComponent(item.taskId)}/advance`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ step: item.step }),
      });
      if (result.ok) completed.push(item);
    }
    if (completed.length) {
      const remaining = pending.filter(item => !completed.includes(item));
      await chrome.storage.local.set({ [NV_PENDING_KEY]: remaining });
      window.dispatchEvent(new CustomEvent('naturvitale-browser-progress', { detail: { completed: completed.length } }));
    }

    const observations = await getStorage(NV_OBSERVATIONS_KEY, []);
    const observed = [];
    for (const item of observations) {
      const result = await fetch(`/api/workspace/browser/tasks/${encodeURIComponent(item.taskId)}/observe`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ hostname: item.hostname, visible: item.visible }),
      });
      if (result.ok) observed.push(item);
    }
    if (observed.length) {
      await chrome.storage.local.set({ [NV_OBSERVATIONS_KEY]: observations.filter(item => !observed.includes(item)) });
      window.dispatchEvent(new CustomEvent('naturvitale-browser-observation', { detail: { observed: observed.length } }));
    }
    document.documentElement.dataset.nvBrowserCompanion = 'ready';
  } catch (_) {
    document.documentElement.dataset.nvBrowserCompanion = 'error';
  }
}

document.documentElement.dataset.nvBrowserCompanion = 'ready';
window.dispatchEvent(new CustomEvent('naturvitale-browser-ready'));
syncTaskState();
setInterval(syncTaskState, 5000);
