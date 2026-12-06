'use strict';

const funnelEvents = new Set([
    'landing_visit',
    'registration',
    'checkout_started',
    'activation',
    'first_verified_revenue',
]);

const industryProfiles = Object.freeze([
    {
        id: 'real-estate',
        label: 'Immobilien',
        audience: 'Makler:innen und Immobilien-Teams',
        priorities: ['Leads qualifizieren', 'Besichtigungstermine erhöhen', 'Vertrauen aufbauen'],
        roadmapTemplate: [
            'Erstelle ein klar abgegrenztes Service-Angebot für {audience}.',
            'Dokumentiere 3 häufige Einwände und standardisierte Antworten.',
            'Lege ein Follow-up-Fenster von 48 Stunden für neue Leads fest.',
            'Miss wöchentlich: Anfragen, qualifizierte Leads, Terminquote.',
        ],
    },
    {
        id: 'creators',
        label: 'Creator Economy',
        audience: 'Creator:innen und Solopreneur:innen',
        priorities: ['Content-Output stabilisieren', 'Community aktivieren', 'Monetarisierung testen'],
        roadmapTemplate: [
            'Definiere 2 Content-Säulen, die zu {audience} passen.',
            'Plane 14 Tage Content mit klarer CTA je Beitrag.',
            'Teste ein niedrigschwelliges Einstiegsangebot (< 99 EUR).',
            'Miss: Reichweite, Interaktionen, Klickrate, Erstkäufe.',
        ],
    },
    {
        id: 'coaches',
        label: 'Coaching & Beratung',
        audience: 'Coaches, Berater:innen, Trainer:innen',
        priorities: ['Positionierung schärfen', 'Vertriebsgespräche strukturieren', 'Angebot validieren'],
        roadmapTemplate: [
            'Formuliere ein messbares Ergebnisversprechen für {audience}.',
            'Standardisiere Discovery-Call und Angebotsnachverfolgung.',
            'Dokumentiere Proof-Punkte (Cases, Kennzahlen, Feedback).',
            'Miss: Gespräch-zu-Angebot-Quote und Abschlussquote.',
        ],
    },
    {
        id: 'trades',
        label: 'Handwerk',
        audience: 'Handwerksbetriebe und Service-Teams',
        priorities: ['Anfragen strukturieren', 'Auslastung planen', 'Nachkalkulation verbessern'],
        roadmapTemplate: [
            'Definiere Auftragskategorien mit Standardantwortzeiten.',
            'Erfasse Material-/Zeitaufwand je Auftrag digital.',
            'Setze eine Nachfasslogik für offene Angebote.',
            'Miss: Angebotsannahmequote, Auftragswert, Wiederholungskäufe.',
        ],
    },
    {
        id: 'healthcare-adjacent',
        label: 'Healthcare-adjacent',
        audience: 'Gesundheitsnahe Dienstleister ohne Heilversprechen',
        priorities: ['Compliance-konforme Kommunikation', 'Anfragen qualifizieren', 'Terminausfälle reduzieren'],
        roadmapTemplate: [
            'Prüfe jede externe Aussage auf regulatorische Konformität.',
            'Nutze nur evidenznahe Nutzenkommunikation ohne Garantien.',
            'Automatisiere Termin-Erinnerungen und Unterlagen-Checks.',
            'Miss: No-Show-Rate, Vorlaufzeit, Conversion zu Erstterminen.',
        ],
    },
    {
        id: 'ecommerce',
        label: 'E-Commerce',
        audience: 'Shop-Betreiber:innen und D2C-Teams',
        priorities: ['Traffic effizient nutzen', 'Warenkorbquote erhöhen', 'Retargeting strukturieren'],
        roadmapTemplate: [
            'Priorisiere 3 Produkte mit höchster Deckungsbeitragschance.',
            'Optimiere Produktseiten für Nutzen, Beweise und Klarheit.',
            'Erstelle Retention-Sequenzen für Erstkäufer:innen.',
            'Miss: Conversion Rate, AOV, Wiederkaufrate, CAC.',
        ],
    },
    {
        id: 'hospitality',
        label: 'Hospitality',
        audience: 'Gastronomie- und Hospitality-Betriebe',
        priorities: ['Auslastung planbar machen', 'Direktbuchungen stärken', 'Wiederkehrende Gäste erhöhen'],
        roadmapTemplate: [
            'Definiere Zeitfenster mit geringer Auslastung als Fokus.',
            'Erstelle Angebotsbündel für wiederkehrende Gäste.',
            'Setze kanalübergreifende Reservierungsnachverfolgung auf.',
            'Miss: Tisch-/Zimmerauslastung, No-Show-Rate, Wiederkehrquote.',
        ],
    },
]);

