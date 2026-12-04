'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeVenture, normalizeRevenue, calculateShare, nextStage } = require('../portal/ventureOperator.cjs');

test('normalizes ventures and rejects invalid amounts', () => {
    const venture = normalizeVenture({ name: ' Local Pilot ', niche: 'Dienstleister', targetMarket: 'Deutschland', offer: 'Messbarer Akquise-Pilot', monthlyGoalCents: 100000 });
    assert.equal(venture.name, 'Local Pilot');
    assert.throws(() => normalizeVenture({ ...venture, monthlyGoalCents: 999 }), /Monatsziel/);
    assert.throws(() => normalizeRevenue({ amountCents: 1000, source: 'manual', externalReference: 'x' }), /Umsatzquelle/);
});

test('calculates an exact 30/70 revenue split', () => {
    assert.deepEqual(calculateShare(10001), { grossCents: 10001, platformShareCents: 3000, ownerShareCents: 7001 });
});

test('advances stages only from externally verified revenue state', () => {
    assert.equal(nextStage('validate', 0), 'validate');
    assert.equal(nextStage('validate', 1), 'build');
    assert.equal(nextStage('build', 100000), 'scale');
    assert.equal(nextStage('unknown', 100000), 'paused');
});
