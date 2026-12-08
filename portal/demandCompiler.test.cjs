'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { compileDemand } = require('./demandCompiler.cjs');

test('demand compiler clusters semantically related unmet needs', () => {
    const clusters = compileDemand([
        { id: 1, problem_title: 'Buchhaltung kostet kleine Teams Zeit', problem_description: 'Rechnungen und Belege müssen täglich manuell abgeglichen werden.', category: 'finance', target_market: 'Deutschland', currency: 'EUR', willingness_to_pay_minor: 4900, reservation_minor: 0, urgency: 5, verification_status: 'interviewed' },
        { id: 2, problem_title: 'Zeitverlust bei Rechnungen und Buchhaltung', problem_description: 'Kleine Teams gleichen täglich Rechnungen und Belege manuell ab.', category: 'finance', target_market: 'Deutschland', currency: 'EUR', willingness_to_pay_minor: 9900, reservation_minor: 9900, urgency: 4, verification_status: 'verified' },
    ]);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0].signalCount, 2);
    assert.ok(clusters[0].clusterKey.includes('finance|deutschland|'));
    assert.equal(clusters[0].verifiedReservationMinor, 9900);
    assert.ok(clusters[0].opportunityScore > 0);
});