function isValidFunnelEvent(value) {
    return funnelEvents.has(value);
}

function growthPlanMetadata() {
    return {
        id: 'growth-monthly-499',
        name: 'Growth Operating Foundation',
        description: 'Monatlicher Operating-Plan für Revenue-, Funnel- und Growth-Execution.',
        unitAmountCents: 499,
        currency: 'eur',
        recurringInterval: 'month',
        guardrails: [
            'Keine garantierten Einnahmen',
            'Keine externen Kontakte/Posts ohne Freigabe',
            'Keine beliebigen Auszahlungen',
            'Keine Nutzung privater Nutzerdaten für Marketing',
        ],
    };
}

function defaultTierCatalog() {
    return [
        {
            id: 'starter_monthly',
            label: 'Starter',
            monthlyPriceCents: 499,
            annualDiscountPercent: 15,
            includes: ['Grundlegende Funnel-Transparenz', 'Manuelle Freigaben bleiben verpflichtend'],
        },
        {
            id: 'pro_monthly',
            label: 'Pro',
            monthlyPriceCents: 2499,
            annualDiscountPercent: 18,
            includes: ['Erweiterte Analytics und Attribution', 'Szenarioplanung mit Benchmarks'],
        },
        {
            id: 'business_monthly',
            label: 'Business',
            monthlyPriceCents: 9900,
            annualDiscountPercent: 20,
            includes: ['Team-Workflows, Audit-Trails und Governance', 'Erweiterte Revenue-Simulation'],
        },
    ];
}

function configuredTierCatalog() {
    const raw = process.env.REVENUE_PLAN_TIERS_JSON;
    if (!raw) return defaultTierCatalog();
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error('REVENUE_PLAN_TIERS_JSON muss gültiges JSON sein.');
    }
    if (!Array.isArray(parsed) || parsed.length < 3 || parsed.length > 10) {
        throw new Error('REVENUE_PLAN_TIERS_JSON muss 3 bis 10 Tiers enthalten.');
    }
    return parsed.map((tier, index) => {
        const label = typeof tier?.label === 'string' ? tier.label.trim() : '';
        const id = typeof tier?.id === 'string' ? tier.id.trim() : '';
        const monthlyPriceCents = Number(tier?.monthlyPriceCents);
        const annualDiscountPercent = Number(tier?.annualDiscountPercent);
        if (!id || !/^[a-z0-9][a-z0-9_-]{1,39}$/.test(id)) {
            throw new Error(`Tier ${index + 1} hat eine ungültige id.`);
        }
        if (!label || label.length > 80) {
            throw new Error(`Tier ${id} hat ein ungültiges label.`);
        }
        if (!Number.isSafeInteger(monthlyPriceCents) || monthlyPriceCents < 499 || monthlyPriceCents > 2_000_000) {
            throw new Error(`Tier ${id} hat einen ungültigen Monatsbetrag.`);
        }
        if (!Number.isFinite(annualDiscountPercent) || annualDiscountPercent < 0 || annualDiscountPercent > 60) {
            throw new Error(`Tier ${id} hat einen ungültigen Jahresrabatt.`);
        }
        return {
            id,
            label,
            monthlyPriceCents,
            annualDiscountPercent: Math.round(annualDiscountPercent),
            includes: Array.isArray(tier.includes) ? tier.includes.map(item => String(item).slice(0, 180)) : [],
        };
    }).sort((left, right) => left.monthlyPriceCents - right.monthlyPriceCents);
}

