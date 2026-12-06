'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
    configuredTierCatalog,
    annualPriceCents,
    configuredSuccessFeeModel,
    getGrowthPlanConfiguration,
    buildOnboardingRoadmap,
    simulateRevenueScenario,
} = require('../src/revenueFoundation.cjs');

test('default tier catalog includes starter/pro/business with annual discounts', () => {
    delete process.env.REVENUE_PLAN_TIERS_JSON;
    const tiers = configuredTierCatalog();
    assert.equal(tiers[0].monthlyPriceCents, 499);
    assert.ok(tiers.some((tier) => tier.monthlyPriceCents >= 1900 && tier.monthlyPriceCents <= 2900));
    assert.ok(tiers.some((tier) => tier.monthlyPriceCents >= 9900));
    assert.ok(tiers.every((tier) => annualPriceCents(tier.monthlyPriceCents, tier.annualDiscountPercent) <= tier.monthlyPriceCents * 12));
});

test('growth plan is catalog-backed only when 4.99 monthly product exists', () => {
    const fallback = getGrowthPlanConfiguration([], false);
    assert.equal(fallback.visible, false);
    const active = getGrowthPlanConfiguration([{
        id: 'starter_monthly',
        name: 'Starter',
        description: '',
        unitAmountCents: 499,
        currency: 'eur',
        recurringInterval: 'month',
    }], true);
    assert.equal(active.visible, true);
    assert.equal(active.checkoutReady, true);
});

test('success fee model supports progressive role-based bounds', () => {
    delete process.env.SUCCESS_FEE_MODEL_JSON;
    const defaultModel = configuredSuccessFeeModel();
    assert.equal(defaultModel.minPercent, 20);
    assert.equal(defaultModel.maxPercent, 30);
    process.env.SUCCESS_FEE_MODEL_JSON = JSON.stringify({
        minPercent: 18,
        maxPercent: 32,
        defaultPercent: 24,
        roleOverrides: { affiliate: 20, strategic: 30 },
    });
    const customModel = configuredSuccessFeeModel();
    assert.equal(customModel.defaultPercent, 24);
    assert.equal(customModel.roleOverrides.strategic, 30);
    delete process.env.SUCCESS_FEE_MODEL_JSON;
});

test('industry onboarding roadmap returns deterministic steps', () => {
    const roadmap = buildOnboardingRoadmap({ industryId: 'real-estate', goal: 'Mehr qualifizierte Besichtigungen' });
    assert.equal(roadmap.profile.id, 'real-estate');
    assert.equal(roadmap.steps.length, 4);
});

test('revenue simulation never implies guaranteed results', () => {
    const simulation = simulateRevenueScenario({
        monthlyVisitors: 5000,
        registrationRatePercent: 10,
        checkoutRatePercent: 20,
        activationRatePercent: 50,
        firstRevenueRatePercent: 25,
        avgOrderValueCents: 10000,
        attributableSharePercent: 60,
        successFeePercent: 27,
    });
    assert.equal(simulation.outcome.successFeePercent, 27);
    assert.ok(simulation.notes.some((note) => /keine Umsatzgarantie/i.test(note)));
});
