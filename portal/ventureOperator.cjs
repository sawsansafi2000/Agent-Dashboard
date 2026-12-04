'use strict';

const ALLOWED_STAGES = new Set(['discovery', 'validate', 'build', 'pilot', 'scale', 'paused']);
const PLATFORM_SHARE_BPS = 3000;

function inputError(message) { return Object.assign(new Error(message), { statusCode: 400 }); }

function normalizeVenture(input) {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const niche = typeof input?.niche === 'string' ? input.niche.trim() : '';
    const targetMarket = typeof input?.targetMarket === 'string' ? input.targetMarket.trim() : 'Deutschland';
    const offer = typeof input?.offer === 'string' ? input.offer.trim() : '';
    const monthlyGoalCents = Number(input?.monthlyGoalCents);
    if (name.length < 3 || name.length > 120) throw inputError('Venture-Name muss 3 bis 120 Zeichen lang sein.');
    if (niche.length < 3 || niche.length > 160) throw inputError('Nische muss 3 bis 160 Zeichen lang sein.');
    if (targetMarket.length < 2 || targetMarket.length > 120) throw inputError('Zielmarkt ist ungültig.');
    if (offer.length < 10 || offer.length > 1_000) throw inputError('Angebot muss 10 bis 1000 Zeichen lang sein.');
    if (!Number.isSafeInteger(monthlyGoalCents) || monthlyGoalCents < 1000 || monthlyGoalCents > 100_000_000) {
        throw inputError('Monatsziel muss zwischen 10 EUR und 1.000.000 EUR liegen.');
    }
    return { name, niche, targetMarket, offer, monthlyGoalCents };
}

function normalizeRevenue(input) {
    const amountCents = Number(input?.amountCents);
    const source = typeof input?.source === 'string' ? input.source.trim() : '';
    const externalReference = typeof input?.externalReference === 'string' ? input.externalReference.trim() : '';
    if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 100_000_000) throw inputError('Umsatzbetrag ist ungültig.');
    if (!['stripe', 'invoice', 'bank_import'].includes(source)) throw inputError('Umsatzquelle ist ungültig.');
    if (!externalReference || externalReference.length > 200) throw inputError('Externe Referenz fehlt oder ist zu lang.');
    return { amountCents, source, externalReference };
}

function calculateShare(amountCents) {
    return { grossCents: amountCents, platformShareCents: Math.round(amountCents * PLATFORM_SHARE_BPS / 10_000), ownerShareCents: Math.round(amountCents * (10_000 - PLATFORM_SHARE_BPS) / 10_000) };
}

function nextStage(stage, verifiedRevenueCents) {
    if (!ALLOWED_STAGES.has(stage)) return 'paused';
    if (stage === 'discovery' && verifiedRevenueCents === 0) return 'validate';
    if (stage === 'validate' && verifiedRevenueCents > 0) return 'build';
    if (['build', 'pilot'].includes(stage) && verifiedRevenueCents >= 100_000) return 'scale';
    return stage;
}

module.exports = { normalizeVenture, normalizeRevenue, calculateShare, nextStage, ALLOWED_STAGES, PLATFORM_SHARE_BPS };