function annualPriceCents(monthlyPriceCents, annualDiscountPercent) {
    const yearlyBase = monthlyPriceCents * 12;
    return Math.round(yearlyBase * (100 - annualDiscountPercent) / 100);
}

function defaultSuccessFeeModel() {
    return {
        strategy: 'progressive_role_based',
        minPercent: 20,
        maxPercent: 30,
        defaultPercent: 25,
        roleOverrides: {
            affiliate: 22,
            partner: 25,
            agency: 27,
            strategic: 30,
        },
        appliesOnlyTo: 'externally_verified_and_specifically_attributed_revenue',
    };
}

function configuredSuccessFeeModel() {
    const base = defaultSuccessFeeModel();
    const raw = process.env.SUCCESS_FEE_MODEL_JSON;
    if (!raw) return base;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new Error('SUCCESS_FEE_MODEL_JSON muss gültiges JSON sein.');
    }
    const minPercent = Number.isFinite(parsed?.minPercent) ? Number(parsed.minPercent) : base.minPercent;
    const maxPercent = Number.isFinite(parsed?.maxPercent) ? Number(parsed.maxPercent) : base.maxPercent;
    const defaultPercent = Number.isFinite(parsed?.defaultPercent) ? Number(parsed.defaultPercent) : base.defaultPercent;
    if (minPercent < 0 || maxPercent > 60 || minPercent > maxPercent) {
        throw new Error('SUCCESS_FEE_MODEL_JSON enthält ungültige Grenzen.');
    }
    if (defaultPercent < minPercent || defaultPercent > maxPercent) {
        throw new Error('SUCCESS_FEE_MODEL_JSON.defaultPercent liegt außerhalb der Grenzen.');
    }
    const roleOverrides = typeof parsed?.roleOverrides === 'object' && parsed.roleOverrides
        ? Object.fromEntries(Object.entries(parsed.roleOverrides).map(([role, percent]) => [role, Number(percent)]))
        : base.roleOverrides;
    for (const [role, percent] of Object.entries(roleOverrides)) {
        if (!Number.isFinite(percent) || percent < minPercent || percent > maxPercent) {
            throw new Error(`SUCCESS_FEE_MODEL_JSON.roleOverrides.${role} ist ungültig.`);
        }
    }
    return {
        strategy: 'progressive_role_based',
        minPercent,
        maxPercent,
        defaultPercent,
        roleOverrides,
        appliesOnlyTo: base.appliesOnlyTo,
    };
}

function getGrowthPlanConfiguration(products, checkoutReady) {
    const metadata = growthPlanMetadata();
    const matchingProduct = products.find((product) => product.recurringInterval === 'month' && product.unitAmountCents === metadata.unitAmountCents);
    if (matchingProduct) {
        return {
            visible: true,
            checkoutReady,
            source: 'stripe_catalog',
            reason: null,
            product: matchingProduct,
            metadata,
        };
    }
    return {
        visible: false,
        checkoutReady: false,
        source: 'deterministic_metadata',
        reason: 'Stripe-Katalog enthält noch kein 4,99-EUR-Monatsprodukt.',
        product: null,
        metadata,
    };
}

function getIndustryProfiles() {
    return industryProfiles.map((profile) => ({
        id: profile.id,
        label: profile.label,
        audience: profile.audience,
        priorities: [...profile.priorities],
    }));
}

function buildOnboardingRoadmap({ industryId, goal, currentStage }) {
    const profile = industryProfiles.find((item) => item.id === industryId);
    if (!profile) throw new Error('Unbekanntes Branchenprofil.');
    const cleanGoal = typeof goal === 'string' ? goal.trim().slice(0, 180) : '';
    const stage = typeof currentStage === 'string' ? currentStage.trim().slice(0, 80) : '';
    const header = cleanGoal
        ? `Ziel: ${cleanGoal}`
        : 'Ziel: belastbare Nachfrage und messbare Erstumsätze aufbauen';
    const stageHint = stage ? `Ausgangslage: ${stage}` : 'Ausgangslage: nicht angegeben';
    return {
        profile: {
            id: profile.id,
            label: profile.label,
            audience: profile.audience,
            priorities: [...profile.priorities],
        },
        summary: [header, stageHint],
        steps: profile.roadmapTemplate.map((step, index) => ({
            order: index + 1,
            title: `Schritt ${index + 1}`,
            action: step.replace('{audience}', profile.audience),
        })),
        guardrails: growthPlanMetadata().guardrails,
    };
}

