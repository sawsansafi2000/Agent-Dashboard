const NV_TASKS_KEY = 'nvBrowserTasks';
const NV_PENDING_KEY = 'nvPendingBrowserSteps';
const platformForHost = host => {
  if (host.endsWith('youtube.com')) return 'youtube';
  if (host.endsWith('tiktok.com')) return 'tiktok';
  if (host.endsWith('instagram.com')) return 'instagram';
  if (host.endsWith('facebook.com')) return 'facebook';
  if (host.endsWith('x.com') || host.endsWith('twitter.com')) return 'x';
  return null;
};

async function showGuide() {
  if (document.getElementById('naturvitale-browser-guide')) return;
  const platform = platformForHost(location.hostname.toLowerCase());
  if (!platform) return;
  const { [NV_TASKS_KEY]: tasks = [] } = await chrome.storage.local.get(NV_TASKS_KEY);
  const task = tasks.find(item => item.platform === platform && item.status === 'waiting_user');
  if (!task) return;

  const step = task.steps.find(item => item.key === task.currentStep);
  const panel = document.createElement('aside');
  panel.id = 'naturvitale-browser-guide';
  panel.innerHTML = `
    <strong>NaturVitale Setup-Agent</strong>
    <p></p>
    <small>Login, MFA und CAPTCHA bleiben in deinem Browser. Die Erweiterung liest keine Passwörter, Cookies oder Seiteninhalte aus.</small>
    <button type="button">Schritt selbst bestätigen</button>
  `;
  panel.querySelector('p').textContent = `${step?.label || 'Nächster Schritt'}: ${task.goal}`;
  panel.querySelector('button').addEventListener('click', async () => {
    const { [NV_PENDING_KEY]: pending = [] } = await chrome.storage.local.get(NV_PENDING_KEY);
    const duplicate = pending.some(item => item.taskId === task.id && item.step === task.currentStep);
    if (!duplicate) pending.push({ taskId: task.id, step: task.currentStep, confirmedAt: Date.now() });
    await chrome.storage.local.set({ [NV_PENDING_KEY]: pending });
    panel.querySelector('button').disabled = true;
    panel.querySelector('button').textContent = 'Bestätigt – zurück zum Dashboard';
  });
  document.body.appendChild(panel);
}

showGuide();
