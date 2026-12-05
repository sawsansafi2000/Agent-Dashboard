const NV_TASKS_KEY = 'nvBrowserTasks';
const NV_PENDING_KEY = 'nvPendingBrowserSteps';

async function getStorage(key, fallback) {
  const result = await chrome.storage.local.get(key);
  return result[key] ?? fallback;
}

async function syncTaskState() {
  try {
    const response = await fetch('/api/workspace/browser/tasks', { credentials: 'include', cache: 'no-store' });
    if (!response.ok) return;
    const data = await response.json();
    await chrome.storage.local.set({ [NV_TASKS_KEY]: data.tasks || [] });

    const pending = await getStorage(NV_PENDING_KEY, []);
    if (!pending.length) return;
    const completed = [];
    for (const item of pending) {
      const result = await fetch(`/api/workspace/browser/tasks/${encodeURIComponent(item.taskId)}/advance`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ step: item.step }),
      });
      if (result.ok) completed.push(item);
    }
    if (completed.length) {
      const remaining = pending.filter(item => !completed.includes(item));
      await chrome.storage.local.set({ [NV_PENDING_KEY]: remaining });
      window.dispatchEvent(new CustomEvent('naturvitale-browser-progress', { detail: { completed: completed.length } }));
    }
  } catch (_) {
    document.documentElement.dataset.nvBrowserCompanion = 'error';
  }
}

document.documentElement.dataset.nvBrowserCompanion = 'ready';
syncTaskState();
setInterval(syncTaskState, 5000);
