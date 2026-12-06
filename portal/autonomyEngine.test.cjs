'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const autonomy = require('./autonomyEngine.cjs');

test('idea suggestions are deterministic and context aware', () => {
    const input = {
        userId: 7,
        contextType: 'idea-form',
        formData: { topic: '', monthlyFixedCosts: 220 },
        profile: { preferredAudience: 'Lokale Dienstleister', focusTopic: 'Angebotsautomatisierung', preferredMarket: 'Deutschland' },
        memories: [
            { memoryType: 'form', memoryKey: 'industry', memoryValue: 'services', score: 3, updatedAt: 12 },
            { memoryType: 'form', memoryKey: 'audience', memoryValue: 'Pflegeeinrichtungen', score: 4, updatedAt: 13 },
        ],
        ideas: [{ input: { topic: 'Digitale Angebotsvorlagen', audience: 'KMU', marketCountry: 'Deutschland', industry: 'services', unitPrice: 99, expectedMonthlySales: 10, variableCostPerSale: 20, monthlyFixedCosts: 180 } }],
    };
    const first = autonomy.generateContextSuggestions(input);
    const second = autonomy.generateContextSuggestions(input);
    assert.deepEqual(first, second);
    assert.equal(first[0].field, 'topic');
    assert.equal(typeof first[0].value, 'string');
    assert.ok(first.some(suggestion => suggestion.field === 'industry'));
});

test('workflow suggestions include explicit external approval constraint', () => {
    const suggestions = autonomy.generateContextSuggestions({
        userId: 9,
        contextType: 'workflow-form',
        profile: { focusGoal: 'Lead-Nachverfolgung standardisieren' },
        memories: [],
        workflows: [],
        ventures: [{ name: 'Lead-Qualifizierung' }],
    });
    const constraints = suggestions.find(item => item.field === 'constraints');
    assert.ok(constraints);
    assert.match(constraints.value, /expliziter Freigabe/);
});

test('mission planner prioritizes validation and external approvals', () => {
    const missions = autonomy.buildPrioritizedMissions({
        autonomyLevel: 'autonomous',
        ideas: [{
            validationActions: [{ status: 'todo' }, { status: 'done' }],
        }],
        workflows: [],
        ventures: [{ name: 'Pilot Venture' }],
        pendingApprovals: 1,
        now: Date.UTC(2026, 0, 1),
    });
    assert.ok(missions.length >= 3);
    assert.equal(missions[0].missionKey, 'idea-validation-progress');
    const approvalMission = missions.find(mission => mission.requiresExternalApproval);
    assert.ok(approvalMission);
    assert.equal(approvalMission.externalActionType, 'publishing');
    assert.ok(typeof approvalMission.confidence === 'number');
});

test('mission planner includes payment mission with bounded amount', () => {
    const missions = autonomy.buildPrioritizedMissions({
        autonomyLevel: 'autonomous',
        ideas: [{
            validationActions: [{ status: 'done' }],
        }],
        workflows: [{ input: { goal: 'Workflow' } }],
        ventures: [{ name: 'Pilot Venture', monthlyGoalCents: 3200 }],
        pendingApprovals: 0,
        now: Date.UTC(2026, 0, 1),
    });
    const paymentMission = missions.find(mission => mission.externalActionType === 'payment');
    assert.ok(paymentMission);
    assert.equal(paymentMission.requiresExternalApproval, true);
    assert.equal(paymentMission.amountCents, 3200);
    assert.equal(paymentMission.riskLevel, 'high');
});
