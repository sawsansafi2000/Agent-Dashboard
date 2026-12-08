'use strict';

const STOP_WORDS = new Set([
    'aber', 'alle', 'auch', 'beim', 'brauche', 'brauchen', 'das', 'dass', 'den', 'der', 'die', 'ein', 'eine', 'einem', 'einen', 'einer', 'für', 'habe', 'haben', 'ich', 'ist', 'mein', 'meine', 'mit', 'möchte', 'nicht', 'oder', 'sich', 'sind', 'und', 'von', 'weil', 'wir', 'wird', 'werden', 'wie', 'zu', 'zum', 'zur',
]);

function tokens(value) {
    return [...new Set(String(value || '').toLowerCase().normalize('NFKD')
        .replace(/[^a-z0-9äöüß\s-]/gi, ' ')
        .split(/\s+/).map(token => token.trim().replace(/^-+|-+$/g, ''))
        .filter(token => token.length >= 3 && !STOP_WORDS.has(token)))] ;
}

function similarity(left, right) {
    const a = new Set(tokens(left));
    const b = new Set(tokens(right));
    if (!a.size || !b.size) return 0;
    const overlap = [...a].filter(token => b.has(token));
    const union = new Set([...a, ...b]);
    return overlap.length / union.size;
}

function compileDemand(signals) {
    const clusters = [];
    for (const signal of signals) {
        let best = null;
        let bestScore = 0;
        for (const cluster of clusters) {
            const sameMarket = String(cluster.targetMarket).toLowerCase() === String(signal.target_market).toLowerCase();
            const sameCategory = String(cluster.category).toLowerCase() === String(signal.category).toLowerCase();
            const semantic = similarity(`${cluster.title} ${cluster.description}`, `${signal.problem_title} ${signal.problem_description}`);
            const score = semantic + (sameMarket ? 0.12 : 0) + (sameCategory ? 0.18 : 0);
            if (score > bestScore) { best = cluster; bestScore = score; }
        }
        if (best && bestScore >= 0.24) {
            best.signals.push(signal);
            best.signalCount += 1;
            best.intentMinor += Number(signal.willingness_to_pay_minor || 0);
            best.verifiedIntentMinor += Number(signal.verification_status === 'verified' ? signal.reservation_minor || 0 : 0);
            best.urgency += Number(signal.urgency || 0);
        } else {
            clusters.push({
                title: signal.problem_title,
                description: signal.problem_description,
                category: signal.category,
                targetMarket: signal.target_market,
                currency: signal.currency,
                signalCount: 1,
                intentMinor: Number(signal.willingness_to_pay_minor || 0),
                verifiedIntentMinor: Number(signal.verification_status === 'verified' ? signal.reservation_minor || 0 : 0),
                urgency: Number(signal.urgency || 0),
                signals: [signal],
            });
        }
    }
    return clusters.map(cluster => {
        const averageIntent = cluster.signalCount ? Math.round(cluster.intentMinor / cluster.signalCount) : 0;
        const averageUrgency = cluster.signalCount ? cluster.urgency / cluster.signalCount : 0;
        const verifiedRate = cluster.signalCount ? cluster.verifiedIntentMinor / Math.max(cluster.intentMinor, 1) : 0;
        const opportunityScore = Math.min(100, Math.round(
            Math.min(45, cluster.signalCount * 4.5)
            + Math.min(25, averageUrgency * 5)
            + Math.min(20, verifiedRate * 20)
            + Math.min(10, averageIntent > 0 ? 10 : 0),
        ));
        return {
            clusterKey: `${String(cluster.category).toLowerCase()}|${String(cluster.targetMarket).toLowerCase()}|${tokens(`${cluster.title} ${cluster.description}`).sort().slice(0, 18).join('-')}`.slice(0, 240),
            title: cluster.title,
            description: cluster.description,
            category: cluster.category,
            targetMarket: cluster.targetMarket,
            currency: cluster.currency,
            signalCount: cluster.signalCount,
            willingnessToPayMinor: cluster.intentMinor,
            verifiedReservationMinor: cluster.verifiedIntentMinor,
            averageIntentMinor: averageIntent,
            averageUrgency: Number(averageUrgency.toFixed(2)),
            opportunityScore,
            status: cluster.verifiedIntentMinor > 0 && opportunityScore >= 70
                ? 'investment_candidate'
                : cluster.signalCount >= 10 ? 'validation_candidate' : 'early_signal',
            signalIds: cluster.signals.map(signal => Number(signal.id)),
        };
    }).sort((a, b) => b.opportunityScore - a.opportunityScore || b.signalCount - a.signalCount);
}

module.exports = { compileDemand, similarity, tokens };
