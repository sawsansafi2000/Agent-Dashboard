'use strict';

const crypto = require('node:crypto');

const AUTONOMY_LEVELS = new Set(['manual', 'assist', 'autonomous']);
const CONTEXT_TYPES = new Set(['idea-form', 'workflow-form', 'venture-form']);
const ACTION_TYPES = ['publishing', 'marketing', 'external_contact', 'payment', 'code_change', 'deployment'];

function hashNumber(seed) {
    const hash = crypto.createHash('sha256').update(String(seed)).digest('hex');
    return Number.parseInt(hash.slice(0, 12), 16);
}

function deterministicPick(seed, values) {
    if (!Array.isArray(values) || values.length === 0) return null;
    return values[hashNumber(seed) % values.length];
}

function clampNumber(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
}

function text(value, limit = 160) {
    return String(value || '').trim().slice(0, limit);
}

function profileField(profile, key, fallback = '') {
    const raw = typeof profile?.[key] === 'string' ? profile[key] : fallback;
    return text(raw, 160);
}

function rankMemories(memories, memoryType, key) {
    return memories
        .filter(memory => memory.memoryType === memoryType && memory.memoryKey === key)
        .sort((left, right) => (right.score - left.score) || (right.updatedAt - left.updatedAt));
}

function memoryValue(memories, memoryType, key, fallback = '') {
    const best = rankMemories(memories, memoryType, key)[0];
    return best ? text(best.memoryValue, 180) : fallback;
}

function normalizeAutonomyLevel(level) {
    return AUTONOMY_LEVELS.has(level) ? level : 'assist';
}

function normalizeContextType(value) {
    return CONTEXT_TYPES.has(value) ? value : null;
}

function generateContextSuggestions(input) {
    const {
        userId,
        contextType,
        formData = {},
        profile = {},
        memories = [],
        ideas = [],
        workflows = [],
        ventures = [],
    } = input || {};
    const normalizedContext = normalizeContextType(contextType);
    if (!normalizedContext) return [];
    const stableSeed = `${userId}:${normalizedContext}:${JSON.stringify(formData)}`;

    if (normalizedContext === 'idea-form') {
        const lastIdea = ideas[0]?.input || {};
        const preferredAudience = memoryValue(memories, 'form', 'audience', profileField(profile, 'preferredAudience', lastIdea.audience || 'Berufstätige mit wenig Zeit'));
        const preferredTopic = memoryValue(memories, 'form', 'topic', profileField(profile, 'focusTopic', lastIdea.topic || 'wiederkehrende Kundenanfragen automatisieren'));
        const preferredMarket = memoryValue(memories, 'form', 'marketCountry', profileField(profile, 'preferredMarket', lastIdea.marketCountry || 'Deutschland'));
        const preferredIndustry = memoryValue(memories, 'form', 'industry', text(lastIdea.industry || 'services', 40));
        const monthlyFixedCosts = clampNumber(Number(formData.monthlyFixedCosts || lastIdea.monthlyFixedCosts || 220), 0, 1_000_000);
        const expectedSales = clampNumber(Number(formData.expectedMonthlySales || lastIdea.expectedMonthlySales || 12), 1, 100_000);
        const unitPrice = clampNumber(Number(formData.unitPrice || lastIdea.unitPrice || 79), 0.01, 1_000_000);
        const variableCost = clampNumber(Number(formData.variableCostPerSale || lastIdea.variableCostPerSale || Math.max(1, Math.round(unitPrice * 0.25))), 0, 1_000_000);
        return [
            {
                field: 'topic',
                value: preferredTopic,
                reason: 'Abgeleitet aus deinem Profil und bisherigen Ideen.',
                confidence: 0.81,
            },
            {
                field: 'audience',
                value: preferredAudience,
                reason: 'Aus gespeicherten Zielgruppen-Memorys priorisiert.',
                confidence: 0.79,
            },
            {
                field: 'marketCountry',
                value: preferredMarket,
                reason: 'Vorauswahl aus Zielmarkt-Historie.',
                confidence: 0.74,
            },
            {
                field: 'industry',
                value: deterministicPick(`${stableSeed}:industry`, [preferredIndustry, 'services', 'software', 'ecommerce']) || 'services',
                reason: 'Branchenauswahl aus wiederkehrenden Eingaben.',
                confidence: 0.69,
            },
            {
                field: 'unitPrice',
                value: Number((unitPrice * (1 + (hashNumber(`${stableSeed}:price`) % 8) / 100)).toFixed(2)),
                reason: 'Konservativer Preisvorschlag mit kleiner Spannweite.',
                confidence: 0.67,
            },
            {
                field: 'variableCostPerSale',
                value: Number((Math.min(unitPrice * 0.55, Math.max(0, variableCost))).toFixed(2)),
                reason: 'Variable Kosten auf Basis deines Preisniveaus.',
                confidence: 0.66,
            },
            {
                field: 'expectedMonthlySales',
                value: Math.max(1, Math.round(expectedSales * 1.1)),
                reason: 'Nächster Testschritt mit moderater Skalierung.',
                confidence: 0.63,
            },
            {
                field: 'monthlyFixedCosts',
                value: Math.max(0, Math.round(monthlyFixedCosts)),
                reason: 'Fixkosten-Referenz aus bisherigen Planwerten.',
                confidence: 0.65,
            },
        ];
    }

    if (normalizedContext === 'workflow-form') {
        const lastWorkflow = workflows[0]?.input || {};
        const venture = ventures[0] || {};
        const goal = memoryValue(memories, 'form', 'workflow-goal', profileField(profile, 'focusGoal', lastWorkflow.goal || `Pilotablauf für ${venture.name || 'deinen nächsten Kundentest'} definieren`));
        const audience = memoryValue(memories, 'form', 'workflow-audience', profileField(profile, 'preferredAudience', lastWorkflow.audience || 'Bestandskunden und qualifizierte Leads'));
        const constraints = memoryValue(memories, 'form', 'workflow-constraints', lastWorkflow.constraints || 'Manuell, mit Dokumentation und klarer Freigabegrenze');
        return [
            {
                field: 'goal',
                value: goal,
                reason: 'Zielvorschlag aus Profil, Venture-Fokus und Historie.',
                confidence: 0.8,
            },
            {
                field: 'audience',
                value: audience,
                reason: 'Zielgruppe aus persistenter Memory-Historie.',
                confidence: 0.77,
            },
            {
                field: 'constraints',
                value: `${constraints}. Externe Aktionen nur nach expliziter Freigabe.`,
                reason: 'Sicherheitsgrenze gemäß Betriebsregeln ergänzt.',
                confidence: 0.84,
            },
        ];
    }

    const preferredNiche = memoryValue(memories, 'form', 'venture-niche', profileField(profile, 'ventureNiche', 'Automatisierte Service-Operations'));
    const preferredMarket = memoryValue(memories, 'form', 'venture-market', profileField(profile, 'preferredMarket', 'Deutschland'));
    return [
        {
            field: 'niche',
            value: preferredNiche,
            reason: 'Nische aus Profil und bestätigten Eingaben.',
            confidence: 0.74,
        },
        {
            field: 'targetMarket',
            value: preferredMarket,
            reason: 'Marktvorschlag aus langfristiger Speicherhistorie.',
            confidence: 0.72,
        },
    ];
}

