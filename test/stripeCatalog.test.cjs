'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { getStripeProducts } = require('../src/stripeCatalog.cjs');

test('accepts 4.99 EUR monthly starter products', () => {
    process.env.STRIPE_PRODUCT_CATALOG = JSON.stringify([{
        id: 'starter_monthly',
        name: 'Starter',
        unitAmountCents: 499,
        recurringInterval: 'month',
    }]);
    const products = getStripeProducts();
    assert.equal(products[0].unitAmountCents, 499);
});

test('rejects prices below 4.99 EUR', () => {
    process.env.STRIPE_PRODUCT_CATALOG = JSON.stringify([{
        id: 'invalid_price',
        name: 'Invalid',
        unitAmountCents: 498,
    }]);
    assert.throws(() => getStripeProducts(), /4,99/);
});

test('keeps Agent Firewall, Evidence Layer and Trust Suite billing contracts separate', () => {
    process.env.STRIPE_PRODUCT_CATALOG = JSON.stringify([
        {
            id: 'agent_firewall_monthly',
            name: 'Agent-Firewall',
            unitAmountCents: 2900,
            recurringInterval: 'month',
            productDomain: 'agent_firewall',
            stripeProductId: 'prod_firewall',
            stripePriceId: 'price_firewall',
        },
        {
            id: 'evidence_layer_monthly',
            name: 'Evidence & Dispute Layer',
            unitAmountCents: 4900,
            recurringInterval: 'month',
            productDomain: 'evidence_layer',
            stripeProductId: 'prod_evidence',
            stripePriceId: 'price_evidence',
        },
        {
            id: 'trust_suite_monthly',
            name: 'Trust Suite',
            unitAmountCents: 6900,
            recurringInterval: 'month',
            productDomain: 'trust_suite',
            stripeProductId: 'prod_trust',
            stripePriceId: 'price_trust',
        },
    ]);
    const products = getStripeProducts();
    assert.deepEqual(products.map(product => product.productDomain), [
        'agent_firewall',
        'evidence_layer',
        'trust_suite',
    ]);
    assert.ok(products[0].scopes.includes('firewall:decide'));
    assert.ok(!products[0].scopes.includes('evidence:export'));
    assert.ok(products[1].scopes.includes('evidence:export'));
    assert.ok(!products[1].scopes.includes('firewall:decide'));
    assert.ok(products[2].scopes.includes('firewall:decide'));
    assert.ok(products[2].scopes.includes('evidence:export'));
});

test('rejects shared Stripe products and missing specialized price IDs', () => {
    process.env.STRIPE_PRODUCT_CATALOG = JSON.stringify([
        {
            id: 'agent_firewall_monthly',
            name: 'Agent-Firewall',
            unitAmountCents: 2900,
            recurringInterval: 'month',
            productDomain: 'agent_firewall',
            stripeProductId: 'prod_shared',
            stripePriceId: 'price_firewall',
        },
        {
            id: 'evidence_layer_monthly',
            name: 'Evidence Layer',
            unitAmountCents: 4900,
            recurringInterval: 'month',
            productDomain: 'evidence_layer',
            stripeProductId: 'prod_shared',
            stripePriceId: 'price_evidence',
        },
    ]);
    assert.throws(() => getStripeProducts(), /mehreren Produktdomänen/);

    process.env.STRIPE_PRODUCT_CATALOG = JSON.stringify([{
        id: 'agent_firewall_monthly',
        name: 'Agent-Firewall',
        unitAmountCents: 2900,
        recurringInterval: 'month',
        productDomain: 'agent_firewall',
        stripeProductId: 'prod_firewall',
    }]);
    assert.throws(() => getStripeProducts(), /Stripe-Price-ID/);
});
