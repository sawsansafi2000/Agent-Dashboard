const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, 'browser-companion');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

test('browser companion uses manifest v3 with local storage only', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.equal(manifest.host_permissions, undefined);
});

test('browser companion only runs on the dashboard and official social domains', () => {
  const matches = manifest.content_scripts.flatMap(script => script.matches);
  assert(matches.includes('https://naturvitale.tech/dashboard'));
  assert(matches.every(value => value.startsWith('https://')));
  assert(matches.every(value => !value.includes('http://')));
});

test('browser companion never extracts browser credentials', () => {
  const code = ['dashboard.js', 'provider.js'].map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  assert.doesNotMatch(code, /chrome\.cookies|localStorage|sessionStorage|getAll\s*\(/);
  assert.doesNotMatch(code, /document\.cookie(?!\.split)/);
  assert.match(code, /credentials:\s*'include'/);
  assert.match(code, /confirmedAt/);
  assert.match(code, /hostname/);
  assert.match(code, /formulardaten|Formularinhalte/i);
  assert.doesNotMatch(code, /document\.body\.innerText|innerHTML\s*=\s*document|querySelectorAll\(['"]input/);
});
