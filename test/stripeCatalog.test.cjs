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