function buildPrioritizedMissions(input) {
    const {
        autonomyLevel,
        ideas = [],
        workflows = [],
        ventures = [],
        pendingApprovals = 0,
        now = Date.now(),
    } = input || {};
    const level = normalizeAutonomyLevel(autonomyLevel);
    const missions = [];
    const latestIdea = ideas[0];
    const latestWorkflow = workflows[0];
    const latestVenture = ventures[0];
    const paymentAmountCents = clampNumber(
        Number(latestVenture?.monthlyGoalCents || 2_500),
        100,
        2_000_000,
    );

    if (!latestIdea) {
        missions.push({
            missionKey: 'idea-create-initial',
            title: 'Erste validierbare Idee anlegen',
            description: 'Erstelle einen neuen Ideenentwurf mit Preis-, Kosten- und Zielmarktannahmen.',
            priority: 98,
            requiresExternalApproval: false,
            externalActionType: null,
            confidence: 0.95,
            riskLevel: 'low',
            amountCents: null,
            dueDate: new Date(now + 12 * 60 * 60 * 1000).toISOString(),
        });
    } else {
        const pendingActions = (latestIdea.validationActions || []).filter(action => action.status !== 'done').length;
        if (pendingActions > 0) {
            missions.push({
                missionKey: 'idea-validation-progress',
                title: 'Validierungsschritte abschließen',
                description: `Bearbeite die offenen ${pendingActions} Validierungsschritte deiner neuesten Idee.`,
                priority: 93,
                requiresExternalApproval: false,
                externalActionType: null,
                confidence: 0.94,
                riskLevel: 'low',
                amountCents: null,
                dueDate: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
            });
        }
    }

    if (!latestWorkflow) {
        missions.push({
            missionKey: 'workflow-create',
            title: 'Umsetzungsworkflow definieren',
            description: 'Leite aus der Idee einen konkreten manuellen Workflow mit klarer Freigabegrenze ab.',
            priority: 90,
            requiresExternalApproval: false,
            externalActionType: null,
            confidence: 0.91,
            riskLevel: 'low',
            amountCents: null,
            dueDate: new Date(now + 36 * 60 * 60 * 1000).toISOString(),
        });
    }

    if (latestVenture) {
        missions.push({
            missionKey: 'venture-stage-next',
            title: `Venture „${text(latestVenture.name, 80)}“ priorisieren`,
            description: 'Wähle die nächste Stage und dokumentiere die messbare Zielmetrik.',
            priority: 82,
            requiresExternalApproval: false,
            externalActionType: null,
            confidence: 0.9,
            riskLevel: 'low',
            amountCents: null,
            dueDate: new Date(now + 48 * 60 * 60 * 1000).toISOString(),
        });
    } else {
        missions.push({
            missionKey: 'venture-create',
            title: 'Venture-Experiment starten',
            description: 'Überführe die stärkste Idee in ein Venture mit klarem Monatsziel.',
            priority: 79,
            requiresExternalApproval: false,
            externalActionType: null,
            confidence: 0.89,
            riskLevel: 'low',
            amountCents: null,
            dueDate: new Date(now + 72 * 60 * 60 * 1000).toISOString(),
        });
    }

    const approvalMissions = [
        {
            missionKey: 'approval-publishing',
            title: 'Publishing-Entwurf zur Freigabe vorbereiten',
            description: 'Nur einen Veröffentlichungsentwurf erstellen. Keine automatische Veröffentlichung.',
            externalActionType: 'publishing',
            confidence: 0.88,
            riskLevel: 'medium',
            amountCents: null,
        },
        {
            missionKey: 'approval-marketing',
            title: 'Marketing-Plan zur Freigabe vorbereiten',
            description: 'Nur einen Marketingplan als Entwurf erstellen. Keine automatische Kampagnenausführung.',
            externalActionType: 'marketing',
            confidence: 0.86,
            riskLevel: 'medium',
            amountCents: null,
        },
        {
            missionKey: 'approval-external-contact',
            title: 'Externe Kontaktaufnahme als Entwurf vorbereiten',
            description: 'Nur Nachrichtenvorlagen erstellen. Keine automatische Kundenansprache oder Replies.',
            externalActionType: 'external_contact',
            confidence: 0.85,
            riskLevel: 'medium',
            amountCents: null,
        },
        {
            missionKey: 'approval-payment',
            title: 'Zahlungsvorbereitung mit Cap-Prüfung',
            description: 'Nur freigegebene, begrenzte Zahlungsvorgänge innerhalb des Scopes vorbereiten. Keine Auszahlungen oder Banküberweisungen.',
            externalActionType: 'payment',
            confidence: 0.87,
            riskLevel: 'high',
            amountCents: paymentAmountCents,
        },
        {
            missionKey: 'approval-code-change',
            title: 'Code-Änderungsplan zur Freigabe vorbereiten',
            description: 'Nur einen Änderungsplan erzeugen. Keine unbeaufsichtigten Codeänderungen.',
            externalActionType: 'code_change',
            confidence: 0.84,
            riskLevel: 'high',
            amountCents: null,
        },
        {
            missionKey: 'approval-deployment',
            title: 'Deployment-Plan zur Freigabe vorbereiten',
            description: 'Nur ein Deployment-Runbook erstellen. Kein automatisches Deployment.',
            externalActionType: 'deployment',
            confidence: 0.83,
            riskLevel: 'high',
            amountCents: null,
        },
    ];
    for (const [index, mission] of approvalMissions.entries()) {
        missions.push({
            missionKey: mission.missionKey,
            title: mission.title,
            description: mission.description,
            priority: pendingApprovals > 0 ? 58 - index : 76 - index,
            requiresExternalApproval: true,
            externalActionType: mission.externalActionType,
            confidence: mission.confidence,
            riskLevel: mission.riskLevel,
            amountCents: mission.amountCents,
            dueDate: new Date(now + (72 + (index * 6)) * 60 * 60 * 1000).toISOString(),
        });
    }

    const limit = level === 'manual' ? 3 : level === 'assist' ? 5 : 8;
    return missions
        .sort((left, right) => right.priority - left.priority || left.title.localeCompare(right.title))
        .slice(0, limit);
}

module.exports = {
    AUTONOMY_LEVELS,
    CONTEXT_TYPES,
    ACTION_TYPES,
    normalizeAutonomyLevel,
    normalizeContextType,
    generateContextSuggestions,
    buildPrioritizedMissions,
};
