'use strict';

const PRODUCT_DEFINITIONS = Object.freeze({
    portal: {
        entitlements: Object.freeze(['portal_premium']),
        scopes: Object.freeze(['portal:workflow']),
        usageMeters: Object.freeze(['portal.generations']),
    },
    agent_firewall: {
        entitlements: Object.freeze(['agent_firewall']),
        scopes: Object.freeze(['firewall:decide', 'firewall:history.read']),
        usageMeters: Object.freeze(['firewall.decisions']),
    },
    evidence_layer: {
        entitlements: Object.freeze(['evidence_layer']),
        scopes: Object.freeze(['evidence:record.write', 'evidence:record.read', 'evidence:export', 'dispute:package.create']),
        usageMeters: Object.freeze(['evidence.records', 'evidence.exports', 'dispute.packages']),
    },
    trust_suite: {
        entitlements: Object.freeze(['agent_firewall', 'evidence_layer']),
        scopes: Object.freeze([
            'firewall:decide',
            'firewall:history.read',
            'evidence:record.write',
            'evidence:record.read',
            'evidence:export',
            'dispute:package.create',
        ]),
        usageMeters: Object.freeze([
            'firewall.decisions',
            'evidence.records',
            'evidence.exports',
            'dispute.packages',
        ]),
    },
});

function normalizeIdentifier(value, pattern, label, id) {
    if (typeof value !== 'string' || !pattern.test(value)) {
        throw new Error(`${label} für ${id} ist ungültig.`);
    }
    return value;
}

function getStripeProducts() {
    const rawCatalog = process.env.STRIPE_PRODUCT_CATALOG;
    if (!rawCatalog) return [];

    let products;
    try {
        products = JSON.parse(rawCatalog);
    } catch {
        throw new Error('STRIPE_PRODUCT_CATALOG muss gültiges JSON enthalten.');
    }

    if (!Array.isArray(products) || products.length === 0 || products.length > 30) {
        throw new Error('STRIPE_PRODUCT_CATALOG muss 1 bis 30 Produkte enthalten.');
    }

    const ids = new Set();
    const specializedProductDomains = new Map();
    const specializedPriceIds = new Set();
    const normalizedProducts = products.map((product) => {
        if (!product || typeof product !== 'object') {
            throw new Error('Jeder Stripe-Katalogeintrag muss ein Produktobjekt sein.');
        }
        const {
            id,
            name,
            description,
            unitAmountCents,
            recurringInterval,
            productDomain = 'portal',
            stripeProductId,
            stripePriceId,
        } = product;
        if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9_-]{1,39}$/.test(id) || ids.has(id)) {
            throw new Error('Jede Stripe-Produkt-ID muss eindeutig sein und nur Kleinbuchstaben, Zahlen, _ oder - enthalten.');
        }
        if (typeof productDomain !== 'string' || !Object.hasOwn(PRODUCT_DEFINITIONS, productDomain)) {
            throw new Error(`Produkt ${id} benötigt eine gültige productDomain.`);
        }
        if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) {
            throw new Error(`Produkt ${id} benötigt einen Namen mit höchstens 80 Zeichen.`);
        }
        if (description !== undefined && (typeof description !== 'string' || description.length > 300)) {
            throw new Error(`Die Beschreibung für ${id} darf höchstens 300 Zeichen enthalten.`);
        }
        if (!Number.isInteger(unitAmountCents) || unitAmountCents < 499 || unitAmountCents > 3000000) {
            throw new Error(`Der Preis für ${id} muss zwischen 4,99 € und 30.000 € liegen (in Cent).`);
        }
        if (recurringInterval !== undefined && !['month', 'year'].includes(recurringInterval)) {
            throw new Error(`Das Abrechnungsintervall für ${id} muss month oder year sein.`);
        }
        const specialized = productDomain !== 'portal';
        let normalizedProductId = null;
        let normalizedPriceId = null;
        if (specialized) {
            if (!recurringInterval) {
                throw new Error(`Produkt ${id} muss für ${productDomain} als Abo konfiguriert sein.`);
            }
            normalizedProductId = normalizeIdentifier(
                stripeProductId,
                /^prod_[A-Za-z0-9]+$/,
                'Stripe-Product-ID',
                id,
            );
            normalizedPriceId = normalizeIdentifier(
                stripePriceId,
                /^price_[A-Za-z0-9]+$/,
                'Stripe-Price-ID',
                id,
            );
            if (specializedProductDomains.has(normalizedProductId)
                && specializedProductDomains.get(normalizedProductId) !== productDomain) {
                throw new Error(`Stripe-Produkt ${normalizedProductId} darf nicht mehreren Produktdomänen zugeordnet sein.`);
            }
            if (specializedPriceIds.has(normalizedPriceId)) {
                throw new Error(`Stripe-Preis ${normalizedPriceId} darf nicht mehreren Produkt-SKUs zugeordnet sein.`);
            }
            specializedProductDomains.set(normalizedProductId, productDomain);
            specializedPriceIds.add(normalizedPriceId);
        }
        ids.add(id);
        const definition = PRODUCT_DEFINITIONS[productDomain];
        return {
            id,
            name: name.trim(),
            description: (description || '').trim(),
            unitAmountCents,
            currency: 'eur',
            recurringInterval: recurringInterval || null,
            productDomain,
            stripeProductId: normalizedProductId,
            stripePriceId: normalizedPriceId,
            entitlements: [...definition.entitlements],
            scopes: [...definition.scopes],
            usageMeters: [...definition.usageMeters],
        };
    });
    return normalizedProducts;
}

function catalogProductEntitlements(product) {
    return product?.entitlements ? [...product.entitlements] : [];
}

function catalogProductScopes(product) {
    return product?.scopes ? [...product.scopes] : [];
}

module.exports = {
    PRODUCT_DEFINITIONS,
    catalogProductEntitlements,
    catalogProductScopes,
    getStripeProducts,
};