function defaultSimulatorAssumptions() {
    return {
        monthlyVisitors: 1500,
        registrationRatePercent: 6,
        checkoutRatePercent: 18,
        activationRatePercent: 55,
        firstRevenueRatePercent: 32,
        avgOrderValueCents: 7900,
    };
}

function boundedPercent(value, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(0, Math.min(100, number));
}

function boundedInt(value, fallback, min, max) {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) return fallback;
    return Math.max(min, Math.min(max, number));
}

function simulateRevenueScenario(input = {}) {
    const defaults = defaultSimulatorAssumptions();
    const assumptions = {
        monthlyVisitors: boundedInt(input.monthlyVisitors, defaults.monthlyVisitors, 100, 1_000_000),
        registrationRatePercent: boundedPercent(input.registrationRatePercent, defaults.registrationRatePercent),
        checkoutRatePercent: boundedPercent(input.checkoutRatePercent, defaults.checkoutRatePercent),
        activationRatePercent: boundedPercent(input.activationRatePercent, defaults.activationRatePercent),
        firstRevenueRatePercent: boundedPercent(input.firstRevenueRatePercent, defaults.firstRevenueRatePercent),
        avgOrderValueCents: boundedInt(input.avgOrderValueCents, defaults.avgOrderValueCents, 100, 1_000_000),
    };
    const registrations = Math.round(assumptions.monthlyVisitors * assumptions.registrationRatePercent / 100);
    const checkouts = Math.round(registrations * assumptions.checkoutRatePercent / 100);
    const activations = Math.round(checkouts * assumptions.activationRatePercent / 100);
    const firstRevenueConversions = Math.round(activations * assumptions.firstRevenueRatePercent / 100);
    const verifiedRevenueCents = firstRevenueConversions * assumptions.avgOrderValueCents;
    const successFee = configuredSuccessFeeModel();
    const proposedFeePercent = boundedPercent(input.successFeePercent, successFee.defaultPercent);
    const effectiveFeePercent = Math.max(successFee.minPercent, Math.min(successFee.maxPercent, proposedFeePercent));
    const attributableSharePercent = boundedPercent(input.attributableSharePercent, 70);
    const attributableVerifiedRevenueCents = Math.round(verifiedRevenueCents * attributableSharePercent / 100);
    const successFeeCents = Math.round(attributableVerifiedRevenueCents * effectiveFeePercent / 100);
    return {
        assumptions,
        funnel: {
            monthlyVisitors: assumptions.monthlyVisitors,
            registrations,
            checkouts,
            activations,
            firstRevenueConversions,
        },
        outcome: {
            verifiedRevenueCents,
            verifiedRevenueEur: (verifiedRevenueCents / 100).toFixed(2),
            attributableVerifiedRevenueCents,
            attributableVerifiedRevenueEur: (attributableVerifiedRevenueCents / 100).toFixed(2),
            successFeePercent: effectiveFeePercent,
            successFeeCents,
            successFeeEur: (successFeeCents / 100).toFixed(2),
        },
        notes: [
            'Modell ist eine Szenarioabschätzung, keine Umsatzgarantie.',
            'Erfolgsanteile werden nur auf extern verifizierte, spezifisch attribuierte Umsätze berechnet.',
        ],
    };
}

module.exports = {
    funnelEvents: [...funnelEvents],
    isValidFunnelEvent,
    growthPlanMetadata,
    configuredTierCatalog,
    annualPriceCents,
    configuredSuccessFeeModel,
    getGrowthPlanConfiguration,
    getIndustryProfiles,
    buildOnboardingRoadmap,
    defaultSimulatorAssumptions,
    simulateRevenueScenario,
};
