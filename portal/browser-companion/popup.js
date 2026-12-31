'use strict';

const domainLabel = document.getElementById('domain');
const readButton = document.getElementById('read-page');
const useContextButton = document.getElementById('use-context');
const message = document.getElementById('message');
const pageText = document.getElementById('page-text');
const approvedUrlInput = document.getElementById('approved-url');

async function activeHttpsTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url) return null;
  const url = new URL(tab.url);
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || !hostname.includes('.') || url.username || url.password
    || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
    || hostname.endsWith('.internal') || hostname.endsWith('.test') || hostname.endsWith('.example')
    || hostname.endsWith('.invalid') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')) return null;
  return { id: tab.id, hostname: url.hostname, origin: url.origin };
}

function matchesApprovedOrigin(tab, value) {
  try {
    const approved = new URL(value);
    return approved.protocol === 'https:' && !approved.username && !approved.password && approved.origin === tab.origin;
  } catch {
    return false;
  }
}

async function init() {
  try {
    await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' });
    const tab = await activeHttpsTab();
    if (!tab) {
      domainLabel.textContent = 'Öffne zuerst eine HTTPS-Website.';
      return;
    }
    domainLabel.textContent = `Aktive Website: ${tab.hostname}`;
    approvedUrlInput.addEventListener('input', async () => {
      const active = await activeHttpsTab();
      readButton.disabled = !active || !matchesApprovedOrigin(active, approvedUrlInput.value);
      message.textContent = readButton.disabled ? 'Die Adresse muss eine HTTPS-Adresse derselben aktiven Website sein.' : '';
    });
  } catch {
    domainLabel.textContent = 'Die aktive Website konnte nicht geprüft werden.';
  }
}

readButton.addEventListener('click', async () => {
  readButton.disabled = true;
  message.className = '';
  message.textContent = '';
  pageText.hidden = true;
  try {
    const tab = await activeHttpsTab();
    if (!tab) throw new Error('Diese Seite ist keine öffentliche HTTPS-Website.');
    if (!matchesApprovedOrigin(tab, approvedUrlInput.value)) throw new Error('Die aktive Website stimmt nicht mit deiner freigegebenen Adresse überein.');
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const blocked = 'input, textarea, select, button, script, style, noscript, iframe, [contenteditable="true"], [autocomplete], [data-sensitive]';
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const lines = [];
        let node;
        while ((node = walker.nextNode()) && lines.join('\n').length < 6000) {
          const parent = node.parentElement;
          if (!parent || parent.closest(blocked)) continue;
          const style = getComputedStyle(parent);
          if (style.display === 'none' || style.visibility === 'hidden' || !parent.getClientRects().length) continue;
          const text = node.nodeValue.replace(/\s+/g, ' ').trim();
          if (text) lines.push(text);
        }
        return lines.join('\n').slice(0, 6000);
      }
    });
    pageText.textContent = result || 'Auf der sichtbaren Seite wurde kein Text gefunden.';
    pageText.hidden = false;
    useContextButton.hidden = !result;
    message.textContent = 'Nur lokal in diesem Popup angezeigt. Schließe das Popup, um den Inhalt zu verwerfen.';
  } catch (error) {
    message.className = 'error';
    message.textContent = error.message || 'Der sichtbare Text konnte nicht gelesen werden.';
  } finally {
    readButton.disabled = false;
  }
});

useContextButton.addEventListener('click', async () => {
  const tab = await activeHttpsTab();
  if (!tab || !matchesApprovedOrigin(tab, approvedUrlInput.value)) {
    message.className = 'error';
    message.textContent = 'Die aktive Website stimmt nicht mehr mit deiner freigegebenen Adresse überein.';
    useContextButton.disabled = true;
    return;
  }
  try {
    await chrome.storage.session.set({
      nvPendingPageContext: {
        hostname: tab.hostname,
        text: pageText.textContent.slice(0, 6000),
        preparedAt: Date.now()
      }
    });
    message.className = '';
    message.textContent = 'Lokal übernommen. Öffne das NaturVitale-Dashboard; der Text wird nicht gesendet, bis du den Auftrag dort abschickst.';
    useContextButton.disabled = true;
  } catch {
    message.className = 'error';
    message.textContent = 'Der Text konnte nicht lokal übernommen werden.';
  }
});

init();
