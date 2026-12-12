const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const { KillSwitchManager } = require('../dist/kill-switch/manager');

const statusFile = path.join(__dirname, '.kill-switch-status');
after(() => fs.rmSync(statusFile, { force: true }));

test('defaults safely to INACTIVE when no state file exists', () => {
  fs.rmSync(statusFile, { force: true });
  const manager = new KillSwitchManager(statusFile);
  assert.equal(manager.getStatus(), 'INACTIVE');
  assert.equal(manager.isActive(), false);
});

test('persists and reads both kill-switch states', () => {
  const manager = new KillSwitchManager(statusFile);
  manager.setStatus('ACTIVE');
  assert.equal(new KillSwitchManager(statusFile).getStatus(), 'ACTIVE');
  assert.equal(manager.isActive(), true);
  manager.setStatus('INACTIVE');
  assert.equal(manager.isActive(), false);
});

test('runs stop procedures only while active', () => {
  const manager = new KillSwitchManager(statusFile);
  let calls = 0;
  manager.executeStopProcedures = () => { calls += 1; };
  manager.setStatus('INACTIVE');
  assert.equal(manager.checkStatus(), false);
  assert.equal(calls, 0);
  manager.setStatus('ACTIVE');
  assert.equal(manager.checkStatus(), true);
  assert.equal(calls, 1);
});
