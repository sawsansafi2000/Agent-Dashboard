'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { planUniversalTask } = require('./universalAgent.cjs');

test('universal agent plans a child series, project and approved browser flow', () => {
    const plan = planUniversalTask('Entwickle die sichere Kinderserie Sternenfreunde, lege das Projekt an und richte YouTube ein.');
    assert.deepEqual(plan.actions.map(action => action.type), ['series', 'workspace', 'browser']);
    assert.match(plan.actions[0].topic, /^Sternenfreunde:/);
    assert.equal(plan.actions[1].name, 'Sternenfreunde – Produktionsprojekt');
    assert.equal(plan.actions[2].platform, 'youtube');
    assert.equal(plan.actions[2].requiresApproval, true);
    assert.match(plan.actions[2].description, /Passwörter und Cookies/);
});

test('universal agent always chooses a safe local workspace for generic goals', () => {
    const plan = planUniversalTask('Hilf mir, meine vorhandene Geschäftsidee systematisch zu verbessern.');
    assert.equal(plan.actions.length, 1);
    assert.equal(plan.actions[0].type, 'workspace');
});

test('universal agent validates prompt length', () => {
    assert.throws(() => planUniversalTask('kurz'), /zwischen 8 und 4000/);
});
