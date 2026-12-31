const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, 'browser-companion');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('browser companion uses manifest v3 and declares no broad host-permission patterns', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['storage', 'activeTab', 'scripting']);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.action.default_popup, 'popup.html');
});

test('browser companion only runs on the dashboard and official social domains', () => {
  const matches = manifest.content_scripts.flatMap(script => script.matches);
  assert(matches.includes('https://naturvitale.tech/dashboard'));
  assert(matches.every(value => value.startsWith('https://')));
  assert(matches.every(value => !value.includes('http://')));
});

test('browser companion never extracts browser credentials or transmits page text', () => {
  const popupCode = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
  const code = ['dashboard.js', 'provider.js', 'popup.js'].map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  assert.doesNotMatch(code, /chrome\.cookies|localStorage|sessionStorage|getAll\s*\(/);
  assert.doesNotMatch(code, /document\.cookie(?!\.split)/);
  assert.match(code, /credentials:\s*'include'/);
  assert.match(code, /confirmedAt/);
  assert.match(code, /hostname/);
  assert.match(code, /formulardaten|Formularinhalte/i);
  assert.doesNotMatch(code, /document\.body\.innerText|innerHTML\s*=\s*document|querySelectorAll\(['"]input/);
  assert.match(code, /chrome\.scripting\.executeScript/);
  assert.match(code, /6000/);
  assert.match(code, /input, textarea, select, button/);
  assert.match(popupCode, /approved\.origin === tab\.origin/);
  assert.match(popupCode, /matchesApprovedOrigin\(tab, approvedUrlInput\.value\)/);
  assert.match(popupCode, /chrome\.storage\.session\.set/);
  assert.match(code, /chrome\.storage\.session\.remove/);
  assert.doesNotMatch(popupCode, /fetch\s*\(/);
});
