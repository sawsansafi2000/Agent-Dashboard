'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { systemReadiness } = require('../src/systemReadiness.cjs');

test('system readiness reports configuration without exposing secret values', () => {
    const report = systemReadiness({
        STRIPE_SECRET_KEY: 'sk_test_example',
        STRIPE_WEBHOOK_SECRET: 'whsec_example',
        STRIPE_PRODUCT_CATALOG: JSON.stringify([{ id: 'test', unitAmountCents: 100 }]),
        BREVO_API_KEY: '',
        SENDER_EMAIL: 'sender@example.com',
        SENDER_NAME: 'Example',
        ADMIN_DEV_USERNAME: 'admin',
        ADMIN_DEV_PASSWORD: 'long separate password',
        ALLOW_GIT_PUSH: 'false',
        ADMIN_DEV_WRITE_ENABLED: 'false',
        GITHUB_PROMOTION_ENABLED: 'true',
        GITHUB_AUTOMATION_TOKEN: 'test-token',
        GITHUB_BRANCH_PROTECTION_VERIFIED: 'true',
    });
    const stripe = report.checks.find(check => check.id === 'stripe');
    const email = report.checks.find(check => check.id === 'email');
    assert.equal(stripe.ready, true);
    assert.equal(email.ready, false);
    assert.equal(report.checks.find(check => check.id === 'admin-dev').ready, true);
    assert.equal(report.checks.find(check => check.id === 'video-generation').ready, false);
    const serialized = JSON.stringify(report);
    assert.doesNotMatch(serialized, /sk_test_example|whsec_example|long separate password/);
    assert.ok(report.summary.externalApprovalRequired.length >= 5);
});

test('system readiness accepts live restricted Stripe keys', () => {
    const report = systemReadiness({
        STRIPE_SECRET_KEY: 'rk_live_example',
        STRIPE_WEBHOOK_SECRET: 'whsec_example',
        STRIPE_PRODUCT_CATALOG: JSON.stringify([{ id: 'starter_monthly', unitAmountCents: 499 }]),
    });
    assert.equal(report.checks.find(check => check.id === 'stripe').ready, true);
});
