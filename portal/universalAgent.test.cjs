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
    assert.match(plan.actions[2].description, /Passwörter, Cookies, Tokens, MFA und CAPTCHA/);
});

test('universal agent always chooses a safe local workspace for generic goals', () => {
    const plan = planUniversalTask('Hilf mir, meine vorhandene Geschäftsidee systematisch zu verbessern.');
    assert.equal(plan.actions.length, 1);
    assert.equal(plan.actions[0].type, 'workspace');
});

test('universal agent validates prompt length', () => {
    assert.throws(() => planUniversalTask('kurz'), /zwischen 8 und 4000/);
});

test('universal agent opens only a user-provided public HTTPS address and drops query data', () => {
    const plan = planUniversalTask('Bitte prüfe diese Seite: https://example.com/angebot?token=private#konto');
    const browser = plan.actions.find(action => action.type === 'browser');
    assert.equal(browser.platform, 'web');
    assert.equal(browser.url, 'https://example.com/angebot');
    assert.doesNotMatch(plan.prompt, /private|token=/);
});

test('universal agent rejects unsafe or ambiguous browser addresses', () => {
    assert.throws(() => planUniversalTask('Öffne bitte http://example.com'), /öffentliche HTTPS-Website/);
    assert.throws(() => planUniversalTask('Öffne https://localhost/path'), /öffentliche HTTPS-Website/);
    assert.throws(() => planUniversalTask('Öffne https://127.0.0.1/admin'), /öffentliche HTTPS-Website/);
    assert.throws(() => planUniversalTask('Öffne https://user:secret@example.com'), /öffentliche HTTPS-Website/);
    assert.throws(() => planUniversalTask('Vergleiche https://example.com/a und https://example.org/b'), /nur eine Website-Adresse/);
    const mismatchedPlatform = planUniversalTask('Bitte prüfe YouTube und diese Seite https://example.com');
    assert.equal(mismatchedPlatform.actions.find(action => action.type === 'browser').platform, 'web');
});

test('universal agent creates a bounded idea draft from one short request', () => {
    const plan = planUniversalTask('Hilf mir, eine Geschäftsidee für digitale Angebote im Handwerk zu entwickeln.');
    const idea = plan.actions.find(action => action.type === 'idea');
    assert.equal(idea.requiresApproval, false);
    assert.equal(idea.input.industry, 'craft');
    assert.equal(idea.input.currency, 'EUR');
    assert.match(idea.description, /Platzhalter/);
});
