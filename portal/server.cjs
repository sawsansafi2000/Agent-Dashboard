'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const express = require('express');
const sqlite3 = require('sqlite3');
const { generateLocalContent } = require('./local-generation.cjs');
const { executeCodeTask } = require('./codeAgent.cjs');
const { normalizeVenture, normalizeRevenue, calculateShare, nextStage } = require('./ventureOperator.cjs');
const { agentCatalog, agentGroups } = require('./agentCatalog.cjs');
const localGpuWorker = require('./localGpuWorker.cjs');
const runpodVideoWorker = require('./runpodVideoWorker.cjs');
const voiceRenderer = require('./voiceRenderer.cjs');
const Stripe = require('stripe');
const { getStripeProducts } = require('../src/stripeCatalog.cjs');
const socialAutomation = require('./socialAutomation.cjs');
const videoSeries = require('./videoSeries.cjs');
const universalAgent = require('./universalAgent.cjs');
const demandCompiler = require('./demandCompiler.cjs');
const userWorkspace = require('./userWorkspace.cjs');
const autonomyEngine = require('./autonomyEngine.cjs');
const { parseLocalTaskCommand, executeLocalTaskCommand, LocalTaskInputError } = require('../src/localTaskExecutor.cjs');

const scrypt = promisify(crypto.scrypt);
const app = express();
const port = Number(process.env.PORT || 3200);
const databasePath = process.env.PORTAL_DATABASE_PATH || path.join(__dirname, 'data', 'portal.sqlite');
const sessionLifetimeMs = 14 * 24 * 60 * 60 * 1000;
const failedAuthLimit = 10;
const failedAuthWindowMs = 15 * 60 * 1000;
const apiRateLimit = Number(process.env.PORTAL_API_RATE_LIMIT || 240);
const llmRateLimit = Number(process.env.PORTAL_LLM_RATE_LIMIT || 8);
const monthlyTokenLimit = Number(process.env.PORTAL_MONTHLY_TOKEN_LIMIT || 50_000);
const premiumMonthlyTokenLimit = Number(process.env.PORTAL_PREMIUM_MONTHLY_TOKEN_LIMIT || 200_000);
const codeAgentFreeMonthlyLimit = Number(process.env.PORTAL_CODE_AGENT_FREE_MONTHLY_LIMIT || 20);
const codeAgentPremiumMonthlyLimit = Number(process.env.PORTAL_CODE_AGENT_PREMIUM_MONTHLY_LIMIT || 200);
const errorRetentionDays = Number(process.env.PORTAL_ERROR_RETENTION_DAYS || 90);
const socialMediaMaxBytesPerUser = Number(process.env.SOCIAL_MEDIA_MAX_BYTES_PER_USER || 2 * 1024 * 1024 * 1024);
const socialMediaRetentionDays = Number(process.env.SOCIAL_MEDIA_RETENTION_DAYS || 30);
const llmMaxCompletionTokens = 1200;
const socialDraftCompletionTokens = 1200;
const industryProfiles = {
    gastronomy: {
        label: 'Gastronomie',
        metrics: ['Wareneinsatzquote', 'verkaufte Portionen pro Öffnungstag', 'Wiederkehrrate'],
        validationSteps: ['Kleine Karte mit klar begrenztem Angebot testen', 'Bezahlte Vorbestellungen oder Tischreservierungen messen', 'Wareneinsatz und Ausschuss pro Testwoche erfassen'],
    },
    craft: {
        label: 'Handwerk',
        metrics: ['Angebotsannahmequote', 'Deckungsbeitrag je Auftrag', 'Durchlaufzeit bis zur Abnahme'],
        validationSteps: ['Eng umrissene Leistung mit Festpreis kalkulieren', 'Angebote an passende lokale Interessenten senden', 'Arbeitszeit, Material und Nacharbeit je Auftrag erfassen'],
    },
    ecommerce: {
        label: 'E-Commerce',
        metrics: ['Conversion-Rate', 'Deckungsbeitrag nach Versand und Retouren', 'Retourenquote'],
        validationSteps: ['Kleine Produktcharge oder Vorbestellung testen', 'Conversion und Warenkorbabbruch messen', 'Versand-, Zahlungs- und Retourenkosten je Bestellung erfassen'],
    },
    services: {
        label: 'Dienstleistung',
        metrics: ['Konversion qualifizierter Gespräche zu bezahlten Piloten', 'abrechenbare Auslastung', 'Deckungsbeitrag je Projektstunde'],
        validationSteps: ['Leistungsumfang und Kapazitätsgrenze schriftlich festlegen', 'Bezahlten Pilot mit klarer Abnahme anbieten', 'Aufwand, Nacharbeit und Wiederbuchungen dokumentieren'],
    },
    software: {
        label: 'Software / SaaS',
        metrics: ['Aktivierung zum ersten messbaren Nutzen', 'Nutzerbindung nach 30 Tagen', 'CAC-Amortisationsdauer'],
        validationSteps: ['Klickbaren oder manuellen MVP mit wenigen Testkunden prüfen', 'Aktivierung und wiederholte Nutzung instrumentieren', 'Support-, Infrastruktur- und Akquisekosten je Kunde erfassen'],
    },
    other: {
        label: 'Andere Branche',
        metrics: ['Konversion qualifizierter Interviews zu bezahlten Piloten', 'Deckungsbeitrag je Verkauf', 'Wiederkaufs- oder Empfehlungsrate'],
        validationSteps: ['Problem mit mindestens zehn passenden Personen überprüfen', 'Einen begrenzten bezahlten Pilot anbieten', 'Erlöse, Vollkosten und Abbruchgründe dokumentieren'],
    },
};
const socialPlatforms = {
    instagram: { label: 'Instagram', maxLength: 2200 },
    facebook: { label: 'Facebook', maxLength: 2000 },
    tiktok: { label: 'TikTok', maxLength: 2200 },
    linkedin: { label: 'LinkedIn', maxLength: 3000 },
    x: { label: 'X', maxLength: 280 },
};
const AUTONOMY_HIGH_CONFIDENCE_MIN = 0.85;
const AUTONOMY_ACTION_TYPES = new Set(autonomyEngine.ACTION_TYPES || ['publishing', 'marketing', 'external_contact', 'payment', 'code_change', 'deployment']);
const PAYMENT_SCOPE_BLOCKLIST = /\b(payout|auszahlung|bank(\s|-)?transfer|wire|iban|swift)\b/i;
const AUTONOMY_CONTROL_CHECK_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_PORTAL_BUSINESS_DNA_BYTES = 48_000;
const PORTAL_BUSINESS_PHASE4_MIGRATION_VERSION = 24;
const PORTAL_BUSINESS_PHASE5_MIGRATION_VERSION = 25;
const PORTAL_CAMPAIGN_METRICS_MIGRATION_VERSION = 26;
const PORTAL_CAMPAIGN_BOT_FILTER_MIGRATION_VERSION = 27;
const PORTAL_CAMPAIGN_HISTORY_FILTER_MIGRATION_VERSION = 28;
const PORTAL_ECONOMIC_EXCHANGE_MIGRATION_VERSION = 29;
const PORTAL_DEMAND_COMPILER_MIGRATION_VERSION = 30;
const PORTAL_GLOBAL_DEMAND_MIGRATION_VERSION = 31;
const PORTAL_DEMAND_RESERVATION_MIGRATION_VERSION = 32;
const PORTAL_STRIPE_CONNECT_MIGRATION_VERSION = 33;
const PORTAL_FUNNEL_EVENTS_MIGRATION_VERSION = 34;
const PORTAL_SOCIAL_RELIABILITY_MIGRATION_VERSION = 35;
const PORTAL_PRODUCT_SEPARATION_MIGRATION_VERSION = 36;
const PORTAL_BUSINESS_SCHEMA_VERSION = PORTAL_PRODUCT_SEPARATION_MIGRATION_VERSION;
const SOCIAL_PUBLISH_MAX_ATTEMPTS = Math.max(1, Number(process.env.SOCIAL_PUBLISH_MAX_ATTEMPTS || 4));
const SOCIAL_PUBLISH_RETRY_BASE_MS = Math.max(1_000, Number(process.env.SOCIAL_PUBLISH_RETRY_BASE_MS || 30_000));
const SOCIAL_PUBLISH_RETRY_MAX_MS = Math.max(SOCIAL_PUBLISH_RETRY_BASE_MS, Number(process.env.SOCIAL_PUBLISH_RETRY_MAX_MS || 15 * 60_000));
const PORTAL_CONNECT_PLATFORM_SHARE_BPS = 3000;
const PORTAL_PLAYBOOK_MAX_OPERATIONS_PER_RUN = 12;
const PORTAL_PLAYBOOK_OPERATION_TYPES = new Set([
    'create_mission',
    'approve_mission_execution',
    'execute_mission_safe_task',
    'record_mission_evidence',
    'approve_mission_completion',
    'request_integration_outbound_action',
]);
const PORTAL_OUTBOUND_ACTION_ALLOWLIST = new Set(['email_send', 'crm_note', 'webhook_dispatch', 'contract', 'payment', 'publishing']);
const PORTAL_FORBIDDEN_DIRECT_ACTION_TYPES = new Set(['shell', 'browser', 'arbitrary_browser', 'publish', 'payment_execute', 'contract_sign']);
const PORTAL_PLAYBOOK_SENSITIVE_OUTBOUND_ACTIONS = new Set(['contract', 'payment', 'publishing', 'email_send']);
const PORTAL_PLAYBOOK_SCHEDULER_INTERVAL_MS = 15 * 1000;
const PORTAL_BUSINESS_SAFE_TASK_OPERATIONS = new Set(['status', 'draft', 'list', 'read']);
const PORTAL_BUSINESS_WEBHOOK_TOKEN_PREFIX = 'nvbos';
const PORTAL_BUSINESS_WEBHOOK_EVENT_TYPES = new Set([
    'business_os.mission.created',
    'business_os.mission.approval_recorded',
    'business_os.mission.executed',
    'business_os.mission.evidence_recorded',
    'business_os.experiment.created',
    'business_os.experiment.updated',
    'business_os.outcome.ingested',
    'business_os.playbook.run',
    'business_os.playbook.alert',
    'business_os.playbook.recommendation',
]);
const PORTAL_BUSINESS_OUTCOME_TYPES = new Set(['revenue', 'conversion', 'retention', 'other']);
const PORTAL_BUSINESS_OUTCOME_STATUSES = new Set(['verified', 'pending', 'rejected']);
const PORTAL_INTEGRATION_PROVIDERS = ['generic_webhook', 'stripe', 'crm', 'outbound_email'];
const PORTAL_SENSITIVE_OUTBOUND_ACTIONS = new Set(['contract', 'payment', 'publishing', 'email_send']);
const portalBusinessIndustryTemplates = Object.freeze({
    ecommerce: {
        id: 'ecommerce',
        label: 'E-Commerce',
        roles: [
            { id: 'offer-optimizer', title: 'Offer Optimizer', objective: 'Optimiert Angebot, Preisanker und Conversion-Story je Zielsegment.' },
            { id: 'retention-lead', title: 'Retention Lead', objective: 'Sichert Wiederkäufe, Bundles und Lifecycle-Kommunikation.' },
            { id: 'ops-controller', title: 'Ops Controller', objective: 'Verbindet Versand, Retouren und Margenüberwachung.' },
        ],
        missionTemplates: [
            { key: 'checkout-friction-sprint', title: 'Checkout Friction Sprint', objective: 'Reduziere Checkout-Abbrüche in 7 Tagen mit messbarer Baseline/Nachmessung.' },
            { key: 'bundle-demand-test', title: 'Bundle Demand Test', objective: 'Teste Bundle-Nachfrage mit begrenztem Budget und klarer Erfolgsmetrik.' },
        ],
    },
    'real-estate': {
        id: 'real-estate',
        label: 'Real Estate',
        roles: [
            { id: 'lead-qualifier', title: 'Lead Qualifier', objective: 'Priorisiert Leads nach Abschlusswahrscheinlichkeit und Objekt-Fit.' },
            { id: 'pipeline-operator', title: 'Pipeline Operator', objective: 'Steuert Besichtigungs-, Angebots- und Follow-up-Prozesse.' },
            { id: 'trust-compliance', title: 'Trust & Compliance', objective: 'Sichert Nachweisdokumentation und regulatorische Vollständigkeit.' },
        ],
        missionTemplates: [
            { key: 'listing-response-sla', title: 'Listing Response SLA Test', objective: 'Validiere schnellere Erstreaktionen auf Listings und messe Termine.' },
            { key: 'buyer-segment-offer-test', title: 'Buyer Segment Offer Test', objective: 'Teste Angebotsansprache für ein Käufersegment mit klarer Conversion-Metrik.' },
        ],
    },
    coaching: {
        id: 'coaching',
        label: 'Coaching',
        roles: [
            { id: 'program-designer', title: 'Program Designer', objective: 'Schärft Positionierung, Nutzenversprechen und Angebotsstruktur.' },
            { id: 'session-ops', title: 'Session Ops', objective: 'Standardisiert Intake, Terminierung und Nachfassprozesse.' },
            { id: 'outcome-tracker', title: 'Outcome Tracker', objective: 'Dokumentiert messbare Kundenergebnisse und Testimonials konform.' },
        ],
        missionTemplates: [
            { key: 'pilot-offer-validation', title: 'Pilot Offer Validation', objective: 'Teste ein bezahltes Pilotangebot mit klaren Abschlusskriterien.' },
            { key: 'referral-loop-test', title: 'Referral Loop Test', objective: 'Validiere Empfehlungsprozess aus bestehenden Kundenbeziehungen.' },
        ],
    },
    creator: {
        id: 'creator',
        label: 'Creator',
        roles: [
            { id: 'content-strategist', title: 'Content Strategist', objective: 'Plant Inhalte nach Nachfrageclustern und Conversion-Zielen.' },
            { id: 'community-manager', title: 'Community Manager', objective: 'Steigert Interaktion und qualifiziert Rückmeldungen.' },
            { id: 'monetization-analyst', title: 'Monetization Analyst', objective: 'Vergleicht Sponsoring-, Produkt- und Abo-Umsätze pro Kanal.' },
        ],
        missionTemplates: [
            { key: 'format-demand-test', title: 'Format Demand Test', objective: 'Teste ein neues Content-Format mit Budgetlimit und Zielmetriken.' },
            { key: 'offer-to-audience-match', title: 'Offer-to-Audience Match', objective: 'Validiere Produkt-Markt-Passung für ein Creator-Angebot.' },
        ],
    },
    trades: {
        id: 'trades',
        label: 'Trades',
        roles: [
            { id: 'service-scheduler', title: 'Service Scheduler', objective: 'Optimiert Terminplanung, Einsatzfenster und Kapazitätsnutzung.' },
            { id: 'quote-specialist', title: 'Quote Specialist', objective: 'Verbessert Angebotsqualität, Annahmequote und Marge.' },
            { id: 'aftercare-lead', title: 'Aftercare Lead', objective: 'Steigert Folgeaufträge über strukturierte Nachbetreuung.' },
        ],
        missionTemplates: [
            { key: 'quote-turnaround-test', title: 'Quote Turnaround Test', objective: 'Verkürze Angebotslaufzeiten und messe Annahmequote.' },
            { key: 'service-package-validation', title: 'Service Package Validation', objective: 'Teste ein standardisiertes Leistungspaket in einem Mikrosegment.' },
        ],
    },
    hospitality: {
        id: 'hospitality',
        label: 'Hospitality',
        roles: [
            { id: 'guest-journey-owner', title: 'Guest Journey Owner', objective: 'Verbessert Gästeerlebnis von Buchung bis Review.' },
            { id: 'revenue-yield-operator', title: 'Revenue Yield Operator', objective: 'Optimiert Auslastung, Preisfenster und Direktbuchungsanteil.' },
            { id: 'experience-quality-auditor', title: 'Experience Quality Auditor', objective: 'Sichert Qualitätsstandards und wiederkehrende Nachfrage.' },
        ],
        missionTemplates: [
            { key: 'direct-booking-campaign', title: 'Direct Booking Campaign', objective: 'Teste Direktbuchungsanreize gegen OTA-Abhängigkeit.' },
            { key: 'guest-feedback-loop', title: 'Guest Feedback Loop', objective: 'Etabliere messbaren Review- und Verbesserungszyklus.' },
        ],
    },
});
const marketBenchmarkUrl = process.env.PORTAL_MARKET_DATA_URL?.trim() || '';
const marketBenchmarkToken = process.env.PORTAL_MARKET_DATA_TOKEN?.trim() || '';
const taxProfiles = parseTaxProfiles(process.env.PORTAL_TAX_PROFILES_JSON || '[]');
const portalStripeConnectMode = String(process.env.PORTAL_STRIPE_CONNECT_MODE || 'disabled').toLowerCase();
if (process.env.PORTAL_STRIPE_CONNECT_ENABLED === 'true' && !['sandbox', 'live'].includes(portalStripeConnectMode)) {
    throw new Error('PORTAL_STRIPE_CONNECT_MODE muss sandbox oder live sein, wenn Stripe Connect aktiviert ist.');
}
const portalStripeConnectEnabled = process.env.PORTAL_STRIPE_CONNECT_ENABLED === 'true';
const portalStripeConnectLive = portalStripeConnectEnabled && portalStripeConnectMode === 'live';
if (marketBenchmarkUrl) {
    const url = new URL(marketBenchmarkUrl);
    if (!['https:', ...(process.env.NODE_ENV === 'test' ? ['http:'] : [])].includes(url.protocol)
        || url.username || url.password || url.hash
        || (process.env.NODE_ENV !== 'test' && (!url.hostname.includes('.') || url.hostname === 'localhost'))) {
        throw new Error('PORTAL_MARKET_DATA_URL muss eine öffentliche HTTPS-URL ohne Zugangsdaten sein.');
    }
}
if (!Number.isSafeInteger(apiRateLimit) || apiRateLimit < 1 || apiRateLimit > 100_000
    || !Number.isSafeInteger(llmRateLimit) || llmRateLimit < 1 || llmRateLimit > 10_000
    || !Number.isSafeInteger(monthlyTokenLimit) || monthlyTokenLimit < 1 || monthlyTokenLimit > 100_000_000
    || !Number.isSafeInteger(premiumMonthlyTokenLimit) || premiumMonthlyTokenLimit < monthlyTokenLimit || premiumMonthlyTokenLimit > 100_000_000
    || !Number.isSafeInteger(errorRetentionDays) || errorRetentionDays < 1 || errorRetentionDays > 3650) {
    throw new Error('Portal-Limits und Error-Retention müssen positive, begrenzte Ganzzahlen sein.');
}
const stripe = /^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(process.env.STRIPE_SECRET_KEY || '')
    ? new Stripe(process.env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient(fetch) })
    : null;
const portalStripeWebhookSecret = () => {
    const dedicated = process.env.STRIPE_PORTAL_WEBHOOK_SECRET || '';
    return /^whsec_[A-Za-z0-9]+$/.test(dedicated) ? dedicated : process.env.STRIPE_WEBHOOK_SECRET || '';
};

fs.mkdirSync(path.dirname(databasePath), { recursive: true });
const db = new sqlite3.Database(databasePath);
db.configure('busyTimeout', 10_000);

let writeTail = Promise.resolve();

async function serializeWrite(work) {
    const previous = writeTail;
    let release;
    writeTail = new Promise(resolve => { release = resolve; });
    await previous;
    try {
        return await work();
    } finally {
        release();
    }
}

function run(sql, ...params) {
    return serializeWrite(() => new Promise((resolve, reject) => {
        db.run(sql, params, function onRun(error) {
            if (error) reject(error);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    }));
}

function get(sql, ...params) {
    return new Promise((resolve, reject) => {
        db.get(sql, params, (error, row) => {
            if (error) reject(error);
            else resolve(row);
        });
    });
}

function all(sql, ...params) {
    return new Promise((resolve, reject) => {
        db.all(sql, params, (error, rows) => {
            if (error) reject(error);
            else resolve(rows);
        });
    });
}

async function auditAccountEvent(userId, eventType, metadata = {}, req = null) {
    await run(
        `INSERT INTO portal_account_audit(user_id, event_type, metadata_json, ip_address, created_at) VALUES (?, ?, ?, ?, ?)`,
        userId, eventType, JSON.stringify(metadata).slice(0, 4000), req ? clientIp(req) : null, Date.now(),
    );
}

function connectionRun(connection, sql, ...params) {
    return new Promise((resolve, reject) => {
        connection.run(sql, params, function onRun(error) {
            if (error) reject(error);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

function connectionGet(connection, sql, ...params) {
    return new Promise((resolve, reject) => {
        connection.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
    });
}

function connectionAll(connection, sql, ...params) {
    return new Promise((resolve, reject) => {
        connection.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
    });
}

function transaction(work) {
    return serializeWrite(() => runTransaction(work));
}

async function runTransaction(work) {
    const connection = new sqlite3.Database(databasePath);
    connection.configure('busyTimeout', 10_000);
    try {
        await connectionRun(connection, 'PRAGMA foreign_keys = ON');
        await connectionRun(connection, 'BEGIN IMMEDIATE');
        try {
            const result = await work({
                run: (sql, ...params) => connectionRun(connection, sql, ...params),
                get: (sql, ...params) => connectionGet(connection, sql, ...params),
                all: (sql, ...params) => connectionAll(connection, sql, ...params),
            });
            await connectionRun(connection, 'COMMIT');
            return result;
        } catch (error) {
            await connectionRun(connection, 'ROLLBACK').catch(rollbackError => {
                console.error('[Portal] Rollback fehlgeschlagen:', rollbackError.message);
            });
            throw error;
        }
    } finally {
        await new Promise((resolve, reject) => connection.close(error => error ? reject(error) : resolve()));
    }
}

function hashToken(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function hashValue(input) {
    return crypto.createHash('sha256').update(String(input || ''), 'utf8').digest('hex');
}

function sanitizeMetadata(input) {
    if (!input || typeof input !== 'object') return {};
    const entries = Object.entries(input).slice(0, 20).map(([key, value]) => {
        const safeKey = String(key).trim().slice(0, 80);
        let safeValue = null;
        if (typeof value === 'string') safeValue = value.slice(0, 500);
        else if (typeof value === 'number' || typeof value === 'boolean') safeValue = value;
        else if (Array.isArray(value)) safeValue = value.slice(0, 30).map(item => String(item).slice(0, 120));
        else if (value && typeof value === 'object') safeValue = Object.fromEntries(
            Object.entries(value).slice(0, 20).map(([nestedKey, nestedValue]) => [
                String(nestedKey).slice(0, 80),
                Array.isArray(nestedValue)
                    ? nestedValue.slice(0, 30).map(item => String(item).slice(0, 120))
                    : typeof nestedValue === 'string'
                        ? nestedValue.slice(0, 500)
                        : typeof nestedValue === 'number' || typeof nestedValue === 'boolean'
                            ? nestedValue
                            : null,
            ]),
        );
        return [safeKey, safeValue];
    }).filter(([key]) => Boolean(key));
    return Object.fromEntries(entries);
}

function isSqliteConstraintError(error) {
    return Boolean(
        error
        && typeof error === 'object'
        && (error.code === 'SQLITE_CONSTRAINT' || String(error.message || '').includes('UNIQUE constraint failed')),
    );
}

function clientIp(req) {
    return req.ip || req.socket.remoteAddress || 'unknown';
}

function rateLimit(scope, limit, windowMs, keyForRequest) {
    return async (req, res, next) => {
        const key = keyForRequest(req);
        const now = Date.now();
        try {
            await run(
                `INSERT INTO portal_rate_limits(scope, rate_key, window_started_at, request_count)
                 VALUES (?, ?, ?, 1)
                 ON CONFLICT(scope, rate_key) DO UPDATE SET
                    request_count = CASE
                        WHEN portal_rate_limits.window_started_at <= ? THEN 1
                        ELSE portal_rate_limits.request_count + 1
                    END,
                    window_started_at = CASE
                        WHEN portal_rate_limits.window_started_at <= ? THEN excluded.window_started_at
                        ELSE portal_rate_limits.window_started_at
                    END`,
                scope, key, now, now - windowMs, now - windowMs,
            );
            const state = await get(
                'SELECT request_count FROM portal_rate_limits WHERE scope = ? AND rate_key = ?',
                scope, key,
            );
            if (state.request_count > limit) {
                res.set('Retry-After', String(Math.ceil(windowMs / 1000)));
                res.status(429).json({ error: 'Zu viele Anfragen. Bitte spaeter erneut versuchen.' });
                return;
            }
            next();
        } catch (error) {
            next(error);
        }
    };
}

async function monthlyTokenLimitForUser(userId) {
    return await userHasProductScope(userId, 'portal:workflow')
        ? premiumMonthlyTokenLimit
        : monthlyTokenLimit;
}

async function activeProductRowsForUser(userId) {
    return all(
        `SELECT product_id AS productId FROM portal_access_grants WHERE user_id = ? AND revoked_at IS NULL
         UNION
         SELECT product_id AS productId FROM portal_entitlements
         WHERE user_id = ? AND NOT EXISTS (
             SELECT 1 FROM portal_access_grants
             WHERE user_id = portal_entitlements.user_id
               AND product_id = portal_entitlements.product_id
         )`,
        userId, userId,
    );
}

async function activeCatalogProductsForUser(userId) {
    const activeIds = new Set((await activeProductRowsForUser(userId)).map(row => row.productId));
    return getStripeProducts().filter(product => activeIds.has(product.id));
}

async function userHasProductScope(userId, scope) {
    const products = await activeCatalogProductsForUser(userId);
    return products.some(product => product.scopes.includes(scope));
}

function requireProductScope(scope) {
    return async (req, res, next) => {
        try {
            const products = await activeCatalogProductsForUser(req.portalUser.id);
            const product = products.find(item => item.scopes.includes(scope));
            if (!product) {
                res.status(403).json({
                    error: `Der API-Scope "${scope}" ist für dieses Konto nicht freigeschaltet.`,
                    code: 'PRODUCT_SCOPE_REQUIRED',
                    requiredScope: scope,
                });
                return;
            }
            req.productAuthorization = { product, scope };
            next();
        } catch (error) {
            next(error);
        }
    };
}

async function recordProductUsage(userId, product, meter, quantity = 1, tx = null) {
    if (!product || !product.usageMeters.includes(meter) || !Number.isSafeInteger(quantity) || quantity < 1) {
        throw new Error('Ungültiger Produkt-Usage-Zähler.');
    }
    const monthKey = new Date().toISOString().slice(0, 7);
    const productDomain = meter.startsWith('firewall.')
        ? 'agent_firewall'
        : meter.startsWith('evidence.') || meter.startsWith('dispute.')
            ? 'evidence_layer'
            : product.productDomain;
    const execute = tx ? tx.run.bind(tx) : run;
    await execute(
        `INSERT INTO portal_product_usage(user_id, product_domain, meter_key, period_key, quantity, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, product_domain, meter_key, period_key) DO UPDATE SET
            quantity = portal_product_usage.quantity + excluded.quantity,
            updated_at = excluded.updated_at`,
        userId, productDomain, meter, monthKey, quantity, Date.now(),
    );
}

function getPublicBaseUrl() {
    const value = process.env.PUBLIC_BASE_URL || (process.env.NODE_ENV === 'production' ? '' : `http://localhost:${port}`);
    if (!value) throw new Error('PUBLIC_BASE_URL ist nicht konfiguriert.');
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
        || (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')) {
        throw new Error('PUBLIC_BASE_URL muss eine gültige öffentliche HTTPS-URL ohne Zugangsdaten sein.');
    }
    return url.origin;
}

async function checkPortalEmailProvider() {
    const apiKey = process.env.BREVO_API_KEY?.trim();
    const senderEmail = (process.env.SENDER_EMAIL || process.env.EMAIL_FROM || '').trim();
    if (!apiKey || !senderEmail) return { configured: false, ready: false, status: 503, reason: 'BREVO_API_KEY oder Absender fehlt.' };
    try {
        const response = await fetch('https://api.brevo.com/v3/account', { headers: { 'api-key': apiKey, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
        const body = await response.text();
        if (!response.ok) return { configured: true, ready: false, status: response.status, reason: body.slice(0, 300) };
        const account = JSON.parse(body || '{}');
        return { configured: true, ready: true, status: 200, accountEmail: String(account.email || '').replace(/(^.).*(@.*$)/, '$1***$2') || null };
    } catch (error) {
        return { configured: true, ready: false, status: 0, reason: error.message.slice(0, 300) };
    }
}

async function sendPortalEmail(email, subject, textContent, htmlContent) {
    const apiKey = process.env.BREVO_API_KEY?.trim();
    const senderEmail = (process.env.SENDER_EMAIL || process.env.EMAIL_FROM || '').trim();
    const senderName = (process.env.SENDER_NAME || 'NaturVitale').trim();
    if (!apiKey || !senderEmail) {
        throw new Error('E-Mail-Versand ist nicht konfiguriert (BREVO_API_KEY und SENDER_EMAIL erforderlich).');
    }
    const endpoint = process.env.BREVO_API_URL || 'https://api.brevo.com/v3/smtp/email';
    const endpointUrl = new URL(endpoint);
    if (endpointUrl.protocol !== 'https:' && process.env.NODE_ENV !== 'test') {
        throw new Error('BREVO_API_URL muss HTTPS verwenden.');
    }
    const response = await fetch(endpointUrl, {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'api-key': apiKey,
            'content-type': 'application/json',
        },
        body: JSON.stringify({
            sender: { email: senderEmail, name: senderName },
            to: [{ email }],
            subject,
            textContent,
            htmlContent,
        }),
        signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
        const details = (await response.text()).slice(0, 300);
        throw new Error(`Brevo E-Mail-Versand fehlgeschlagen (HTTP ${response.status}): ${details}`);
    }
}

async function createEmailToken(userId, purpose, email) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + (purpose === 'password_reset' ? 30 : 60) * 60 * 1000;
    await run(
        'INSERT INTO portal_user_tokens(token_hash, user_id, purpose, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
        hashToken(token), userId, purpose, expiresAt, Date.now(),
    );
    const url = new URL(purpose === 'email_verification' ? '/verify-email' : '/reset-password', getPublicBaseUrl());
    url.searchParams.set('token', token);
    const link = url.toString();
    const label = purpose === 'email_verification' ? 'E-Mail-Adresse bestätigen' : 'Passwort zurücksetzen';
    await sendPortalEmail(
        email,
        purpose === 'email_verification' ? 'Bitte bestätige deine E-Mail-Adresse' : 'Passwort zurücksetzen',
        `${label}: ${link}\n\nDer Link ist ${purpose === 'email_verification' ? '60' : '30'} Minuten gültig. Falls du diese Anfrage nicht gestellt hast, ignoriere diese E-Mail.`,
        `<p><a href="${link}">${label}</a></p><p>Der Link ist ${purpose === 'email_verification' ? '60' : '30'} Minuten gültig. Falls du diese Anfrage nicht gestellt hast, ignoriere diese E-Mail.</p>`,
    );
}

function logPortalError(error, req, userId = null) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
    const stack = error instanceof Error ? (error.stack || '').slice(0, 4000) : '';
    const requestPath = `${req.method} ${req.path}`.slice(0, 300);
    run(
        'INSERT INTO portal_error_events(user_id, request_path, message, stack, created_at) VALUES (?, ?, ?, ?, ?)',
        userId, requestPath, message, stack, Date.now(),
    ).catch(loggingError => console.error('[Portal] Fehler konnte nicht protokolliert werden:', loggingError.message));
    console.error('[Portal]', { requestPath, userId, message });
}

function getCookie(req, name) {
    const cookieHeader = req.get('cookie') || '';
    const prefix = `${name}=`;
    const entry = cookieHeader.split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
    const token = entry ? entry.slice(prefix.length) : '';
    return /^[a-f0-9]{64}$/.test(token) ? token : '';
}

function enforceSameOrigin(req, res, next) {
    const origin = req.get('origin');
    if (!origin) {
        next();
        return;
    }

    try {
        if (new URL(origin).host === req.get('host')) {
            next();
            return;
        }
    } catch {
        // Reject malformed origins below.
    }
    res.status(403).json({ error: 'Ungueltige Herkunft der Anfrage.' });
}

async function loadUser(req, _res, next) {
    try {
        const token = getCookie(req, 'nv_portal_session');
        if (token) {
            req.portalUser = await get(
                `SELECT users.id, users.email, users.email_verified_at, users.created_at
                 FROM portal_sessions
                 JOIN portal_users AS users ON users.id = portal_sessions.user_id
                 WHERE portal_sessions.token_hash = ? AND portal_sessions.expires_at > ?`,
                hashToken(token),
                Date.now()
            );
        }
        next();
    } catch (error) {
        next(error);
    }
}

function requireUser(req, res, next) {
    if (!req.portalUser) {
        res.status(401).json({ error: 'Bitte melde dich an.' });
        return;
    }
    if (!req.portalUser.email_verified_at) {
        res.status(403).json({ error: 'Bitte bestätige zuerst deine E-Mail-Adresse.' });
        return;
    }
    next();
}

async function createSession(userId, req, res) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + sessionLifetimeMs;
    await run('INSERT INTO portal_sessions(token_hash, user_id, expires_at, created_at, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
        hashToken(token), userId, expiresAt, Date.now(), clientIp(req), String(req.get('user-agent') || '').slice(0, 300));
    await auditAccountEvent(userId, 'session.created', { expiresAt }, req);
    res.cookie('nv_portal_session', token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        maxAge: sessionLifetimeMs,
    });
}

function normalizeIdeaInput(body) {
    const topic = typeof body?.topic === 'string' ? body.topic.trim() : '';
    const audience = typeof body?.audience === 'string' ? body.audience.trim() : '';
    const strengths = typeof body?.strengths === 'string' ? body.strengths.trim() : '';
    const marketCountry = typeof body?.marketCountry === 'string' ? body.marketCountry.trim() : '';
    const currency = typeof body?.currency === 'string' ? body.currency.trim().toUpperCase() : '';
    const industry = typeof body?.industry === 'string' ? body.industry.trim() : '';
    const unitPrice = parseAmount(body?.unitPrice);
    const expectedMonthlySales = parseAmount(body?.expectedMonthlySales);
    const variableCostPerSale = parseAmount(body?.variableCostPerSale);
    const monthlyFixedCosts = parseAmount(body?.monthlyFixedCosts);
    const currencyScale = getCurrencyScale(currency);
    if (topic.length < 3 || topic.length > 120 || audience.length > 120 || strengths.length > 120
        || marketCountry.length < 2 || marketCountry.length > 100 || !currencyScale
        || !Object.hasOwn(industryProfiles, industry)
        || unitPrice === null || unitPrice <= 0 || unitPrice > 1_000_000
        || !Number.isSafeInteger(expectedMonthlySales) || expectedMonthlySales < 1 || expectedMonthlySales > 100_000
        || variableCostPerSale === null || variableCostPerSale < 0 || variableCostPerSale > 1_000_000
        || monthlyFixedCosts === null || monthlyFixedCosts < 0 || monthlyFixedCosts > 1_000_000) {
        return null;
    }
    const moneyInputs = [unitPrice, variableCostPerSale, monthlyFixedCosts]
        .map(value => toMinorUnits(value, currencyScale));
    if (moneyInputs.some(value => value === null) || moneyInputs[0] <= 0) return null;
    return {
        topic,
        audience: audience || 'Menschen mit einem konkreten Bedarf',
        strengths: strengths || 'Fachwissen und persoenliche Umsetzung',
        marketCountry,
        currency,
        industry,
        unitPriceMinor: moneyInputs[0],
        expectedMonthlySales,
        variableCostPerSaleMinor: moneyInputs[1],
        monthlyFixedCostsMinor: moneyInputs[2],
    };
}

function parseAmount(value) {
    if ((typeof value !== 'number' && typeof value !== 'string')
        || (typeof value === 'string' && !value.trim())) return null;
    const amount = Number(value);
    return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function getCurrencyScale(currency) {
    if (!/^[A-Z]{3}$/.test(currency)) return null;
    if (!Intl.supportedValuesOf('currency').includes(currency)) return null;
    try {
        const digits = new Intl.NumberFormat('en', { style: 'currency', currency })
            .resolvedOptions().maximumFractionDigits;
        return 10 ** digits;
    } catch {
        return null;
    }
}

function toMinorUnits(amount, currencyScale) {
    const minorUnits = Math.round(amount * currencyScale);
    return Number.isSafeInteger(minorUnits) ? minorUnits : null;
}

function fromMinorUnits(amount, currencyScale) {
    const digits = Math.log10(currencyScale);
    return Number((amount / currencyScale).toFixed(digits));
}

function buildBusinessCase(input) {
    const currencyScale = getCurrencyScale(input.currency);
    const industry = industryProfiles[input.industry];
    const taxProfile = taxProfiles.find(profile => profile.country.toLowerCase() === input.marketCountry.toLowerCase()) || null;
    const unitMarginMinor = input.unitPriceMinor - input.variableCostPerSaleMinor;
    const monthlyRevenueMinor = input.unitPriceMinor * input.expectedMonthlySales;
    const monthlyVariableCostsMinor = input.variableCostPerSaleMinor * input.expectedMonthlySales;
    const monthlyResultMinor = monthlyRevenueMinor - monthlyVariableCostsMinor - input.monthlyFixedCostsMinor;
    return {
        marketCountry: input.marketCountry,
        currency: input.currency,
        industry: input.industry,
        industryLabel: industry.label,
        industryMetrics: industry.metrics,
        taxProfile: taxProfile
            ? {
                status: 'reference_only',
                vatRatePercent: taxProfile.vatRatePercent,
                verifiedAt: taxProfile.verifiedAt,
                verifiedBy: taxProfile.verifiedBy,
                sourceUrl: taxProfile.sourceUrl,
            }
            : { status: 'not_configured' },
        paymentMode: 'manual_recording',
        assumptions: {
            unitPrice: fromMinorUnits(input.unitPriceMinor, currencyScale),
            expectedMonthlySales: input.expectedMonthlySales,
            variableCostPerSale: fromMinorUnits(input.variableCostPerSaleMinor, currencyScale),
            monthlyFixedCosts: fromMinorUnits(input.monthlyFixedCostsMinor, currencyScale),
        },
        monthlyProjection: {
            revenue: fromMinorUnits(monthlyRevenueMinor, currencyScale),
            variableCosts: fromMinorUnits(monthlyVariableCostsMinor, currencyScale),
            fixedCosts: fromMinorUnits(input.monthlyFixedCostsMinor, currencyScale),
            operatingResultBeforeTax: fromMinorUnits(monthlyResultMinor, currencyScale),
            breakEvenMonthlySales: unitMarginMinor > 0
                ? Math.ceil(input.monthlyFixedCostsMinor / unitMarginMinor)
                : null,
        },
        taxStatus: 'not_calculated',
    };
}

function buildFirstIncomeBlueprint(input) {
    const experience = String(input?.experience || '').trim().slice(0, 300);
    const interests = String(input?.interests || '').trim().slice(0, 300);
    const availableHours = Math.max(1, Math.min(40, Number(input?.availableHoursPerWeek) || 5));
    const startingBudget = Math.max(0, Math.min(10_000, Number(input?.startingBudget) || 0));
    const marketCountry = String(input?.marketCountry || 'Deutschland').trim().slice(0, 100);
    if (experience.length < 3 || interests.length < 3) throw Object.assign(new Error('Erfahrung und Interessen müssen jeweils mindestens 3 Zeichen enthalten.'), { statusCode: 400 });
    const base = `${interests}; ${experience}`;
    const pathways = [
        {
            type: 'micro_service',
            title: 'Bezahlter Mikroauftrag',
            fitScore: availableHours >= 3 ? 92 : 78,
            offer: `Ein klar begrenzter Auftrag rund um ${interests}, der innerhalb von 60–120 Minuten vorbereitet und geliefert wird.`,
            customer: 'Eine kleine, klar erreichbare Zielgruppe mit einem wiederkehrenden, konkreten Problem.',
            suggestedPriceEur: startingBudget < 100 ? 49 : 99,
            whyNow: 'Geringer Vorlauf: Zuerst ein bezahlter Test, erst danach Produkte oder zusätzliche Kosten.',
        },
        {
            type: 'guided_template',
            title: 'Digitale Anleitung oder Vorlage',
            fitScore: availableHours >= 5 ? 86 : 72,
            offer: `Eine praktische Anleitung, Vorlage oder Checkliste, die ${interests} für Anfänger schneller nutzbar macht.`,
            customer: 'Menschen ohne Vorwissen, die einen sicheren Schritt-für-Schritt-Ablauf benötigen.',
            suggestedPriceEur: 19,
            whyNow: 'Einmal erstellen, mit echten Nutzern testen und bei Nachfrage iterativ verbessern.',
        },
        {
            type: 'content_to_lead',
            title: 'Vertriebsserie mit qualifizierender Anfrage',
            fitScore: startingBudget === 0 ? 84 : 76,
            offer: `Kurze Lern- und Hilfsinhalte zu ${interests} mit einer eindeutigen Anfrage für eine kostenlose Diagnose oder einen kleinen Pilot.`,
            customer: 'Lokale oder digitale Interessenten, die durch konkrete Beispiele entscheiden können.',
            suggestedPriceEur: 0,
            whyNow: 'Baut Reichweite und Belege auf, ohne vorab große Werbebudgets einzusetzen.',
        },
    ].sort((a, b) => b.fitScore - a.fitScore);
    const steps = [
        `Tag 1: Ein Problem aus „${base}“ auswählen und genau eine Zielgruppe benennen.`,
        'Tag 2: Angebot mit Preis, Umfang, Zeitbedarf und messbarem Ergebnis formulieren.',
        'Tag 3–4: Zwei konkrete Beispiele oder eine kostenlose Vorleistung als Beleg vorbereiten.',
        'Tag 5–7: Fünf bis zehn passende Personen ansprechen; Reaktionen und Einwände dokumentieren.',
        'Tag 8–10: Ein bezahltes Mini-Pilotangebot mit klarer Abnahme anbieten.',
        'Tag 11–14: Ergebnis und wiederholte Nachfrage prüfen; nur den funktionierenden Weg ausbauen.',
    ];
    return {
        marketCountry,
        availableHoursPerWeek: availableHours,
        startingBudget,
        disclaimers: [
            'Keine Einkommensgarantie: Ergebnisse hängen von Nachfrage, Ausführung, Preis, Wettbewerb und externer Freigabe ab.',
            'Kein frei automatisierbarer Kaufabschluss, Cold Outreach oder Konto ohne ausdrückliche Nutzerfreigabe.',
        ],
        recommendation: pathways[0],
        pathways,
        fourteenDayPlan: steps,
        validationTargets: {
            conversations: 5,
            qualifiedProblems: 2,
            paidPilots: 1,
            repeatOrReferralSignals: 1,
        },
        revenueShare: {
            platformPercent: 30,
            ownerPercent: 70,
            appliesTo: 'extern verifizierte Venture-Umsätze',
            automaticTransfer: false,
        },
    };
}

function getValidationActionTitles(idea) {
    const candidates = Array.isArray(idea?.industryValidationSteps) && idea.industryValidationSteps.length
        ? idea.industryValidationSteps
        : idea?.firstSteps;
    if (!Array.isArray(candidates)) return [];
    return candidates
        .filter(step => typeof step === 'string' && step.trim())
        .slice(0, 5)
        .map(step => step.trim().slice(0, 300));
}

async function ensureIdeaValidationActions(tx, ideaId, userId, idea) {
    const existing = await tx.get(
        'SELECT COUNT(*) AS count FROM portal_idea_actions WHERE idea_id = ? AND user_id = ?',
        ideaId, userId,
    );
    if (existing.count > 0) return;
    const now = Date.now();
    for (const [position, actionText] of getValidationActionTitles(idea).entries()) {
        await tx.run(
            `INSERT OR IGNORE INTO portal_idea_actions
                (idea_id, user_id, position, action_text, status, result_note, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'todo', '', ?, ?)`,
            ideaId, userId, position, actionText, now, now,
        );
    }
}

function parseTaxProfiles(value) {
    let parsed;
    try {
        parsed = JSON.parse(value);
    } catch (error) {
        throw new Error(`PORTAL_TAX_PROFILES_JSON ist ungültiges JSON: ${error.message}`);
    }
    if (!Array.isArray(parsed) || parsed.length > 100) {
        throw new Error('PORTAL_TAX_PROFILES_JSON muss ein Array mit höchstens 100 geprüften Profilen sein.');
    }
    const countries = new Set();
    return parsed.map(profile => {
        const country = typeof profile?.country === 'string' ? profile.country.trim() : '';
        const verifiedBy = typeof profile?.verifiedBy === 'string' ? profile.verifiedBy.trim() : '';
        const sourceUrl = typeof profile?.sourceUrl === 'string' ? profile.sourceUrl.trim() : '';
        const verifiedAt = typeof profile?.verifiedAt === 'string' ? profile.verifiedAt : '';
        const vatRatePercent = profile?.vatRatePercent;
        let parsedUrl;
        try {
            parsedUrl = new URL(sourceUrl);
        } catch {
            parsedUrl = null;
        }
        const countryKey = country.toLowerCase();
        if (!country || country.length > 100 || countries.has(countryKey)
            || !Number.isFinite(vatRatePercent) || vatRatePercent < 0 || vatRatePercent > 100
            || !verifiedBy || verifiedBy.length > 120 || !Number.isFinite(Date.parse(verifiedAt))
            || !parsedUrl || parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password) {
            throw new Error('Jedes Steuerprofil benötigt ein eindeutiges Land, einen Satz von 0 bis 100 %, Prüfdatum, Prüfstelle und HTTPS-Quelle.');
        }
        countries.add(countryKey);
        return { country, vatRatePercent, verifiedAt, verifiedBy, sourceUrl: parsedUrl.toString() };
    });
}

function normalizeWorkflowInput(body) {
    const goal = typeof body?.goal === 'string' ? body.goal.trim() : '';
    const audience = typeof body?.audience === 'string' ? body.audience.trim() : '';
    const constraints = typeof body?.constraints === 'string' ? body.constraints.trim() : '';
    if (goal.length < 3 || goal.length > 300 || audience.length > 120 || constraints.length > 300) {
        return null;
    }
    return {
        goal,
        audience: audience || 'Noch nicht festgelegt',
        constraints: constraints || 'Einfacher manueller Ablauf ohne externe Aktionen',
    };
}

function isStringList(value, minLength, maxLength, itemMaxLength) {
    return Array.isArray(value)
        && value.length >= minLength
        && value.length <= maxLength
        && value.every(item => typeof item === 'string' && item.trim().length > 0 && item.length <= itemMaxLength);
}

async function generateStructuredContent(name, systemPrompt, input, schema, maxCompletionTokens = llmMaxCompletionTokens) {
    return {
        result: generateLocalContent(name, input),
        totalTokens: 0,
    };
}

async function generateIdea(input) {
    const industry = industryProfiles[input.industry];
    const generated = await generateStructuredContent(
        'portal_business_idea',
        `Du bist Stella, der KI-Agent für Geschäftsideen im Natur-Vitale-Portal. Erstelle einen konkreten, überprüfbaren Entwurf auf Deutsch für das vom Nutzer genannte Land und die Branche ${industry.label}. Nutze passende Branchenbegriffe, Kennzahlen und nächste Schritte, aber erfinde keine Markt- oder Umsatzdaten und behaupte keine Recherche. Preise und Verkäufe sind nur die separat berechneten Nutzereingaben. Keine garantierten Einnahmen, Heilversprechen oder externen Aktionen.`,
        {
            topic: input.topic,
            audience: input.audience,
            strengths: input.strengths,
            marketCountry: input.marketCountry,
            currency: input.currency,
            industry: industry.label,
            industryMetrics: industry.metrics,
            validationSteps: industry.validationSteps,
        },
        {
            type: 'object',
            additionalProperties: false,
            required: [
                'title', 'summary', 'businessModel', 'customerProfile', 'valueProposition',
                'validationMetric', 'offerTitle', 'offerDescription', 'offerDeliverables', 'firstSteps',
            ],
            properties: {
                title: { type: 'string' },
                summary: { type: 'string' },
                businessModel: { type: 'string' },
                customerProfile: { type: 'string' },
                valueProposition: { type: 'string' },
                validationMetric: { type: 'string' },
                offerTitle: { type: 'string' },
                offerDescription: { type: 'string' },
                offerDeliverables: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 },
                firstSteps: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 5 },
            },
        },
    );
    const result = generated.result;
    if (typeof result.title !== 'string' || !result.title.trim() || result.title.length > 120
        || typeof result.summary !== 'string' || !result.summary.trim() || result.summary.length > 1200
        || typeof result.businessModel !== 'string' || !result.businessModel.trim() || result.businessModel.length > 500
        || typeof result.customerProfile !== 'string' || !result.customerProfile.trim() || result.customerProfile.length > 500
        || typeof result.valueProposition !== 'string' || !result.valueProposition.trim() || result.valueProposition.length > 500
        || typeof result.validationMetric !== 'string' || !result.validationMetric.trim() || result.validationMetric.length > 300
        || typeof result.offerTitle !== 'string' || !result.offerTitle.trim() || result.offerTitle.length > 120
        || typeof result.offerDescription !== 'string' || !result.offerDescription.trim() || result.offerDescription.length > 700
        || !isStringList(result.offerDeliverables, 2, 4, 200)
        || !isStringList(result.firstSteps, 3, 5, 300)) {
        throw new Error('Die lokale Vorlage entspricht nicht dem erwarteten Ideenformat.');
    }
    return {
        totalTokens: generated.totalTokens,
        output: {
            title: result.title.trim(),
            summary: result.summary.trim(),
            businessModel: result.businessModel.trim(),
            customerProfile: result.customerProfile.trim(),
            valueProposition: result.valueProposition.trim(),
            validationMetric: result.validationMetric.trim(),
            offerDraft: {
                title: result.offerTitle.trim(),
                description: result.offerDescription.trim(),
                deliverables: result.offerDeliverables.map(item => item.trim()),
            },
            firstSteps: result.firstSteps.map(step => step.trim()),
            generationMethod: 'local_template',
            industryValidationSteps: industry.validationSteps,
            commercialCase: buildBusinessCase(input),
            executionPolicy: 'Entwurf: keine externe Aktion, Zahlung oder automatische Ausfuehrung wurde gestartet.',
        },
    };
}

function normalizeSocialPlatforms(value) {
    if (!Array.isArray(value) || value.length < 1 || value.length > 3
        || !value.every(platform => typeof platform === 'string' && Object.hasOwn(socialPlatforms, platform))
        || new Set(value).size !== value.length) return null;
    return value;
}

function validateMarketBenchmarks(value, country, industry) {
    const source = typeof value?.source === 'string' ? value.source.trim() : '';
    const sourceUrl = typeof value?.sourceUrl === 'string' ? value.sourceUrl.trim() : '';
    const asOf = typeof value?.asOf === 'string' ? value.asOf : '';
    const responseCountry = typeof value?.country === 'string' ? value.country.trim() : '';
    const responseIndustry = typeof value?.industry === 'string' ? value.industry.trim() : '';
    const metrics = value?.metrics;
    let parsedSourceUrl;
    try {
        parsedSourceUrl = new URL(sourceUrl);
    } catch {
        parsedSourceUrl = null;
    }
    if (!responseCountry || responseCountry.toLowerCase() !== country.toLowerCase()
        || !responseIndustry || responseIndustry.toLowerCase() !== industry.toLowerCase()
        || !source || source.length > 200 || !parsedSourceUrl || parsedSourceUrl.protocol !== 'https:'
        || parsedSourceUrl.username || parsedSourceUrl.password || !Number.isFinite(Date.parse(asOf))
        || !Array.isArray(metrics) || metrics.length < 1 || metrics.length > 20) {
        throw new Error('Der Marktdatenanbieter lieferte keine gültigen Herkunfts- und Kennzahldaten.');
    }
    const normalizedMetrics = metrics.map(metric => {
        const name = typeof metric?.name === 'string' ? metric.name.trim() : '';
        const unit = typeof metric?.unit === 'string' ? metric.unit.trim() : '';
        const value = metric?.value;
        const sampleSize = metric?.sampleSize ?? null;
        if (!name || name.length > 120 || !unit || unit.length > 40
            || (typeof value !== 'number' && typeof value !== 'string')
            || (typeof value === 'number' && !Number.isFinite(value))
            || (typeof value === 'string' && (!value.trim() || value.length > 120))
            || (sampleSize !== null && (!Number.isSafeInteger(sampleSize) || sampleSize < 1 || sampleSize > 1_000_000_000))) {
            throw new Error('Der Marktdatenanbieter lieferte eine ungültige Kennzahl.');
        }
        return { name, value, unit, sampleSize };
    });
    return {
        country,
        industry,
        source,
        sourceUrl: parsedSourceUrl.toString(),
        asOf: new Date(asOf).toISOString(),
        metrics: normalizedMetrics,
        provenance: 'external_provider',
        disclaimer: 'Externe Stichprobe, keine Umsatzprognose. Quelle, Aktualität und Eignung vor Geschäftsentscheidungen prüfen.',
    };
}

async function fetchMarketBenchmarks(country, industry) {
    if (!marketBenchmarkUrl) {
        const error = new Error('Es ist kein geprüfter Marktdatenanbieter konfiguriert.');
        error.statusCode = 503;
        throw error;
    }
    const url = new URL(marketBenchmarkUrl);
    url.searchParams.set('country', country);
    url.searchParams.set('industry', industry);
    const response = await fetch(url, {
        headers: {
            accept: 'application/json',
            ...(marketBenchmarkToken ? { authorization: `Bearer ${marketBenchmarkToken}` } : {}),
        },
        signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
        const error = new Error(`Marktdatenanbieter antwortete mit HTTP ${response.status}.`);
        error.statusCode = 502;
        throw error;
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
        const error = new Error('Marktdatenanbieter lieferte kein JSON.');
        error.statusCode = 502;
        throw error;
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > 32_768) {
        const error = new Error('Antwort des Marktdatenanbieters ist zu groß.');
        error.statusCode = 502;
        throw error;
    }
    let payload;
    try {
        const reader = response.body?.getReader();
        if (!reader) throw new Error('Marktdatenanbieter lieferte keinen Antwortinhalt.');
        const chunks = [];
        let byteLength = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            byteLength += value.byteLength;
            if (byteLength > 32_768) {
                await reader.cancel();
                throw new Error('Antwort des Marktdatenanbieters ist zu groß.');
            }
            chunks.push(Buffer.from(value));
        }
        payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch (error) {
        error.statusCode = 502;
        throw error;
    }
    return validateMarketBenchmarks(payload, country, industry);
}

async function generateSocialDrafts(idea, platforms) {
    const generated = await generateStructuredContent(
        'portal_social_drafts',
        'Du bist eine vorsichtige Marketing-Redaktion. Erstelle für die angefragten Plattformen jeweils einen plattformgerechten Social-Media-Entwurf und separate Werbe-Copy auf Deutsch. Nutze nur belegte Angaben aus der Geschäftsidee; erfinde keine Preise, Produktmerkmale, Kundenstimmen, Marktbehauptungen, Garantien oder Heilversprechen. Keine Veröffentlichung oder externe Aktion ausführen.',
        {
            idea: {
                title: idea.title,
                summary: idea.summary,
                industry: idea.commercialCase?.industryLabel,
                audience: idea.customerProfile,
                valueProposition: idea.valueProposition,
                offer: idea.offerDraft,
                marketCountry: idea.commercialCase?.marketCountry,
            },
            platforms: platforms.map(platform => ({
                id: platform,
                label: socialPlatforms[platform].label,
                maximumPostLength: socialPlatforms[platform].maxLength,
            })),
        },
        {
            type: 'object',
            additionalProperties: false,
            required: ['drafts'],
            properties: {
                drafts: {
                    type: 'array',
                    minItems: platforms.length,
                    maxItems: platforms.length,
                    items: {
                        type: 'object',
                        additionalProperties: false,
                        required: ['platform', 'post', 'adHeadline', 'adCopy', 'callToAction'],
                        properties: {
                            platform: { type: 'string', enum: platforms },
                            post: { type: 'string' },
                            adHeadline: { type: 'string' },
                            adCopy: { type: 'string' },
                            callToAction: { type: 'string' },
                        },
                    },
                },
            },
        },
        socialDraftCompletionTokens,
    );
    const drafts = generated.result.drafts;
    if (!Array.isArray(drafts) || drafts.length !== platforms.length
        || new Set(drafts.map(draft => draft.platform)).size !== platforms.length
        || !platforms.every(platform => drafts.some(draft => draft.platform === platform))
        || drafts.some(draft => !Object.hasOwn(socialPlatforms, draft.platform)
            || typeof draft.post !== 'string' || !draft.post.trim()
            || draft.post.length > socialPlatforms[draft.platform].maxLength
            || typeof draft.adHeadline !== 'string' || !draft.adHeadline.trim() || draft.adHeadline.length > 120
            || typeof draft.adCopy !== 'string' || !draft.adCopy.trim() || draft.adCopy.length > 1000
            || typeof draft.callToAction !== 'string' || !draft.callToAction.trim() || draft.callToAction.length > 120)) {
        throw new Error('Die lokale Vorlage entspricht nicht dem erwarteten Social-Draft-Format.');
    }
    return {
        totalTokens: generated.totalTokens,
        output: drafts.map(draft => ({
            platform: draft.platform,
            platformLabel: socialPlatforms[draft.platform].label,
            post: draft.post.trim(),
            adHeadline: draft.adHeadline.trim(),
            adCopy: draft.adCopy.trim(),
            callToAction: draft.callToAction.trim(),
            status: 'draft',
            approvalRequired: true,
            generationMethod: 'local_template',
        })),
    };
}

async function generateWorkflow(input) {
    const generated = await generateStructuredContent(
        'portal_business_workflow',
        'Du bist Stella, der KI-Agent für manuelle Geschäftsabläufe im Natur-Vitale-Portal. Erstelle auf Deutsch einen konkreten, nachvollziehbaren Workflow. Keine externen Aktionen ausführen, keine Zugangsdaten verlangen und vor jeder späteren Automatisierung menschliche Freigabe vorsehen.',
        input,
        {
            type: 'object',
            additionalProperties: false,
            required: ['title', 'summary', 'steps', 'successMetric', 'approvalBoundary'],
            properties: {
                title: { type: 'string' },
                summary: { type: 'string' },
                steps: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 7 },
                successMetric: { type: 'string' },
                approvalBoundary: { type: 'string' },
            },
        },
    );
    const result = generated.result;
    if (typeof result.title !== 'string' || !result.title.trim() || result.title.length > 120
        || typeof result.summary !== 'string' || !result.summary.trim() || result.summary.length > 1200
        || !isStringList(result.steps, 3, 7, 300)
        || typeof result.successMetric !== 'string' || !result.successMetric.trim() || result.successMetric.length > 300
        || typeof result.approvalBoundary !== 'string' || !result.approvalBoundary.trim() || result.approvalBoundary.length > 300) {
        throw new Error('Die lokale Vorlage entspricht nicht dem erwarteten Workflow-Format.');
    }
    return {
        totalTokens: generated.totalTokens,
        output: {
            title: result.title.trim(),
            summary: result.summary.trim(),
            steps: result.steps.map(step => step.trim()),
            successMetric: result.successMetric.trim(),
            approvalBoundary: result.approvalBoundary.trim(),
            generationMethod: 'local_template',
        },
    };
}

async function generateLocalOutput(input, generator) {
    const generated = await generator(input);
    return generated.output;
}

function parseJsonObject(value) {
    try {
        const parsed = JSON.parse(typeof value === 'string' ? value : '{}');
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

function parseJsonArray(value) {
    try {
        const parsed = JSON.parse(typeof value === 'string' ? value : '[]');
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function parseJsonValue(value, fallback = null) {
    try {
        return JSON.parse(typeof value === 'string' ? value : 'null');
    } catch {
        return fallback;
    }
}

function normalizePortalTenantId(value) {
    const tenantId = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9_-]{1,79}$/.test(tenantId)) return null;
    return tenantId;
}

function defaultPortalBusinessTenantId(userId) {
    return `tenant-${userId}`;
}

function normalizePortalBusinessUserId(value) {
    const userId = typeof value === 'string' ? value.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9._-]{1,79}$/.test(userId)) return null;
    return userId;
}

function integrationEncryptionKey() {
    const raw = String(process.env.BUSINESS_OS_SECRET_KEY || process.env.PORTAL_BACKUP_KEY || '').trim();
    if (!raw) return null;
    if (/^[a-f0-9]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    const asBase64 = Buffer.from(raw, 'base64');
    if (asBase64.length === 32 && asBase64.toString('base64').replace(/=+$/g, '') === raw.replace(/=+$/g, '')) {
        return asBase64;
    }
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

function encryptIntegrationSecret(secretValue) {
    const key = integrationEncryptionKey();
    if (!key || key.length !== 32) {
        throw new Error('BUSINESS_OS_SECRET_KEY oder PORTAL_BACKUP_KEY muss für Integration-Secrets konfiguriert sein.');
    }
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(secretValue, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
        ciphertext: Buffer.concat([ciphertext, authTag]).toString('base64'),
        nonce: iv.toString('base64'),
    };
}

function normalizeIntegrationProvider(input) {
    const provider = typeof input === 'string' ? input.trim().toLowerCase() : '';
    return PORTAL_INTEGRATION_PROVIDERS.includes(provider) ? provider : null;
}

function normalizeIntegrationConfig(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
    const payload = sanitizeMetadata(input);
    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, 'utf8') > 12_000) {
        throw new Error('config ist zu groß.');
    }
    return payload;
}

function redactIntegrationConfig(input) {
    const config = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    return Object.fromEntries(Object.entries(config).map(([key, value]) => {
        if (/secret|token|password|webhookkey|api[_-]?key/i.test(key)) {
            return [key, value ? '***' : null];
        }
        return [key, value];
    }));
}

function normalizeIntegrationSecretInput(input) {
    if (input == null || input === '') return null;
    if (typeof input === 'string') {
        const value = input.trim();
        if (!value) return null;
        if (Buffer.byteLength(value, 'utf8') > 12_000) throw new Error('secret ist zu groß.');
        return value;
    }
    if (typeof input === 'object' && !Array.isArray(input)) {
        const value = JSON.stringify(sanitizeMetadata(input));
        if (Buffer.byteLength(value, 'utf8') > 12_000) throw new Error('secret ist zu groß.');
        return value;
    }
    throw new Error('secret muss ein String oder JSON-Objekt sein.');
}

function defaultBusinessIntegrationPolicy(tenantId, businessUserId) {
    return {
        tenantId,
        businessUserId,
        requireExplicitConsent: true,
        requireSensitiveApproval: true,
        allowOutboundEmail: false,
        allowContractActions: false,
        allowPaymentActions: false,
        allowPublishingActions: false,
        updatedBy: 'system-default',
        updatedAt: null,
    };
}

function mapBusinessIntegrationPolicy(row, tenantId, businessUserId) {
    if (!row) return defaultBusinessIntegrationPolicy(tenantId, businessUserId);
    return {
        tenantId: row.tenant_id,
        businessUserId: row.business_user_id,
        requireExplicitConsent: Boolean(row.require_explicit_consent),
        requireSensitiveApproval: Boolean(row.require_sensitive_approval),
        allowOutboundEmail: Boolean(row.allow_outbound_email),
        allowContractActions: Boolean(row.allow_contract_actions),
        allowPaymentActions: Boolean(row.allow_payment_actions),
        allowPublishingActions: Boolean(row.allow_publishing_actions),
        updatedBy: row.updated_by,
        updatedAt: row.updated_at,
    };
}

async function getBusinessIntegrationPolicy(accountUserId, tenantId, businessUserId) {
    const row = await get(
        `SELECT *
         FROM portal_business_user_integration_policies
         WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?`,
        accountUserId,
        tenantId,
        businessUserId,
    );
    return mapBusinessIntegrationPolicy(row, tenantId, businessUserId);
}

function mapPortalIntegrationConnection(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        businessUserId: row.business_user_id,
        provider: row.provider,
        status: row.status,
        config: redactIntegrationConfig(parseJsonObject(row.config_json)),
        secretConfigured: Boolean(row.secret_ciphertext),
        secretMasked: row.secret_ciphertext ? '***' : null,
        lastError: row.last_error || null,
        lastSuccessAt: row.last_success_at || null,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function eventDedupeKey(provider, sourceEventId, payload) {
    if (sourceEventId) return `${provider}:${sourceEventId}`;
    return `${provider}:${hashValue(JSON.stringify(payload || {}))}`;
}

function integrationEventFromPayload(provider, payloadInput) {
    const payload = payloadInput && typeof payloadInput === 'object' ? payloadInput : {};
    const eventType = typeof payload.eventType === 'string'
        ? payload.eventType.trim()
        : typeof payload.type === 'string'
            ? payload.type.trim()
            : `${provider}.event`;
    const sourceEventId = typeof payload.sourceEventId === 'string'
        ? payload.sourceEventId.trim()
        : typeof payload.id === 'string'
            ? payload.id.trim()
            : '';
    const summaryFallback = `Integration-Event ${eventType} verarbeitet.`;

    if (provider === 'stripe') {
        const session = payload?.data?.object || {};
        const stripeType = typeof payload.type === 'string' ? payload.type : eventType;
        const paid = session.payment_status === 'paid';
        return {
            eventType: stripeType,
            sourceEventId: sourceEventId || (typeof payload.id === 'string' ? payload.id.trim() : ''),
            verified: paid && ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(stripeType),
            status: paid ? 'verified' : 'pending',
            outcomeType: paid ? 'revenue' : 'other',
            amountMinor: Number.isSafeInteger(Number(session.amount_total)) ? Number(session.amount_total) : 0,
            currency: normalizePortalCurrency(session.currency, 'EUR'),
            summary: paid
                ? `Stripe-Checkout ${session.id || ''} bezahlt (${Number(session.amount_total || 0)} ${String(session.currency || 'EUR').toUpperCase()}).`
                : `Stripe-Event ${stripeType} ohne bestätigte Zahlung.`,
        };
    }

    const status = normalizePortalOutcomeStatus(payload.status) || (payload.verified === true ? 'verified' : 'pending');
    const outcomeType = normalizePortalOutcomeType(payload.outcomeType) || normalizePortalOutcomeType(payload.outcome?.type) || 'other';
    const amountMinor = parsePortalMinorAmount(payload.amountMinor ?? payload.revenue?.amountMinor ?? payload.revenue?.amountCents) || 0;
    const currency = normalizePortalCurrency(payload.currency ?? payload.revenue?.currency, 'EUR');
    const summary = typeof payload.summary === 'string' && payload.summary.trim()
        ? payload.summary.trim().slice(0, 1000)
        : summaryFallback;
    return {
        eventType,
        sourceEventId,
        verified: status === 'verified',
        status,
        outcomeType,
        amountMinor,
        currency,
        summary,
    };
}

async function createPortalIntegrationEvent({
    connection,
    tenantId,
    businessUserId,
    provider,
    sourceEventId,
    eventType,
    direction = 'inbound',
    payload,
}) {
    const dedupeKey = eventDedupeKey(provider, sourceEventId, payload);
    const payloadJson = JSON.stringify(sanitizeMetadata(payload || {}));
    const payloadHash = hashValue(payloadJson);
    try {
        const insert = await run(
            `INSERT INTO portal_integration_events
                (connection_id, user_id, tenant_id, business_user_id, provider, source_event_id, dedupe_key, event_type, direction, payload_json, payload_hash, status, received_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?, ?)`,
            connection.id,
            connection.user_id,
            tenantId,
            businessUserId,
            provider,
            sourceEventId || null,
            dedupeKey,
            eventType.slice(0, 160),
            direction,
            payloadJson,
            payloadHash,
            Date.now(),
            Date.now(),
            Date.now(),
        );
        return { id: insert.lastID, duplicate: false };
    } catch (error) {
        if (!isSqliteConstraintError(error)) throw error;
        const existing = await get(
            `SELECT id, status
             FROM portal_integration_events
             WHERE user_id = ? AND tenant_id = ? AND dedupe_key = ?`,
            connection.user_id,
            tenantId,
            dedupeKey,
        );
        if (!existing) throw error;
        await run(
            `UPDATE portal_integration_events
             SET status = 'duplicate',
                 processing_note = ?,
                 processed_at = COALESCE(processed_at, ?),
                 updated_at = ?
             WHERE id = ?`,
            'Event-Duplikat erkannt; keine erneute Verarbeitung.',
            Date.now(),
            Date.now(),
            existing.id,
        );
        return { id: existing.id, duplicate: true, status: 'duplicate' };
    }
}

async function processPortalIntegrationEventRecord(eventId) {
    const event = await get(
        `SELECT id, connection_id, user_id, tenant_id, business_user_id, provider, event_type, payload_json
         FROM portal_integration_events
         WHERE id = ?`,
        eventId,
    );
    if (!event) throw new Error('Integration-Event wurde nicht gefunden.');
    const payload = parseJsonObject(event.payload_json);
    const normalized = integrationEventFromPayload(event.provider, payload);
    const attempts = await run(
        `UPDATE portal_integration_events
         SET process_attempts = process_attempts + 1,
             updated_at = ?
         WHERE id = ?`,
        Date.now(),
        event.id,
    );
    if (attempts.changes !== 1) throw new Error('Integration-Event konnte nicht reserviert werden.');

    if (!normalized.verified) {
        await run(
            `UPDATE portal_integration_events
             SET status = 'ignored',
                 processing_note = ?,
                 processed_at = ?,
                 updated_at = ?
             WHERE id = ?`,
            'Event ist nicht extern verifiziert und wird nur protokolliert.',
            Date.now(),
            Date.now(),
            event.id,
        );
        return { status: 'ignored', note: 'Event nicht extern verifiziert.' };
    }

    const now = Date.now();
    const sourceSystem = (typeof payload.sourceSystem === 'string' && payload.sourceSystem.trim()
        ? payload.sourceSystem.trim().toLowerCase()
        : event.provider).slice(0, 120);
    const externalEventId = (normalized.sourceEventId || String(event.id)).slice(0, 160);
    const idempotencyKey = (typeof payload.idempotencyKey === 'string' && payload.idempotencyKey.trim()
        ? payload.idempotencyKey.trim()
        : `${sourceSystem}:${externalEventId}`).slice(0, 160);
    const occurredAtIso = normalizeIsoTimestamp(payload.occurredAt);
    const occurredAt = occurredAtIso ? Date.parse(occurredAtIso) : now;
    const businessDnaVersionId = payload.businessDnaVersionId == null ? null : Number(payload.businessDnaVersionId);
    const missionId = payload.missionId == null ? null : Number(payload.missionId);
    const evidenceRecordId = payload.evidenceRecordId == null ? null : Number(payload.evidenceRecordId);
    const existing = await get(
        `SELECT id FROM portal_verified_outcomes
         WHERE user_id = ? AND tenant_id = ? AND source_system = ? AND external_event_id = ?`,
        event.user_id,
        event.tenant_id,
        sourceSystem,
        externalEventId,
    );
    let outcomeId = existing?.id || null;
    if (!outcomeId) {
        const inserted = await run(
            `INSERT INTO portal_verified_outcomes
                (user_id, tenant_id, source_system, external_event_id, idempotency_key,
                 outcome_type, status, business_dna_version_id, mission_id, evidence_record_id,
                 amount_minor, currency, occurred_at, payload_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'verified', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            event.user_id,
            event.tenant_id,
            sourceSystem,
            externalEventId,
            idempotencyKey,
            normalized.outcomeType,
            Number.isSafeInteger(businessDnaVersionId) && businessDnaVersionId > 0 ? businessDnaVersionId : null,
            Number.isSafeInteger(missionId) && missionId > 0 ? missionId : null,
            Number.isSafeInteger(evidenceRecordId) && evidenceRecordId > 0 ? evidenceRecordId : null,
            Number.isSafeInteger(normalized.amountMinor) ? normalized.amountMinor : 0,
            normalizePortalCurrency(normalized.currency, 'EUR'),
            occurredAt,
            JSON.stringify(sanitizeMetadata(payload)),
            now,
            now,
        );
        outcomeId = inserted.lastID;
    }

    await run(
        `UPDATE portal_integration_events
         SET status = 'processed',
             processing_note = ?,
             converted_outcome_id = ?,
             processed_at = ?,
             updated_at = ?
         WHERE id = ?`,
        'Verifiziertes Event wurde in ein Verified Outcome überführt.',
        outcomeId,
        now,
        now,
        event.id,
    );
    await run(
        `UPDATE portal_integration_connections
         SET status = 'active',
             last_error = NULL,
             last_success_at = ?,
             updated_at = ?
         WHERE id = ?`,
        now,
        now,
        event.connection_id,
    );
    await appendPortalBusinessWebhookEvent({
        userId: event.user_id,
        tenantId: event.tenant_id,
        eventType: 'business_os.outcome.ingested',
        eventKey: `${sourceSystem}:${externalEventId}`,
        payload: {
            outcomeId,
            sourceSystem,
            outcomeType: normalized.outcomeType,
            status: 'verified',
            amountMinor: Number.isSafeInteger(normalized.amountMinor) ? normalized.amountMinor : 0,
            currency: normalizePortalCurrency(normalized.currency, 'EUR'),
            sensitiveActionsTriggered: false,
        },
    });

    return {
        status: 'processed',
        outcomeId,
        sensitiveActionsTriggered: false,
    };
}

function normalizePortalBusinessPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const serialized = JSON.stringify(input);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PORTAL_BUSINESS_DNA_BYTES) return null;
    return input;
}

function normalizePortalBusinessIndustry(value) {
    const industryId = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return Object.hasOwn(portalBusinessIndustryTemplates, industryId) ? industryId : null;
}

function listPortalBusinessIndustryTemplates() {
    return Object.values(portalBusinessIndustryTemplates).map(template => ({
        id: template.id,
        label: template.label,
        roles: template.roles.map(role => ({ ...role })),
        missionTemplates: template.missionTemplates.map(mission => ({ ...mission })),
    }));
}

function hashPortalWebhookSecret(input) {
    return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex');
}

function parsePortalWebhookBearerToken(authorizationHeader) {
    if (typeof authorizationHeader !== 'string') return null;
    const [scheme, token] = authorizationHeader.trim().split(/\s+/, 2);
    if (!scheme || !token || scheme.toLowerCase() !== 'bearer') return null;
    const prefix = `${PORTAL_BUSINESS_WEBHOOK_TOKEN_PREFIX}_`;
    if (!token.startsWith(prefix)) return null;
    const remainder = token.slice(prefix.length);
    if (remainder.length < 38) return null;
    const keyId = remainder.slice(0, 36);
    if (remainder[36] !== '_') return null;
    const secret = remainder.slice(37);
    if (!keyId || !secret) return null;
    if (!/^[a-f0-9-]{36}$/i.test(keyId) || !/^[A-Za-z0-9_-]{20,200}$/.test(secret)) return null;
    return { token, keyId, secret };
}

async function authenticatePortalBusinessWebhookRequest(req) {
    const parsed = parsePortalWebhookBearerToken(req.get('authorization'));
    if (!parsed) {
        const error = new Error('Ungültiger oder fehlender Bearer-Webhook-Token.');
        error.statusCode = 401;
        throw error;
    }
    const key = await get(
        `SELECT id, user_id AS userId, tenant_id AS tenantId, key_hash AS keyHash, status
         FROM portal_business_webhook_keys
         WHERE id = ?`,
        parsed.keyId,
    );
    if (!key || key.status !== 'active') {
        const error = new Error('Webhook-Key ist nicht aktiv oder wurde nicht gefunden.');
        error.statusCode = 401;
        throw error;
    }
    const providedHash = hashPortalWebhookSecret(`${parsed.keyId}.${parsed.secret}`);
    const expectedBuffer = Buffer.from(String(key.keyHash), 'utf8');
    const providedBuffer = Buffer.from(providedHash, 'utf8');
    if (expectedBuffer.length !== providedBuffer.length || !crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
        const error = new Error('Webhook-Key konnte nicht verifiziert werden.');
        error.statusCode = 401;
        throw error;
    }
    await run(
        `UPDATE portal_business_webhook_keys
         SET last_used_at = ?
         WHERE id = ? AND user_id = ?`,
        Date.now(),
        key.id,
        key.userId,
    );
    return { userId: key.userId, tenantId: key.tenantId, keyId: key.id };
}

function normalizePortalOutcomeType(value) {
    const type = typeof value === 'string' ? value.trim().toLowerCase() : '';
    return PORTAL_BUSINESS_OUTCOME_TYPES.has(type) ? type : null;
}

function normalizePortalOutcomeStatus(value) {
    const status = typeof value === 'string' ? value.trim().toLowerCase() : 'verified';
    return PORTAL_BUSINESS_OUTCOME_STATUSES.has(status) ? status : null;
}

function normalizeIsoTimestamp(value) {
    if (typeof value !== 'string') return null;
    const raw = value.trim();
    if (!raw) return null;
    const parsed = Date.parse(raw);
    if (!Number.isFinite(parsed)) return null;
    return new Date(parsed).toISOString();
}

function normalizePortalCurrency(value, fallback = 'EUR') {
    const currency = typeof value === 'string' ? value.trim().toUpperCase() : '';
    if (/^[A-Z]{3}$/.test(currency)) return currency;
    return fallback;
}

function parsePortalMinorAmount(value) {
    if (value === null || value === undefined || value === '') return null;
    const amount = Number(value);
    if (!Number.isFinite(amount)) return null;
    const minor = Math.round(amount);
    if (!Number.isSafeInteger(minor) || minor < 0 || minor > 9_000_000_000_000) return null;
    return minor;
}

function normalizeStringList(input, maxItems = 12, maxLength = 220) {
    if (!Array.isArray(input)) return [];
    return input
        .map(item => typeof item === 'string' ? item.trim() : '')
        .filter(Boolean)
        .slice(0, maxItems)
        .map(item => item.slice(0, maxLength));
}

async function appendPortalBusinessWebhookEvent({ userId, tenantId, eventType, eventKey = null, payload = {} }) {
    if (!PORTAL_BUSINESS_WEBHOOK_EVENT_TYPES.has(eventType)) return;
    const payloadObject = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    await run(
        `INSERT INTO portal_business_webhook_events
            (user_id, tenant_id, event_type, event_key, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        userId,
        tenantId,
        eventType,
        eventKey,
        JSON.stringify(payloadObject),
        Date.now(),
    );
}

function normalizePortalMissionCommand(command) {
    const safeCommand = typeof command === 'string' ? command.trim() : '';
    if (!safeCommand || safeCommand.length > 4000) return null;
    try {
        const action = parseLocalTaskCommand(safeCommand);
        if (!PORTAL_BUSINESS_SAFE_TASK_OPERATIONS.has(action.operation)) return null;
    } catch {
        return null;
    }
    return safeCommand;
}

function readPortalBusinessWorkspaceRoot() {
    return process.env.PORTAL_WORKSPACE_ROOT || process.env.AGENT_WORKSPACE_ROOT || path.join(__dirname, '..');
}

function portalBusinessActor(req) {
    const fallback = req.portalUser?.email || 'portal-user';
    return String(fallback).slice(0, 120);
}

function mapPortalGovernedMission(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        businessDnaVersionId: row.business_dna_version_id,
        title: row.title,
        objective: row.objective,
        safeTaskCommand: row.safe_task_command,
        status: row.status,
        nextActionType: row.next_action_type,
        nextActionStatus: row.next_action_status,
        executionResult: row.execution_result_json ? parseJsonValue(row.execution_result_json, row.execution_result_json) : null,
        executionError: row.execution_error,
        completedAt: row.completed_at || null,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        evidenceCount: Number(row.evidence_count || 0),
        approvalCount: Number(row.approval_count || 0),
        pendingApprovalCount: Number(row.pending_approval_count || 0),
    };
}

async function getPortalMissionForUser(userId, missionId) {
    return get(
        `SELECT mission.*,
                (SELECT COUNT(*) FROM portal_mission_evidence_records AS evidence
                 WHERE evidence.user_id = mission.user_id AND evidence.mission_id = mission.id) AS evidence_count,
                (SELECT COUNT(*) FROM portal_mission_action_approvals AS approvals
                 WHERE approvals.user_id = mission.user_id AND approvals.mission_id = mission.id) AS approval_count,
                (SELECT COUNT(*) FROM portal_mission_action_approvals AS approvals
                 WHERE approvals.user_id = mission.user_id AND approvals.mission_id = mission.id AND approvals.decision = 'approved') AS approved_count,
                (SELECT COUNT(*) FROM portal_mission_action_approvals AS approvals
                 WHERE approvals.user_id = mission.user_id AND approvals.mission_id = mission.id AND approvals.decision = 'rejected') AS rejected_count
         FROM portal_governed_missions AS mission
         WHERE mission.id = ? AND mission.user_id = ?`,
        missionId,
        userId,
    );
}

async function listPortalBusinessDnaVersions(userId, tenantId) {
    const versions = await all(
        `SELECT id, tenant_id AS tenantId, version_number AS versionNumber, label, dna_json AS dnaJson,
                created_by AS createdBy, created_at AS createdAt
         FROM portal_business_dna_versions
         WHERE user_id = ? AND tenant_id = ?
         ORDER BY version_number DESC
         LIMIT 40`,
        userId,
        tenantId,
    );
    return versions.map(item => ({
        id: item.id,
        tenantId: item.tenantId,
        versionNumber: item.versionNumber,
        label: item.label,
        dna: parseJsonObject(item.dnaJson),
        createdBy: item.createdBy,
        createdAt: item.createdAt,
    }));
}

async function listPortalGovernedMissions(userId, tenantId) {
    const missions = await all(
        `SELECT mission.*,
                (SELECT COUNT(*) FROM portal_mission_evidence_records AS evidence
                 WHERE evidence.user_id = mission.user_id AND evidence.mission_id = mission.id) AS evidence_count,
                (SELECT COUNT(*) FROM portal_mission_action_approvals AS approvals
                 WHERE approvals.user_id = mission.user_id AND approvals.mission_id = mission.id) AS approval_count,
                CASE WHEN mission.next_action_status = 'pending' THEN 1 ELSE 0 END AS pending_approval_count
         FROM portal_governed_missions AS mission
         WHERE mission.user_id = ? AND mission.tenant_id = ?
         ORDER BY mission.id DESC
         LIMIT 100`,
        userId,
        tenantId,
    );
    return missions.map(mapPortalGovernedMission);
}

function mapPortalDemandValidationExperiment(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        businessDnaVersionId: row.business_dna_version_id,
        missionId: row.mission_id,
        hypothesis: row.hypothesis,
        target: row.target,
        budgetMinor: Number(row.budget_minor || 0),
        currency: row.currency,
        channel: row.channel,
        status: row.status,
        outcome: row.outcome || '',
        evidenceMissionId: row.evidence_mission_id || null,
        evidenceRecordId: row.evidence_record_id || null,
        evidenceLink: row.evidence_link || '',
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function listPortalDemandValidationExperiments(userId, tenantId) {
    const rows = await all(
        `SELECT id, tenant_id, business_dna_version_id, mission_id, hypothesis, target, budget_minor, currency,
                channel, status, outcome, evidence_mission_id, evidence_record_id, evidence_link,
                created_by, created_at, updated_at
         FROM portal_demand_validation_experiments
         WHERE user_id = ? AND tenant_id = ?
         ORDER BY id DESC
         LIMIT 200`,
        userId,
        tenantId,
    );
    return rows.map(mapPortalDemandValidationExperiment);
}

function defaultPortalOperatingPlan(tenantId, businessUserId) {
    return {
        tenantId,
        businessUserId,
        goals: [],
        kpis: [],
        constraints: [],
        autonomyLevel: 'manual',
        perDayRunLimit: 6,
        minimumIntervalMinutes: 60,
        status: 'active',
        emergencyStopEnabled: false,
        emergencyStopReason: '',
        updatedBy: 'system-default',
        updatedAt: null,
        createdAt: null,
    };
}

function mapPortalOperatingPlan(row, tenantId, businessUserId) {
    if (!row) return defaultPortalOperatingPlan(tenantId, businessUserId);
    return {
        tenantId: row.tenant_id,
        businessUserId: row.business_user_id,
        goals: normalizeStringList(parseJsonValue(row.goals_json, []), 16, 280),
        kpis: normalizeStringList(parseJsonValue(row.kpis_json, []), 16, 280),
        constraints: normalizeStringList(parseJsonValue(row.constraints_json, []), 20, 320),
        autonomyLevel: row.autonomy_level,
        perDayRunLimit: Number(row.per_day_run_limit || 6),
        minimumIntervalMinutes: Number(row.minimum_interval_minutes || 60),
        status: row.status,
        emergencyStopEnabled: Boolean(row.emergency_stop_enabled),
        emergencyStopReason: row.emergency_stop_reason || '',
        updatedBy: row.updated_by,
        updatedAt: row.updated_at || null,
        createdAt: row.created_at || null,
    };
}

async function getPortalOperatingPlan(userId, tenantId, businessUserId) {
    const row = await get(
        `SELECT *
         FROM portal_business_operating_plans
         WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?`,
        userId,
        tenantId,
        businessUserId,
    );
    return mapPortalOperatingPlan(row, tenantId, businessUserId);
}

function normalizePortalPlaybookOperations(input) {
    if (!Array.isArray(input) || input.length < 1 || input.length > PORTAL_PLAYBOOK_MAX_OPERATIONS_PER_RUN) {
        throw new Error(`operations muss 1 bis ${PORTAL_PLAYBOOK_MAX_OPERATIONS_PER_RUN} Einträge enthalten.`);
    }
    return input.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new Error(`Operation #${index + 1} muss ein Objekt sein.`);
        }
        const operationType = typeof item.operationType === 'string' ? item.operationType.trim() : '';
        if (!PORTAL_PLAYBOOK_OPERATION_TYPES.has(operationType)) {
            throw new Error(`Operation #${index + 1} verwendet keinen erlaubten internen Typ.`);
        }
        const payload = item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload)
            ? sanitizeMetadata(item.payload)
            : {};
        const label = typeof item.label === 'string' ? item.label.trim().slice(0, 180) : operationType;
        return { operationType, payload, label };
    });
}

function nextPortalTimestampMinutes(minutes) {
    return Date.now() + Math.max(1, Number(minutes) || 1) * 60 * 1000;
}

function mapPortalPlaybook(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        businessUserId: row.business_user_id,
        name: row.name,
        description: row.description,
        status: row.status,
        governed: Boolean(row.governed),
        stopOnFailure: Boolean(row.stop_on_failure),
        requireEvidence: Boolean(row.require_evidence),
        intervalMinutes: Number(row.interval_minutes || 60),
        operations: parseJsonValue(row.operations_json, []),
        nextRunAt: row.next_run_at || null,
        lastRunAt: row.last_run_at || null,
        lastSuccessAt: row.last_success_at || null,
        failureCount: Number(row.failure_count || 0),
        lastError: row.last_error || null,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function mapPortalPlaybookRun(row) {
    return {
        id: row.id,
        playbookId: row.playbook_id,
        tenantId: row.tenant_id,
        businessUserId: row.business_user_id,
        triggerType: row.trigger_type,
        status: row.status,
        actionCount: Number(row.action_count || 0),
        evidenceRequired: Boolean(row.evidence_required),
        evidenceSatisfied: Boolean(row.evidence_satisfied),
        evidenceMissionId: row.evidence_mission_id || null,
        evidenceRecordId: row.evidence_record_id || null,
        linkedIntegrationEventId: row.linked_integration_event_id || null,
        linkedOutcomeId: row.linked_outcome_id || null,
        runSummary: row.run_summary || '',
        details: parseJsonValue(row.details_json, {}),
        errorMessage: row.error_message || null,
        startedAt: row.started_at,
        completedAt: row.completed_at || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function mapPortalOptimizationRecommendation(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        businessUserId: row.business_user_id,
        playbookId: row.playbook_id || null,
        runId: row.run_id || null,
        category: row.category,
        title: row.title,
        recommendation: row.recommendation,
        expectedImpact: row.expected_impact,
        status: row.status,
        evidence: parseJsonValue(row.evidence_json, {}),
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function createPortalPlaybookAlert({ userId, tenantId, businessUserId, playbookId = null, runId = null, severity = 'critical', message, metadata = {} }) {
    const now = Date.now();
    const inserted = await run(
        `INSERT INTO portal_business_playbook_alerts
            (user_id, tenant_id, business_user_id, playbook_id, run_id, severity, message, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        userId,
        tenantId,
        businessUserId,
        playbookId,
        runId,
        severity,
        String(message || '').slice(0, 1000),
        JSON.stringify(sanitizeMetadata(metadata)),
        now,
    );
    await appendPortalBusinessWebhookEvent({
        userId,
        tenantId,
        eventType: 'business_os.playbook.alert',
        eventKey: `playbook-alert:${inserted.lastID}`,
        payload: {
            businessUserId,
            playbookId,
            runId,
            severity,
            message: String(message || '').slice(0, 220),
        },
    });
    return inserted.lastID;
}

async function createPortalOptimizationRecommendation({
    userId,
    tenantId,
    businessUserId,
    playbookId = null,
    runId = null,
    category,
    title,
    recommendation,
    expectedImpact,
    evidence = {},
    createdBy = 'playbook-worker',
}) {
    const existing = await get(
        `SELECT id
         FROM portal_business_optimization_recommendations
         WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
           AND category = ? AND title = ? AND status = 'open'
         ORDER BY created_at DESC
         LIMIT 1`,
        userId,
        tenantId,
        businessUserId,
        category,
        title,
    );
    if (existing) return existing.id;
    const now = Date.now();
    const inserted = await run(
        `INSERT INTO portal_business_optimization_recommendations
            (user_id, tenant_id, business_user_id, playbook_id, run_id, category, title, recommendation, expected_impact, status, evidence_json, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`,
        userId,
        tenantId,
        businessUserId,
        playbookId,
        runId,
        category,
        title.slice(0, 180),
        recommendation.slice(0, 1200),
        expectedImpact.slice(0, 600),
        JSON.stringify(sanitizeMetadata(evidence)),
        createdBy.slice(0, 120),
        now,
        now,
    );
    await appendPortalBusinessWebhookEvent({
        userId,
        tenantId,
        eventType: 'business_os.playbook.recommendation',
        eventKey: `playbook-rec:${inserted.lastID}`,
        payload: {
            businessUserId,
            playbookId,
            runId,
            category,
            title: title.slice(0, 180),
        },
    });
    return inserted.lastID;
}

async function executePortalPlaybookOperation({ playbook, operation, context, actor }) {
    if (operation.operationType === 'create_mission') {
        const title = typeof operation.payload.title === 'string' ? operation.payload.title.trim() : '';
        const objective = typeof operation.payload.objective === 'string' ? operation.payload.objective.trim() : '';
        const safeTaskCommand = normalizePortalMissionCommand(operation.payload.safeTaskCommand);
        if (!title || title.length > 160) throw new Error('create_mission: title muss 1 bis 160 Zeichen haben.');
        if (!objective || objective.length < 10 || objective.length > 2000) throw new Error('create_mission: objective muss 10 bis 2000 Zeichen haben.');
        if (!safeTaskCommand) throw new Error('create_mission: safeTaskCommand muss ein erlaubter /local-Befehl sein.');
        let businessDnaVersionId = Number(operation.payload.businessDnaVersionId);
        if (!Number.isSafeInteger(businessDnaVersionId) || businessDnaVersionId < 1) {
            const latestDna = await get(
                `SELECT id
                 FROM portal_business_dna_versions
                 WHERE user_id = ? AND tenant_id = ?
                 ORDER BY version_number DESC
                 LIMIT 1`,
                playbook.user_id,
                playbook.tenant_id,
            );
            businessDnaVersionId = Number(latestDna?.id || 0);
        }
        if (!Number.isSafeInteger(businessDnaVersionId) || businessDnaVersionId < 1) {
            throw new Error('create_mission: Keine Business-DNA-Version für den Tenant verfügbar.');
        }
        const now = Date.now();
        const inserted = await run(
            `INSERT INTO portal_governed_missions
                (user_id, tenant_id, business_dna_version_id, title, objective, safe_task_command, status, next_action_type, next_action_status, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending_approval', 'approve_execution', 'pending', ?, ?, ?)`,
            playbook.user_id,
            playbook.tenant_id,
            businessDnaVersionId,
            title,
            objective,
            safeTaskCommand,
            actor,
            now,
            now,
        );
        context.lastMissionId = inserted.lastID;
        await appendPortalBusinessWebhookEvent({
            userId: playbook.user_id,
            tenantId: playbook.tenant_id,
            eventType: 'business_os.mission.created',
            eventKey: `mission:${inserted.lastID}`,
            payload: { missionId: inserted.lastID, businessDnaVersionId, title },
        });
        return { missionId: inserted.lastID };
    }

    if (operation.operationType === 'approve_mission_execution' || operation.operationType === 'approve_mission_completion') {
        const missionId = Number(operation.payload.missionId || context.lastMissionId);
        if (!Number.isSafeInteger(missionId) || missionId < 1) throw new Error(`${operation.operationType}: missionId fehlt.`);
        const mission = await get(
            `SELECT mission.*,
                    (SELECT COUNT(*) FROM portal_mission_evidence_records AS evidence
                     WHERE evidence.user_id = mission.user_id AND evidence.mission_id = mission.id) AS evidence_count
             FROM portal_governed_missions AS mission
             WHERE mission.id = ? AND mission.user_id = ? AND mission.tenant_id = ?`,
            missionId,
            playbook.user_id,
            playbook.tenant_id,
        );
        if (!mission) throw new Error(`${operation.operationType}: Mission wurde nicht gefunden.`);
        const expectedType = operation.operationType === 'approve_mission_execution' ? 'approve_execution' : 'approve_completion';
        if (mission.next_action_type !== expectedType || mission.next_action_status !== 'pending') {
            throw new Error(`${operation.operationType}: Mission ist nicht freigabefähig.`);
        }
        if (expectedType === 'approve_completion' && Number(mission.evidence_count || 0) < 1) {
            throw new Error('approve_mission_completion: Mindestens ein Evidence-Eintrag ist erforderlich.');
        }
        const nextState = expectedType === 'approve_execution'
            ? { status: 'approved_for_execution', nextActionType: 'approve_execution', nextActionStatus: 'completed', complete: 0 }
            : { status: 'completed', nextActionType: 'none', nextActionStatus: 'completed', complete: 1 };
        const now = Date.now();
        const updated = await run(
            `UPDATE portal_governed_missions
             SET status = ?,
                 next_action_type = ?,
                 next_action_status = ?,
                 completed_at = CASE WHEN ? = 1 THEN ? ELSE completed_at END,
                 updated_at = ?
             WHERE id = ? AND user_id = ? AND next_action_type = ? AND next_action_status = 'pending'`,
            nextState.status,
            nextState.nextActionType,
            nextState.nextActionStatus,
            nextState.complete,
            now,
            now,
            mission.id,
            playbook.user_id,
            expectedType,
        );
        if (updated.changes !== 1) throw new Error(`${operation.operationType}: Mission konnte nicht freigegeben werden.`);
        await run(
            `INSERT INTO portal_mission_action_approvals
                (user_id, mission_id, tenant_id, action_type, decision, note, actor, created_at)
             VALUES (?, ?, ?, ?, 'approved', ?, ?, ?)`,
            playbook.user_id,
            mission.id,
            playbook.tenant_id,
            expectedType,
            `Auto-Approval via playbook ${playbook.id}`,
            actor,
            now,
        );
        context.lastMissionId = mission.id;
        return { missionId: mission.id };
    }

    if (operation.operationType === 'execute_mission_safe_task') {
        const missionId = Number(operation.payload.missionId || context.lastMissionId);
        if (!Number.isSafeInteger(missionId) || missionId < 1) throw new Error('execute_mission_safe_task: missionId fehlt.');
        const mission = await get(
            `SELECT *
             FROM portal_governed_missions
             WHERE id = ? AND user_id = ? AND tenant_id = ?`,
            missionId,
            playbook.user_id,
            playbook.tenant_id,
        );
        if (!mission) throw new Error('execute_mission_safe_task: Mission wurde nicht gefunden.');
        if (mission.status !== 'approved_for_execution' || mission.next_action_type !== 'approve_execution' || mission.next_action_status !== 'completed') {
            throw new Error('execute_mission_safe_task: Mission ist nicht freigegeben.');
        }
        if (!normalizePortalMissionCommand(mission.safe_task_command)) {
            throw new Error('execute_mission_safe_task: safe_task_command ist nicht zulässig.');
        }
        const claim = await run(
            `UPDATE portal_governed_missions
             SET status = 'running', execution_error = NULL, updated_at = ?
             WHERE id = ? AND user_id = ? AND status = 'approved_for_execution'`,
            Date.now(),
            mission.id,
            playbook.user_id,
        );
        if (claim.changes !== 1) throw new Error('execute_mission_safe_task: Mission wurde bereits gestartet.');
        try {
            const result = await executeLocalTaskCommand(mission.safe_task_command, readPortalBusinessWorkspaceRoot());
            await run(
                `UPDATE portal_governed_missions
                 SET status = 'awaiting_evidence',
                     next_action_type = 'record_evidence',
                     next_action_status = 'pending',
                     execution_result_json = ?,
                     execution_error = NULL,
                     updated_at = ?
                 WHERE id = ? AND user_id = ?`,
                JSON.stringify(result),
                Date.now(),
                mission.id,
                playbook.user_id,
            );
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await run(
                `UPDATE portal_governed_missions
                 SET status = 'failed',
                     execution_error = ?,
                     updated_at = ?
                 WHERE id = ? AND user_id = ?`,
                message,
                Date.now(),
                mission.id,
                playbook.user_id,
            );
            throw error;
        }
        context.lastMissionId = mission.id;
        return { missionId: mission.id };
    }

    if (operation.operationType === 'record_mission_evidence') {
        const missionId = Number(operation.payload.missionId || context.lastMissionId);
        if (!Number.isSafeInteger(missionId) || missionId < 1) throw new Error('record_mission_evidence: missionId fehlt.');
        const mission = await get(
            `SELECT *
             FROM portal_governed_missions
             WHERE id = ? AND user_id = ? AND tenant_id = ?`,
            missionId,
            playbook.user_id,
            playbook.tenant_id,
        );
        if (!mission) throw new Error('record_mission_evidence: Mission wurde nicht gefunden.');
        if (!['awaiting_evidence', 'awaiting_completion_approval'].includes(mission.status)) {
            throw new Error('record_mission_evidence: Mission akzeptiert aktuell keine Evidence-Einträge.');
        }
        const evidenceType = typeof operation.payload.evidenceType === 'string' ? operation.payload.evidenceType.trim() : '';
        const summary = typeof operation.payload.summary === 'string' ? operation.payload.summary.trim() : '';
        if (!/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(evidenceType)) throw new Error('record_mission_evidence: evidenceType ist ungültig.');
        if (!summary || summary.length > 1000) throw new Error('record_mission_evidence: summary muss 1 bis 1000 Zeichen lang sein.');
        const payload = normalizePortalBusinessPayload(operation.payload.payload || {});
        if (payload == null) throw new Error(`record_mission_evidence: payload muss ein JSON-Objekt bis ${MAX_PORTAL_BUSINESS_DNA_BYTES} Bytes sein.`);
        const now = Date.now();
        const inserted = await run(
            `INSERT INTO portal_mission_evidence_records
                (user_id, mission_id, tenant_id, evidence_type, summary, payload_json, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            playbook.user_id,
            mission.id,
            playbook.tenant_id,
            evidenceType,
            summary,
            JSON.stringify(payload),
            actor,
            now,
        );
        await run(
            `UPDATE portal_governed_missions
             SET status = 'awaiting_completion_approval',
                 next_action_type = 'approve_completion',
                 next_action_status = 'pending',
                 updated_at = ?
             WHERE id = ? AND user_id = ?`,
            now,
            mission.id,
            playbook.user_id,
        );
        context.lastMissionId = mission.id;
        context.evidenceMissionId = mission.id;
        context.evidenceRecordId = inserted.lastID;
        return { missionId: mission.id, evidenceRecordId: inserted.lastID };
    }

    if (operation.operationType === 'request_integration_outbound_action') {
        const provider = normalizeIntegrationProvider(operation.payload.provider);
        const actionType = typeof operation.payload.actionType === 'string' ? operation.payload.actionType.trim().toLowerCase() : '';
        if (!provider || !actionType) throw new Error('request_integration_outbound_action: provider und actionType sind erforderlich.');
        if (PORTAL_FORBIDDEN_DIRECT_ACTION_TYPES.has(actionType) || actionType.includes('shell') || actionType.includes('browser')) {
            throw new Error('request_integration_outbound_action: Direkte Shell- oder Browser-Aktionen sind verboten.');
        }
        if (!PORTAL_OUTBOUND_ACTION_ALLOWLIST.has(actionType)) {
            throw new Error('request_integration_outbound_action: actionType ist nicht auf der Allowlist.');
        }
        if (['contract', 'payment', 'publishing'].includes(actionType) || actionType.includes('publish')) {
            throw new Error('request_integration_outbound_action: payment, contract und publish sind in autonomen Playbooks verboten.');
        }
        const policy = await getBusinessIntegrationPolicy(playbook.user_id, playbook.tenant_id, playbook.business_user_id);
        if (policy.requireExplicitConsent && operation.payload.consentGranted !== true) {
            throw new Error('request_integration_outbound_action: Explizite Zustimmung ist erforderlich.');
        }
        if (provider === 'outbound_email' && !policy.allowOutboundEmail) {
            throw new Error('request_integration_outbound_action: Outbound-E-Mail ist für den Benutzer deaktiviert.');
        }
        if (PORTAL_PLAYBOOK_SENSITIVE_OUTBOUND_ACTIONS.has(actionType) && policy.requireSensitiveApproval) {
            throw new Error('request_integration_outbound_action: Sensitive Aktion benötigt manuelle Admin-Freigabe.');
        }
        const connection = await get(
            `SELECT *
             FROM portal_integration_connections
             WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND provider = ?`,
            playbook.user_id,
            playbook.tenant_id,
            playbook.business_user_id,
            provider,
        );
        if (!connection) throw new Error('request_integration_outbound_action: Integration-Connection fehlt.');
        const created = await createPortalIntegrationEvent({
            connection,
            tenantId: playbook.tenant_id,
            businessUserId: playbook.business_user_id,
            provider,
            sourceEventId: `playbook-outbound-${crypto.randomUUID()}`,
            eventType: `outbound.${actionType}`,
            direction: 'outbound',
            payload: {
                actionType,
                consentGranted: operation.payload.consentGranted === true,
                approvedBy: operation.payload.approvedBy || null,
                payload: sanitizeMetadata(operation.payload.payload || {}),
            },
        });
        await run(
            `UPDATE portal_integration_events
             SET status = 'blocked',
                 processing_note = ?,
                 processed_at = ?,
                 updated_at = ?
             WHERE id = ?`,
            'Automatische Ausführung in Playbooks ist deaktiviert; Aktion bleibt manuell.',
            Date.now(),
            Date.now(),
            created.id,
        );
        context.linkedIntegrationEventId = created.id;
        return { integrationEventId: created.id };
    }

    throw new Error(`Unbekannte Playbook-Operation: ${operation.operationType}`);
}

async function runPortalBusinessPlaybook(playbookId, triggerType = 'scheduled') {
    const playbook = await get(
        `SELECT *
         FROM portal_business_playbooks
         WHERE id = ?`,
        playbookId,
    );
    if (!playbook) return { skipped: true, reason: 'Playbook nicht gefunden.' };
    const operations = normalizePortalPlaybookOperations(parseJsonValue(playbook.operations_json, []));
    const operatingPlan = await getPortalOperatingPlan(playbook.user_id, playbook.tenant_id, playbook.business_user_id);
    if (triggerType === 'scheduled' && operatingPlan.autonomyLevel === 'manual') {
        return { skipped: true, reason: 'Autonomie-Level ist manuell.' };
    }
    const now = Date.now();
    const inserted = await run(
        `INSERT INTO portal_business_playbook_runs
            (playbook_id, user_id, tenant_id, business_user_id, trigger_type, status, evidence_required, started_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
        playbook.id,
        playbook.user_id,
        playbook.tenant_id,
        playbook.business_user_id,
        triggerType,
        playbook.require_evidence ? 1 : 0,
        now,
        now,
        now,
    );
    const runId = inserted.lastID;
    const runContext = { outputs: [] };
    const startedAtMs = Date.now();
    try {
        if (operatingPlan.status !== 'active') throw new Error(`Operating Plan ist ${operatingPlan.status}.`);
        if (operatingPlan.emergencyStopEnabled) throw new Error('Emergency Stop ist aktiv.');
        const dayStart = new Date();
        dayStart.setHours(0, 0, 0, 0);
        const todayRuns = await get(
            `SELECT COUNT(*) AS count
             FROM portal_business_playbook_runs
             WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND started_at >= ?`,
            playbook.user_id,
            playbook.tenant_id,
            playbook.business_user_id,
            dayStart.getTime(),
        );
        if (Number(todayRuns?.count || 0) > Number(operatingPlan.perDayRunLimit || 6)) {
            await run(
                `UPDATE portal_business_playbook_runs
                 SET status = 'skipped',
                     run_summary = ?,
                     details_json = ?,
                     completed_at = ?,
                     updated_at = ?
                 WHERE id = ?`,
                'Tageslimit erreicht.',
                JSON.stringify({ perDayRunLimit: operatingPlan.perDayRunLimit }),
                Date.now(),
                Date.now(),
                runId,
            );
            await createPortalPlaybookAlert({
                userId: playbook.user_id,
                tenantId: playbook.tenant_id,
                businessUserId: playbook.business_user_id,
                playbookId: playbook.id,
                runId,
                severity: 'warning',
                message: `Playbook ${playbook.name} wurde wegen Tageslimit übersprungen.`,
                metadata: { perDayRunLimit: operatingPlan.perDayRunLimit },
            });
            return { runId, status: 'skipped' };
        }
        for (const operation of operations) {
            const output = await executePortalPlaybookOperation({
                playbook,
                operation,
                context: runContext,
                actor: `playbook-worker#${playbook.id}`,
            });
            runContext.outputs.push({
                operationType: operation.operationType,
                label: operation.label,
                output: sanitizeMetadata(output || {}),
            });
        }
        if (playbook.require_evidence && !Number.isSafeInteger(runContext.evidenceRecordId)) {
            throw new Error('Run ohne Evidence ist nicht zulässig.');
        }
        const completedAt = Date.now();
        await run(
            `UPDATE portal_business_playbook_runs
             SET status = 'completed',
                 action_count = ?,
                 evidence_satisfied = ?,
                 evidence_mission_id = ?,
                 evidence_record_id = ?,
                 linked_integration_event_id = ?,
                 linked_outcome_id = ?,
                 run_summary = ?,
                 details_json = ?,
                 completed_at = ?,
                 updated_at = ?
             WHERE id = ?`,
            operations.length,
            playbook.require_evidence ? 1 : Number.isSafeInteger(runContext.evidenceRecordId) ? 1 : 0,
            runContext.evidenceMissionId || runContext.lastMissionId || null,
            runContext.evidenceRecordId || null,
            runContext.linkedIntegrationEventId || null,
            runContext.linkedOutcomeId || null,
            'Playbook erfolgreich ausgeführt.',
            JSON.stringify({ outputs: runContext.outputs, durationMs: Date.now() - startedAtMs }),
            completedAt,
            completedAt,
            runId,
        );
        await run(
            `UPDATE portal_business_playbooks
             SET last_run_at = ?,
                 last_success_at = ?,
                 next_run_at = ?,
                 last_error = NULL,
                 updated_at = ?
             WHERE id = ?`,
            completedAt,
            completedAt,
            nextPortalTimestampMinutes(playbook.interval_minutes),
            completedAt,
            playbook.id,
        );
        await appendPortalBusinessWebhookEvent({
            userId: playbook.user_id,
            tenantId: playbook.tenant_id,
            eventType: 'business_os.playbook.run',
            eventKey: `playbook-run:${runId}`,
            payload: { playbookId: playbook.id, runId, status: 'completed' },
        });
        return { runId, status: 'completed' };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const failedAt = Date.now();
        await run(
            `UPDATE portal_business_playbook_runs
             SET status = CASE
                    WHEN ? LIKE 'Emergency Stop%' THEN 'stopped'
                    WHEN ? LIKE 'Operating Plan ist %' THEN 'stopped'
                    ELSE 'failed'
                 END,
                 action_count = ?,
                 evidence_satisfied = 0,
                 evidence_mission_id = ?,
                 evidence_record_id = ?,
                 linked_integration_event_id = ?,
                 linked_outcome_id = ?,
                 run_summary = ?,
                 details_json = ?,
                 error_message = ?,
                 completed_at = ?,
                 updated_at = ?
             WHERE id = ?`,
            message,
            message,
            runContext.outputs.length,
            runContext.evidenceMissionId || runContext.lastMissionId || null,
            runContext.evidenceRecordId || null,
            runContext.linkedIntegrationEventId || null,
            runContext.linkedOutcomeId || null,
            'Playbook abgebrochen.',
            JSON.stringify({ outputs: runContext.outputs }),
            message.slice(0, 1000),
            failedAt,
            failedAt,
            runId,
        );
        await run(
            `UPDATE portal_business_playbooks
             SET status = CASE WHEN stop_on_failure = 1 THEN 'failed' ELSE status END,
                 failure_count = failure_count + 1,
                 last_error = ?,
                 last_run_at = ?,
                 next_run_at = ?,
                 updated_at = ?
             WHERE id = ?`,
            message.slice(0, 1000),
            failedAt,
            nextPortalTimestampMinutes(playbook.interval_minutes),
            failedAt,
            playbook.id,
        );
        await createPortalPlaybookAlert({
            userId: playbook.user_id,
            tenantId: playbook.tenant_id,
            businessUserId: playbook.business_user_id,
            playbookId: playbook.id,
            runId,
            severity: 'critical',
            message: `Playbook ${playbook.name} gestoppt: ${message}`,
            metadata: { triggerType },
        });
        await createPortalOptimizationRecommendation({
            userId: playbook.user_id,
            tenantId: playbook.tenant_id,
            businessUserId: playbook.business_user_id,
            playbookId: playbook.id,
            runId,
            category: message.includes('Evidence') ? 'evidence' : message.includes('Emergency Stop') ? 'safety' : 'throughput',
            title: message.includes('Evidence')
                ? 'Evidence-Gap im Playbook geschlossen'
                : message.includes('Emergency Stop')
                    ? 'Emergency-Stop-Playbook-Protokoll verifizieren'
                    : 'Playbook-Fehlerursache absichern',
            recommendation: message.includes('Evidence')
                ? 'Füge zwingend record_mission_evidence + approve_mission_completion in die Operationen ein.'
                : message.includes('Emergency Stop')
                    ? 'Emergency Stop aufheben und Freigabeprozess prüfen, bevor das Playbook reaktiviert wird.'
                    : 'Validiere die Operationen lokal und reduziere riskante Schritte vor erneuter Aktivierung.',
            expectedImpact: 'Höhere Zuverlässigkeit und weniger Autonomie-Abbrüche.',
            evidence: { error: message },
        });
        await appendPortalBusinessWebhookEvent({
            userId: playbook.user_id,
            tenantId: playbook.tenant_id,
            eventType: 'business_os.playbook.run',
            eventKey: `playbook-run:${runId}`,
            payload: { playbookId: playbook.id, runId, status: message.startsWith('Emergency Stop') ? 'stopped' : 'failed', error: message.slice(0, 220) },
        });
        throw error;
    }
}

async function runDuePortalBusinessPlaybooks() {
    const due = await all(
        `SELECT id
         FROM portal_business_playbooks
         WHERE status = 'active' AND next_run_at IS NOT NULL AND next_run_at <= ?
         ORDER BY next_run_at ASC
         LIMIT 20`,
        Date.now(),
    );
    for (const playbook of due) {
        try {
            await runPortalBusinessPlaybook(playbook.id, 'scheduled');
        } catch (error) {
            console.error('[PORTAL BUSINESS PLAYBOOK]', error instanceof Error ? error.message : String(error));
        }
    }
}

async function listPortalIntegrationConnections(userId, tenantId) {
    const rows = await all(
        `SELECT *
         FROM portal_integration_connections
         WHERE user_id = ? AND tenant_id = ?
         ORDER BY business_user_id ASC, provider ASC`,
        userId,
        tenantId,
    );
    return rows.map(mapPortalIntegrationConnection);
}

async function listPortalIntegrationEvents(userId, tenantId) {
    const rows = await all(
        `SELECT id, business_user_id, provider, source_event_id, dedupe_key, event_type, direction,
                status, process_attempts, processing_note, converted_outcome_id, received_at, processed_at, created_at
         FROM portal_integration_events
         WHERE user_id = ? AND tenant_id = ?
         ORDER BY id DESC
         LIMIT 200`,
        userId,
        tenantId,
    );
    return rows.map(item => ({
        id: item.id,
        businessUserId: item.business_user_id,
        provider: item.provider,
        sourceEventId: item.source_event_id || null,
        dedupeKey: item.dedupe_key,
        eventType: item.event_type,
        direction: item.direction,
        status: item.status,
        processAttempts: Number(item.process_attempts || 0),
        processingNote: item.processing_note || null,
        convertedOutcomeId: item.converted_outcome_id || null,
        receivedAt: item.received_at,
        processedAt: item.processed_at,
        createdAt: item.created_at,
    }));
}

async function buildPortalIntegrationHealth(userId, tenantId) {
    const [connections, events7d, outcomes, customizedPolicies] = await Promise.all([
        all(
            `SELECT provider, status, COUNT(*) AS count
             FROM portal_integration_connections
             WHERE user_id = ? AND tenant_id = ?
             GROUP BY provider, status`,
            userId,
            tenantId,
        ),
        all(
            `SELECT status, direction, COUNT(*) AS count
             FROM portal_integration_events
             WHERE user_id = ? AND tenant_id = ?
               AND received_at >= ?
             GROUP BY status, direction`,
            userId,
            tenantId,
            Date.now() - 7 * 24 * 60 * 60 * 1000,
        ),
        get(
            `SELECT COUNT(*) AS outcome_count,
                    COALESCE(SUM(CASE WHEN status = 'verified' THEN amount_minor ELSE 0 END), 0) AS revenue_minor
             FROM portal_verified_outcomes
             WHERE user_id = ? AND tenant_id = ?`,
            userId,
            tenantId,
        ),
        get(
            `SELECT COUNT(*) AS customized_count
             FROM portal_business_user_integration_policies
             WHERE user_id = ? AND tenant_id = ?`,
            userId,
            tenantId,
        ),
    ]);
    return {
        schemaMigrationVersion: PORTAL_BUSINESS_SCHEMA_VERSION,
        adapters: {
            generic_webhook: { supported: true, configured: true },
            stripe: { supported: true, configured: Boolean(stripe) && /^whsec_[A-Za-z0-9]+$/.test(portalStripeWebhookSecret()) },
            crm: { supported: true, configured: Boolean(process.env.CRM_WEBHOOK_SHARED_SECRET || process.env.CRM_API_KEY) },
            outbound_email: {
                supported: true,
                configured: Boolean(process.env.BREVO_API_KEY && (process.env.SENDER_EMAIL || process.env.EMAIL_FROM)),
            },
        },
        connections,
        events7d,
        conversions: {
            verifiedOutcomeCount: Number(outcomes?.outcome_count || 0),
            revenueMinor: Number(outcomes?.revenue_minor || 0),
        },
        policyDefaults: {
            requireExplicitConsent: true,
            requireSensitiveApproval: true,
            customizedUserPolicies: Number(customizedPolicies?.customized_count || 0),
        },
    };
}

async function buildPortalBusinessOutcomeAnalytics(userId, tenantId) {
    const [overall, byVersion, revenueRows] = await Promise.all([
        get(
            `SELECT
                COUNT(*) AS mission_count,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
                SUM(CASE WHEN evidence_count > 0 THEN 1 ELSE 0 END) AS covered_count,
                AVG(CASE WHEN status = 'completed' AND completed_at IS NOT NULL AND completed_at >= created_at THEN (completed_at - created_at) / 3600000.0 END) AS avg_hours
             FROM (
                SELECT mission.id, mission.status, mission.created_at, mission.completed_at,
                       (SELECT COUNT(*) FROM portal_mission_evidence_records AS evidence
                        WHERE evidence.user_id = mission.user_id AND evidence.mission_id = mission.id) AS evidence_count
                FROM portal_governed_missions AS mission
                WHERE mission.user_id = ? AND mission.tenant_id = ?
             )`,
            userId,
            tenantId,
        ),
        all(
            `SELECT version.id AS version_id, version.version_number AS version_number, version.label AS label,
                    COUNT(mission.id) AS mission_count,
                    SUM(CASE WHEN mission.status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
                    SUM(CASE WHEN (
                        SELECT COUNT(*) FROM portal_mission_evidence_records AS evidence
                        WHERE evidence.user_id = mission.user_id AND evidence.mission_id = mission.id
                    ) > 0 THEN 1 ELSE 0 END) AS covered_count,
                    AVG(CASE
                        WHEN mission.status = 'completed' AND mission.completed_at IS NOT NULL AND mission.completed_at >= mission.created_at
                            THEN (mission.completed_at - mission.created_at) / 3600000.0
                        ELSE NULL
                    END) AS avg_hours
             FROM portal_business_dna_versions AS version
             LEFT JOIN portal_governed_missions AS mission
               ON mission.user_id = version.user_id
              AND mission.tenant_id = version.tenant_id
              AND mission.business_dna_version_id = version.id
             WHERE version.user_id = ? AND version.tenant_id = ?
             GROUP BY version.id, version.version_number, version.label
             ORDER BY version.version_number DESC
             LIMIT 100`,
            userId,
            tenantId,
        ),
        all(
            `SELECT business_dna_version_id AS version_id,
                    SUM(CASE WHEN outcome_type = 'revenue' AND status = 'verified' THEN amount_minor ELSE 0 END) AS verified_revenue_minor,
                    COUNT(CASE WHEN status = 'verified' THEN 1 END) AS verified_outcome_count
             FROM portal_verified_outcomes
             WHERE user_id = ? AND tenant_id = ?
             GROUP BY business_dna_version_id`,
            userId,
            tenantId,
        ),
    ]);

    const revenueByVersion = new Map(revenueRows.map(row => [
        Number(row.version_id || 0),
        {
            verifiedRevenueMinor: Number(row.verified_revenue_minor || 0),
            verifiedOutcomeCount: Number(row.verified_outcome_count || 0),
        },
    ]));
    const versionMetrics = byVersion.map(row => {
        const revenue = revenueByVersion.get(Number(row.version_id || 0)) || { verifiedRevenueMinor: 0, verifiedOutcomeCount: 0 };
        const missionCount = Number(row.mission_count || 0);
        const completedCount = Number(row.completed_count || 0);
        const coveredCount = Number(row.covered_count || 0);
        return {
            businessDnaVersionId: Number(row.version_id),
            versionNumber: Number(row.version_number || 0),
            label: row.label,
            missionCount,
            completedCount,
            completionRate: missionCount > 0 ? Number((completedCount / missionCount).toFixed(4)) : 0,
            evidenceCoverage: missionCount > 0 ? Number((coveredCount / missionCount).toFixed(4)) : 0,
            avgTimeToCompletionHours: row.avg_hours == null ? null : Number(Number(row.avg_hours).toFixed(2)),
            verifiedRevenueMinor: revenue.verifiedRevenueMinor,
            verifiedOutcomeCount: revenue.verifiedOutcomeCount,
        };
    });

    const totalMissions = Number(overall?.mission_count || 0);
    const totalCompleted = Number(overall?.completed_count || 0);
    const totalCovered = Number(overall?.covered_count || 0);
    const totalRevenue = versionMetrics.reduce((sum, item) => sum + item.verifiedRevenueMinor, 0);
    return {
        completion: {
            totalMissions,
            completedMissions: totalCompleted,
            completionRate: totalMissions > 0 ? Number((totalCompleted / totalMissions).toFixed(4)) : 0,
        },
        evidenceCoverage: {
            coveredMissions: totalCovered,
            coverageRate: totalMissions > 0 ? Number((totalCovered / totalMissions).toFixed(4)) : 0,
        },
        timeToCompletionHours: overall?.avg_hours == null ? null : Number(Number(overall.avg_hours).toFixed(2)),
        verifiedRevenueAttributableMinor: totalRevenue,
        currency: 'EUR',
        byBusinessDnaVersion: versionMetrics,
    };
}

async function buildPortalBusinessOsSnapshot(userId, tenantIdInput) {
    const tenantId = normalizePortalTenantId(tenantIdInput) || defaultPortalBusinessTenantId(userId);
    const businessUserId = 'owner';
    const [versions, missions, experiments, analytics, webhookKeys, webhookEvents, integrationConnections, integrationEvents, integrationHealth, operatingPlan, playbooksBundle, playbookAnalytics] = await Promise.all([
        listPortalBusinessDnaVersions(userId, tenantId),
        listPortalGovernedMissions(userId, tenantId),
        listPortalDemandValidationExperiments(userId, tenantId),
        buildPortalBusinessOutcomeAnalytics(userId, tenantId),
        all(
            `SELECT id, label, status, created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
             FROM portal_business_webhook_keys
             WHERE user_id = ? AND tenant_id = ?
             ORDER BY created_at DESC LIMIT 50`,
            userId,
            tenantId,
        ),
        all(
            `SELECT id, event_type AS eventType, event_key AS eventKey, payload_json AS payloadJson, created_at AS createdAt
             FROM portal_business_webhook_events
             WHERE user_id = ? AND tenant_id = ?
             ORDER BY id DESC LIMIT 200`,
            userId,
            tenantId,
        ),
        listPortalIntegrationConnections(userId, tenantId),
        listPortalIntegrationEvents(userId, tenantId),
        buildPortalIntegrationHealth(userId, tenantId),
        getPortalOperatingPlan(userId, tenantId, businessUserId),
        Promise.all([
            all(
                `SELECT *
                 FROM portal_business_playbooks
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 100`,
                userId,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT *
                 FROM portal_business_playbook_runs
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 80`,
                userId,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT *
                 FROM portal_business_optimization_recommendations
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 40`,
                userId,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT *
                 FROM portal_business_playbook_alerts
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 40`,
                userId,
                tenantId,
                businessUserId,
            ),
        ]),
        (async () => {
            const [runSummary, topFailures, recommendations] = await Promise.all([
                get(
                    `SELECT COUNT(*) AS total_runs,
                            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_runs,
                            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_runs,
                            SUM(CASE WHEN status = 'stopped' THEN 1 ELSE 0 END) AS stopped_runs,
                            SUM(CASE WHEN evidence_satisfied = 1 THEN 1 ELSE 0 END) AS evidence_runs
                     FROM portal_business_playbook_runs
                     WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?`,
                    userId,
                    tenantId,
                    businessUserId,
                ),
                all(
                    `SELECT error_message, COUNT(*) AS count
                     FROM portal_business_playbook_runs
                     WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                       AND status IN ('failed', 'stopped') AND error_message IS NOT NULL
                     GROUP BY error_message
                     ORDER BY count DESC
                     LIMIT 5`,
                    userId,
                    tenantId,
                    businessUserId,
                ),
                all(
                    `SELECT *
                     FROM portal_business_optimization_recommendations
                     WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND status = 'open'
                     ORDER BY id DESC
                     LIMIT 10`,
                    userId,
                    tenantId,
                    businessUserId,
                ),
            ]);
            return {
                schemaMigrationVersion: PORTAL_BUSINESS_SCHEMA_VERSION,
                summary: {
                    totalRuns: Number(runSummary?.total_runs || 0),
                    completedRuns: Number(runSummary?.completed_runs || 0),
                    failedRuns: Number(runSummary?.failed_runs || 0),
                    stoppedRuns: Number(runSummary?.stopped_runs || 0),
                    evidenceCoverage: Number(runSummary?.total_runs || 0) > 0
                        ? Number(((Number(runSummary?.evidence_runs || 0) / Number(runSummary.total_runs)) * 100).toFixed(2))
                        : 0,
                },
                topFailures: topFailures.map(item => ({ errorMessage: item.error_message, count: Number(item.count || 0) })),
                recommendations: recommendations.map(mapPortalOptimizationRecommendation),
            };
        })(),
    ]);
    const [playbooks, runs, recommendations, alerts] = playbooksBundle;
    return {
        tenantId,
        businessUserId,
        templates: listPortalBusinessIndustryTemplates(),
        versions,
        missions,
        experiments,
        analytics,
        webhookKeys,
        webhookEvents: webhookEvents.map(item => ({
            id: item.id,
            eventType: item.eventType,
            eventKey: item.eventKey,
            payload: parseJsonObject(item.payloadJson),
            createdAt: item.createdAt,
        })),
        integrationConnections,
        integrationEvents,
        integrationHealth,
        operatingPlan,
        playbooks: playbooks.map(mapPortalPlaybook),
        playbookRuns: runs.map(mapPortalPlaybookRun),
        playbookRecommendations: recommendations.map(mapPortalOptimizationRecommendation),
        playbookAlerts: alerts.map(item => ({
            id: item.id,
            tenantId: item.tenant_id,
            businessUserId: item.business_user_id,
            playbookId: item.playbook_id,
            runId: item.run_id,
            severity: item.severity,
            message: item.message,
            status: item.status,
            metadata: parseJsonValue(item.metadata_json, {}),
            createdAt: item.created_at,
            acknowledgedAt: item.acknowledged_at || null,
        })),
        playbookAnalytics,
    };
}

function normalizeAutonomyActionType(value) {
    const type = String(value || '').trim().toLowerCase();
    return AUTONOMY_ACTION_TYPES.has(type) ? type : null;
}

function parseAutonomyExpiry(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number' && Number.isFinite(value)) return Math.floor(value);
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) return parsed;
    }
    return Number.NaN;
}

function normalizePolicyScope(scopeValue) {
    if (typeof scopeValue === 'string') return scopeValue.trim().slice(0, 500);
    if (scopeValue && typeof scopeValue === 'object' && !Array.isArray(scopeValue)) {
        return JSON.stringify(scopeValue).slice(0, 500);
    }
    return '';
}

function normalizeStandingPolicy(row) {
    return {
        actionType: row.actionType,
        enabled: Boolean(row.enabled),
        requireHighConfidence: Boolean(row.requireHighConfidence),
        requireChecksPassed: Boolean(row.requireChecksPassed),
        expiresAt: row.expiresAt || null,
        scope: row.scope || '',
        paymentPerActionCapCents: row.paymentPerActionCapCents ?? null,
        paymentDailyCapCents: row.paymentDailyCapCents ?? null,
        updatedAt: row.updatedAt || null,
        createdAt: row.createdAt || null,
    };
}

async function logAutonomyAudit(userId, eventType, metadata = {}) {
    const actionType = normalizeAutonomyActionType(metadata.actionType);
    const amountCents = Number.isSafeInteger(metadata.amountCents) ? metadata.amountCents : null;
    await run(
        `INSERT INTO portal_autonomy_audit(user_id, event_type, action_type, amount_cents, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        userId,
        String(eventType || '').slice(0, 120),
        actionType,
        amountCents,
        JSON.stringify(metadata).slice(0, 4000),
        Date.now(),
    );
}

async function listStandingPolicies(userId) {
    const rows = await all(
        `SELECT action_type AS actionType, enabled, require_high_confidence AS requireHighConfidence,
                require_checks_passed AS requireChecksPassed, expires_at AS expiresAt, scope,
                payment_per_action_cap_cents AS paymentPerActionCapCents,
                payment_daily_cap_cents AS paymentDailyCapCents,
                updated_at AS updatedAt, created_at AS createdAt
         FROM portal_autonomy_standing_policies
         WHERE user_id = ?`,
        userId,
    );
    const map = new Map(rows.map(row => [row.actionType, normalizeStandingPolicy(row)]));
    const defaults = [];
    for (const actionType of AUTONOMY_ACTION_TYPES) {
        defaults.push(map.get(actionType) || {
            actionType,
            enabled: false,
            requireHighConfidence: true,
            requireChecksPassed: true,
            expiresAt: null,
            scope: '',
            paymentPerActionCapCents: null,
            paymentDailyCapCents: null,
            updatedAt: null,
            createdAt: null,
        });
    }
    return defaults;
}

async function getEmergencyStopState(userId) {
    const row = await get(
        `SELECT emergency_stop_enabled AS enabled, reason, updated_at AS updatedAt
         FROM portal_autonomy_controls WHERE user_id = ?`,
        userId,
    );
    return {
        enabled: Boolean(row?.enabled),
        reason: row?.reason || '',
        updatedAt: row?.updatedAt || null,
    };
}

async function getLatestControlCheck(userId) {
    const row = await get(
        `SELECT id, check_type AS checkType, passed, details_json AS detailsJson, created_at AS createdAt
         FROM portal_autonomy_control_checks
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 1`,
        userId,
    );
    if (!row) return null;
    return {
        id: row.id,
        checkType: row.checkType,
        passed: Boolean(row.passed),
        details: parseJsonObject(row.detailsJson),
        createdAt: row.createdAt,
    };
}

function isControlCheckFreshAndPassed(check, now = Date.now()) {
    return Boolean(
        check
        && check.passed
        && Number.isFinite(check.createdAt)
        && (now - check.createdAt) <= AUTONOMY_CONTROL_CHECK_MAX_AGE_MS,
    );
}

async function runAutonomyControlCheck(userId) {
    const now = Date.now();
    const [profile, emergencyStop] = await Promise.all([
        getAutonomyProfile(userId),
        getEmergencyStopState(userId),
    ]);
    const checks = [
        {
            key: 'autonomy-level',
            passed: profile?.autonomyLevel === 'autonomous',
            message: 'Autonomiestufe muss auf "Autonom" stehen.',
        },
        {
            key: 'emergency-stop',
            passed: !emergencyStop.enabled,
            message: 'Emergency Stop muss deaktiviert sein.',
        },
        {
            key: 'payment-provider',
            passed: Boolean(stripe),
            message: 'Zahlungsprovider ist nicht aktiv.',
        },
        {
            key: 'webhook-secret',
            passed: /^whsec_[A-Za-z0-9]+$/.test(portalStripeWebhookSecret()),
            message: 'Stripe Webhook Secret fehlt oder ist ungültig.',
        },
    ];
    const passed = checks.every(item => item.passed);
    const details = {
        passedChecks: checks.filter(item => item.passed).map(item => item.key),
        failedChecks: checks.filter(item => !item.passed).map(item => ({ key: item.key, message: item.message })),
    };
    await run(
        `INSERT INTO portal_autonomy_control_checks(user_id, check_type, passed, details_json, created_at)
         VALUES (?, 'standing_approval', ?, ?, ?)`,
        userId,
        passed ? 1 : 0,
        JSON.stringify(details),
        now,
    );
    await logAutonomyAudit(userId, 'control_check.run', { passed, details });
    return { passed, details, checkedAt: now };
}

async function getDailyApprovedPaymentTotalCents(userId, now = Date.now()) {
    const dayStart = new Date(now);
    dayStart.setHours(0, 0, 0, 0);
    const rows = await all(
        `SELECT amount_cents AS amountCents
         FROM portal_autonomy_audit
         WHERE user_id = ? AND event_type = 'mission.executed' AND action_type = 'payment' AND created_at >= ?`,
        userId,
        dayStart.getTime(),
    );
    return rows.reduce((sum, row) => sum + Number(row.amountCents || 0), 0);
}

async function updateStandingPolicy(userId, actionType, body = {}) {
    const now = Date.now();
    const normalizedActionType = normalizeAutonomyActionType(actionType);
    if (!normalizedActionType) {
        const error = new Error('Ungültiger Aktionstyp für Standing Approval.');
        error.statusCode = 400;
        throw error;
    }

    const existing = await get(
        `SELECT action_type AS actionType, enabled, require_high_confidence AS requireHighConfidence,
                require_checks_passed AS requireChecksPassed, expires_at AS expiresAt, scope,
                payment_per_action_cap_cents AS paymentPerActionCapCents,
                payment_daily_cap_cents AS paymentDailyCapCents, created_at AS createdAt, updated_at AS updatedAt
         FROM portal_autonomy_standing_policies
         WHERE user_id = ? AND action_type = ?`,
        userId,
        normalizedActionType,
    );

    const enabled = typeof body.enabled === 'boolean' ? body.enabled : Boolean(existing?.enabled);
    const requireHighConfidence = typeof body.requireHighConfidence === 'boolean'
        ? body.requireHighConfidence
        : existing ? Boolean(existing.requireHighConfidence) : true;
    const requireChecksPassed = typeof body.requireChecksPassed === 'boolean'
        ? body.requireChecksPassed
        : existing ? Boolean(existing.requireChecksPassed) : true;
    const expiresAt = Object.prototype.hasOwnProperty.call(body, 'expiresAt')
        ? parseAutonomyExpiry(body.expiresAt)
        : (existing?.expiresAt ?? null);
    if (Number.isNaN(expiresAt)) {
        const error = new Error('Ablaufdatum ist ungültig.');
        error.statusCode = 400;
        throw error;
    }
    if (enabled && Number.isFinite(expiresAt) && expiresAt <= now) {
        const error = new Error('Eine aktive Standing Approval Policy benötigt ein Ablaufdatum in der Zukunft.');
        error.statusCode = 400;
        throw error;
    }

    const scope = Object.prototype.hasOwnProperty.call(body, 'scope')
        ? normalizePolicyScope(body.scope)
        : String(existing?.scope || '');
    if (normalizedActionType === 'payment' && scope && PAYMENT_SCOPE_BLOCKLIST.test(scope)) {
        const error = new Error('Zahlungsscope darf keine Auszahlungen oder Banküberweisungen enthalten.');
        error.statusCode = 400;
        throw error;
    }

    let paymentPerActionCapCents = existing?.paymentPerActionCapCents ?? null;
    let paymentDailyCapCents = existing?.paymentDailyCapCents ?? null;
    if (Object.prototype.hasOwnProperty.call(body, 'paymentPerActionCapCents')) {
        paymentPerActionCapCents = body.paymentPerActionCapCents === null ? null : Number(body.paymentPerActionCapCents);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'paymentDailyCapCents')) {
        paymentDailyCapCents = body.paymentDailyCapCents === null ? null : Number(body.paymentDailyCapCents);
    }
    if (normalizedActionType === 'payment') {
        if (!Number.isSafeInteger(paymentPerActionCapCents) || paymentPerActionCapCents < 1
            || !Number.isSafeInteger(paymentDailyCapCents) || paymentDailyCapCents < 1) {
            const error = new Error('Für Zahlungen müssen Cap pro Aktion und Tagescap als ganze Cent-Werte gesetzt sein.');
            error.statusCode = 400;
            throw error;
        }
        if (paymentDailyCapCents < paymentPerActionCapCents) {
            const error = new Error('Das Tagescap muss mindestens so hoch sein wie das Cap pro Aktion.');
            error.statusCode = 400;
            throw error;
        }
        if (!scope) {
            const error = new Error('Für Zahlungen ist ein Scope erforderlich.');
            error.statusCode = 400;
            throw error;
        }
        if (enabled) {
            if (!existing || !existing.scope || !Number.isSafeInteger(existing.paymentPerActionCapCents) || !Number.isSafeInteger(existing.paymentDailyCapCents)) {
                const error = new Error('Zahlungen dürfen erst nach zuvor persistierter Policy, Scope und Caps aktiviert werden.');
                error.statusCode = 409;
                throw error;
            }
            if (existing.scope !== scope
                || Number(existing.paymentPerActionCapCents) !== paymentPerActionCapCents
                || Number(existing.paymentDailyCapCents) !== paymentDailyCapCents) {
                const error = new Error('Beim Aktivieren von Zahlungen dürfen Scope und Caps nicht geändert werden.');
                error.statusCode = 409;
                throw error;
            }
            const latestCheck = await getLatestControlCheck(userId);
            if (!isControlCheckFreshAndPassed(latestCheck, now)) {
                const error = new Error('Zahlungen dürfen nur mit erfolgreichem, aktuellem Control Check aktiviert werden.');
                error.statusCode = 409;
                throw error;
            }
        }
    } else {
        paymentPerActionCapCents = null;
        paymentDailyCapCents = null;
    }

    await run(
        `INSERT INTO portal_autonomy_standing_policies(
            user_id, action_type, enabled, require_high_confidence, require_checks_passed, expires_at, scope,
            payment_per_action_cap_cents, payment_daily_cap_cents, created_at, updated_at
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, action_type) DO UPDATE SET
            enabled = excluded.enabled,
            require_high_confidence = excluded.require_high_confidence,
            require_checks_passed = excluded.require_checks_passed,
            expires_at = excluded.expires_at,
            scope = excluded.scope,
            payment_per_action_cap_cents = excluded.payment_per_action_cap_cents,
            payment_daily_cap_cents = excluded.payment_daily_cap_cents,
            updated_at = excluded.updated_at`,
        userId,
        normalizedActionType,
        enabled ? 1 : 0,
        requireHighConfidence ? 1 : 0,
        requireChecksPassed ? 1 : 0,
        expiresAt,
        scope,
        paymentPerActionCapCents,
        paymentDailyCapCents,
        existing?.createdAt || now,
        now,
    );
    await logAutonomyAudit(userId, 'policy.updated', {
        actionType: normalizedActionType,
        enabled,
        requireHighConfidence,
        requireChecksPassed,
        expiresAt,
        scope,
        paymentPerActionCapCents,
        paymentDailyCapCents,
    });
    const policies = await listStandingPolicies(userId);
    return policies.find(item => item.actionType === normalizedActionType);
}

function isPolicyActive(policy, now = Date.now()) {
    return Boolean(
        policy
        && policy.enabled
        && (!Number.isFinite(policy.expiresAt) || policy.expiresAt > now),
    );
}

async function evaluateMissionAuthorization(userId, mission, policiesByType, latestControlCheck, now = Date.now()) {
    if (!mission.requiresExternalApproval) {
        return { allow: true, reason: 'internal-low-risk' };
    }
    const actionType = normalizeAutonomyActionType(mission.externalActionType);
    if (!actionType) return { allow: false, reason: 'unknown-action-type' };
    const policy = policiesByType.get(actionType);
    if (!isPolicyActive(policy, now)) {
        return { allow: false, reason: 'policy-missing-or-expired' };
    }
    if (policy.requireHighConfidence && Number(mission.confidence || 0) < AUTONOMY_HIGH_CONFIDENCE_MIN) {
        return { allow: false, reason: 'confidence-below-threshold' };
    }
    if (policy.requireChecksPassed && !isControlCheckFreshAndPassed(latestControlCheck, now)) {
        return { allow: false, reason: 'control-check-missing-or-failed' };
    }
    if (actionType === 'payment') {
        const amountCents = Number(mission.amountCents || 0);
        if (!Number.isSafeInteger(amountCents) || amountCents < 1) {
            return { allow: false, reason: 'payment-amount-missing' };
        }
        if (PAYMENT_SCOPE_BLOCKLIST.test(policy.scope || '')) {
            return { allow: false, reason: 'payment-scope-invalid' };
        }
        if (!Number.isSafeInteger(policy.paymentPerActionCapCents) || amountCents > policy.paymentPerActionCapCents) {
            return { allow: false, reason: 'payment-per-action-cap-exceeded' };
        }
        const dailySpent = await getDailyApprovedPaymentTotalCents(userId, now);
        if (!Number.isSafeInteger(policy.paymentDailyCapCents) || (dailySpent + amountCents) > policy.paymentDailyCapCents) {
            return { allow: false, reason: 'payment-daily-cap-exceeded' };
        }
    }
    return { allow: true, reason: 'policy-authorized' };
}

async function getAutonomyProfile(userId) {
    await run(
        `INSERT INTO portal_autonomy_profiles(user_id, autonomy_level, profile_json, memory_json, updated_at)
         VALUES (?, 'assist', '{}', '{}', ?)
         ON CONFLICT(user_id) DO NOTHING`,
        userId, Date.now(),
    );
    const row = await get(
        `SELECT user_id AS userId, autonomy_level AS autonomyLevel, profile_json AS profileJson, memory_json AS memoryJson,
                last_autonomous_run_at AS lastAutonomousRunAt, updated_at AS updatedAt
         FROM portal_autonomy_profiles WHERE user_id = ?`,
        userId,
    );
    return row ? {
        userId: row.userId,
        autonomyLevel: autonomyEngine.normalizeAutonomyLevel(row.autonomyLevel),
        profile: parseJsonObject(row.profileJson),
        memory: parseJsonObject(row.memoryJson),
        lastAutonomousRunAt: row.lastAutonomousRunAt,
        updatedAt: row.updatedAt,
    } : null;
}

async function updateAutonomyProfile(userId, body) {
    const autonomyLevel = autonomyEngine.normalizeAutonomyLevel(typeof body?.autonomyLevel === 'string' ? body.autonomyLevel : 'assist');
    const profileInput = body?.profile && typeof body.profile === 'object' && !Array.isArray(body.profile) ? body.profile : {};
    const profile = {
        preferredAudience: typeof profileInput.preferredAudience === 'string' ? profileInput.preferredAudience.trim().slice(0, 160) : '',
        preferredMarket: typeof profileInput.preferredMarket === 'string' ? profileInput.preferredMarket.trim().slice(0, 100) : '',
        focusTopic: typeof profileInput.focusTopic === 'string' ? profileInput.focusTopic.trim().slice(0, 160) : '',
        focusGoal: typeof profileInput.focusGoal === 'string' ? profileInput.focusGoal.trim().slice(0, 220) : '',
        ventureNiche: typeof profileInput.ventureNiche === 'string' ? profileInput.ventureNiche.trim().slice(0, 220) : '',
    };
    const now = Date.now();
    await run(
        `INSERT INTO portal_autonomy_profiles(user_id, autonomy_level, profile_json, memory_json, updated_at)
         VALUES (?, ?, ?, '{}', ?)
         ON CONFLICT(user_id) DO UPDATE SET autonomy_level = excluded.autonomy_level, profile_json = excluded.profile_json, updated_at = excluded.updated_at`,
        userId, autonomyLevel, JSON.stringify(profile), now,
    );
    return getAutonomyProfile(userId);
}

async function rememberUserValue(userId, memoryType, memoryKey, memoryValue, scoreDelta = 1) {
    const normalizedKey = String(memoryKey || '').trim().slice(0, 80);
    const normalizedValue = String(memoryValue || '').trim().slice(0, 500);
    if (!normalizedKey || !normalizedValue) return;
    const now = Date.now();
    await run(
        `INSERT INTO portal_autonomy_memories(user_id, memory_type, memory_key, memory_value, score, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, memory_type, memory_key, memory_value) DO UPDATE SET
            score = MAX(-100, MIN(100, portal_autonomy_memories.score + excluded.score)),
            updated_at = excluded.updated_at`,
        userId, memoryType, normalizedKey, normalizedValue, scoreDelta, now, now,
    );
}

async function loadAutonomyContext(userId) {
    const [profile, memories, ideas, workflows, ventures, pendingApprovals] = await Promise.all([
        getAutonomyProfile(userId),
        all(
            `SELECT id, memory_type AS memoryType, memory_key AS memoryKey, memory_value AS memoryValue, score, updated_at AS updatedAt
             FROM portal_autonomy_memories WHERE user_id = ? ORDER BY score DESC, updated_at DESC LIMIT 200`,
            userId,
        ),
        all(
            `SELECT id, input_json AS inputJson, idea_json AS ideaJson, created_at AS createdAt
             FROM portal_ideas WHERE user_id = ? ORDER BY id DESC LIMIT 20`,
            userId,
        ),
        all(
            `SELECT id, input_json AS inputJson, workflow_json AS workflowJson, created_at AS createdAt
             FROM portal_workflows WHERE user_id = ? ORDER BY id DESC LIMIT 20`,
            userId,
        ),
        all(
            `SELECT id, name, stage, monthly_goal_cents AS monthlyGoalCents, updated_at AS updatedAt
             FROM portal_ventures WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20`,
            userId,
        ),
        get(
            `SELECT COUNT(*) AS count FROM portal_autonomy_approvals
             WHERE user_id = ? AND status = 'pending'`,
            userId,
        ),
    ]);
    return {
        profile,
        memories,
        ideas: ideas.map(row => ({ id: row.id, input: parseJsonObject(row.inputJson), idea: parseJsonObject(row.ideaJson), createdAt: row.createdAt })),
        workflows: workflows.map(row => ({ id: row.id, input: parseJsonObject(row.inputJson), workflow: parseJsonObject(row.workflowJson), createdAt: row.createdAt })),
        ventures,
        pendingApprovals: Number(pendingApprovals?.count || 0),
    };
}

async function saveAutonomySuggestions(userId, contextType, suggestions) {
    const createdAt = Date.now();
    const saved = [];
    for (const suggestion of suggestions) {
        const inserted = await run(
            `INSERT INTO portal_autonomy_suggestions
                (user_id, context_type, context_key, suggestion_json, status, feedback_note, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'pending', NULL, ?, ?)`,
            userId,
            contextType,
            `${contextType}:${suggestion.field || 'unknown'}`,
            JSON.stringify(suggestion),
            createdAt,
            createdAt,
        );
        saved.push({ id: inserted.lastID, contextType, ...suggestion, status: 'pending', createdAt, updatedAt: createdAt });
    }
    return saved;
}

async function buildAutonomyState(userId) {
    const [profile, suggestions, missions, approvals, policies, emergencyStop, latestCheck, recentAudit, businessOs] = await Promise.all([
        getAutonomyProfile(userId),
        all(
            `SELECT id, context_type AS contextType, suggestion_json AS suggestionJson, status, feedback_note AS feedbackNote,
                    created_at AS createdAt, updated_at AS updatedAt
             FROM portal_autonomy_suggestions WHERE user_id = ? ORDER BY id DESC LIMIT 80`,
            userId,
        ),
        all(
            `SELECT id, mission_key AS missionKey, title, description, priority, status,
                    requires_external_approval AS requiresExternalApproval, approval_status AS approvalStatus,
                    external_action_type AS externalActionType, confidence, risk_level AS riskLevel,
                    amount_cents AS amountCents, source, due_date AS dueDate,
                    created_at AS createdAt, updated_at AS updatedAt
             FROM portal_autonomy_missions WHERE user_id = ? ORDER BY priority DESC, id DESC LIMIT 40`,
            userId,
        ),
        all(
            `SELECT id, mission_id AS missionId, action_type AS actionType, prompt, payload_json AS payloadJson,
                    status, note, created_at AS createdAt, updated_at AS updatedAt, resolved_at AS resolvedAt
             FROM portal_autonomy_approvals WHERE user_id = ? ORDER BY id DESC LIMIT 40`,
            userId,
        ),
        listStandingPolicies(userId),
        getEmergencyStopState(userId),
        getLatestControlCheck(userId),
        all(
            `SELECT id, event_type AS eventType, action_type AS actionType, amount_cents AS amountCents, metadata_json AS metadataJson, created_at AS createdAt
             FROM portal_autonomy_audit
             WHERE user_id = ?
             ORDER BY id DESC
             LIMIT 80`,
            userId,
        ),
        buildPortalBusinessOsSnapshot(userId, defaultPortalBusinessTenantId(userId)),
    ]);
    const now = Date.now();
    const pendingApprovals = approvals.filter(item => item.status === 'pending').length;
    const overnightStart = now - (12 * 60 * 60 * 1000);
    const overnightEvents = recentAudit.filter(item => Number(item.createdAt || 0) >= overnightStart);
    const overnightDigest = {
        windowHours: 12,
        totalEvents: overnightEvents.length,
        executedCount: overnightEvents.filter(item => item.eventType === 'mission.executed').length,
        blockedCount: overnightEvents.filter(item => item.eventType === 'mission.blocked').length,
        policyUpdates: overnightEvents.filter(item => item.eventType === 'policy.updated').length,
        emergencyStopToggles: overnightEvents.filter(item => item.eventType === 'emergency_stop.updated').length,
        pendingApprovals,
        lastEventAt: overnightEvents[0]?.createdAt || null,
    };
    return {
        profile,
        policies,
        emergencyStop,
        executionStatus: {
            autonomyLevel: profile?.autonomyLevel || 'assist',
            emergencyStopEnabled: emergencyStop.enabled,
            lastAutonomousRunAt: profile?.lastAutonomousRunAt || null,
            activePolicyCount: policies.filter(policy => isPolicyActive(policy, now)).length,
            pendingApprovals,
            latestControlCheckPassed: Boolean(latestCheck?.passed),
            latestControlCheckAt: latestCheck?.createdAt || null,
            latestControlCheckFresh: isControlCheckFreshAndPassed(latestCheck, now),
            controlCheckFailures: latestCheck?.details?.failedChecks || [],
        },
        overnightDigest,
        suggestions: suggestions.map(row => ({
            id: row.id,
            contextType: row.contextType,
            ...parseJsonObject(row.suggestionJson),
            status: row.status,
            feedbackNote: row.feedbackNote,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        })),
        missions: missions.map(row => ({
            id: row.id,
            missionKey: row.missionKey,
            title: row.title,
            description: row.description,
            priority: row.priority,
            status: row.status,
            requiresExternalApproval: Boolean(row.requiresExternalApproval),
            approvalStatus: row.approvalStatus,
            externalActionType: row.externalActionType,
            confidence: Number(row.confidence || 0),
            riskLevel: row.riskLevel || 'medium',
            amountCents: Number.isFinite(row.amountCents) ? Number(row.amountCents) : null,
            source: row.source,
            dueDate: row.dueDate,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        })),
        approvals: approvals.map(row => ({
            id: row.id,
            missionId: row.missionId,
            actionType: row.actionType,
            prompt: row.prompt,
            payload: parseJsonObject(row.payloadJson),
            status: row.status,
            note: row.note,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            resolvedAt: row.resolvedAt,
        })),
        auditLog: recentAudit.map(row => ({
            id: row.id,
            eventType: row.eventType,
            actionType: row.actionType || null,
            amountCents: Number.isFinite(row.amountCents) ? Number(row.amountCents) : null,
            metadata: parseJsonObject(row.metadataJson),
            createdAt: row.createdAt,
        })),
        businessOs,
    };
}

async function runAutonomyPlannerForUser(userId, source = 'manual_run') {
    const context = await loadAutonomyContext(userId);
    const now = Date.now();
    const [policies, emergencyStop, latestCheck] = await Promise.all([
        listStandingPolicies(userId),
        getEmergencyStopState(userId),
        getLatestControlCheck(userId),
    ]);
    const policiesByType = new Map(policies.map(policy => [policy.actionType, policy]));
    const shouldAutonomouslyExecute = context.profile?.autonomyLevel === 'autonomous' && !emergencyStop.enabled;
    const missions = autonomyEngine.buildPrioritizedMissions({
        autonomyLevel: context.profile?.autonomyLevel || 'assist',
        ideas: context.ideas,
        workflows: context.workflows,
        ventures: context.ventures,
        pendingApprovals: context.pendingApprovals,
        now,
    });
    const auditEvents = [];
    await transaction(async tx => {
        await tx.run(
            `DELETE FROM portal_autonomy_missions
             WHERE user_id = ? AND source IN ('manual_run', 'autonomous_daily')`,
            userId,
        );
        for (const mission of missions) {
            const authorization = await evaluateMissionAuthorization(userId, mission, policiesByType, latestCheck, now);
            const missionStatus = shouldAutonomouslyExecute && authorization.allow ? 'completed' : 'pending';
            const approvalStatus = !mission.requiresExternalApproval
                ? 'not_required'
                : shouldAutonomouslyExecute && authorization.allow ? 'approved' : 'pending';
            const inserted = await tx.run(
                `INSERT INTO portal_autonomy_missions
                    (user_id, mission_key, title, description, priority, status, requires_external_approval, approval_status,
                     external_action_type, confidence, risk_level, amount_cents, source, due_date, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                userId,
                mission.missionKey,
                mission.title,
                mission.description,
                mission.priority,
                missionStatus,
                mission.requiresExternalApproval ? 1 : 0,
                approvalStatus,
                mission.externalActionType,
                Number(mission.confidence || 0),
                mission.riskLevel || 'medium',
                Number.isSafeInteger(mission.amountCents) ? mission.amountCents : null,
                source,
                mission.dueDate,
                now,
                now,
            );
            if (missionStatus === 'completed') {
                await tx.run(
                    `UPDATE portal_autonomy_missions
                     SET status = 'completed', updated_at = ?
                     WHERE id = ? AND user_id = ?`,
                    now,
                    inserted.lastID,
                    userId,
                );
                auditEvents.push({
                    eventType: 'mission.executed',
                    metadata: {
                    missionId: inserted.lastID,
                    missionKey: mission.missionKey,
                    actionType: mission.externalActionType,
                    amountCents: Number.isSafeInteger(mission.amountCents) ? mission.amountCents : null,
                    source,
                    confidence: Number(mission.confidence || 0),
                    },
                });
                continue;
            }
            if (mission.requiresExternalApproval) {
                const prompt = authorization.reason === 'policy-missing-or-expired'
                    ? 'Keine aktive Standing Approval Policy vorhanden oder Policy ist abgelaufen.'
                    : authorization.reason === 'confidence-below-threshold'
                        ? 'Mission wurde blockiert: Konfidenz unter Mindestwert.'
                        : authorization.reason === 'control-check-missing-or-failed'
                            ? 'Mission wurde blockiert: Control Check fehlt oder ist fehlgeschlagen.'
                            : authorization.reason === 'payment-per-action-cap-exceeded'
                                ? 'Mission wurde blockiert: Payment-Cap pro Aktion überschritten.'
                                : authorization.reason === 'payment-daily-cap-exceeded'
                                    ? 'Mission wurde blockiert: Payment-Tagescap überschritten.'
                                    : authorization.reason === 'payment-scope-invalid'
                                        ? 'Mission wurde blockiert: Payment-Scope ist nicht zulässig.'
                                        : 'Externe Aktion darf nur nach expliziter Freigabe erfolgen.';
                await tx.run(
                    `INSERT INTO portal_autonomy_approvals(user_id, mission_id, action_type, prompt, payload_json, status, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
                    userId,
                    inserted.lastID,
                    mission.externalActionType || 'external_action',
                    prompt,
                    JSON.stringify({
                        missionKey: mission.missionKey,
                        title: mission.title,
                        reason: authorization.reason,
                        confidence: Number(mission.confidence || 0),
                        amountCents: Number.isSafeInteger(mission.amountCents) ? mission.amountCents : null,
                    }),
                    now,
                    now,
                );
                auditEvents.push({
                    eventType: 'mission.blocked',
                    metadata: {
                    missionId: inserted.lastID,
                    missionKey: mission.missionKey,
                    actionType: mission.externalActionType,
                    amountCents: Number.isSafeInteger(mission.amountCents) ? mission.amountCents : null,
                    reason: authorization.reason,
                    source,
                    },
                });
            }
        }
        await tx.run(
            `INSERT INTO portal_autonomy_profiles(user_id, autonomy_level, profile_json, memory_json, last_autonomous_run_at, updated_at)
             VALUES (?, 'assist', '{}', '{}', ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET last_autonomous_run_at = excluded.last_autonomous_run_at, updated_at = excluded.updated_at`,
            userId,
            now,
            now,
        );
    });
    for (const event of auditEvents) {
        await logAutonomyAudit(userId, event.eventType, event.metadata);
    }
    return buildAutonomyState(userId);
}

async function updateSuggestionLearning(userId, suggestionId, action, feedbackNote = null) {
    const allowedActions = new Set(['apply', 'accept', 'reject']);
    if (!allowedActions.has(action)) {
        const error = new Error('Ungültige Lernaktion.');
        error.statusCode = 400;
        throw error;
    }
    const status = action === 'apply' ? 'applied' : action === 'accept' ? 'accepted' : 'rejected';
    const note = typeof feedbackNote === 'string' ? feedbackNote.trim().slice(0, 500) : null;
    const now = Date.now();
    const suggestionRow = await get(
        `SELECT id, suggestion_json AS suggestionJson, context_type AS contextType
         FROM portal_autonomy_suggestions WHERE id = ? AND user_id = ?`,
        suggestionId, userId,
    );
    if (!suggestionRow) return null;
    await run(
        `UPDATE portal_autonomy_suggestions
         SET status = ?, feedback_note = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
        status, note, now, suggestionId, userId,
    );
    const suggestion = parseJsonObject(suggestionRow.suggestionJson);
    const scoreDelta = action === 'accept' ? 2 : action === 'apply' ? 1 : -1;
    if (suggestion.field && suggestion.value !== undefined) {
        await rememberUserValue(userId, 'form', suggestion.field, suggestion.value, scoreDelta);
    }
    await run(
        `INSERT INTO portal_autonomy_feedback(user_id, suggestion_id, action, context_type, feature_key, feature_value, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        userId,
        suggestionId,
        action,
        suggestionRow.contextType,
        typeof suggestion.field === 'string' ? suggestion.field : null,
        suggestion.value === undefined ? null : String(suggestion.value).slice(0, 500),
        now,
    );
    return {
        id: suggestionId,
        status,
        feedbackNote: note,
        suggestion: {
            id: suggestionId,
            contextType: suggestionRow.contextType,
            ...suggestion,
            status,
            feedbackNote: note,
            updatedAt: now,
        },
    };
}

function getPublicBaseUrl() {
    const value = process.env.PUBLIC_BASE_URL || (process.env.NODE_ENV === 'production' ? '' : `http://localhost:${port}`);
    if (!value) throw new Error('PUBLIC_BASE_URL ist nicht konfiguriert.');
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
        || (process.env.NODE_ENV === 'production' && url.protocol !== 'https:')) {
        throw new Error('PUBLIC_BASE_URL muss eine gültige öffentliche HTTPS-URL ohne Zugangsdaten sein.');
    }
    return url.origin;
}

function getPortalStripeConfiguration() {
    const products = getStripeProducts();
    const webhookSecret = /^whsec_[A-Za-z0-9]+$/.test(portalStripeWebhookSecret());
    let baseUrlReady = false;
    try {
        getPublicBaseUrl();
        baseUrlReady = true;
    } catch {
        baseUrlReady = false;
    }
    return {
        products,
        webhookSecret,
        checkoutReady: Boolean(stripe && webhookSecret && baseUrlReady && products.length),
    };
}

function stripeObjectId(value) {
    if (typeof value === 'string') return value;
    return typeof value?.id === 'string' ? value.id : null;
}

function invoiceSubscriptionId(invoice) {
    return stripeObjectId(invoice.subscription)
        || stripeObjectId(invoice.parent?.subscription_details?.subscription)
        || null;
}

async function setAccessGrant(tx, userId, productId, sourceType, sourceId, activatedAt) {
    await tx.run(
        `INSERT INTO portal_access_grants(user_id, product_id, source_type, source_id, activated_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT(source_type, source_id) DO UPDATE SET
            user_id = excluded.user_id,
            product_id = excluded.product_id,
            activated_at = excluded.activated_at,
            revoked_at = NULL`,
        userId, productId, sourceType, sourceId, activatedAt,
    );
}

async function revokeAccessGrant(tx, sourceType, sourceId, revokedAt) {
    await tx.run(
        'UPDATE portal_access_grants SET revoked_at = ? WHERE source_type = ? AND source_id = ? AND revoked_at IS NULL',
        revokedAt, sourceType, sourceId,
    );
}

async function upsertSubscription(tx, subscription, eventCreated) {
    const subscriptionId = stripeObjectId(subscription.id);
    if (!subscriptionId) return false;
    const existing = await tx.get(
        'SELECT user_id, product_id, status, last_event_created FROM portal_subscriptions WHERE stripe_subscription_id = ?',
        subscriptionId,
    );
    const userId = Number(subscription.metadata?.portalUserId) || existing?.user_id;
    const productId = subscription.metadata?.productId || existing?.product_id;
    const product = getStripeProducts().find(item => item.id === productId && item.recurringInterval);
    if (!product) {
        throw new Error('Stripe-Abonnement enthält kein gültiges Portal-Produkt.');
    }
    if (!Number.isSafeInteger(userId) || userId < 1) return false;
    const user = await tx.get('SELECT id FROM portal_users WHERE id = ?', userId);
    if (!user) return false;
    const status = typeof subscription.status === 'string' ? subscription.status : 'incomplete';
    if (existing && (existing.last_event_created > eventCreated
        || (existing.last_event_created === eventCreated
            && ['canceled', 'refunded'].includes(existing.status)
            && !['canceled', 'refunded'].includes(status)))) return true;

    const customerId = stripeObjectId(subscription.customer);
    const periodEnd = Number.isSafeInteger(subscription.current_period_end)
        ? subscription.current_period_end * 1000
        : null;
    await tx.run(
        `INSERT INTO portal_subscriptions
            (stripe_subscription_id, user_id, product_id, stripe_customer_id, status, current_period_end, last_event_created, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(stripe_subscription_id) DO UPDATE SET
            stripe_customer_id = excluded.stripe_customer_id,
            status = excluded.status,
            current_period_end = excluded.current_period_end,
            last_event_created = excluded.last_event_created,
            updated_at = excluded.updated_at`,
        subscriptionId, userId, product.id, customerId, status, periodEnd, eventCreated, Date.now(),
    );
    if (status === 'active' || status === 'trialing') {
        await setAccessGrant(tx, userId, product.id, 'subscription', subscriptionId, Date.now());
    } else {
        await revokeAccessGrant(tx, 'subscription', subscriptionId, Date.now());
    }
    return true;
}

async function saveInvoice(tx, invoice, status, eventCreated) {
    const subscriptionId = invoiceSubscriptionId(invoice);
    const subscription = subscriptionId
        ? await tx.get('SELECT user_id FROM portal_subscriptions WHERE stripe_subscription_id = ?', subscriptionId)
        : null;
    if (!subscription) return;
    const refund = await tx.get(
        'SELECT event_created FROM portal_refunded_invoices WHERE stripe_invoice_id = ?',
        invoice.id,
    );
    const invoiceStatus = refund && refund.event_created >= eventCreated ? 'refunded' : status;
    await tx.run(
        `INSERT INTO portal_invoices
            (stripe_invoice_id, user_id, stripe_subscription_id, payment_intent_id, invoice_number, status,
             amount_due, amount_paid, currency, hosted_invoice_url, invoice_pdf, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(stripe_invoice_id) DO UPDATE SET
            status = excluded.status,
            amount_due = excluded.amount_due,
            amount_paid = excluded.amount_paid,
            hosted_invoice_url = excluded.hosted_invoice_url,
            invoice_pdf = excluded.invoice_pdf,
            updated_at = excluded.updated_at`,
        invoice.id, subscription.user_id, subscriptionId, stripeObjectId(invoice.payment_intent),
        invoice.number || null, invoiceStatus, invoice.amount_due || 0, invoice.amount_paid || 0,
        invoice.currency || 'eur', invoice.hosted_invoice_url || null, invoice.invoice_pdf || null,
        Number.isSafeInteger(invoice.created) ? invoice.created * 1000 : Date.now(), Date.now(),
    );
    const current = await tx.get(
        'SELECT status, last_event_created FROM portal_subscriptions WHERE stripe_subscription_id = ?',
        subscriptionId,
    );
    if (refund && refund.event_created >= eventCreated) {
        if (current && current.status !== 'canceled' && current.last_event_created <= refund.event_created) {
            await tx.run(
                'UPDATE portal_subscriptions SET status = ?, last_event_created = ?, updated_at = ? WHERE stripe_subscription_id = ?',
                'refunded', refund.event_created, Date.now(), subscriptionId,
            );
            await revokeAccessGrant(tx, 'subscription', subscriptionId, Date.now());
        }
        return;
    }
    if (current && (current.last_event_created > eventCreated
        || ['canceled', 'incomplete_expired'].includes(current.status))) return;
    const subscriptionStatus = status === 'paid' ? 'active' : 'past_due';
    await tx.run(
        'UPDATE portal_subscriptions SET status = ?, last_event_created = ?, updated_at = ? WHERE stripe_subscription_id = ?',
        subscriptionStatus, eventCreated, Date.now(), subscriptionId,
    );
    const details = await tx.get(
        'SELECT user_id, product_id FROM portal_subscriptions WHERE stripe_subscription_id = ?',
        subscriptionId,
    );
    if (subscriptionStatus === 'active') {
        await setAccessGrant(tx, details.user_id, details.product_id, 'subscription', subscriptionId, Date.now());
    } else {
        await revokeAccessGrant(tx, 'subscription', subscriptionId, Date.now());
    }
}

async function processStripeEvent(event) {
    return transaction(async tx => {
        const existingEvent = await tx.get(
            'SELECT stripe_event_id FROM portal_stripe_events WHERE stripe_event_id = ?',
            event.id,
        );
        if (existingEvent) return { duplicate: true };

        const object = event.data.object;
        const eventCreated = event.created || Math.floor(Date.now() / 1000);
        const now = Date.now();
        let fulfillmentStatus = 'processed';
        if (event.type === 'payment_intent.succeeded') {
            const paymentIntentId = stripeObjectId(object.id);
            const amountReceived = Number(object.amount_received);
            const pendingRevenue = paymentIntentId && Number.isSafeInteger(amountReceived)
                ? await tx.get(`SELECT id, venture_id AS ventureId, user_id AS userId, amount_cents AS amountCents,
                    platform_share_cents AS platformShareCents, owner_share_cents AS ownerShareCents
                    FROM portal_venture_revenue
                    WHERE source='stripe' AND external_reference=? AND status='pending'`, paymentIntentId)
                : null;
            if (pendingRevenue && object.currency === 'eur' && pendingRevenue.amountCents === amountReceived) {
                const venture = await tx.get('SELECT stage, verified_revenue_cents AS revenue FROM portal_ventures WHERE id=? AND user_id=?', pendingRevenue.ventureId, pendingRevenue.userId);
                if (venture) {
                    const verified = venture.revenue + pendingRevenue.amountCents;
                    await tx.run(`UPDATE portal_venture_revenue SET status='verified', verified_at=? WHERE id=?`, now, pendingRevenue.id);
                    await tx.run(`UPDATE portal_ventures SET verified_revenue_cents=?, platform_share_cents=platform_share_cents+?,
                        owner_share_cents=owner_share_cents+?, stage=?, updated_at=? WHERE id=? AND user_id=?`,
                        verified, pendingRevenue.platformShareCents, pendingRevenue.ownerShareCents,
                        nextStage(venture.stage, verified), now, pendingRevenue.ventureId, pendingRevenue.userId);
                }
            }
        } else if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
            if (object.payment_status !== 'paid' && object.payment_status !== 'no_payment_required') {
                await tx.run('INSERT INTO portal_stripe_events(stripe_event_id, event_type, created_at) VALUES (?, ?, ?)', event.id, event.type, now);
                return { duplicate: false, fulfillmentStatus: 'pending' };
            }
            const product = getStripeProducts().find(item => item.id === object.metadata?.productId);
            const userId = Number(object.metadata?.portalUserId);
            const recurring = Boolean(product?.recurringInterval);
            const expectedMode = recurring ? 'subscription' : 'payment';
            const amountValid = object.amount_total === product?.unitAmountCents;
            const stripeIdsValid = !product?.stripePriceId || (
                object.metadata?.stripeProductId === product.stripeProductId
                && object.metadata?.stripePriceId === product.stripePriceId
            );
            if (!product || object.mode !== expectedMode || object.currency !== product.currency || !amountValid || !stripeIdsValid) {
                throw new Error('Die bezahlte Sitzung stimmt nicht mit dem Produkt oder Betrag überein.');
            }
            const accountAssignmentValid = Number.isSafeInteger(userId) && userId > 0
                && object.client_reference_id === String(userId);
            if (!accountAssignmentValid && object.metadata?.campaign !== 'naturvitale-organic-sales') {
                throw new Error('Die bezahlte Sitzung stimmt nicht mit dem Nutzerkonto überein.');
            }
            const user = accountAssignmentValid
                ? await tx.get('SELECT id FROM portal_users WHERE id = ?', userId)
                : null;
            if (!user && object.metadata?.campaign === 'naturvitale-organic-sales') {
                await tx.run('INSERT INTO portal_stripe_events(stripe_event_id, event_type, created_at) VALUES (?, ?, ?)', event.id, event.type, now);
                return { duplicate: false, fulfillmentStatus: 'pending_account_claim' };
            }
            if (user) {
                fulfillmentStatus = 'fulfilled';
                const sessionId = stripeObjectId(object.id);
                const subscriptionId = stripeObjectId(object.subscription);
                const orderResult = await tx.run(
                    `INSERT INTO portal_orders
                        (stripe_event_id, checkout_session_id, user_id, product_id, amount_total, currency,
                         fulfillment_status, stripe_payment_intent_id, stripe_subscription_id, stripe_customer_id, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                     ON CONFLICT(checkout_session_id) DO NOTHING`,
                    event.id, sessionId, userId, product.id, object.amount_total, object.currency,
                    recurring ? 'subscription' : 'fulfilled',
                    stripeObjectId(object.payment_intent), subscriptionId, stripeObjectId(object.customer), now,
                );
                if (orderResult.changes) {
                    const attribution = await tx.get(
                        `SELECT source, medium, campaign, variant FROM portal_funnel_events
                         WHERE user_id = ? AND event_type = 'checkout_started'
                         ORDER BY created_at DESC LIMIT 1`, userId,
                    );
                    await tx.run(
                        `INSERT INTO portal_funnel_events(event_type, source, medium, campaign, variant, visitor_hash, is_bot, user_id, created_at)
                         VALUES ('checkout_completed', ?, ?, ?, ?, ?, 0, ?, ?)`,
                        attribution?.source || 'direct', attribution?.medium || 'organic', attribution?.campaign || 'naturvitale-starter',
                        attribution?.variant || 'proof', hashValue(`${userId}:${sessionId}:conversion`), userId, now,
                    );
                }
                if (!recurring && orderResult.changes) {
                    await setAccessGrant(tx, userId, product.id, 'purchase', sessionId, now);
                }
                if (recurring && subscriptionId) {
                    const subscriptionStatus = object.payment_status === 'paid' ? 'active' : 'incomplete';
                    fulfillmentStatus = subscriptionStatus === 'active' ? 'fulfilled' : 'pending';
                    const existingSubscription = await tx.get(
                        'SELECT status, last_event_created FROM portal_subscriptions WHERE stripe_subscription_id = ?',
                        subscriptionId,
                    );
                    if (!existingSubscription) {
                        await tx.run(
                            `INSERT INTO portal_subscriptions
                                (stripe_subscription_id, user_id, product_id, stripe_customer_id, status, last_event_created, updated_at)
                             VALUES (?, ?, ?, ?, ?, ?, ?)`,
                            subscriptionId, userId, product.id, stripeObjectId(object.customer), subscriptionStatus, eventCreated, now,
                        );
                    } else if (existingSubscription.last_event_created <= eventCreated
                        && !['canceled', 'refunded'].includes(existingSubscription.status)) {
                        await tx.run(
                            `UPDATE portal_subscriptions
                             SET status = ?, last_event_created = ?, updated_at = ?
                             WHERE stripe_subscription_id = ?`,
                            subscriptionStatus, eventCreated, now, subscriptionId,
                        );
                    }
                    const currentSubscription = await tx.get(
                        'SELECT status FROM portal_subscriptions WHERE stripe_subscription_id = ?',
                        subscriptionId,
                    );
                    if (currentSubscription?.status === 'active' || currentSubscription?.status === 'trialing') {
                        await setAccessGrant(tx, userId, product.id, 'subscription', subscriptionId, now);
                    } else {
                        await revokeAccessGrant(tx, 'subscription', subscriptionId, now);
                    }
                }
            }
        } else if (event.type === 'customer.subscription.updated'
            || event.type === 'customer.subscription.created'
            || event.type === 'customer.subscription.deleted') {
            await upsertSubscription(tx, object, eventCreated);
        } else if (event.type === 'invoice.payment_failed' || event.type === 'invoice.paid') {
            await saveInvoice(tx, object, event.type === 'invoice.paid' ? 'paid' : 'payment_failed', eventCreated);
        } else if (event.type === 'charge.refunded') {
            const paymentIntentId = stripeObjectId(object.payment_intent);
            if (paymentIntentId) {
                if (Number(object.amount_refunded) === Number(object.amount)) {
                    const revenue = await tx.get(`SELECT id, venture_id AS ventureId, user_id AS userId, amount_cents AS amountCents,
                        platform_share_cents AS platformShareCents, owner_share_cents AS ownerShareCents
                        FROM portal_venture_revenue WHERE source='stripe' AND external_reference=? AND status='verified'`, paymentIntentId);
                    if (revenue) {
                        await tx.run(`UPDATE portal_venture_revenue SET status='reversed' WHERE id=?`, revenue.id);
                        await tx.run(`UPDATE portal_ventures SET verified_revenue_cents=MAX(0,verified_revenue_cents-?),
                            platform_share_cents=MAX(0,platform_share_cents-?), owner_share_cents=MAX(0,owner_share_cents-?), updated_at=?
                            WHERE id=? AND user_id=?`, revenue.amountCents, revenue.platformShareCents, revenue.ownerShareCents,
                            now, revenue.ventureId, revenue.userId);
                    }
                }
                const order = await tx.get(
                    'SELECT checkout_session_id FROM portal_orders WHERE stripe_payment_intent_id = ?',
                    paymentIntentId,
                );
                if (order) {
                    await tx.run(
                        `UPDATE portal_orders SET fulfillment_status = 'refunded'
                         WHERE checkout_session_id = ?`,
                        order.checkout_session_id,
                    );
                    await revokeAccessGrant(tx, 'purchase', order.checkout_session_id, now);
                }
            }
            const invoiceId = stripeObjectId(object.invoice);
            if (invoiceId) {
                await tx.run(
                    `INSERT INTO portal_refunded_invoices(stripe_invoice_id, event_created, created_at)
                     VALUES (?, ?, ?)
                     ON CONFLICT(stripe_invoice_id) DO UPDATE SET
                        event_created = MAX(portal_refunded_invoices.event_created, excluded.event_created)`,
                    invoiceId, eventCreated, now,
                );
                const invoice = await tx.get(
                    'SELECT stripe_subscription_id FROM portal_invoices WHERE stripe_invoice_id = ?',
                    invoiceId,
                );
                if (invoice?.stripe_subscription_id) {
                    const subscription = await tx.get(
                        'SELECT status FROM portal_subscriptions WHERE stripe_subscription_id = ? AND last_event_created <= ?',
                        invoice.stripe_subscription_id, eventCreated,
                    );
                    if (subscription && subscription.status !== 'canceled') {
                        await tx.run(
                            'UPDATE portal_subscriptions SET status = ?, last_event_created = ?, updated_at = ? WHERE stripe_subscription_id = ?',
                            'refunded', eventCreated, now, invoice.stripe_subscription_id,
                        );
                        await revokeAccessGrant(tx, 'subscription', invoice.stripe_subscription_id, now);
                    }
                }
            }
        }

        await tx.run(
            'INSERT INTO portal_stripe_events(stripe_event_id, event_type, created_at) VALUES (?, ?, ?)',
            event.id, event.type, now,
        );
        return { duplicate: false, fulfillmentStatus };
    });
}

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req, res, next) => {
    res.set({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'same-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://checkout.stripe.com https://billing.stripe.com",
        'Cache-Control': 'no-store',
    });
    next();
});
app.use(enforceSameOrigin);
app.use((req, res, next) => {
    let csrfToken = getCookie(req, 'nv_portal_csrf');
    if (!csrfToken && ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        csrfToken = crypto.randomBytes(32).toString('hex');
        res.cookie('nv_portal_csrf', csrfToken, {
            httpOnly: false,
            sameSite: 'strict',
            secure: process.env.NODE_ENV === 'production',
            path: '/',
            maxAge: 24 * 60 * 60_000,
        });
    }
    if (process.env.NODE_ENV !== 'test'
        && req.path.startsWith('/api/')
        && !req.path.startsWith('/api/portal/stripe-webhook')
        && !req.path.startsWith('/api/public/demand/')
        && !req.path.startsWith('/api/integrations/business-os/outcomes')
        && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
        && req.get('x-csrf-token') !== csrfToken) {
        res.status(403).json({ error: 'Ungültiger oder fehlender CSRF-Token.' });
        return;
    }
    next();
});

async function processGlobalDemandReservation(event) {
    if (event.type === 'checkout.session.expired') {
        const reservation = await get(`SELECT id FROM portal_global_demand_reservations WHERE checkout_session_id = ? AND status = 'pending'`, event.data.object?.id);
        if (!reservation) return null;
        await run(`UPDATE portal_global_demand_reservations SET status = 'expired', stripe_event_id = ?, updated_at = ? WHERE id = ?`, event.id, Date.now(), reservation.id);
        return { fulfillmentStatus: 'demand_reservation_expired', reservationId: reservation.id };
    }
    if (event.type === 'charge.refunded') {
        const paymentIntentId = stripeObjectId(event.data.object?.payment_intent);
        if (!paymentIntentId) return null;
        const reservation = await get(`SELECT id FROM portal_global_demand_reservations WHERE stripe_payment_intent_id = ?`, paymentIntentId);
        if (!reservation) return null;
        await run(`UPDATE portal_global_demand_reservations SET status = 'refunded', refunded_at = ?, stripe_event_id = ?, updated_at = ? WHERE id = ?`, Date.now(), event.id, Date.now(), reservation.id);
        await compileGlobalDemand();
        return { fulfillmentStatus: 'demand_reservation_refunded', reservationId: reservation.id };
    }
    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) return null;
    const session = event.data.object;
    if (session.metadata?.kind !== 'global_demand_reservation') return null;
    if (session.payment_status !== 'paid' || session.currency !== 'eur' || session.amount_total !== 100 || session.mode !== 'payment') {
        throw new Error('Demand-Reservierung stimmt nicht mit Betrag, Modus oder Währung überein.');
    }
    const result = await transaction(async tx => {
        const existing = await tx.get(`SELECT id, status FROM portal_global_demand_reservations WHERE checkout_session_id = ?`, session.id);
        if (!existing) throw new Error('Demand-Reservierung wurde nicht angelegt.');
        if (existing.status === 'paid') return { duplicate: true };
        await tx.run(`UPDATE portal_global_demand_reservations
            SET status = 'paid', stripe_payment_intent_id = ?, stripe_event_id = ?, paid_at = ?, updated_at = ?
            WHERE id = ?`, stripeObjectId(session.payment_intent), event.id, Date.now(), Date.now(), existing.id);
        return { duplicate: false, reservationId: existing.id };
    });
    await compileGlobalDemand();
    return { ...result, fulfillmentStatus: 'demand_reserved' };
}

app.post('/api/portal/stripe-webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res, next) => {
    const webhookSecret = portalStripeWebhookSecret();
    if (!stripe || !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret || '')) {
        res.status(503).json({ error: 'Stripe-Webhooks sind nicht konfiguriert.' });
        return;
    }

    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature'), webhookSecret);
    } catch {
        res.status(400).json({ error: 'Ungültige Stripe-Webhook-Signatur oder Payload.' });
        return;
    }
    const supportedEvents = new Set([
        'payment_intent.succeeded',
        'checkout.session.completed',
        'checkout.session.async_payment_succeeded',
        'checkout.session.expired',
        'customer.subscription.created',
        'customer.subscription.updated',
        'customer.subscription.deleted',
        'invoice.paid',
        'invoice.payment_failed',
        'charge.refunded',
        'account.updated',
    ]);
    if (!supportedEvents.has(event.type)) {
        res.json({ received: true });
        return;
    }
    try {
        if (event.type === 'account.updated') {
            const remote = event.data.object;
            const status = remote.charges_enabled && remote.payouts_enabled && remote.details_submitted
                ? 'enabled' : remote.requirements?.disabled_reason ? 'restricted' : 'pending';
            await run(`UPDATE portal_connect_accounts SET country = ?, currency = ?, status = ?, charges_enabled = ?, payouts_enabled = ?, details_submitted = ?, updated_at = ? WHERE stripe_account_id = ?`,
                remote.country, remote.default_currency || 'eur', status, Number(Boolean(remote.charges_enabled)), Number(Boolean(remote.payouts_enabled)), Number(Boolean(remote.details_submitted)), Date.now(), remote.id);
            return res.json({ received: true, connectStatus: status });
        }
        const reservation = await processGlobalDemandReservation(event);
        const result = reservation || await processStripeEvent(event);
        res.json({ received: true, ...result });
    } catch (error) {
        next(error);
    }
});

app.use(loadUser);
app.use('/api', rateLimit('api-ip', apiRateLimit, 15 * 60 * 1000, clientIp));

const socialMediaRoot = path.join(path.dirname(databasePath), 'social-media');
const userWorkspaceRoot = path.join(path.dirname(databasePath), 'user-workspaces');
fs.mkdirSync(socialMediaRoot, { recursive: true });
fs.mkdirSync(userWorkspaceRoot, { recursive: true, mode: 0o700 });

const activeVideoSeriesJobs = new Set();

async function renderVideoSeriesProduction(productionId) {
    if (activeVideoSeriesJobs.has(productionId)) return;
    activeVideoSeriesJobs.add(productionId);
    try {
        const production = await get(`SELECT * FROM portal_studio_productions WHERE id = ? AND kind = 'series' AND status = 'producing'`, productionId);
        if (!production) return;
        const job = JSON.parse(production.output_json || '{}');
        const plan = Array.isArray(job.plan) ? job.plan : [];
        const userId = Number(production.user_id);
        const account = job.accountId ? await get(`SELECT id, platform FROM portal_social_accounts WHERE id = ? AND user_id = ? AND status = 'active'`, job.accountId, userId) : null;
        const userDirectory = path.join(socialMediaRoot, String(userId), 'series');
        const created = Array.isArray(job.episodes) ? job.episodes.slice(0, plan.length) : [];
        const qualityPreset = videoSeries.resolveQualityPreset(job.qualityPreset).id;
        const cinematic = qualityPreset === 'cinematic';
        const sceneGenerator = cinematic
            ? (scene, episode, sceneIndex, destination) => runpodVideoWorker.generateSceneImage(scene, episode, sceneIndex, destination)
            : null;
        for (const episode of plan.slice(created.length)) {
            const mediaId = crypto.randomUUID();
            const clipId = crypto.randomUUID();
            const filename = `${String(job.topic).replace(/[^a-zA-Z0-9äöüÄÖÜß-]+/g, '-').slice(0, 40) || 'naturvitale-serie'}-folge-${episode.episode}.mp4`;
            const filePath = path.join(userDirectory, `${clipId}.mp4`);
            let rendered;
            try {
                rendered = await videoSeries.renderEpisode(episode, filePath, {
                    qualityPreset,
                    maxRetries: job.maxRenderRetries,
                    ...(sceneGenerator ? { sceneGenerator } : {}),
                    onStatus: async render => {
                        await run(`UPDATE portal_studio_productions SET output_json = ?, updated_at = ? WHERE id = ?`, JSON.stringify({
                            ...job, qualityPreset, completed: created.length, episodes: created,
                            render: {
                                episode: episode.episode,
                                status: render.status,
                                qualityPreset: render.qualityPreset,
                                attempt: render.attempt,
                                completedScenes: render.completedScenes || 0,
                                sceneCount: render.sceneCount || plan[episode.episode - 1]?.scenes?.length || 0,
                                error: render.error || null,
                            },
                            status: render.status,
                        }), Date.now(), productionId);
                    },
                });
                const now = Date.now();
                await transaction(async tx => {
                    await tx.run(`INSERT INTO portal_social_media(id, user_id, file_path, filename, media_type, bytes, rights_confirmed_at, created_at)
                        VALUES (?, ?, ?, ?, 'video/mp4', ?, ?, ?)`, mediaId, userId, filePath, filename, rendered.bytes, now, now);
                    await tx.run(`INSERT INTO portal_social_clips(id, media_id, user_id, file_path, format, start_seconds, duration_seconds, status, progress, bytes, public_token, public_token_expires_at, created_at, updated_at)
                        VALUES (?, ?, ?, ?, '9:16', 0, ?, 'ready', 100, ?, ?, ?, ?, ?)`, clipId, mediaId, userId, filePath, rendered.durationSeconds, rendered.bytes,
                        crypto.randomBytes(24).toString('base64url'), now + socialMediaRetentionDays * 86400000, now, now);
                    if (account) {
                        await tx.run(`INSERT INTO portal_social_posts(user_id, account_id, clip_id, title, content, status, approved_at, created_at, updated_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, userId, account.id, clipId, episode.title, episode.caption,
                            job.autoPublish ? 'approved' : 'draft', job.autoPublish ? now : null, now, now);
                    }
                });
            } catch (error) {
                await videoSeries.cleanupRenderArtifacts(filePath).catch(() => {});
                throw error;
            }
            created.push({
                ...episode,
                clipId,
                mediaId,
                downloadUrl: `/api/social/clips/${clipId}/download`,
                postCreated: Boolean(account),
                publishMode: account ? (job.autoPublish ? 'approved' : 'draft') : 'none',
                bytes: rendered.bytes,
                sceneCount: rendered.sceneCount,
                durationSeconds: rendered.durationSeconds,
                hasNarration: rendered.hasNarration,
                renderingMode: rendered.renderingMode,
                characterRegistry: rendered.characterRegistry,
                qualityPreset: rendered.qualityPreset,
                thumbnailUrl: `/api/social/clips/${clipId}/thumbnail`,
                manifestUrl: `/api/social/clips/${clipId}/manifest`,
                qa: rendered.qa,
                renderManifest: {
                    ...rendered.manifest,
                    outputPath: undefined,
                    manifestPath: undefined,
                    thumbnailPath: undefined,
                },
            });
            await run(`UPDATE portal_studio_productions SET output_json = ?, updated_at = ? WHERE id = ?`, JSON.stringify({ ...job, qualityPreset, completed: created.length, episodes: created, render: { episode: episode.episode, status: 'completed' }, status: 'producing' }), Date.now(), productionId);
        }
        await run(`UPDATE portal_studio_productions SET status = 'completed', output_json = ?, updated_at = ? WHERE id = ?`, JSON.stringify({ ...job, qualityPreset, completed: created.length, episodes: created, render: { status: 'completed' }, status: 'completed' }), Date.now(), productionId);
        await auditAccountEvent(userId, 'social_video_series.created', { productionId, topic: job.topic, episodes: created.length, accountId: account?.id || null, autoPublish: Boolean(job.autoPublish), qualityPreset });
        if (job.autoPublish && account) setImmediate(publishDueSocialPosts);
    } catch (error) {
        const production = await get(`SELECT output_json FROM portal_studio_productions WHERE id = ? AND kind = 'series'`, productionId);
        const output = JSON.parse(production?.output_json || '{}');
        await run(`UPDATE portal_studio_productions SET status = 'failed', output_json = ?, updated_at = ? WHERE id = ?`, JSON.stringify({
            ...output,
            status: 'failed',
            error: error.message?.slice(0, 1000) || 'Video-Rendering fehlgeschlagen.',
            render: { ...(output.render || {}), status: 'failed', error: error.message?.slice(0, 1000) || 'Video-Rendering fehlgeschlagen.' },
        }), Date.now(), productionId);
        console.error('[Video Series]', error.message);
    } finally {
        activeVideoSeriesJobs.delete(productionId);
    }
}

async function processDueDemandReservationRefunds() {
    if (!stripe) return;
    const due = await all(`SELECT id, stripe_payment_intent_id AS paymentIntentId
        FROM portal_global_demand_reservations
        WHERE status = 'paid' AND refund_due_at <= ? AND stripe_payment_intent_id IS NOT NULL LIMIT 25`, Date.now());
    for (const reservation of due) {
        try {
            await stripe.refunds.create({ payment_intent: reservation.paymentIntentId, reason: 'requested_by_customer' });
        } catch (error) {
            await run(`UPDATE portal_global_demand_reservations SET updated_at = ? WHERE id = ?`, Date.now(), reservation.id);
            console.error('[Demand Reservation Refund]', reservation.id, error.message);
        }
    }
}

async function processVideoSeriesQueue() {
    const jobs = await all(`SELECT id FROM portal_studio_productions WHERE kind = 'series' AND status = 'producing' ORDER BY id LIMIT 1`);
    if (jobs.length) await renderVideoSeriesProduction(jobs[0].id);
}

app.post('/api/social/series', requireUser, express.json({ limit: '16kb' }), rateLimit('video-series-user-v2', 6, 24 * 60 * 60 * 1000, req => String(req.portalUser.id)), async (req, res, next) => {
    try {
        const topic = String(req.body?.topic || '').trim();
        const count = Math.max(1, Math.min(3, Number.parseInt(req.body?.count, 10) || 3));
        const qualityPreset = videoSeries.resolveQualityPreset(req.body?.qualityPreset || req.body?.quality).id;
        if (qualityPreset === 'cinematic' && !runpodVideoWorker.publicConfig().configured) {
            return res.status(503).json({ error: 'GPU-Videoqualität ist noch nicht konfiguriert. Bitte Runpod-Endpoint und API-Schlüssel bereitstellen.' });
        }
        if (qualityPreset === 'cinematic' && !voiceRenderer.config().configured) {
            return res.status(503).json({ error: 'Die natürliche KI-Stimme ist noch nicht konfiguriert.' });
        }
        const accountId = Number(req.body?.accountId) || null;
        const account = accountId ? await get(`SELECT id, platform FROM portal_social_accounts WHERE id = ? AND user_id = ? AND status = 'active'`, accountId, req.portalUser.id) : null;
        if (accountId && !account) return res.status(400).json({ error: 'Das gewählte aktive Social-Konto wurde nicht gefunden.' });
        const plan = videoSeries.planSeries(topic, count);
        const autoPublish = req.body?.autoPublish === true
            && process.env.SOCIAL_PUBLISHING_ENABLED === 'true'
            && String(req.portalUser.email || '').toLowerCase() === String(process.env.SUPPORT_EMAIL || '').toLowerCase();
        const now = Date.now();
        const output = { topic, count, accountId: account?.id || null, autoPublish, qualityPreset, maxRenderRetries: 2, completed: 0, status: 'producing', render: { status: 'queued' }, seriesBible: plan[0]?.seriesBible || null, plan };
        const result = await run(`INSERT INTO portal_studio_productions(user_id, kind, title, status, brief, output_json, created_at, updated_at)
            VALUES (?, 'series', ?, 'producing', ?, ?, ?, ?)`, req.portalUser.id, `1-Minuten-Serie: ${topic}`.slice(0, 160), topic, JSON.stringify(output), now, now);
        setImmediate(() => { void renderVideoSeriesProduction(Number(result.lastID)); });
        res.status(202).json({ jobId: Number(result.lastID), status: 'producing', episodeCount: plan.length, autoPublish, qualityPreset });
    } catch (error) {
        if (error.message?.includes('Serienthema') || error.message?.includes('Videoqualität')) return res.status(400).json({ error: error.message });
        next(error);
    }
});

app.get('/api/social/series/:jobId', requireUser, async (req, res, next) => {
    try {
        const jobId = Number(req.params.jobId);
        const row = await get(`SELECT id, status, title, output_json AS outputJson, created_at AS createdAt, updated_at AS updatedAt
            FROM portal_studio_productions WHERE id = ? AND user_id = ? AND kind = 'series'`, jobId, req.portalUser.id);
        if (!row) return res.status(404).json({ error: 'Serienauftrag wurde nicht gefunden.' });
        res.json({ ...row, output: JSON.parse(row.outputJson || '{}') });
    } catch (error) { next(error); }
});

app.post('/api/social/series/:jobId/retry', requireUser, express.json({ limit: '2kb' }), async (req, res, next) => {
    try {
        const jobId = Number(req.params.jobId);
        const row = await get(`SELECT id, status, output_json AS outputJson FROM portal_studio_productions WHERE id = ? AND user_id = ? AND kind = 'series'`, jobId, req.portalUser.id);
        if (!row) return res.status(404).json({ error: 'Serienauftrag wurde nicht gefunden.' });
        if (row.status !== 'failed') return res.status(409).json({ error: 'Nur fehlgeschlagene Serienaufträge können erneut gestartet werden.' });
        const output = JSON.parse(row.outputJson || '{}');
        const qualityPreset = videoSeries.resolveQualityPreset(req.body?.qualityPreset || output.qualityPreset).id;
        if (qualityPreset === 'cinematic' && !runpodVideoWorker.publicConfig().configured) {
            return res.status(503).json({ error: 'GPU-Videoqualität ist noch nicht konfiguriert.' });
        }
        if (qualityPreset === 'cinematic' && !voiceRenderer.config().configured) {
            return res.status(503).json({ error: 'Die natürliche KI-Stimme ist noch nicht konfiguriert.' });
        }
        const retries = Number(output.retryCount || 0) + 1;
        const retryOutput = { ...output, qualityPreset, retryCount: retries, status: 'producing', error: null, render: { status: 'queued', retryCount: retries } };
        await run(`UPDATE portal_studio_productions SET status = 'producing', output_json = ?, updated_at = ? WHERE id = ?`, JSON.stringify(retryOutput), Date.now(), jobId);
        setImmediate(() => { void renderVideoSeriesProduction(jobId); });
        res.status(202).json({ jobId, status: 'producing', retryCount: retries, qualityPreset });
    } catch (error) {
        if (error.message?.includes('Videoqualität')) return res.status(400).json({ error: error.message });
        next(error);
    }
});

app.post('/api/social/media/upload', requireUser, express.raw({ type: ['video/mp4', 'video/webm', 'video/quicktime'], limit: '150mb' }), async (req, res, next) => {
    try {
        const rights = String(req.get('x-media-rights-confirmed') || '') === 'true';
        if (!rights) return res.status(403).json({ error: 'Rechte an der Mediendatei müssen ausdrücklich bestätigt werden.' });
        if (!Buffer.isBuffer(req.body) || req.body.length < 1024) return res.status(400).json({ error: 'Eine gültige Videodatei ist erforderlich.' });
        const usage = await get(`SELECT COALESCE(SUM(bytes), 0) AS bytes FROM portal_social_media WHERE user_id = ?`, req.portalUser.id);
        if (Number(usage?.bytes || 0) + req.body.length > socialMediaMaxBytesPerUser) return res.status(413).json({ error: 'Das persönliche Medienkontingent ist erreicht. Lösche alte Medien oder kontaktiere den Support.' });
        const id = crypto.randomUUID();
        const extension = req.is('video/webm') ? '.webm' : req.is('video/quicktime') ? '.mov' : '.mp4';
        const userDirectory = path.join(socialMediaRoot, String(req.portalUser.id));
        fs.mkdirSync(userDirectory, { recursive: true });
        const filePath = path.join(userDirectory, `${id}${extension}`);
        await fs.promises.writeFile(filePath, req.body, { mode: 0o600 });
        await run(`INSERT INTO portal_social_media(id, user_id, file_path, filename, media_type, bytes, rights_confirmed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, req.portalUser.id, filePath, String(req.get('x-media-filename') || `upload${extension}`).slice(0, 255), req.get('content-type'), req.body.length, Date.now(), Date.now());
        await auditAccountEvent(req.portalUser.id, 'social_media.uploaded', { mediaId: id, bytes: req.body.length }, req);
        res.status(201).json({ media: { id, bytes: req.body.length, filename: String(req.get('x-media-filename') || `upload${extension}`) } });
    } catch (error) { next(error); }
});

app.use(express.json({ limit: '16kb' }));

app.get('/live', (_req, res) => res.status(200).json({ status: 'ok' }));
app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
function campaignContext(req) {
    const safe = value => String(value || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
    return {
        source: safe(req.query.source) || 'direct',
        medium: safe(req.query.medium) || 'organic',
        campaign: safe(req.query.campaign) || 'naturvitale-starter',
        variant: safe(req.query.variant || req.query.content) || 'proof',
    };
}

function requestIsBot(req) {
    return /bot|crawler|spider|facebookexternalhit|facebookcatalog|preview|slurp|bingpreview|embedly/i.test(String(req.get('user-agent') || '')) ? 1 : 0;
}

async function recordFunnelEvent(req, eventType, context = campaignContext(req)) {
    await run(
        `INSERT INTO portal_funnel_events(event_type, source, medium, campaign, variant, visitor_hash, is_bot, user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        eventType, context.source, context.medium, context.campaign, context.variant,
        hashValue(`${clientIp(req)}:${context.campaign}:${context.variant}:visitor`), requestIsBot(req), req.portalUser?.id || null, Date.now(),
    );
}

app.get('/go/starter', async (req, res, next) => {
    try {
        const context = campaignContext(req);
        let referrerHost = '';
        try { referrerHost = req.get('referer') ? new URL(req.get('referer')).hostname.slice(0, 120) : ''; } catch {}
        await run(
            `INSERT INTO portal_campaign_clicks(source, medium, campaign, referrer_host, ip_hash, user_agent_hash, is_bot, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            context.source, context.medium, context.campaign, referrerHost,
            hashValue(`${clientIp(req)}:${context.campaign}:${context.variant}:click`),
            hashValue(String(req.get('user-agent') || '')), requestIsBot(req), Date.now(),
        );
        await recordFunnelEvent(req, 'landing_view', context);
        const target = new URL('/starter', getPublicBaseUrl());
        for (const [key, value] of Object.entries(context)) target.searchParams.set(key, value);
        res.set('Cache-Control', 'no-store').redirect(302, target.toString());
    } catch (error) { next(error); }
});

app.get('/starter', async (req, res, next) => {
    try {
        res.set('Cache-Control', 'no-store');
        res.sendFile(path.join(__dirname, 'starter.html'));
    } catch (error) { next(error); }
});

for (const route of [
    ['/products/agent-firewall', 'agent-firewall.html'],
    ['/products/evidence-layer', 'evidence-layer.html'],
    ['/products/trust-suite', 'trust-suite.html'],
]) {
    const [url, file] = route;
    app.get(url, (_req, res, next) => {
        try {
            res.set('Cache-Control', 'no-store');
            res.sendFile(path.join(__dirname, 'products', file));
        } catch (error) { next(error); }
    });
}

for (const route of [
    ['/docs/agent-firewall', 'agent-firewall.md', 'Agent-Firewall'],
    ['/docs/evidence-layer', 'evidence-layer.md', 'Evidence & Dispute Layer'],
    ['/docs/trust-suite', 'trust-suite.md', 'Trust Suite'],
]) {
    const [url, file, title] = route;
    app.get(url, async (_req, res, next) => {
        try {
            const markdown = await fs.promises.readFile(path.join(__dirname, 'docs', file), 'utf8');
            const html = markdown
                .replaceAll('&', '&amp;')
                .replaceAll('<', '&lt;')
                .replaceAll('>', '&gt;');
            res.set('Cache-Control', 'no-store').type('html').send(
                `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} Docs</title><style>body{margin:0;background:#09130e;color:#eaf5ed;font:16px/1.7 system-ui,sans-serif}.wrap{max-width:900px;margin:auto;padding:30px 20px}pre{white-space:pre-wrap}a{color:#9ee8b5}h1,h2{line-height:1.2}</style></head><body><main class="wrap"><nav><a href="/products/agent-firewall">Produkte</a> · <a href="/">Portal</a></nav><pre>${html}</pre></main></body></html>`,
            );
        } catch (error) { next(error); }
    });
}

app.get('/go/starter/cta', async (req, res, next) => {
    try {
        const context = campaignContext(req);
        await recordFunnelEvent(req, 'cta_click', context);
        const target = new URL('/register', getPublicBaseUrl());
        for (const [key, value] of Object.entries({ offer: 'starter', ...context })) target.searchParams.set(key, value);
        res.set('Cache-Control', 'no-store').redirect(302, target.toString());
    } catch (error) { next(error); }
});
app.get('/robots.txt', (_req, res) => {
    const baseUrl = getPublicBaseUrl();
    res.type('text/plain').send(`User-agent: *\nAllow: /\nDisallow: /dashboard\nDisallow: /login\nDisallow: /register\nDisallow: /api/\n\nSitemap: ${baseUrl}/sitemap.xml\n`);
});
app.get('/sitemap.xml', (_req, res) => {
    const baseUrl = getPublicBaseUrl();
    const paths = [
        '/', '/status', '/support', '/imprint', '/privacy', '/terms',
        '/products/agent-firewall', '/products/evidence-layer', '/products/trust-suite',
        '/docs/agent-firewall', '/docs/evidence-layer', '/docs/trust-suite',
    ];
    const entries = paths.map(pathname => `<url><loc>${baseUrl}${pathname}</loc><changefreq>${pathname === '/' ? 'daily' : 'monthly'}</changefreq></url>`).join('');
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</urlset>`);
});
app.get('/api/public-status', async (_req, res) => {
    try {
        const migration = await get('SELECT MAX(version) AS version FROM portal_schema_migrations');
        const configured = value => typeof value === 'string' && value.trim().length > 0;
        res.json({
            status: 'operational',
            schemaVersion: Number(migration?.version || 0),
            capabilities: {
                portal: true,
                email: configured(process.env.BREVO_API_KEY) && configured(process.env.SENDER_EMAIL || process.env.EMAIL_FROM),
                payments: configured(process.env.STRIPE_SECRET_KEY) && configured(portalStripeWebhookSecret()),
                backups: (() => {
                    try {
                        const directory = process.env.PORTAL_BACKUP_DIRECTORY || '';
                        return fs.readdirSync(directory).some(name => name.endsWith('.sqlite.enc') && fs.statSync(path.join(directory, name)).size >= 128);
                    } catch { return false; }
                })(),
                legalIdentity: ['COMPANY_LEGAL_NAME', 'COMPANY_STREET', 'COMPANY_POSTAL_CODE', 'COMPANY_CITY', 'COMPANY_COUNTRY', 'COMPANY_REGISTER_COURT', 'COMPANY_REGISTER_NUMBER'].every(key => configured(process.env[key])),
                support: configured(process.env.SUPPORT_EMAIL),
            },
            checkedAt: new Date().toISOString(),
        });
    } catch {
        res.status(503).json({ status: 'degraded', checkedAt: new Date().toISOString() });
    }
});
app.get('/ready', async (_req, res) => {
    try {
        await get('SELECT 1 AS ok');
        const migration = await get('SELECT MAX(version) AS version FROM portal_schema_migrations');
        const ready = Number(migration?.version || 0) >= 8;
        res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', schemaVersion: migration?.version || 0 });
    } catch {
        res.status(503).json({ status: 'not_ready' });
    }
});

app.get('/internal/email-readiness', async (req, res) => {
    const expectedToken = String(process.env.PORTAL_ERROR_TOKEN || '');
    const suppliedToken = String(req.get('x-portal-error-token') || '');
    if (expectedToken.length < 32 || suppliedToken !== expectedToken) return res.status(401).json({ error: 'Interne E-Mail-Prüfung ist nicht autorisiert.' });
    const result = await checkPortalEmailProvider();
    res.status(result.ready ? 200 : 503).json(result);
});

app.get('/internal/errors', async (req, res, next) => {
    const expectedToken = process.env.PORTAL_ERROR_TOKEN || '';
    const suppliedToken = req.get('x-portal-error-token') || '';
    const expected = Buffer.from(expectedToken);
    const supplied = Buffer.from(suppliedToken);
    if (expected.length < 32 || expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
        res.status(expected.length < 32 ? 503 : 401).json({ error: 'Interne Fehlerübersicht ist nicht verfügbar.' });
        return;
    }
    try {
        const events = await all(
            `SELECT id, request_path AS requestPath, message, stack, created_at AS createdAt
             FROM portal_error_events ORDER BY id DESC LIMIT 100`,
        );
        res.json({ events });
    } catch (error) {
        next(error);
    }
});

app.get('/api/auth/me', (req, res) => {
    if (!req.portalUser) {
        res.status(401).json({ error: 'Bitte melde dich an.' });
        return;
    }
    res.json({ user: req.portalUser });
});

app.get('/api/autonomy/state', requireUser, async (req, res, next) => {
    try {
        const state = await buildAutonomyState(req.portalUser.id);
        res.json(state);
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/templates', requireUser, (req, res) => {
    const industry = normalizePortalBusinessIndustry(req.query?.industry);
    const templates = listPortalBusinessIndustryTemplates();
    if (!industry) {
        res.json({ templates });
        return;
    }
    const selected = templates.find(item => item.id === industry);
    res.json({ templates: selected ? [selected] : [] });
});

app.get('/api/autonomy/business-os/tenants/:tenantId/business-dna/versions', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const versions = await listPortalBusinessDnaVersions(req.portalUser.id, tenantId);
        res.json({ tenantId, versions });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/business-dna/versions', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    if (!label || label.length > 120) {
        res.status(400).json({ error: 'label muss 1 bis 120 Zeichen lang sein.' });
        return;
    }
    const payload = normalizePortalBusinessPayload(req.body?.dna);
    if (!payload) {
        res.status(400).json({ error: `dna muss ein JSON-Objekt bis ${MAX_PORTAL_BUSINESS_DNA_BYTES} Bytes sein.` });
        return;
    }
    try {
        const createdAt = Date.now();
        const result = await transaction(async tx => {
            const latest = await tx.get(
                `SELECT COALESCE(MAX(version_number), 0) AS maxVersion
                 FROM portal_business_dna_versions WHERE user_id = ? AND tenant_id = ?`,
                req.portalUser.id,
                tenantId,
            );
            const versionNumber = Number(latest?.maxVersion || 0) + 1;
            const inserted = await tx.run(
                `INSERT INTO portal_business_dna_versions
                    (user_id, tenant_id, version_number, label, dna_json, created_by, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                req.portalUser.id,
                tenantId,
                versionNumber,
                label,
                JSON.stringify(payload),
                portalBusinessActor(req),
                createdAt,
            );
            return { id: inserted.lastID, versionNumber };
        });
        res.status(201).json({
            businessDnaVersion: {
                id: result.id,
                tenantId,
                versionNumber: result.versionNumber,
                label,
                dna: payload,
                createdBy: portalBusinessActor(req),
            },
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/missions', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const missions = await listPortalGovernedMissions(req.portalUser.id, tenantId);
        res.json({ tenantId, missions });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/experiments', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const experiments = await listPortalDemandValidationExperiments(req.portalUser.id, tenantId);
        res.json({ tenantId, experiments });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/experiments', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    const hypothesis = typeof req.body?.hypothesis === 'string' ? req.body.hypothesis.trim() : '';
    const target = typeof req.body?.target === 'string' ? req.body.target.trim() : '';
    const channel = typeof req.body?.channel === 'string' ? req.body.channel.trim() : '';
    const outcome = typeof req.body?.outcome === 'string' ? req.body.outcome.trim() : '';
    const status = ['planned', 'running', 'validated', 'invalidated', 'inconclusive'].includes(req.body?.status)
        ? req.body.status
        : 'planned';
    const budgetMinor = parsePortalMinorAmount(req.body?.budgetMinor);
    const currency = normalizePortalCurrency(req.body?.currency, 'EUR');
    const businessDnaVersionId = req.body?.businessDnaVersionId == null ? null : Number(req.body?.businessDnaVersionId);
    const missionId = req.body?.missionId == null ? null : Number(req.body?.missionId);
    const evidenceMissionId = req.body?.evidenceMissionId == null ? null : Number(req.body?.evidenceMissionId);
    const evidenceRecordId = req.body?.evidenceRecordId == null ? null : Number(req.body?.evidenceRecordId);
    const evidenceLink = typeof req.body?.evidenceLink === 'string' ? req.body.evidenceLink.trim().slice(0, 1000) : '';
    if (!hypothesis || hypothesis.length > 1000) {
        res.status(400).json({ error: 'hypothesis muss 1 bis 1000 Zeichen lang sein.' });
        return;
    }
    if (!target || target.length > 500) {
        res.status(400).json({ error: 'target muss 1 bis 500 Zeichen lang sein.' });
        return;
    }
    if (!channel || channel.length > 160) {
        res.status(400).json({ error: 'channel muss 1 bis 160 Zeichen lang sein.' });
        return;
    }
    if (budgetMinor === null) {
        res.status(400).json({ error: 'budgetMinor muss als Ganzzahl in Minor Units (z. B. Cent) angegeben werden.' });
        return;
    }
    if (outcome.length > 2000) {
        res.status(400).json({ error: 'outcome darf maximal 2000 Zeichen umfassen.' });
        return;
    }
    if (businessDnaVersionId !== null && (!Number.isSafeInteger(businessDnaVersionId) || businessDnaVersionId < 1)) {
        res.status(400).json({ error: 'businessDnaVersionId ist ungültig.' });
        return;
    }
    if (missionId !== null && (!Number.isSafeInteger(missionId) || missionId < 1)) {
        res.status(400).json({ error: 'missionId ist ungültig.' });
        return;
    }
    if (evidenceMissionId !== null && (!Number.isSafeInteger(evidenceMissionId) || evidenceMissionId < 1)) {
        res.status(400).json({ error: 'evidenceMissionId ist ungültig.' });
        return;
    }
    if (evidenceRecordId !== null && (!Number.isSafeInteger(evidenceRecordId) || evidenceRecordId < 1)) {
        res.status(400).json({ error: 'evidenceRecordId ist ungültig.' });
        return;
    }
    try {
        const now = Date.now();
        const insertedId = await transaction(async tx => {
            if (businessDnaVersionId !== null) {
                const version = await tx.get(
                    `SELECT id FROM portal_business_dna_versions WHERE id = ? AND user_id = ? AND tenant_id = ?`,
                    businessDnaVersionId,
                    req.portalUser.id,
                    tenantId,
                );
                if (!version) throw Object.assign(new Error('Business-DNA-Version wurde nicht gefunden.'), { statusCode: 404 });
            }
            if (missionId !== null) {
                const mission = await tx.get(
                    `SELECT id FROM portal_governed_missions WHERE id = ? AND user_id = ? AND tenant_id = ?`,
                    missionId,
                    req.portalUser.id,
                    tenantId,
                );
                if (!mission) throw Object.assign(new Error('Mission wurde nicht gefunden.'), { statusCode: 404 });
            }
            if (evidenceRecordId !== null) {
                const evidence = await tx.get(
                    `SELECT id FROM portal_mission_evidence_records WHERE id = ? AND user_id = ?`,
                    evidenceRecordId,
                    req.portalUser.id,
                );
                if (!evidence) throw Object.assign(new Error('Evidence-Record wurde nicht gefunden.'), { statusCode: 404 });
            }
            const inserted = await tx.run(
                `INSERT INTO portal_demand_validation_experiments
                    (user_id, tenant_id, business_dna_version_id, mission_id, hypothesis, target, budget_minor, currency,
                     channel, status, outcome, evidence_mission_id, evidence_record_id, evidence_link,
                     created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                req.portalUser.id,
                tenantId,
                businessDnaVersionId,
                missionId,
                hypothesis,
                target,
                budgetMinor,
                currency,
                channel,
                status,
                outcome,
                evidenceMissionId,
                evidenceRecordId,
                evidenceLink,
                portalBusinessActor(req),
                now,
                now,
            );
            return inserted.lastID;
        });
        await appendPortalBusinessWebhookEvent({
            userId: req.portalUser.id,
            tenantId,
            eventType: 'business_os.experiment.created',
            eventKey: `experiment:${insertedId}`,
            payload: {
                experimentId: insertedId,
                businessDnaVersionId,
                missionId,
                status,
                budgetMinor,
                currency,
                channel,
            },
        });
        const experiments = await listPortalDemandValidationExperiments(req.portalUser.id, tenantId);
        res.status(201).json({ tenantId, experiment: experiments[0] || null });
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).json({ error: error.message });
            return;
        }
        next(error);
    }
});

app.patch('/api/autonomy/business-os/experiments/:id', requireUser, async (req, res, next) => {
    const experimentId = Number(req.params.id);
    if (!Number.isSafeInteger(experimentId) || experimentId < 1) {
        res.status(400).json({ error: 'Ungültige Experiment-ID.' });
        return;
    }
    const allowedStatus = ['planned', 'running', 'validated', 'invalidated', 'inconclusive'];
    const updates = [];
    const params = [];
    const status = req.body?.status;
    if (status !== undefined) {
        if (!allowedStatus.includes(status)) {
            res.status(400).json({ error: 'status ist ungültig.' });
            return;
        }
        updates.push('status = ?');
        params.push(status);
    }
    if (req.body?.outcome !== undefined) {
        const outcome = typeof req.body.outcome === 'string' ? req.body.outcome.trim() : '';
        if (outcome.length > 2000) {
            res.status(400).json({ error: 'outcome darf maximal 2000 Zeichen umfassen.' });
            return;
        }
        updates.push('outcome = ?');
        params.push(outcome);
    }
    if (req.body?.evidenceMissionId !== undefined) {
        const value = req.body.evidenceMissionId;
        if (value !== null && (!Number.isSafeInteger(Number(value)) || Number(value) < 1)) {
            res.status(400).json({ error: 'evidenceMissionId ist ungültig.' });
            return;
        }
        updates.push('evidence_mission_id = ?');
        params.push(value == null ? null : Number(value));
    }
    if (req.body?.evidenceRecordId !== undefined) {
        const value = req.body.evidenceRecordId;
        if (value !== null && (!Number.isSafeInteger(Number(value)) || Number(value) < 1)) {
            res.status(400).json({ error: 'evidenceRecordId ist ungültig.' });
            return;
        }
        updates.push('evidence_record_id = ?');
        params.push(value == null ? null : Number(value));
    }
    if (req.body?.evidenceLink !== undefined) {
        const evidenceLink = typeof req.body.evidenceLink === 'string' ? req.body.evidenceLink.trim().slice(0, 1000) : '';
        updates.push('evidence_link = ?');
        params.push(evidenceLink);
    }
    if (!updates.length) {
        res.status(400).json({ error: 'Keine gültigen Felder für das Update übergeben.' });
        return;
    }
    try {
        const existing = await get(
            `SELECT id, tenant_id AS tenantId FROM portal_demand_validation_experiments
             WHERE id = ? AND user_id = ?`,
            experimentId,
            req.portalUser.id,
        );
        if (!existing) {
            res.status(404).json({ error: 'Experiment wurde nicht gefunden.' });
            return;
        }
        const now = Date.now();
        await run(
            `UPDATE portal_demand_validation_experiments
             SET ${updates.join(', ')}, updated_at = ?
             WHERE id = ? AND user_id = ?`,
            ...params,
            now,
            experimentId,
            req.portalUser.id,
        );
        const updated = await get(
            `SELECT id, tenant_id, business_dna_version_id, mission_id, hypothesis, target, budget_minor, currency,
                    channel, status, outcome, evidence_mission_id, evidence_record_id, evidence_link,
                    created_by, created_at, updated_at
             FROM portal_demand_validation_experiments
             WHERE id = ? AND user_id = ?`,
            experimentId,
            req.portalUser.id,
        );
        await appendPortalBusinessWebhookEvent({
            userId: req.portalUser.id,
            tenantId: existing.tenantId,
            eventType: 'business_os.experiment.updated',
            eventKey: `experiment:${experimentId}`,
            payload: { experimentId, updatedFields: updates.map(item => item.split(' = ')[0]) },
        });
        res.json({ experiment: mapPortalDemandValidationExperiment(updated) });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/analytics', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const analytics = await buildPortalBusinessOutcomeAnalytics(req.portalUser.id, tenantId);
        res.json({ tenantId, analytics });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/webhook-events', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const events = await all(
            `SELECT id, event_type AS eventType, event_key AS eventKey, payload_json AS payloadJson, created_at AS createdAt
             FROM portal_business_webhook_events
             WHERE user_id = ? AND tenant_id = ?
             ORDER BY id DESC LIMIT 200`,
            req.portalUser.id,
            tenantId,
        );
        res.json({
            tenantId,
            events: events.map(item => ({
                id: item.id,
                eventType: item.eventType,
                eventKey: item.eventKey,
                payload: parseJsonObject(item.payloadJson),
                createdAt: item.createdAt,
            })),
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/webhook-keys', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const keys = await all(
            `SELECT id, label, status, created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
             FROM portal_business_webhook_keys
             WHERE user_id = ? AND tenant_id = ?
             ORDER BY created_at DESC LIMIT 50`,
            req.portalUser.id,
            tenantId,
        );
        res.json({ tenantId, keys });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/webhook-keys', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    if (!label || label.length > 120) {
        res.status(400).json({ error: 'label muss 1 bis 120 Zeichen lang sein.' });
        return;
    }
    try {
        const keyId = crypto.randomUUID();
        const secret = crypto.randomBytes(24).toString('base64url');
        const keyHash = hashPortalWebhookSecret(`${keyId}.${secret}`);
        const now = Date.now();
        await run(
            `INSERT INTO portal_business_webhook_keys
                (id, user_id, tenant_id, label, key_hash, status, created_at, last_used_at, revoked_at)
             VALUES (?, ?, ?, ?, ?, 'active', ?, NULL, NULL)`,
            keyId,
            req.portalUser.id,
            tenantId,
            label,
            keyHash,
            now,
        );
        res.status(201).json({
            tenantId,
            key: {
                id: keyId,
                label,
                status: 'active',
                createdAt: now,
            },
            bearerToken: `${PORTAL_BUSINESS_WEBHOOK_TOKEN_PREFIX}_${keyId}_${secret}`,
            warning: 'Der Token wird aus Sicherheitsgründen nur einmal angezeigt.',
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/integrations/policies', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    try {
        const policy = await getBusinessIntegrationPolicy(req.portalUser.id, tenantId, businessUserId);
        res.json({ tenantId, businessUserId, policy });
    } catch (error) {
        next(error);
    }
});

app.put('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/integrations/policies', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    try {
        const now = Date.now();
        await run(
            `INSERT INTO portal_business_user_integration_policies
                (user_id, tenant_id, business_user_id, require_explicit_consent, require_sensitive_approval,
                 allow_outbound_email, allow_contract_actions, allow_payment_actions, allow_publishing_actions,
                 updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, tenant_id, business_user_id)
             DO UPDATE SET
                require_explicit_consent = excluded.require_explicit_consent,
                require_sensitive_approval = excluded.require_sensitive_approval,
                allow_outbound_email = excluded.allow_outbound_email,
                allow_contract_actions = excluded.allow_contract_actions,
                allow_payment_actions = excluded.allow_payment_actions,
                allow_publishing_actions = excluded.allow_publishing_actions,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            req.body?.requireExplicitConsent === false ? 0 : 1,
            req.body?.requireSensitiveApproval === false ? 0 : 1,
            req.body?.allowOutboundEmail === true ? 1 : 0,
            req.body?.allowContractActions === true ? 1 : 0,
            req.body?.allowPaymentActions === true ? 1 : 0,
            req.body?.allowPublishingActions === true ? 1 : 0,
            portalBusinessActor(req),
            now,
            now,
        );
        const policy = await getBusinessIntegrationPolicy(req.portalUser.id, tenantId, businessUserId);
        res.status(201).json({ tenantId, businessUserId, policy });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/integrations/connections', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const connections = await listPortalIntegrationConnections(req.portalUser.id, tenantId);
        res.json({
            tenantId,
            schemaMigrationVersion: PORTAL_BUSINESS_SCHEMA_VERSION,
            connections,
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/integrations/connections', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.body?.businessUserId || 'owner');
    const provider = normalizeIntegrationProvider(req.body?.provider);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    if (!provider) {
        res.status(400).json({ error: `provider muss einer der Werte ${PORTAL_INTEGRATION_PROVIDERS.join(', ')} sein.` });
        return;
    }
    const status = ['inactive', 'active', 'error', 'disabled'].includes(req.body?.status) ? req.body.status : 'inactive';
    try {
        const config = normalizeIntegrationConfig(req.body?.config || {});
        if (typeof config.webhookKey === 'string' && config.webhookKey.trim()) {
            config.webhookKeyHash = hashValue(config.webhookKey.trim());
            delete config.webhookKey;
        }
        const secretInput = normalizeIntegrationSecretInput(req.body?.secret);
        const encrypted = secretInput ? encryptIntegrationSecret(secretInput) : null;
        const now = Date.now();
        await run(
            `INSERT INTO portal_integration_connections
                (user_id, tenant_id, business_user_id, provider, status, config_json, secret_ciphertext, secret_nonce, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, tenant_id, business_user_id, provider)
             DO UPDATE SET
                status = excluded.status,
                config_json = excluded.config_json,
                secret_ciphertext = COALESCE(excluded.secret_ciphertext, portal_integration_connections.secret_ciphertext),
                secret_nonce = COALESCE(excluded.secret_nonce, portal_integration_connections.secret_nonce),
                created_by = excluded.created_by,
                updated_at = excluded.updated_at`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            provider,
            status,
            JSON.stringify(config),
            encrypted?.ciphertext || null,
            encrypted?.nonce || null,
            portalBusinessActor(req),
            now,
            now,
        );
        const row = await get(
            `SELECT *
             FROM portal_integration_connections
             WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND provider = ?`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            provider,
        );
        res.status(201).json({ connection: mapPortalIntegrationConnection(row) });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/integrations/events', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const events = await listPortalIntegrationEvents(req.portalUser.id, tenantId);
        res.json({ tenantId, events });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/integrations/health', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    try {
        const health = await buildPortalIntegrationHealth(req.portalUser.id, tenantId);
        res.json({ tenantId, ...health });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/integrations/events', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    const provider = normalizeIntegrationProvider(req.body?.provider);
    if (!tenantId || !businessUserId || !provider) {
        res.status(400).json({ error: 'tenantId, businessUserId oder provider ist ungültig.' });
        return;
    }
    try {
        const connection = await get(
            `SELECT *
             FROM portal_integration_connections
             WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND provider = ?`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            provider,
        );
        if (!connection) {
            res.status(404).json({ error: 'Integration-Connection wurde nicht gefunden.' });
            return;
        }
        if (connection.status === 'disabled') {
            res.status(409).json({ error: 'Integration ist deaktiviert.' });
            return;
        }
        const payload = req.body?.payload && typeof req.body.payload === 'object' && !Array.isArray(req.body.payload)
            ? req.body.payload
            : {};
        const normalized = integrationEventFromPayload(provider, payload);
        const created = await createPortalIntegrationEvent({
            connection,
            tenantId,
            businessUserId,
            provider,
            sourceEventId: normalized.sourceEventId,
            eventType: normalized.eventType,
            payload,
        });
        if (created.duplicate) {
            res.status(202).json({ success: true, duplicate: true, eventId: created.id, status: 'duplicate' });
            return;
        }
        const processed = await processPortalIntegrationEventRecord(created.id);
        res.status(201).json({ success: true, duplicate: false, eventId: created.id, ...processed });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/integrations/outbound-actions', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    const provider = normalizeIntegrationProvider(req.body?.provider);
    const actionType = typeof req.body?.actionType === 'string' ? req.body.actionType.trim().toLowerCase() : '';
    if (!tenantId || !businessUserId || !provider || !actionType) {
        res.status(400).json({ error: 'tenantId, businessUserId, provider oder actionType ist ungültig.' });
        return;
    }
    try {
        const policy = await getBusinessIntegrationPolicy(req.portalUser.id, tenantId, businessUserId);
        if (policy.requireExplicitConsent && req.body?.consentGranted !== true) {
            res.status(409).json({ error: 'Explizite Zustimmung ist erforderlich.' });
            return;
        }
        const sensitiveAction = PORTAL_SENSITIVE_OUTBOUND_ACTIONS.has(actionType);
        if (provider === 'outbound_email' && !policy.allowOutboundEmail) {
            res.status(409).json({ error: 'Outbound-E-Mail ist für diesen Benutzer standardmäßig deaktiviert.' });
            return;
        }
        if (actionType === 'contract' && !policy.allowContractActions) {
            res.status(409).json({ error: 'Vertragsaktionen sind ohne explizite Policy-Freigabe blockiert.' });
            return;
        }
        if (actionType === 'payment' && !policy.allowPaymentActions) {
            res.status(409).json({ error: 'Zahlungsaktionen sind ohne explizite Policy-Freigabe blockiert.' });
            return;
        }
        if (actionType === 'publishing' && !policy.allowPublishingActions) {
            res.status(409).json({ error: 'Publishing-Aktionen sind ohne explizite Policy-Freigabe blockiert.' });
            return;
        }
        if (sensitiveAction && policy.requireSensitiveApproval) {
            res.status(403).json({ error: 'Sensitive Aktionen erfordern eine explizite manuelle Freigabe.' });
            return;
        }
        const connection = await get(
            `SELECT *
             FROM portal_integration_connections
             WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND provider = ?`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            provider,
        );
        if (!connection) {
            res.status(404).json({ error: 'Integration-Connection wurde nicht gefunden.' });
            return;
        }
        const outboundPayload = {
            actionType,
            consentGranted: req.body?.consentGranted === true,
            approvedBy: portalBusinessActor(req),
            payload: sanitizeMetadata(req.body?.payload || {}),
        };
        const created = await createPortalIntegrationEvent({
            connection,
            tenantId,
            businessUserId,
            provider,
            sourceEventId: `outbound-${crypto.randomUUID()}`,
            eventType: `outbound.${actionType}`,
            direction: 'outbound',
            payload: outboundPayload,
        });
        await run(
            `UPDATE portal_integration_events
             SET status = 'blocked',
                 processing_note = ?,
                 processed_at = ?,
                 updated_at = ?
             WHERE id = ?`,
            'Automatische Ausführung ist deaktiviert; Aktion erfordert manuelle, explizite Durchführung.',
            Date.now(),
            Date.now(),
            created.id,
        );
        res.status(202).json({
            success: true,
            eventId: created.id,
            status: 'blocked',
            message: 'Aktion wurde protokolliert, aber nicht automatisch ausgeführt.',
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/integrations/business-os/outcomes', async (req, res, next) => {
    try {
        const identity = await authenticatePortalBusinessWebhookRequest(req);
        const sourceSystem = typeof req.body?.sourceSystem === 'string' ? req.body.sourceSystem.trim().toLowerCase() : '';
        const externalEventId = typeof req.body?.externalEventId === 'string' ? req.body.externalEventId.trim() : '';
        const tenantIdPayload = normalizePortalTenantId(req.body?.tenantId);
        const businessUserId = normalizePortalBusinessUserId(req.body?.businessUserId || 'owner');
        if (!sourceSystem || sourceSystem.length > 120) {
            res.status(400).json({ error: 'sourceSystem muss 1 bis 120 Zeichen lang sein.' });
            return;
        }
        if (!externalEventId || externalEventId.length > 160) {
            res.status(400).json({ error: 'externalEventId muss 1 bis 160 Zeichen lang sein.' });
            return;
        }
        if (!businessUserId) {
            res.status(400).json({ error: 'businessUserId ist ungültig.' });
            return;
        }
        if (tenantIdPayload && tenantIdPayload !== identity.tenantId) {
            res.status(403).json({ error: 'tenantId im Payload passt nicht zur Webhook-Identität.' });
            return;
        }
        const now = Date.now();
        await run(
            `INSERT INTO portal_integration_connections
                (user_id, tenant_id, business_user_id, provider, status, config_json, secret_ciphertext, secret_nonce, created_by, created_at, updated_at)
             VALUES (?, ?, ?, 'generic_webhook', 'active', '{}', NULL, NULL, 'integration-webhook', ?, ?)
             ON CONFLICT(user_id, tenant_id, business_user_id, provider)
             DO UPDATE SET
                status = CASE WHEN portal_integration_connections.status = 'disabled' THEN 'disabled' ELSE 'active' END,
                updated_at = excluded.updated_at`,
            identity.userId,
            identity.tenantId,
            businessUserId,
            now,
            now,
        );
        const connection = await get(
            `SELECT *
             FROM portal_integration_connections
             WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND provider = 'generic_webhook'`,
            identity.userId,
            identity.tenantId,
            businessUserId,
        );
        if (!connection || connection.status === 'disabled') {
            res.status(409).json({ error: 'Webhook-Connection ist deaktiviert.' });
            return;
        }
        const eventPayload = {
            sourceSystem,
            externalEventId,
            idempotencyKey: typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : `${sourceSystem}:${externalEventId}`,
            outcomeType: req.body?.outcomeType,
            status: req.body?.status,
            amountMinor: req.body?.amountMinor,
            currency: req.body?.currency,
            occurredAt: req.body?.occurredAt,
            businessDnaVersionId: req.body?.businessDnaVersionId,
            missionId: req.body?.missionId,
            evidenceRecordId: req.body?.evidenceRecordId,
            payload: req.body?.payload,
            summary: req.body?.summary,
            eventType: req.body?.eventType || `webhook.${sourceSystem}`,
            sourceEventId: externalEventId,
            verified: req.body?.status === 'verified' || req.body?.verified === true,
        };
        const created = await createPortalIntegrationEvent({
            connection,
            tenantId: identity.tenantId,
            businessUserId,
            provider: 'generic_webhook',
            sourceEventId: externalEventId,
            eventType: eventPayload.eventType,
            payload: eventPayload,
        });
        if (created.duplicate) {
            res.status(200).json({
                success: true,
                duplicate: true,
                eventId: created.id,
                tenantId: identity.tenantId,
                status: 'duplicate',
                sensitiveActionsTriggered: false,
            });
            return;
        }
        const processed = await processPortalIntegrationEventRecord(created.id);
        res.status(processed.status === 'processed' ? 201 : 202).json({
            success: true,
            duplicate: false,
            eventId: created.id,
            outcomeId: processed.outcomeId || null,
            tenantId: identity.tenantId,
            sensitiveActionsTriggered: false,
        });
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).json({ error: error.message });
            return;
        }
        next(error);
    }
});

app.post('/api/autonomy/business-os/missions', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.body?.tenantId);
    if (!tenantId) {
        res.status(400).json({ error: 'tenantId ist ungültig.' });
        return;
    }
    const businessDnaVersionId = Number(req.body?.businessDnaVersionId);
    if (!Number.isSafeInteger(businessDnaVersionId) || businessDnaVersionId < 1) {
        res.status(400).json({ error: 'businessDnaVersionId ist ungültig.' });
        return;
    }
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : '';
    const safeTaskCommand = normalizePortalMissionCommand(req.body?.safeTaskCommand);
    if (!title || title.length > 160) {
        res.status(400).json({ error: 'title muss 1 bis 160 Zeichen lang sein.' });
        return;
    }
    if (!objective || objective.length < 10 || objective.length > 2000) {
        res.status(400).json({ error: 'objective muss 10 bis 2000 Zeichen lang sein.' });
        return;
    }
    if (!safeTaskCommand) {
        res.status(400).json({ error: 'safeTaskCommand muss ein allow-listed deterministischer /local-Befehl sein.' });
        return;
    }
    try {
        const dnaVersion = await get(
            `SELECT id
             FROM portal_business_dna_versions
             WHERE id = ? AND user_id = ? AND tenant_id = ?`,
            businessDnaVersionId,
            req.portalUser.id,
            tenantId,
        );
        if (!dnaVersion) {
            res.status(404).json({ error: 'Business-DNA-Version wurde nicht gefunden.' });
            return;
        }
        const now = Date.now();
        const createdBy = portalBusinessActor(req);
        const inserted = await run(
            `INSERT INTO portal_governed_missions
                (user_id, tenant_id, business_dna_version_id, title, objective, safe_task_command,
                 status, next_action_type, next_action_status, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'pending_approval', 'approve_execution', 'pending', ?, ?, ?)`,
            req.portalUser.id,
            tenantId,
            businessDnaVersionId,
            title,
            objective,
            safeTaskCommand,
            createdBy,
            now,
            now,
        );
        const mission = await getPortalMissionForUser(req.portalUser.id, inserted.lastID);
        await appendPortalBusinessWebhookEvent({
            userId: req.portalUser.id,
            tenantId,
            eventType: 'business_os.mission.created',
            eventKey: `mission:${inserted.lastID}`,
            payload: {
                missionId: inserted.lastID,
                businessDnaVersionId,
                title,
                status: 'pending_approval',
            },
        });
        res.status(201).json({ mission: mapPortalGovernedMission(mission) });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/missions/:id/approvals', requireUser, async (req, res, next) => {
    const missionId = Number(req.params.id);
    const requestedDecision = typeof req.body?.decision === 'string' ? req.body.decision.trim().toLowerCase() : '';
    if (!Number.isSafeInteger(missionId) || missionId < 1 || !['approve', 'reject'].includes(requestedDecision)) {
        res.status(400).json({ error: 'Ungültige Freigabeentscheidung.' });
        return;
    }
    const decision = requestedDecision === 'reject' ? 'rejected' : 'approved';
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
    try {
        const mission = await getPortalMissionForUser(req.portalUser.id, missionId);
        if (!mission) {
            res.status(404).json({ error: 'Mission wurde nicht gefunden.' });
            return;
        }
        if (mission.next_action_status !== 'pending') {
            res.status(409).json({ error: 'Für diese Mission liegt keine offene Freigabe vor.' });
            return;
        }
        if (decision === 'approved' && mission.next_action_type === 'approve_completion' && Number(mission.evidence_count || 0) < 1) {
            res.status(409).json({ error: 'Mindestens ein Evidence-Eintrag ist für den Abschluss erforderlich.' });
            return;
        }
        const nextState = decision === 'rejected'
            ? { status: 'rejected', nextActionType: mission.next_action_type, nextActionStatus: 'rejected', completedAt: false }
            : mission.next_action_type === 'approve_execution'
                ? { status: 'approved_for_execution', nextActionType: 'approve_execution', nextActionStatus: 'completed', completedAt: false }
                : mission.next_action_type === 'approve_completion'
                    ? { status: 'completed', nextActionType: 'none', nextActionStatus: 'completed', completedAt: true }
                    : null;
        if (!nextState) {
            res.status(409).json({ error: 'Diese Action ist nicht freigabefähig.' });
            return;
        }
        await transaction(async tx => {
            const updated = await tx.run(
                `UPDATE portal_governed_missions
                 SET status = ?,
                     next_action_type = ?,
                     next_action_status = ?,
                     completed_at = CASE WHEN ? THEN ? ELSE completed_at END,
                     updated_at = ?
                 WHERE id = ? AND user_id = ? AND next_action_type = ? AND next_action_status = 'pending'`,
                nextState.status,
                nextState.nextActionType,
                nextState.nextActionStatus,
                nextState.completedAt ? 1 : 0,
                nextState.completedAt ? Date.now() : null,
                Date.now(),
                mission.id,
                req.portalUser.id,
                mission.next_action_type,
            );
            if (updated.changes !== 1) {
                const conflict = new Error('Für diese Mission liegt keine offene Freigabe mehr vor.');
                conflict.statusCode = 409;
                throw conflict;
            }
            await tx.run(
                `INSERT INTO portal_mission_action_approvals
                    (user_id, mission_id, tenant_id, action_type, decision, note, actor, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                req.portalUser.id,
                mission.id,
                mission.tenant_id,
                mission.next_action_type,
                decision,
                note,
                portalBusinessActor(req),
                Date.now(),
            );
        });
        await appendPortalBusinessWebhookEvent({
            userId: req.portalUser.id,
            tenantId: mission.tenant_id,
            eventType: 'business_os.mission.approval_recorded',
            eventKey: `mission:${mission.id}:approval:${mission.next_action_type}`,
            payload: {
                missionId: mission.id,
                actionType: mission.next_action_type,
                decision,
                status: nextState.status,
            },
        });
        res.json({ missionId: mission.id, decision, status: nextState.status });
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).json({ error: error.message });
            return;
        }
        next(error);
    }
});

app.post('/api/autonomy/business-os/missions/:id/execute-safe-task', requireUser, async (req, res, next) => {
    const missionId = Number(req.params.id);
    if (!Number.isSafeInteger(missionId) || missionId < 1) {
        res.status(400).json({ error: 'Ungültige Mission-ID.' });
        return;
    }
    try {
        const mission = await getPortalMissionForUser(req.portalUser.id, missionId);
        if (!mission) {
            res.status(404).json({ error: 'Mission wurde nicht gefunden.' });
            return;
        }
        if (mission.status !== 'approved_for_execution' || mission.next_action_type !== 'approve_execution' || mission.next_action_status !== 'completed') {
            res.status(409).json({ error: 'Mission ist nicht zur sicheren Ausführung freigegeben.' });
            return;
        }
        const command = normalizePortalMissionCommand(mission.safe_task_command);
        if (!command) {
            res.status(400).json({ error: 'safeTaskCommand ist nicht zulässig.' });
            return;
        }
        const claimed = await run(
            `UPDATE portal_governed_missions
             SET status = 'running', execution_error = NULL, updated_at = ?
             WHERE id = ? AND user_id = ?
               AND status = 'approved_for_execution'
               AND next_action_type = 'approve_execution'
               AND next_action_status = 'completed'`,
            Date.now(),
            mission.id,
            req.portalUser.id,
        );
        if (claimed.changes !== 1) {
            res.status(409).json({ error: 'Mission wurde bereits gestartet oder ist nicht mehr freigegeben.' });
            return;
        }
        try {
            const result = await executeLocalTaskCommand(command, readPortalBusinessWorkspaceRoot());
            await run(
                `UPDATE portal_governed_missions
                 SET status = 'awaiting_evidence',
                     next_action_type = 'record_evidence',
                     next_action_status = 'pending',
                     execution_result_json = ?,
                     execution_error = NULL,
                     updated_at = ?
                 WHERE id = ? AND user_id = ?`,
                JSON.stringify(result),
                Date.now(),
                mission.id,
                req.portalUser.id,
            );
            await logAutonomyAudit(req.portalUser.id, 'business_os.mission.executed', {
                tenantId: mission.tenant_id,
                missionId: mission.id,
                safeTaskCommand: command,
            });
            await appendPortalBusinessWebhookEvent({
                userId: req.portalUser.id,
                tenantId: mission.tenant_id,
                eventType: 'business_os.mission.executed',
                eventKey: `mission:${mission.id}:execution`,
                payload: {
                    missionId: mission.id,
                    status: 'awaiting_evidence',
                    safeTaskCommand: command,
                    externalModelCalls: Boolean(result?.externalModelCalls),
                },
            });
            res.json({ missionId: mission.id, status: 'awaiting_evidence', result });
        } catch (executionError) {
            const message = executionError instanceof Error ? executionError.message : String(executionError);
            await run(
                `UPDATE portal_governed_missions
                 SET status = 'failed', execution_error = ?, updated_at = ?
                 WHERE id = ? AND user_id = ?`,
                message,
                Date.now(),
                mission.id,
                req.portalUser.id,
            );
            if (executionError instanceof LocalTaskInputError) {
                res.status(400).json({ error: message });
                return;
            }
            res.status(500).json({ error: message });
        }
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/missions/:id/evidence', requireUser, async (req, res, next) => {
    const missionId = Number(req.params.id);
    if (!Number.isSafeInteger(missionId) || missionId < 1) {
        res.status(400).json({ error: 'Ungültige Mission-ID.' });
        return;
    }
    const evidenceType = typeof req.body?.evidenceType === 'string' ? req.body.evidenceType.trim() : '';
    const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(evidenceType)) {
        res.status(400).json({ error: 'evidenceType ist ungültig.' });
        return;
    }
    if (!summary || summary.length > 1000) {
        res.status(400).json({ error: 'summary muss 1 bis 1000 Zeichen lang sein.' });
        return;
    }
    const payload = normalizePortalBusinessPayload(req.body?.payload || {});
    if (!payload) {
        res.status(400).json({ error: `payload muss ein JSON-Objekt bis ${MAX_PORTAL_BUSINESS_DNA_BYTES} Bytes sein.` });
        return;
    }
    try {
        const mission = await getPortalMissionForUser(req.portalUser.id, missionId);
        if (!mission) {
            res.status(404).json({ error: 'Mission wurde nicht gefunden.' });
            return;
        }
        if (!['awaiting_evidence', 'awaiting_completion_approval'].includes(mission.status)) {
            res.status(409).json({ error: 'Mission erwartet derzeit keine Evidence-Einträge.' });
            return;
        }
        const now = Date.now();
        const created = await run(
            `INSERT INTO portal_mission_evidence_records
                (user_id, mission_id, tenant_id, evidence_type, summary, payload_json, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            req.portalUser.id,
            mission.id,
            mission.tenant_id,
            evidenceType,
            summary,
            JSON.stringify(payload),
            portalBusinessActor(req),
            now,
        );
        await run(
            `UPDATE portal_governed_missions
             SET status = 'awaiting_completion_approval',
                 next_action_type = 'approve_completion',
                 next_action_status = 'pending',
                 updated_at = ?
             WHERE id = ? AND user_id = ?`,
            now,
            mission.id,
            req.portalUser.id,
        );
        await appendPortalBusinessWebhookEvent({
            userId: req.portalUser.id,
            tenantId: mission.tenant_id,
            eventType: 'business_os.mission.evidence_recorded',
            eventKey: `mission:${mission.id}:evidence:${created.lastID}`,
            payload: {
                missionId: mission.id,
                evidenceId: created.lastID,
                evidenceType,
                nextActionType: 'approve_completion',
            },
        });
        res.status(201).json({ missionId: mission.id, evidenceId: created.lastID, nextActionType: 'approve_completion' });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/missions/:id/evidence', requireUser, async (req, res, next) => {
    const missionId = Number(req.params.id);
    if (!Number.isSafeInteger(missionId) || missionId < 1) {
        res.status(400).json({ error: 'Ungültige Mission-ID.' });
        return;
    }
    try {
        const mission = await getPortalMissionForUser(req.portalUser.id, missionId);
        if (!mission) {
            res.status(404).json({ error: 'Mission wurde nicht gefunden.' });
            return;
        }
        const evidence = await all(
            `SELECT id, mission_id AS missionId, tenant_id AS tenantId, evidence_type AS evidenceType,
                    summary, payload_json AS payloadJson, created_by AS createdBy, created_at AS createdAt
             FROM portal_mission_evidence_records
             WHERE user_id = ? AND mission_id = ?
             ORDER BY id DESC`,
            req.portalUser.id,
            missionId,
        );
        res.json({
            missionId,
            evidence: evidence.map(item => ({
                id: item.id,
                missionId: item.missionId,
                tenantId: item.tenantId,
                evidenceType: item.evidenceType,
                summary: item.summary,
                payload: parseJsonObject(item.payloadJson),
                createdBy: item.createdBy,
                createdAt: item.createdAt,
            })),
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/missions/:id/approvals', requireUser, async (req, res, next) => {
    const missionId = Number(req.params.id);
    if (!Number.isSafeInteger(missionId) || missionId < 1) {
        res.status(400).json({ error: 'Ungültige Mission-ID.' });
        return;
    }
    try {
        const mission = await getPortalMissionForUser(req.portalUser.id, missionId);
        if (!mission) {
            res.status(404).json({ error: 'Mission wurde nicht gefunden.' });
            return;
        }
        const approvals = await all(
            `SELECT id, mission_id AS missionId, tenant_id AS tenantId, action_type AS actionType,
                    decision, note, actor, created_at AS createdAt
             FROM portal_mission_action_approvals
             WHERE user_id = ? AND mission_id = ?
             ORDER BY id DESC`,
            req.portalUser.id,
            missionId,
        );
        res.json({ missionId, approvals });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/operating-plan', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    try {
        const plan = await getPortalOperatingPlan(req.portalUser.id, tenantId, businessUserId);
        res.json({ tenantId, businessUserId, plan, schemaMigrationVersion: PORTAL_BUSINESS_SCHEMA_VERSION });
    } catch (error) {
        next(error);
    }
});

app.put('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/operating-plan', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    const goals = normalizeStringList(req.body?.goals, 16, 280);
    const kpis = normalizeStringList(req.body?.kpis, 16, 280);
    const constraints = normalizeStringList(req.body?.constraints, 20, 320);
    const autonomyLevel = typeof req.body?.autonomyLevel === 'string' ? req.body.autonomyLevel.trim() : 'manual';
    const status = typeof req.body?.status === 'string' ? req.body.status.trim() : 'active';
    const perDayRunLimit = Number(req.body?.perDayRunLimit);
    const minimumIntervalMinutes = Number(req.body?.minimumIntervalMinutes);
    const emergencyStopEnabled = req.body?.emergencyStopEnabled === true;
    const emergencyStopReason = typeof req.body?.emergencyStopReason === 'string' ? req.body.emergencyStopReason.trim().slice(0, 500) : '';
    if (!['manual', 'assist', 'autonomous'].includes(autonomyLevel)) {
        res.status(400).json({ error: 'autonomyLevel muss manual, assist oder autonomous sein.' });
        return;
    }
    if (!['active', 'paused', 'stopped'].includes(status)) {
        res.status(400).json({ error: 'status muss active, paused oder stopped sein.' });
        return;
    }
    if (!Number.isInteger(perDayRunLimit) || perDayRunLimit < 1 || perDayRunLimit > 96) {
        res.status(400).json({ error: 'perDayRunLimit muss zwischen 1 und 96 liegen.' });
        return;
    }
    if (!Number.isInteger(minimumIntervalMinutes) || minimumIntervalMinutes < 5 || minimumIntervalMinutes > 10_080) {
        res.status(400).json({ error: 'minimumIntervalMinutes muss zwischen 5 und 10080 liegen.' });
        return;
    }
    try {
        const now = Date.now();
        await run(
            `INSERT INTO portal_business_operating_plans
                (user_id, tenant_id, business_user_id, goals_json, kpis_json, constraints_json, autonomy_level, per_day_run_limit, minimum_interval_minutes, status, emergency_stop_enabled, emergency_stop_reason, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, tenant_id, business_user_id)
             DO UPDATE SET
                goals_json = excluded.goals_json,
                kpis_json = excluded.kpis_json,
                constraints_json = excluded.constraints_json,
                autonomy_level = excluded.autonomy_level,
                per_day_run_limit = excluded.per_day_run_limit,
                minimum_interval_minutes = excluded.minimum_interval_minutes,
                status = excluded.status,
                emergency_stop_enabled = excluded.emergency_stop_enabled,
                emergency_stop_reason = excluded.emergency_stop_reason,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            JSON.stringify(goals),
            JSON.stringify(kpis),
            JSON.stringify(constraints),
            autonomyLevel,
            perDayRunLimit,
            minimumIntervalMinutes,
            status,
            emergencyStopEnabled ? 1 : 0,
            emergencyStopReason,
            portalBusinessActor(req),
            now,
            now,
        );
        const plan = await getPortalOperatingPlan(req.portalUser.id, tenantId, businessUserId);
        if (emergencyStopEnabled) {
            await createPortalPlaybookAlert({
                userId: req.portalUser.id,
                tenantId,
                businessUserId,
                severity: 'warning',
                message: `Emergency Stop aktiviert: ${emergencyStopReason || 'ohne Grundangabe'}`,
                metadata: { source: 'operating-plan' },
            });
        }
        res.status(201).json({ plan });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/emergency-stop', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : null;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (!tenantId || !businessUserId || enabled === null) {
        res.status(400).json({ error: 'tenantId, businessUserId oder enabled ist ungültig.' });
        return;
    }
    try {
        const existing = await getPortalOperatingPlan(req.portalUser.id, tenantId, businessUserId);
        const now = Date.now();
        await run(
            `INSERT INTO portal_business_operating_plans
                (user_id, tenant_id, business_user_id, goals_json, kpis_json, constraints_json, autonomy_level, per_day_run_limit, minimum_interval_minutes, status, emergency_stop_enabled, emergency_stop_reason, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id, tenant_id, business_user_id)
             DO UPDATE SET
                emergency_stop_enabled = excluded.emergency_stop_enabled,
                emergency_stop_reason = excluded.emergency_stop_reason,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            JSON.stringify(existing.goals || []),
            JSON.stringify(existing.kpis || []),
            JSON.stringify(existing.constraints || []),
            existing.autonomyLevel,
            existing.perDayRunLimit,
            existing.minimumIntervalMinutes,
            existing.status,
            enabled ? 1 : 0,
            reason,
            portalBusinessActor(req),
            now,
            now,
        );
        if (enabled) {
            await createPortalPlaybookAlert({
                userId: req.portalUser.id,
                tenantId,
                businessUserId,
                severity: 'critical',
                message: `Emergency Stop aktiviert: ${reason || 'ohne Grundangabe'}`,
                metadata: { source: 'emergency-stop' },
            });
        }
        const plan = await getPortalOperatingPlan(req.portalUser.id, tenantId, businessUserId);
        res.json({ emergencyStop: { enabled: plan.emergencyStopEnabled, reason: plan.emergencyStopReason, updatedAt: plan.updatedAt }, plan });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/playbooks', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    try {
        const [plan, playbooks, runs, recommendations, alerts] = await Promise.all([
            getPortalOperatingPlan(req.portalUser.id, tenantId, businessUserId),
            all(
                `SELECT *
                 FROM portal_business_playbooks
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 100`,
                req.portalUser.id,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT *
                 FROM portal_business_playbook_runs
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 80`,
                req.portalUser.id,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT *
                 FROM portal_business_optimization_recommendations
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 40`,
                req.portalUser.id,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT *
                 FROM portal_business_playbook_alerts
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                 ORDER BY id DESC
                 LIMIT 40`,
                req.portalUser.id,
                tenantId,
                businessUserId,
            ),
        ]);
        res.json({
            tenantId,
            businessUserId,
            schemaMigrationVersion: PORTAL_BUSINESS_SCHEMA_VERSION,
            operatingPlan: plan,
            playbooks: playbooks.map(mapPortalPlaybook),
            runs: runs.map(mapPortalPlaybookRun),
            recommendations: recommendations.map(mapPortalOptimizationRecommendation),
            alerts: alerts.map(item => ({
                id: item.id,
                tenantId: item.tenant_id,
                businessUserId: item.business_user_id,
                playbookId: item.playbook_id,
                runId: item.run_id,
                severity: item.severity,
                message: item.message,
                status: item.status,
                metadata: parseJsonValue(item.metadata_json, {}),
                createdAt: item.created_at,
                acknowledgedAt: item.acknowledged_at || null,
            })),
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/playbooks', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    try {
        const plan = await getPortalOperatingPlan(req.portalUser.id, tenantId, businessUserId);
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
        const intervalMinutesInput = Number(req.body?.intervalMinutes);
        const intervalMinutes = Math.max(
            Number(plan.minimumIntervalMinutes || 60),
            Number.isInteger(intervalMinutesInput) ? intervalMinutesInput : Number(plan.minimumIntervalMinutes || 60),
        );
        if (!name || name.length > 180) {
            res.status(400).json({ error: 'name muss 1 bis 180 Zeichen lang sein.' });
            return;
        }
        if (description.length > 1200) {
            res.status(400).json({ error: 'description darf maximal 1200 Zeichen lang sein.' });
            return;
        }
        if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 10_080) {
            res.status(400).json({ error: 'intervalMinutes muss zwischen 5 und 10080 liegen.' });
            return;
        }
        const operations = normalizePortalPlaybookOperations(req.body?.operations);
        const now = Date.now();
        const inserted = await run(
            `INSERT INTO portal_business_playbooks
                (user_id, tenant_id, business_user_id, name, description, status, governed, stop_on_failure, require_evidence, interval_minutes, operations_json, next_run_at, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
            req.portalUser.id,
            tenantId,
            businessUserId,
            name,
            description,
            req.body?.status === 'paused' ? 'paused' : 'active',
            req.body?.stopOnFailure === false ? 0 : 1,
            req.body?.requireEvidence === false ? 0 : 1,
            intervalMinutes,
            JSON.stringify(operations),
            nextPortalTimestampMinutes(intervalMinutes),
            portalBusinessActor(req),
            now,
            now,
        );
        const playbook = await get(
            `SELECT *
             FROM portal_business_playbooks
             WHERE id = ? AND user_id = ?`,
            inserted.lastID,
            req.portalUser.id,
        );
        res.status(201).json({ playbook: mapPortalPlaybook(playbook) });
    } catch (error) {
        if (String(error.message || '').includes('operations muss') || String(error.message || '').includes('Operation #')) {
            res.status(400).json({ error: error.message });
            return;
        }
        next(error);
    }
});

app.post('/api/autonomy/business-os/playbooks/:id/status', requireUser, async (req, res, next) => {
    const playbookId = Number(req.params.id);
    const status = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
    if (!Number.isSafeInteger(playbookId) || playbookId < 1 || !['active', 'paused', 'stopped'].includes(status)) {
        res.status(400).json({ error: 'playbookId oder status ist ungültig.' });
        return;
    }
    try {
        const updated = await run(
            `UPDATE portal_business_playbooks
             SET status = ?,
                 last_error = CASE WHEN ? = 'active' THEN NULL ELSE last_error END,
                 next_run_at = CASE WHEN ? = 'active' THEN ? ELSE next_run_at END,
                 updated_at = ?
             WHERE id = ? AND user_id = ?`,
            status,
            status,
            status,
            nextPortalTimestampMinutes(1),
            Date.now(),
            playbookId,
            req.portalUser.id,
        );
        if (updated.changes !== 1) {
            res.status(404).json({ error: 'Playbook wurde nicht gefunden.' });
            return;
        }
        const playbook = await get('SELECT * FROM portal_business_playbooks WHERE id = ? AND user_id = ?', playbookId, req.portalUser.id);
        res.json({ playbook: mapPortalPlaybook(playbook) });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/business-os/playbooks/:id/run', requireUser, async (req, res, next) => {
    const playbookId = Number(req.params.id);
    if (!Number.isSafeInteger(playbookId) || playbookId < 1) {
        res.status(400).json({ error: 'Ungültige Playbook-ID.' });
        return;
    }
    try {
        const playbook = await get('SELECT * FROM portal_business_playbooks WHERE id = ? AND user_id = ?', playbookId, req.portalUser.id);
        if (!playbook) {
            res.status(404).json({ error: 'Playbook wurde nicht gefunden.' });
            return;
        }
        if (playbook.status === 'stopped') {
            res.status(409).json({ error: 'Gestoppte Playbooks müssen zuerst reaktiviert werden.' });
            return;
        }
        const result = await runPortalBusinessPlaybook(playbookId, 'manual');
        const run = result.runId
            ? await get('SELECT * FROM portal_business_playbook_runs WHERE id = ? AND user_id = ?', result.runId, req.portalUser.id)
            : null;
        res.status(201).json({ result: { ...result, run: run ? mapPortalPlaybookRun(run) : null } });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/autonomy/business-os/playbook-alerts/:id/ack', requireUser, async (req, res, next) => {
    const alertId = Number(req.params.id);
    if (!Number.isSafeInteger(alertId) || alertId < 1) {
        res.status(400).json({ error: 'Ungültige Alert-ID.' });
        return;
    }
    try {
        const updated = await run(
            `UPDATE portal_business_playbook_alerts
             SET status = 'acknowledged',
                 acknowledged_at = ?
             WHERE id = ? AND user_id = ? AND status = 'open'`,
            Date.now(),
            alertId,
            req.portalUser.id,
        );
        if (updated.changes !== 1) {
            res.status(404).json({ error: 'Alert wurde nicht gefunden oder ist bereits bestätigt.' });
            return;
        }
        res.json({ alertId, status: 'acknowledged' });
    } catch (error) {
        next(error);
    }
});

app.get('/api/autonomy/business-os/tenants/:tenantId/users/:businessUserId/playbooks/analytics', requireUser, async (req, res, next) => {
    const tenantId = normalizePortalTenantId(req.params.tenantId);
    const businessUserId = normalizePortalBusinessUserId(req.params.businessUserId);
    if (!tenantId || !businessUserId) {
        res.status(400).json({ error: 'tenantId oder businessUserId ist ungültig.' });
        return;
    }
    try {
        const [runSummary, topFailures, recommendations] = await Promise.all([
            get(
                `SELECT COUNT(*) AS total_runs,
                        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_runs,
                        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_runs,
                        SUM(CASE WHEN status = 'stopped' THEN 1 ELSE 0 END) AS stopped_runs,
                        SUM(CASE WHEN evidence_satisfied = 1 THEN 1 ELSE 0 END) AS evidence_runs
                 FROM portal_business_playbook_runs
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?`,
                req.portalUser.id,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT error_message, COUNT(*) AS count
                 FROM portal_business_playbook_runs
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ?
                   AND status IN ('failed', 'stopped') AND error_message IS NOT NULL
                 GROUP BY error_message
                 ORDER BY count DESC
                 LIMIT 5`,
                req.portalUser.id,
                tenantId,
                businessUserId,
            ),
            all(
                `SELECT *
                 FROM portal_business_optimization_recommendations
                 WHERE user_id = ? AND tenant_id = ? AND business_user_id = ? AND status = 'open'
                 ORDER BY id DESC
                 LIMIT 10`,
                req.portalUser.id,
                tenantId,
                businessUserId,
            ),
        ]);
        res.json({
            schemaMigrationVersion: PORTAL_BUSINESS_SCHEMA_VERSION,
            summary: {
                totalRuns: Number(runSummary?.total_runs || 0),
                completedRuns: Number(runSummary?.completed_runs || 0),
                failedRuns: Number(runSummary?.failed_runs || 0),
                stoppedRuns: Number(runSummary?.stopped_runs || 0),
                evidenceCoverage: Number(runSummary?.total_runs || 0) > 0
                    ? Number(((Number(runSummary?.evidence_runs || 0) / Number(runSummary.total_runs)) * 100).toFixed(2))
                    : 0,
            },
            topFailures: topFailures.map(item => ({ errorMessage: item.error_message, count: Number(item.count || 0) })),
            recommendations: recommendations.map(mapPortalOptimizationRecommendation),
        });
    } catch (error) {
        next(error);
    }
});

app.put('/api/autonomy/profile', requireUser, async (req, res, next) => {
    try {
        const profile = await updateAutonomyProfile(req.portalUser.id, req.body || {});
        res.json({ profile });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/control-checks/run', requireUser, async (req, res, next) => {
    try {
        const result = await runAutonomyControlCheck(req.portalUser.id);
        res.json(result);
    } catch (error) {
        next(error);
    }
});

app.put('/api/autonomy/policies/:actionType', requireUser, async (req, res, next) => {
    const actionType = normalizeAutonomyActionType(req.params.actionType);
    if (!actionType) {
        res.status(400).json({ error: 'Ungültiger Aktionstyp für Standing Approval.' });
        return;
    }
    try {
        const policy = await updateStandingPolicy(req.portalUser.id, actionType, req.body || {});
        res.json({ policy });
    } catch (error) {
        if (error.statusCode) {
            res.status(error.statusCode).json({ error: error.message });
            return;
        }
        next(error);
    }
});

app.post('/api/autonomy/emergency-stop', requireUser, async (req, res, next) => {
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : null;
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (enabled === null) {
        res.status(400).json({ error: 'Emergency Stop benötigt enabled=true oder enabled=false.' });
        return;
    }
    try {
        const now = Date.now();
        await run(
            `INSERT INTO portal_autonomy_controls(user_id, emergency_stop_enabled, reason, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET emergency_stop_enabled = excluded.emergency_stop_enabled,
                 reason = excluded.reason, updated_at = excluded.updated_at`,
            req.portalUser.id,
            enabled ? 1 : 0,
            reason,
            now,
        );
        await logAutonomyAudit(req.portalUser.id, 'emergency_stop.updated', { enabled, reason });
        res.json({ emergencyStop: { enabled, reason, updatedAt: now } });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/suggestions/generate', requireUser, async (req, res, next) => {
    const contextType = autonomyEngine.normalizeContextType(typeof req.body?.contextType === 'string' ? req.body.contextType : '');
    if (!contextType) {
        res.status(400).json({ error: 'Der Vorschlagskontext ist ungültig.' });
        return;
    }
    try {
        const context = await loadAutonomyContext(req.portalUser.id);
        const formData = req.body?.formData && typeof req.body.formData === 'object' && !Array.isArray(req.body.formData)
            ? req.body.formData
            : {};
        const suggestions = autonomyEngine.generateContextSuggestions({
            userId: req.portalUser.id,
            contextType,
            formData,
            profile: context.profile?.profile || {},
            memories: context.memories,
            ideas: context.ideas,
            workflows: context.workflows,
            ventures: context.ventures,
        });
        const saved = await saveAutonomySuggestions(req.portalUser.id, contextType, suggestions);
        res.status(201).json({ suggestions: saved });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/suggestions/:suggestionId/apply', requireUser, async (req, res, next) => {
    const suggestionId = Number(req.params.suggestionId);
    if (!Number.isSafeInteger(suggestionId) || suggestionId < 1) {
        res.status(400).json({ error: 'Ungültige Vorschlagskennung.' });
        return;
    }
    try {
        const updated = await updateSuggestionLearning(req.portalUser.id, suggestionId, 'apply', req.body?.note);
        if (!updated) {
            res.status(404).json({ error: 'Vorschlag nicht gefunden.' });
            return;
        }
        res.json(updated);
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/suggestions/:suggestionId/accept', requireUser, async (req, res, next) => {
    const suggestionId = Number(req.params.suggestionId);
    if (!Number.isSafeInteger(suggestionId) || suggestionId < 1) {
        res.status(400).json({ error: 'Ungültige Vorschlagskennung.' });
        return;
    }
    try {
        const updated = await updateSuggestionLearning(req.portalUser.id, suggestionId, 'accept', req.body?.note);
        if (!updated) {
            res.status(404).json({ error: 'Vorschlag nicht gefunden.' });
            return;
        }
        res.json(updated);
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/suggestions/:suggestionId/reject', requireUser, async (req, res, next) => {
    const suggestionId = Number(req.params.suggestionId);
    if (!Number.isSafeInteger(suggestionId) || suggestionId < 1) {
        res.status(400).json({ error: 'Ungültige Vorschlagskennung.' });
        return;
    }
    try {
        const updated = await updateSuggestionLearning(req.portalUser.id, suggestionId, 'reject', req.body?.note);
        if (!updated) {
            res.status(404).json({ error: 'Vorschlag nicht gefunden.' });
            return;
        }
        res.json(updated);
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/missions/run', requireUser, async (req, res, next) => {
    try {
        const state = await runAutonomyPlannerForUser(req.portalUser.id, 'manual_run');
        res.status(201).json({
            missions: state.missions,
            approvals: state.approvals.filter(approval => approval.status === 'pending'),
            profile: state.profile,
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/autonomy/approvals/:approvalId', requireUser, async (req, res, next) => {
    const approvalId = Number(req.params.approvalId);
    const decision = typeof req.body?.decision === 'string' ? req.body.decision : '';
    const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : null;
    if (!Number.isSafeInteger(approvalId) || approvalId < 1 || !['approve', 'reject'].includes(decision)) {
        res.status(400).json({ error: 'Ungültige Freigabeentscheidung.' });
        return;
    }
    try {
        const approval = await get(
            `SELECT id, mission_id AS missionId, status
             FROM portal_autonomy_approvals WHERE id = ? AND user_id = ?`,
            approvalId, req.portalUser.id,
        );
        if (!approval) {
            res.status(404).json({ error: 'Freigabeanfrage nicht gefunden.' });
            return;
        }
        if (approval.status !== 'pending') {
            res.status(409).json({ error: 'Diese Freigabe wurde bereits entschieden.' });
            return;
        }
        const now = Date.now();
        const approvalStatus = decision === 'approve' ? 'approved' : 'rejected';
        const missionStatus = decision === 'approve' ? 'approved' : 'cancelled';
        await transaction(async tx => {
            await tx.run(
                `UPDATE portal_autonomy_approvals
                 SET status = ?, note = ?, resolved_at = ?, updated_at = ?
                 WHERE id = ? AND user_id = ?`,
                approvalStatus, note, now, now, approvalId, req.portalUser.id,
            );
            await tx.run(
                `UPDATE portal_autonomy_missions
                 SET approval_status = ?, status = ?, updated_at = ?
                 WHERE id = ? AND user_id = ?`,
                approvalStatus, missionStatus, now, approval.missionId, req.portalUser.id,
            );
        });
        await logAutonomyAudit(req.portalUser.id, 'approval.resolved', {
            approvalId,
            missionId: approval.missionId,
            decision,
            note,
        });
        res.json({ approvalId, status: approvalStatus, missionStatus });
    } catch (error) {
        next(error);
    }
});

app.post('/api/auth/register', rateLimit('register-ip', 8, 60 * 60 * 1000, clientIp), async (req, res, next) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const checkoutSessionId = typeof req.body?.checkoutSessionId === 'string'
        ? req.body.checkoutSessionId.trim()
        : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254
        || password.length < 12 || Buffer.byteLength(password, 'utf8') > 128) {
        res.status(400).json({ error: 'Bitte gib eine gueltige E-Mail-Adresse und ein Passwort mit 12 bis 128 Bytes ein.' });
        return;
    }

    try {
        let checkout = null;
        if (checkoutSessionId) {
            if (!/^cs_(?:live|test)_[A-Za-z0-9]+$/.test(checkoutSessionId) || !stripe) {
                res.status(400).json({ error: 'Die Stripe-Checkout-Sitzung ist ungültig.' });
                return;
            }
            checkout = await stripe.checkout.sessions.retrieve(checkoutSessionId);
            const product = getStripeProducts().find(item => item.id === checkout.metadata?.productId);
            const checkoutEmail = String(checkout.customer_details?.email || checkout.customer_email || '').trim().toLowerCase();
            if (!product || checkout.status !== 'complete' || checkout.payment_status !== 'paid'
                || checkout.mode !== 'subscription' || checkout.currency !== product.currency
                || checkout.amount_total !== product.unitAmountCents || !product.recurringInterval
                || checkoutEmail !== email) {
                res.status(409).json({ error: 'Die Stripe-Zahlung kann nicht diesem Konto zugeordnet werden.' });
                return;
            }
        }
        const salt = crypto.randomBytes(16);
        const passwordHash = await scrypt(password, salt, 64);
        const now = Date.now();
        const result = await transaction(async tx => {
            const userResult = await tx.run(
                'INSERT INTO portal_users(email, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?)',
                email, salt.toString('hex'), passwordHash.toString('hex'), now
            );
            if (!checkout) return userResult;
            const product = getStripeProducts().find(item => item.id === checkout.metadata?.productId);
            const sessionId = stripeObjectId(checkout.id);
            const subscriptionId = stripeObjectId(checkout.subscription);
            if (!sessionId || !subscriptionId) throw new Error('Stripe-Zahlung enthält keine vollständige Abonnementzuordnung.');
            const customerId = stripeObjectId(checkout.customer);
            const orderResult = await tx.run(
                `INSERT INTO portal_orders
                    (stripe_event_id, checkout_session_id, user_id, product_id, amount_total, currency,
                     fulfillment_status, stripe_payment_intent_id, stripe_subscription_id, stripe_customer_id, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, 'subscription', ?, ?, ?, ?)`,
                `checkout_claim:${sessionId}`, sessionId, Number(userResult.lastID), product.id,
                checkout.amount_total, checkout.currency, stripeObjectId(checkout.payment_intent),
                subscriptionId, customerId, now,
            );
            await tx.run(
                `INSERT INTO portal_subscriptions
                    (stripe_subscription_id, user_id, product_id, stripe_customer_id, status, last_event_created, updated_at)
                 VALUES (?, ?, ?, ?, 'active', ?, ?)` ,
                subscriptionId, Number(userResult.lastID), product.id, customerId,
                Number(checkout.created) || Math.floor(now / 1000), now,
            );
            await setAccessGrant(tx, Number(userResult.lastID), product.id, 'subscription', subscriptionId, now);
            if (!orderResult.changes) throw new Error('Stripe-Zahlung konnte nicht gespeichert werden.');
            return userResult;
        });
        const registrationContext = campaignContext({
            query: {
                source: req.body?.source,
                medium: req.body?.medium,
                campaign: req.body?.campaign,
                variant: req.body?.variant,
            },
            get: name => req.get(name),
        });
        req.portalUser = { id: Number(result.lastID) };
        await recordFunnelEvent(req, 'registration_started', registrationContext);
        try {
            await createEmailToken(result.lastID, 'email_verification', email);
        } catch (emailError) {
            logPortalError(emailError, req, result.lastID);
            res.status(503).json({ error: 'Konto angelegt, aber die Bestätigungs-E-Mail konnte nicht versendet werden. Bitte nutze „Bestätigung erneut senden“.' });
            return;
        }
        res.status(201).json({ user: { id: result.lastID, email }, verificationRequired: true, checkoutClaimed: Boolean(checkout) });
    } catch (error) {
        if (error && error.code === 'SQLITE_CONSTRAINT') {
            res.status(409).json({ error: 'Fuer diese E-Mail-Adresse existiert bereits ein Konto.' });
            return;
        }
        next(error);
    }
});

app.post(
    '/api/auth/login',
    rateLimit('login-ip', failedAuthLimit, failedAuthWindowMs, clientIp),
    rateLimit('login-account', failedAuthLimit, failedAuthWindowMs, req => {
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        return crypto.createHash('sha256').update(email).digest('hex');
    }),
    async (req, res, next) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    try {
        const user = await get('SELECT id, email, password_salt, password_hash, email_verified_at FROM portal_users WHERE email = ?', email);
        const salt = user ? Buffer.from(user.password_salt, 'hex') : Buffer.alloc(16);
        const storedHash = user ? Buffer.from(user.password_hash, 'hex') : Buffer.alloc(64);
        const suppliedHash = await scrypt(password, salt, 64);
        const valid = user && storedHash.length === suppliedHash.length && crypto.timingSafeEqual(storedHash, suppliedHash);
        if (!valid) {
            res.status(401).json({ error: 'E-Mail-Adresse oder Passwort ist nicht korrekt.' });
            return;
        }
        if (!user.email_verified_at) {
            res.status(403).json({ error: 'Bitte bestätige zuerst deine E-Mail-Adresse.' });
            return;
        }
        await createSession(user.id, req, res);
        res.json({ user: { id: user.id, email: user.email } });
    } catch (error) {
        next(error);
    }
    },
);

app.post('/api/auth/verify-email', rateLimit('verify-email-ip', 20, 60 * 60 * 1000, clientIp), async (req, res, next) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    if (!/^[a-f0-9]{64}$/.test(token)) {
        res.status(400).json({ error: 'Der Bestätigungslink ist ungültig oder abgelaufen.' });
        return;
    }
    try {
        const user = await transaction(async tx => {
            const row = await tx.get(
                `SELECT users.id, users.email, tokens.token_hash
                 FROM portal_user_tokens AS tokens
                 JOIN portal_users AS users ON users.id = tokens.user_id
                 WHERE tokens.token_hash = ? AND tokens.purpose = 'email_verification' AND tokens.expires_at > ?`,
                hashToken(token), Date.now(),
            );
            if (!row) return null;
            await tx.run('DELETE FROM portal_user_tokens WHERE user_id = ? AND purpose = ?', row.id, 'email_verification');
            await tx.run('UPDATE portal_users SET email_verified_at = ? WHERE id = ?', Date.now(), row.id);
            return { id: row.id, email: row.email };
        });
        if (!user) {
            res.status(400).json({ error: 'Der Bestätigungslink ist ungültig oder abgelaufen.' });
            return;
        }
        await createSession(user.id, req, res);
        res.json({ user });
    } catch (error) {
        next(error);
    }
});

app.post('/api/auth/resend-verification', rateLimit('resend-verification-ip', 5, 15 * 60 * 1000, clientIp), async (req, res, next) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    try {
        const user = await get(
            'SELECT id, email FROM portal_users WHERE email = ? AND email_verified_at IS NULL',
            email,
        );
        if (user) {
            await run('DELETE FROM portal_user_tokens WHERE user_id = ? AND purpose = ?', user.id, 'email_verification');
            try {
                await createEmailToken(user.id, 'email_verification', user.email);
            } catch (emailError) {
                logPortalError(emailError, req, user.id);
                res.status(503).json({ error: 'Die E-Mail konnte nicht versendet werden. Bitte versuche es später erneut.' });
                return;
            }
        }
        res.json({ message: 'Falls ein unbestätigtes Konto existiert, wurde eine E-Mail versendet.' });
    } catch (error) {
        next(error);
    }
});

app.post('/api/auth/password-reset/request', rateLimit('password-reset-ip', 5, 15 * 60 * 1000, clientIp), async (req, res, next) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    try {
        const user = await get('SELECT id, email FROM portal_users WHERE email = ?', email);
        if (user) {
            await run('DELETE FROM portal_user_tokens WHERE user_id = ? AND purpose = ?', user.id, 'password_reset');
            try {
                await createEmailToken(user.id, 'password_reset', user.email);
            } catch (emailError) {
                logPortalError(emailError, req, user.id);
            }
        }
        res.status(202).json({ message: 'Falls ein Konto mit dieser E-Mail-Adresse existiert, erhältst du einen Link zum Zurücksetzen.' });
    } catch (error) {
        next(error);
    }
});

app.post('/api/auth/password-reset/confirm', rateLimit('password-reset-confirm-ip', 10, 15 * 60 * 1000, clientIp), async (req, res, next) => {
    const token = typeof req.body?.token === 'string' ? req.body.token : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!/^[a-f0-9]{64}$/.test(token) || password.length < 12 || Buffer.byteLength(password, 'utf8') > 128) {
        res.status(400).json({ error: 'Der Link ist ungültig oder abgelaufen; das Passwort muss 12 bis 128 Bytes lang sein.' });
        return;
    }
    try {
        const salt = crypto.randomBytes(16);
        const passwordHash = await scrypt(password, salt, 64);
        const updated = await transaction(async tx => {
            const row = await tx.get(
                `SELECT user_id FROM portal_user_tokens
                 WHERE token_hash = ? AND purpose = 'password_reset' AND expires_at > ?`,
                hashToken(token), Date.now(),
            );
            if (!row) return false;
            await tx.run('DELETE FROM portal_user_tokens WHERE user_id = ? AND purpose = ?', row.user_id, 'password_reset');
            await tx.run(
                'UPDATE portal_users SET password_salt = ?, password_hash = ? WHERE id = ?',
                salt.toString('hex'), passwordHash.toString('hex'), row.user_id,
            );
            await tx.run('DELETE FROM portal_sessions WHERE user_id = ?', row.user_id);
            return true;
        });
        if (!updated) {
            res.status(400).json({ error: 'Der Link ist ungültig oder abgelaufen.' });
            return;
        }
        res.json({ message: 'Passwort geändert. Bitte melde dich erneut an.' });
    } catch (error) {
        next(error);
    }
});

app.post('/api/auth/change-password', requireUser, rateLimit('password-change-ip', 5, 15 * 60 * 1000, clientIp), async (req, res, next) => {
    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (newPassword.length < 12 || Buffer.byteLength(newPassword, 'utf8') > 128) {
        res.status(400).json({ error: 'Das neue Passwort muss 12 bis 128 Bytes lang sein.' });
        return;
    }
    try {
        const user = await get(
            'SELECT password_salt, password_hash FROM portal_users WHERE id = ?',
            req.portalUser.id,
        );
        const suppliedHash = await scrypt(currentPassword, Buffer.from(user.password_salt, 'hex'), 64);
        const storedHash = Buffer.from(user.password_hash, 'hex');
        if (storedHash.length !== suppliedHash.length || !crypto.timingSafeEqual(storedHash, suppliedHash)) {
            res.status(401).json({ error: 'Das aktuelle Passwort ist nicht korrekt.' });
            return;
        }
        const salt = crypto.randomBytes(16);
        const passwordHash = await scrypt(newPassword, salt, 64);
        const currentSession = getCookie(req, 'nv_portal_session');
        await transaction(async tx => {
            await tx.run(
                'UPDATE portal_users SET password_salt = ?, password_hash = ? WHERE id = ?',
                salt.toString('hex'), passwordHash.toString('hex'), req.portalUser.id,
            );
            await tx.run(
                'DELETE FROM portal_sessions WHERE user_id = ? AND token_hash != ?',
                req.portalUser.id, hashToken(currentSession),
            );
        });
        await auditAccountEvent(req.portalUser.id, 'password.changed', { revokedOtherSessions: true }, req);
        res.json({ message: 'Passwort geändert. Andere Sitzungen wurden abgemeldet.' });
    } catch (error) {
        next(error);
    }
});

app.post('/api/auth/logout-other-sessions', requireUser, async (req, res, next) => {
    const token = getCookie(req, 'nv_portal_session');
    if (!token) {
        res.status(401).json({ error: 'Bitte melde dich erneut an.' });
        return;
    }
    try {
        const result = await run(
            'DELETE FROM portal_sessions WHERE user_id = ? AND token_hash != ?',
            req.portalUser.id, hashToken(token),
        );
        await auditAccountEvent(req.portalUser.id, 'sessions.revoked', { count: result.changes }, req);
        res.json({ revokedSessions: result.changes });
    } catch (error) {
        next(error);
    }
});

app.get('/api/account/audit', requireUser, async (req, res, next) => {
    try {
        const events = await all(
            `SELECT event_type AS eventType, metadata_json AS metadataJson, ip_address AS ipAddress, created_at AS createdAt
             FROM portal_account_audit WHERE user_id = ? ORDER BY id DESC LIMIT 100`, req.portalUser.id,
        );
        res.json({ events: events.map(event => ({ ...event, metadata: JSON.parse(event.metadataJson || '{}'), metadataJson: undefined, ipAddress: event.ipAddress ? event.ipAddress.replace(/(\d+\.\d+\.)(\d+)\.(\d+)/, '$1x.x') : null })) });
    } catch (error) { next(error); }
});

app.get('/api/account/sessions', requireUser, async (req, res, next) => {
    try {
        const currentHash = hashToken(getCookie(req, 'nv_portal_session') || '');
        const sessions = await all(
            `SELECT token_hash AS tokenHash, created_at AS createdAt, expires_at AS expiresAt,
                    ip_address AS ipAddress, user_agent AS userAgent
             FROM portal_sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC`,
            req.portalUser.id, Date.now(),
        );
        res.json({ sessions: sessions.map(session => ({
            id: session.tokenHash.slice(0, 16),
            current: session.tokenHash === currentHash,
            createdAt: session.createdAt,
            expiresAt: session.expiresAt,
            ip: session.ipAddress ? session.ipAddress.replace(/(\d+\.\d+\.)(\d+)\.(\d+)/, '$1x.x') : null,
            userAgent: session.userAgent || 'Unbekanntes Gerät',
        })) });
    } catch (error) { next(error); }
});

app.delete('/api/account/sessions/:sessionId', requireUser, async (req, res, next) => {
    try {
        if (!/^[a-f0-9]{16}$/.test(req.params.sessionId)) return res.status(400).json({ error: 'Ungültige Sitzungskennung.' });
        const currentHash = hashToken(getCookie(req, 'nv_portal_session') || '');
        if (currentHash.startsWith(req.params.sessionId)) return res.status(409).json({ error: 'Die aktuelle Sitzung kann hier nicht abgemeldet werden.' });
        const result = await run('DELETE FROM portal_sessions WHERE user_id = ? AND token_hash LIKE ?', req.portalUser.id, `${req.params.sessionId}%`);
        if (!result.changes) return res.status(404).json({ error: 'Sitzung wurde nicht gefunden.' });
        await auditAccountEvent(req.portalUser.id, 'session.revoked', { sessionId: req.params.sessionId }, req);
        res.status(204).end();
    } catch (error) { next(error); }
});

app.post('/api/auth/logout', async (req, res, next) => {
    try {
        const token = getCookie(req, 'nv_portal_session');
        if (token) await run('DELETE FROM portal_sessions WHERE token_hash = ?', hashToken(token));
        res.clearCookie('nv_portal_session', { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/' });
        res.status(204).end();
    } catch (error) {
        next(error);
    }
});

app.get('/api/account/export', requireUser, async (req, res, next) => {
    try {
        const [ideas, workflows, businessSales, socialDrafts, marketBenchmarks, validationActions, codeTasks, ventures, ventureRevenue, studioAgents, studioProductions, studioAgentRuns, orders, invoices, subscriptions, usage, autonomyProfile, autonomyMemories, autonomySuggestions, autonomyMissions, autonomyApprovals, businessDnaVersions, governedMissions, missionEvidence, missionApprovals, demandExperiments, verifiedOutcomes, webhookKeys, webhookEvents] = await Promise.all([
            all('SELECT input_json, idea_json, created_at FROM portal_ideas WHERE user_id = ? ORDER BY id', req.portalUser.id),
            all('SELECT input_json, workflow_json, created_at FROM portal_workflows WHERE user_id = ? ORDER BY id', req.portalUser.id),
            all('SELECT idea_id, amount_minor, currency, created_at FROM portal_business_sales WHERE user_id = ? ORDER BY id', req.portalUser.id),
            all('SELECT idea_id, draft_json, created_at FROM portal_social_drafts WHERE user_id = ? ORDER BY id', req.portalUser.id),
            all('SELECT idea_id, benchmark_json, created_at FROM portal_market_benchmark_snapshots WHERE user_id = ? ORDER BY id', req.portalUser.id),
            all(`SELECT idea_id AS ideaId, action_text AS actionText, position, status, due_date AS dueDate,
                        result_note AS resultNote, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_idea_actions WHERE user_id = ? ORDER BY idea_id, position`, req.portalUser.id),
            all(`SELECT title, task_type AS taskType, language, instructions, source, status, summary, result,
                        external_model_calls AS externalModelCalls, cost_cents AS costCents, created_at AS createdAt
                 FROM portal_code_tasks WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, name, niche, target_market AS targetMarket, offer, monthly_goal_cents AS monthlyGoalCents,
                        stage, verified_revenue_cents AS verifiedRevenueCents, platform_share_cents AS platformShareCents,
                        owner_share_cents AS ownerShareCents, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_ventures WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, venture_id AS ventureId, amount_cents AS amountCents, platform_share_cents AS platformShareCents,
                        owner_share_cents AS ownerShareCents, source, external_reference AS externalReference,
                        status, verified_at AS verifiedAt, created_at AS createdAt
                 FROM portal_venture_revenue WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT name, role, status, autonomy_level AS autonomyLevel, objective, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_studio_agents WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT kind, title, status, brief, output_json AS outputJson, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_studio_productions WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT agent_id AS agentId, mission, status, result_json AS resultJson, created_at AS createdAt, completed_at AS completedAt
                 FROM portal_studio_agent_runs WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all('SELECT product_id, amount_total, currency, fulfillment_status, created_at FROM portal_orders WHERE user_id = ? ORDER BY id', req.portalUser.id),
            all('SELECT invoice_number, status, amount_due, amount_paid, currency, hosted_invoice_url, invoice_pdf, created_at FROM portal_invoices WHERE user_id = ? ORDER BY created_at DESC', req.portalUser.id),
            all('SELECT product_id, status, current_period_end, updated_at FROM portal_subscriptions WHERE user_id = ? ORDER BY updated_at DESC', req.portalUser.id),
            all('SELECT month_key, used_tokens, updated_at FROM portal_usage WHERE user_id = ? ORDER BY month_key DESC', req.portalUser.id),
            get(`SELECT autonomy_level AS autonomyLevel, profile_json AS profileJson, memory_json AS memoryJson,
                        last_autonomous_run_at AS lastAutonomousRunAt, updated_at AS updatedAt
                 FROM portal_autonomy_profiles WHERE user_id = ?`, req.portalUser.id),
            all(`SELECT memory_type AS memoryType, memory_key AS memoryKey, memory_value AS memoryValue, score,
                        created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_autonomy_memories WHERE user_id = ? ORDER BY score DESC, updated_at DESC`, req.portalUser.id),
            all(`SELECT context_type AS contextType, context_key AS contextKey, suggestion_json AS suggestionJson, status,
                        feedback_note AS feedbackNote, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_autonomy_suggestions WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT mission_key AS missionKey, title, description, priority, status, requires_external_approval AS requiresExternalApproval,
                        approval_status AS approvalStatus, external_action_type AS externalActionType, source,
                        due_date AS dueDate, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_autonomy_missions WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT mission_id AS missionId, action_type AS actionType, prompt, payload_json AS payloadJson, status, note,
                        resolved_at AS resolvedAt, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_autonomy_approvals WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, tenant_id AS tenantId, version_number AS versionNumber, label, dna_json AS dnaJson,
                        created_by AS createdBy, created_at AS createdAt
                 FROM portal_business_dna_versions WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, tenant_id AS tenantId, business_dna_version_id AS businessDnaVersionId, title, objective,
                        safe_task_command AS safeTaskCommand, status, next_action_type AS nextActionType,
                        next_action_status AS nextActionStatus, execution_result_json AS executionResultJson,
                        execution_error AS executionError, completed_at AS completedAt, created_by AS createdBy,
                        created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_governed_missions WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, mission_id AS missionId, tenant_id AS tenantId, evidence_type AS evidenceType, summary,
                        payload_json AS payloadJson, created_by AS createdBy, created_at AS createdAt
                 FROM portal_mission_evidence_records WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, mission_id AS missionId, tenant_id AS tenantId, action_type AS actionType, decision,
                        note, actor, created_at AS createdAt
                 FROM portal_mission_action_approvals WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, tenant_id AS tenantId, business_dna_version_id AS businessDnaVersionId, mission_id AS missionId,
                        hypothesis, target, budget_minor AS budgetMinor, currency, channel, status, outcome,
                        evidence_mission_id AS evidenceMissionId, evidence_record_id AS evidenceRecordId, evidence_link AS evidenceLink,
                        created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_demand_validation_experiments WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, tenant_id AS tenantId, source_system AS sourceSystem, external_event_id AS externalEventId,
                        idempotency_key AS idempotencyKey, outcome_type AS outcomeType, status, business_dna_version_id AS businessDnaVersionId,
                        mission_id AS missionId, evidence_record_id AS evidenceRecordId, amount_minor AS amountMinor, currency,
                        occurred_at AS occurredAt, payload_json AS payloadJson, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_verified_outcomes WHERE user_id = ? ORDER BY id`, req.portalUser.id),
            all(`SELECT id, tenant_id AS tenantId, label, status, created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
                 FROM portal_business_webhook_keys WHERE user_id = ? ORDER BY created_at DESC`, req.portalUser.id),
            all(`SELECT id, tenant_id AS tenantId, event_type AS eventType, event_key AS eventKey, payload_json AS payloadJson, created_at AS createdAt
                 FROM portal_business_webhook_events WHERE user_id = ? ORDER BY id DESC`, req.portalUser.id),
        ]);
        res.json({
            exportedAt: new Date().toISOString(),
            account: { email: req.portalUser.email, createdAt: req.portalUser.created_at },
            ideas: ideas.map(row => ({ input: JSON.parse(row.input_json), idea: JSON.parse(row.idea_json), createdAt: row.created_at })),
            workflows: workflows.map(row => ({ input: JSON.parse(row.input_json), workflow: JSON.parse(row.workflow_json), createdAt: row.created_at })),
            businessSales: businessSales.map(row => ({
                ideaId: row.idea_id,
                amount: fromMinorUnits(row.amount_minor, getCurrencyScale(row.currency)),
                currency: row.currency,
                createdAt: row.created_at,
            })),
            socialDrafts: socialDrafts.map(row => ({
                ideaId: row.idea_id,
                ...JSON.parse(row.draft_json),
                createdAt: row.created_at,
            })),
            marketBenchmarks: marketBenchmarks.map(row => ({
                ideaId: row.idea_id,
                ...JSON.parse(row.benchmark_json),
                createdAt: row.created_at,
            })),
            validationActions,
            codeTasks,
            ventures,
            ventureRevenue,
            studioAgents,
            studioProductions,
            studioAgentRuns,
            orders,
            invoices,
            subscriptions,
            usage,
            autonomy: {
                profile: autonomyProfile ? {
                    autonomyLevel: autonomyProfile.autonomyLevel,
                    profile: parseJsonObject(autonomyProfile.profileJson),
                    memory: parseJsonObject(autonomyProfile.memoryJson),
                    lastAutonomousRunAt: autonomyProfile.lastAutonomousRunAt,
                    updatedAt: autonomyProfile.updatedAt,
                } : null,
                memories: autonomyMemories,
                suggestions: autonomySuggestions.map(item => ({
                    contextType: item.contextType,
                    contextKey: item.contextKey,
                    suggestion: parseJsonObject(item.suggestionJson),
                    status: item.status,
                    feedbackNote: item.feedbackNote,
                    createdAt: item.createdAt,
                    updatedAt: item.updatedAt,
                })),
                missions: autonomyMissions.map(item => ({
                    ...item,
                    requiresExternalApproval: Boolean(item.requiresExternalApproval),
                })),
                approvals: autonomyApprovals.map(item => ({
                    ...item,
                    payload: parseJsonObject(item.payloadJson),
                    payloadJson: undefined,
                })),
                businessOs: {
                    businessDnaVersions: businessDnaVersions.map(item => ({
                        ...item,
                        dna: parseJsonObject(item.dnaJson),
                        dnaJson: undefined,
                    })),
                    governedMissions: governedMissions.map(item => ({
                        ...item,
                        executionResult: item.executionResultJson ? parseJsonValue(item.executionResultJson, item.executionResultJson) : null,
                        executionResultJson: undefined,
                    })),
                    missionEvidence: missionEvidence.map(item => ({
                        ...item,
                        payload: parseJsonObject(item.payloadJson),
                        payloadJson: undefined,
                    })),
                    missionApprovals,
                    demandValidationExperiments: demandExperiments,
                    verifiedOutcomes: verifiedOutcomes.map(item => ({
                        ...item,
                        payload: parseJsonObject(item.payloadJson),
                        payloadJson: undefined,
                    })),
                    webhookKeys,
                    webhookEvents: webhookEvents.map(item => ({
                        ...item,
                        payload: parseJsonObject(item.payloadJson),
                        payloadJson: undefined,
                    })),
                },
            },
        });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/account', requireUser, async (req, res, next) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    try {
        const user = await get(
            'SELECT id, password_salt, password_hash FROM portal_users WHERE id = ?',
            req.portalUser.id,
        );
        const suppliedHash = await scrypt(password, Buffer.from(user.password_salt, 'hex'), 64);
        const storedHash = Buffer.from(user.password_hash, 'hex');
        if (storedHash.length !== suppliedHash.length || !crypto.timingSafeEqual(storedHash, suppliedHash)) {
            res.status(401).json({ error: 'Das Passwort ist nicht korrekt.' });
            return;
        }

        const activeSubscriptions = await all(
            `SELECT stripe_subscription_id FROM portal_subscriptions
             WHERE user_id = ? AND status IN ('active', 'trialing', 'past_due', 'unpaid')`,
            user.id,
        );
        if (activeSubscriptions.length && !stripe) {
            res.status(503).json({ error: 'Aktive Abos können gerade nicht gekündigt werden. Bitte versuche es später erneut.' });
            return;
        }
        try {
            for (const subscription of activeSubscriptions) {
                await stripe.subscriptions.cancel(subscription.stripe_subscription_id);
            }
        } catch (stripeError) {
            logPortalError(stripeError, req, user.id);
            res.status(502).json({ error: 'Ein Abo konnte nicht gekündigt werden. Das Konto wurde nicht gelöscht.' });
            return;
        }

        await transaction(async tx => {
            await tx.run('DELETE FROM portal_error_events WHERE user_id = ?', user.id);
            await tx.run(
                `DELETE FROM portal_refunded_invoices
                 WHERE stripe_invoice_id IN (SELECT stripe_invoice_id FROM portal_invoices WHERE user_id = ?)`,
                user.id,
            );
            await tx.run('DELETE FROM portal_rate_limits WHERE scope = ? AND rate_key = ?', 'llm-user', String(user.id));
            const email = await tx.get('SELECT email FROM portal_users WHERE id = ?', user.id);
            if (email) {
                const emailKey = crypto.createHash('sha256').update(email.email.trim().toLowerCase()).digest('hex');
                await tx.run('DELETE FROM portal_rate_limits WHERE scope = ? AND rate_key = ?', 'login-account', emailKey);
            }
            await tx.run('DELETE FROM portal_entitlements WHERE user_id = ?', user.id);
            await tx.run('DELETE FROM portal_users WHERE id = ?', user.id);
        });
        res.clearCookie('nv_portal_session', {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
        });
        res.status(204).end();
    } catch (error) {
        next(error);
    }
});

app.get('/api/ideas', requireUser, async (req, res, next) => {
    try {
        const [rows, salesRows, socialDraftRows, benchmarkRows] = await Promise.all([
            all(
                'SELECT id, input_json, idea_json, created_at FROM portal_ideas WHERE user_id = ? ORDER BY id DESC LIMIT 50',
                req.portalUser.id,
            ),
            all(
                `SELECT idea_id, COUNT(*) AS count, SUM(amount_minor) AS revenue_minor, currency
                 FROM portal_business_sales WHERE user_id = ? GROUP BY idea_id`,
                req.portalUser.id,
            ),
            all(
                'SELECT id, idea_id, draft_json, created_at FROM portal_social_drafts WHERE user_id = ? ORDER BY id DESC',
                req.portalUser.id,
            ),
            all(
                'SELECT id, idea_id, benchmark_json, created_at FROM portal_market_benchmark_snapshots WHERE user_id = ? ORDER BY id DESC',
                req.portalUser.id,
            ),
        ]);
        await transaction(async tx => {
            for (const row of rows) {
                await ensureIdeaValidationActions(tx, row.id, req.portalUser.id, JSON.parse(row.idea_json));
            }
        });
        const actionRows = await all(
            `SELECT id, idea_id, action_text, position, status, due_date, result_note, created_at, updated_at
             FROM portal_idea_actions WHERE user_id = ? ORDER BY idea_id DESC, position`,
            req.portalUser.id,
        );
        const salesByIdea = new Map(salesRows.map(row => {
            const currency = row.currency;
            const scale = getCurrencyScale(currency);
            return [row.idea_id, {
                count: row.count,
                revenue: scale ? fromMinorUnits(row.revenue_minor, scale) : null,
                currency,
            }];
        }));
        const socialDraftsByIdea = new Map();
        for (const row of socialDraftRows) {
            const drafts = socialDraftsByIdea.get(row.idea_id) || [];
            drafts.push({ id: row.id, ...JSON.parse(row.draft_json), createdAt: row.created_at });
            socialDraftsByIdea.set(row.idea_id, drafts);
        }
        const benchmarksByIdea = new Map();
        for (const row of benchmarkRows) {
            const snapshots = benchmarksByIdea.get(row.idea_id) || [];
            snapshots.push({ id: row.id, ...JSON.parse(row.benchmark_json), createdAt: row.created_at });
            benchmarksByIdea.set(row.idea_id, snapshots);
        }
        const actionsByIdea = new Map();
        for (const row of actionRows) {
            const actions = actionsByIdea.get(row.idea_id) || [];
            actions.push({
                id: row.id,
                actionText: row.action_text,
                position: row.position,
                status: row.status,
                dueDate: row.due_date,
                resultNote: row.result_note,
                createdAt: row.created_at,
                updatedAt: row.updated_at,
            });
            actionsByIdea.set(row.idea_id, actions);
        }
        res.json({ ideas: rows.map(row => ({
            id: row.id,
            input: JSON.parse(row.input_json),
            idea: JSON.parse(row.idea_json),
            createdAt: row.created_at,
            salesSummary: salesByIdea.get(row.id) || {
                count: 0,
                revenue: 0,
                currency: JSON.parse(row.idea_json).commercialCase?.currency || null,
            },
            socialDrafts: socialDraftsByIdea.get(row.id) || [],
            marketBenchmarks: benchmarksByIdea.get(row.id) || [],
            validationActions: actionsByIdea.get(row.id) || [],
        })) });
    } catch (error) {
        next(error);
    }
});

app.patch('/api/ideas/:ideaId/actions/:actionId', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    const actionId = Number(req.params.actionId);
    const { status, dueDate, resultNote } = req.body || {};
    const normalizedDueDate = dueDate === '' || dueDate === null ? null : dueDate;
    const validDueDate = normalizedDueDate === null
        || (typeof normalizedDueDate === 'string'
            && /^\d{4}-\d{2}-\d{2}$/.test(normalizedDueDate)
            && !Number.isNaN(Date.parse(`${normalizedDueDate}T00:00:00.000Z`))
            && new Date(`${normalizedDueDate}T00:00:00.000Z`).toISOString().slice(0, 10) === normalizedDueDate);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1
        || !Number.isSafeInteger(actionId) || actionId < 1
        || !['todo', 'in_progress', 'done'].includes(status)
        || !validDueDate
        || typeof resultNote !== 'string' || resultNote.trim().length > 500) {
        res.status(400).json({ error: 'Status, Fälligkeitsdatum oder Ergebnisnotiz ist ungültig. Notizen dürfen höchstens 500 Zeichen enthalten.' });
        return;
    }
    try {
        const updatedAt = Date.now();
        const result = await run(
            `UPDATE portal_idea_actions
             SET status = ?, due_date = ?, result_note = ?, updated_at = ?
             WHERE id = ? AND idea_id = ? AND user_id = ?
               AND EXISTS (SELECT 1 FROM portal_ideas WHERE id = ? AND user_id = ?)`,
            status, normalizedDueDate, resultNote.trim(), updatedAt,
            actionId, ideaId, req.portalUser.id, ideaId, req.portalUser.id,
        );
        if (!result.changes) {
            res.status(404).json({ error: 'Validierungsschritt nicht gefunden.' });
            return;
        }
        const action = await get(
            `SELECT id, action_text AS actionText, position, status, due_date AS dueDate,
                    result_note AS resultNote, created_at AS createdAt, updated_at AS updatedAt
             FROM portal_idea_actions WHERE id = ? AND idea_id = ? AND user_id = ?`,
            actionId, ideaId, req.portalUser.id,
        );
        res.json({ action });
    } catch (error) {
        next(error);
    }
});

app.post('/api/ideas/:ideaId/market-benchmarks', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1 || req.body?.shareMarketContext !== true) {
        res.status(400).json({ error: 'Gib eine gültige Ideen-ID an und bestätige ausdrücklich die Weitergabe von Land und Branche.' });
        return;
    }
    try {
        const row = await get(
            'SELECT input_json FROM portal_ideas WHERE id = ? AND user_id = ?',
            ideaId, req.portalUser.id,
        );
        if (!row) {
            res.status(404).json({ error: 'Idee nicht gefunden.' });
            return;
        }
        const input = JSON.parse(row.input_json);
        let snapshot;
        try {
            snapshot = await fetchMarketBenchmarks(input.marketCountry, input.industry);
        } catch (error) {
            if (error.statusCode === 503 || error.statusCode === 502) {
                res.status(error.statusCode).json({ error: error.message });
                return;
            }
            logPortalError(error, req, req.portalUser.id);
            res.status(502).json({ error: 'Marktdaten konnten beim Anbieter nicht abgerufen werden.' });
            return;
        }
        const createdAt = Date.now();
        const inserted = await transaction(async tx => {
            const ownedIdea = await tx.get(
                'SELECT id FROM portal_ideas WHERE id = ? AND user_id = ?',
                ideaId, req.portalUser.id,
            );
            if (!ownedIdea) return null;
            return tx.run(
                'INSERT INTO portal_market_benchmark_snapshots(idea_id, user_id, country, industry, source, source_url, as_of, benchmark_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                ideaId, req.portalUser.id, input.marketCountry, input.industry,
                snapshot.source, snapshot.sourceUrl, snapshot.asOf, JSON.stringify(snapshot), createdAt,
            );
        });
        if (!inserted) {
            res.status(404).json({ error: 'Idee nicht gefunden.' });
            return;
        }
        res.status(201).json({ benchmark: { id: inserted.lastID, ...snapshot, createdAt } });
    } catch (error) {
        next(error);
    }
});

app.get('/api/ideas/:ideaId/social-drafts', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1) {
        res.status(400).json({ error: 'Ungültige Ideen-ID.' });
        return;
    }
    try {
        const rows = await all(
            'SELECT id, draft_json, created_at FROM portal_social_drafts WHERE idea_id = ? AND user_id = ? ORDER BY id DESC LIMIT 30',
            ideaId, req.portalUser.id,
        );
        const idea = await get('SELECT id FROM portal_ideas WHERE id = ? AND user_id = ?', ideaId, req.portalUser.id);
        if (!idea) {
            res.status(404).json({ error: 'Idee nicht gefunden.' });
            return;
        }
        res.json({
            drafts: rows.map(row => ({ id: row.id, ...JSON.parse(row.draft_json), createdAt: row.created_at })),
        });
    } catch (error) {
        next(error);
    }
});

app.post(
    '/api/ideas/:ideaId/social-drafts',
    requireUser,
    (req, res, next) => {
        const ideaId = Number(req.params.ideaId);
        const platforms = normalizeSocialPlatforms(req.body?.platforms);
        if (!Number.isSafeInteger(ideaId) || ideaId < 1 || !platforms) {
            res.status(400).json({ error: 'Wähle für eine gültige Idee ein bis drei unterstützte Social-Media-Plattformen aus.' });
            return;
        }
        req.socialDraftInput = { ideaId, platforms };
        next();
    },
    rateLimit('llm-user', llmRateLimit, 15 * 60 * 1000, req => String(req.portalUser.id)),
    rateLimit('llm-ip', llmRateLimit * 3, 15 * 60 * 1000, clientIp),
    async (req, res, next) => {
        const { ideaId, platforms } = req.socialDraftInput;
        try {
            const row = await get(
                'SELECT idea_json FROM portal_ideas WHERE id = ? AND user_id = ?',
                ideaId, req.portalUser.id,
            );
            if (!row) {
                res.status(404).json({ error: 'Idee nicht gefunden.' });
                return;
            }
            const generated = await generateLocalOutput(
                { ideaId, platforms, idea: JSON.parse(row.idea_json) },
                input => generateSocialDrafts(input.idea, input.platforms),
            );
            const createdAt = Date.now();
            const drafts = await transaction(async tx => {
                const ownedIdea = await tx.get(
                    'SELECT id FROM portal_ideas WHERE id = ? AND user_id = ?',
                    ideaId, req.portalUser.id,
                );
                if (!ownedIdea) return null;
                const saved = [];
                for (const draft of generated) {
                    const inserted = await tx.run(
                        'INSERT INTO portal_social_drafts(idea_id, user_id, draft_json, created_at) VALUES (?, ?, ?, ?)',
                        ideaId, req.portalUser.id, JSON.stringify(draft), createdAt,
                    );
                    saved.push({ id: inserted.lastID, ...draft, createdAt });
                }
                return saved;
            });
            if (!drafts) {
                res.status(404).json({ error: 'Idee nicht gefunden.' });
                return;
            }
            res.status(201).json({ drafts });
        } catch (error) {
            logPortalError(error, req, req.portalUser.id);
            if (error.status || error.statusCode) console.error('[Portal] Social-Draft-Generierung fehlgeschlagen:', {
                status: error.status || error.statusCode,
                code: error.code || null,
                message: error.message,
            });
            res.status(error.statusCode || (error.status ? 502 : 500)).json({
                error: error.statusCode === 429
                    ? error.message
                    : error.status || error.statusCode
                        ? 'Die lokalen Social-Vorlagen konnten gerade nicht erstellt werden. Bitte versuche es erneut.'
                        : 'Die Social-Entwürfe konnten nicht gespeichert werden.',
            });
        }
    },
);

app.delete('/api/ideas/:ideaId/social-drafts/:draftId', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    const draftId = Number(req.params.draftId);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1 || !Number.isSafeInteger(draftId) || draftId < 1) {
        res.status(400).json({ error: 'Ungültige Ideen- oder Entwurfs-ID.' });
        return;
    }
    try {
        const deleted = await run(
            'DELETE FROM portal_social_drafts WHERE id = ? AND idea_id = ? AND user_id = ?',
            draftId, ideaId, req.portalUser.id,
        );
        if (!deleted.changes) {
            res.status(404).json({ error: 'Social-Entwurf nicht gefunden.' });
            return;
        }
        res.status(204).end();
    } catch (error) {
        next(error);
    }
});

app.post('/api/ideas/:ideaId/social-drafts/:draftId/approve', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    const draftId = Number(req.params.draftId);
    const scheduledAt = typeof req.body?.scheduledAt === 'string' ? Date.parse(req.body.scheduledAt) : NaN;
    if (!Number.isSafeInteger(ideaId) || ideaId < 1 || !Number.isSafeInteger(draftId) || draftId < 1
        || !Number.isFinite(scheduledAt) || scheduledAt < Date.now() + 60_000
        || scheduledAt > Date.now() + 365 * 24 * 60 * 60 * 1000) {
        res.status(400).json({ error: 'Wähle einen Veröffentlichungszeitpunkt mindestens eine Minute in der Zukunft und innerhalb des nächsten Jahres.' });
        return;
    }
    try {
        const draft = await transaction(async tx => {
            const existing = await tx.get(
                'SELECT draft_json, status, created_at FROM portal_social_drafts WHERE id = ? AND idea_id = ? AND user_id = ?',
                draftId, ideaId, req.portalUser.id,
            );
            if (!existing) return { notFound: true };
            if (existing.status !== 'draft') return { conflict: true };
            const approvedAt = Date.now();
            const nextDraft = {
                ...JSON.parse(existing.draft_json),
                status: 'approved',
                approvalRequired: false,
                approvedByUserId: req.portalUser.id,
                approvedAt,
                scheduledAt: new Date(scheduledAt).toISOString(),
                publicationState: 'awaiting_oauth_integration',
            };
            await tx.run(
                'UPDATE portal_social_drafts SET draft_json = ?, status = ?, scheduled_at = ?, approved_at = ?, approved_by_user_id = ? WHERE id = ? AND idea_id = ? AND user_id = ? AND status = ?',
                JSON.stringify(nextDraft), 'approved', nextDraft.scheduledAt, approvedAt, req.portalUser.id,
                draftId, ideaId, req.portalUser.id, 'draft',
            );
            return { id: draftId, ...nextDraft, createdAt: existing.created_at };
        });
        if (draft.notFound) {
            res.status(404).json({ error: 'Social-Entwurf nicht gefunden.' });
            return;
        }
        if (draft.conflict) {
            res.status(409).json({ error: 'Dieser Entwurf wurde bereits freigegeben oder geändert.' });
            return;
        }
        res.json({ draft });
    } catch (error) {
        next(error);
    }
});

app.get('/api/ideas/:ideaId/sales', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1) {
        res.status(400).json({ error: 'Ungültige Ideen-ID.' });
        return;
    }
    try {
        const idea = await get(
            'SELECT idea_json FROM portal_ideas WHERE id = ? AND user_id = ?',
            ideaId, req.portalUser.id,
        );
        if (!idea) {
            res.status(404).json({ error: 'Idee nicht gefunden.' });
            return;
        }
        const rows = await all(
            'SELECT id, amount_minor, currency, created_at FROM portal_business_sales WHERE idea_id = ? AND user_id = ? ORDER BY id DESC LIMIT 50',
            ideaId, req.portalUser.id,
        );
        const currency = JSON.parse(idea.idea_json).commercialCase?.currency || 'EUR';
        const summary = await get(
            'SELECT COUNT(*) AS count, SUM(amount_minor) AS revenue_minor FROM portal_business_sales WHERE idea_id = ? AND user_id = ?',
            ideaId, req.portalUser.id,
        );
        const scale = getCurrencyScale(currency);
        res.json({
            sales: rows.map(row => ({
                id: row.id,
                amount: fromMinorUnits(row.amount_minor, getCurrencyScale(row.currency)),
                currency: row.currency,
                createdAt: row.created_at,
            })),
            salesSummary: {
                count: summary.count,
                revenue: fromMinorUnits(summary.revenue_minor || 0, scale),
                currency,
            },
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/ideas/:ideaId/sales', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    const amount = parseAmount(req.body?.amount);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1 || amount === null || amount <= 0 || amount > 10_000_000) {
        res.status(400).json({ error: 'Bitte gib eine gültige Ideen-ID und einen Umsatz zwischen 0 und 10.000.000 ein.' });
        return;
    }
    try {
        const result = await transaction(async tx => {
            const row = await tx.get(
                'SELECT idea_json FROM portal_ideas WHERE id = ? AND user_id = ?',
                ideaId, req.portalUser.id,
            );
            if (!row) return { notFound: true };
            const businessCase = JSON.parse(row.idea_json).commercialCase;
            const currency = businessCase?.currency;
            const scale = getCurrencyScale(currency);
            if (!scale) return { invalidCurrency: true };
            const amountMinor = toMinorUnits(amount, scale);
            if (!amountMinor || amountMinor <= 0) {
                return { invalidAmount: true };
            }
            const inserted = await tx.run(
                'INSERT INTO portal_business_sales(idea_id, user_id, amount_minor, currency, created_at) VALUES (?, ?, ?, ?, ?)',
                ideaId, req.portalUser.id, amountMinor, currency, Date.now(),
            );
            const summary = await tx.get(
                'SELECT COUNT(*) AS count, SUM(amount_minor) AS revenue_minor FROM portal_business_sales WHERE idea_id = ? AND user_id = ?',
                ideaId, req.portalUser.id,
            );
            return {
                sale: {
                    id: inserted.lastID,
                    amount: fromMinorUnits(amountMinor, scale),
                    currency,
                    createdAt: Date.now(),
                },
                salesSummary: {
                    count: summary.count,
                    revenue: fromMinorUnits(summary.revenue_minor, scale),
                    currency,
                },
            };
        });
        if (result.notFound) {
            res.status(404).json({ error: 'Idee nicht gefunden.' });
            return;
        }
        if (result.invalidCurrency) {
            res.status(409).json({ error: 'Die Geschäftsidee enthält keine gültige Währung. Bitte erstelle einen neuen Entwurf.' });
            return;
        }
        if (result.invalidAmount) {
            res.status(400).json({ error: 'Der Betrag ist für die Währung zu klein oder ungültig.' });
            return;
        }
        res.status(201).json({ sale: result.sale, salesSummary: result.salesSummary });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/ideas/:ideaId/sales/:saleId', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    const saleId = Number(req.params.saleId);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1 || !Number.isSafeInteger(saleId) || saleId < 1) {
        res.status(400).json({ error: 'Ungültige Ideen- oder Umsatz-ID.' });
        return;
    }
    try {
        const result = await run(
            `DELETE FROM portal_business_sales
             WHERE id = ? AND idea_id = ? AND user_id = ?
               AND EXISTS (SELECT 1 FROM portal_ideas WHERE id = ? AND user_id = ?)`,
            saleId, ideaId, req.portalUser.id, ideaId, req.portalUser.id,
        );
        if (!result.changes) {
            res.status(404).json({ error: 'Umsatzeintrag nicht gefunden.' });
            return;
        }
        res.status(204).end();
    } catch (error) {
        next(error);
    }
});

app.put('/api/ideas/:ideaId', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    const { title, summary, businessModel, firstSteps } = req.body || {};
    if (!Number.isSafeInteger(ideaId) || ideaId < 1
        || typeof title !== 'string' || !title.trim() || title.trim().length > 120
        || typeof summary !== 'string' || !summary.trim() || summary.trim().length > 1200
        || typeof businessModel !== 'string' || !businessModel.trim() || businessModel.trim().length > 500
        || !isStringList(firstSteps, 3, 5, 300)) {
        res.status(400).json({ error: 'Der Ideenentwurf enthält ungültige oder zu lange Felder.' });
        return;
    }
    try {
        const row = await get(
            'SELECT idea_json FROM portal_ideas WHERE id = ? AND user_id = ?',
            ideaId, req.portalUser.id,
        );
        if (!row) {
            res.status(404).json({ error: 'Idee nicht gefunden.' });
            return;
        }
        const idea = JSON.parse(row.idea_json);
        const updatedIdea = {
            ...idea,
            title: title.trim(),
            summary: summary.trim(),
            businessModel: businessModel.trim(),
            firstSteps: firstSteps.map(step => step.trim()),
        };
        await run(
            'UPDATE portal_ideas SET idea_json = ? WHERE id = ? AND user_id = ?',
            JSON.stringify(updatedIdea), ideaId, req.portalUser.id,
        );
        res.json({ idea: { id: ideaId, idea: updatedIdea } });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/ideas/:ideaId', requireUser, async (req, res, next) => {
    const ideaId = Number(req.params.ideaId);
    if (!Number.isSafeInteger(ideaId) || ideaId < 1) {
        res.status(400).json({ error: 'Ungültige Ideen-ID.' });
        return;
    }
    try {
        const deleted = await transaction(async tx => {
            const existing = await tx.get(
                'SELECT id FROM portal_ideas WHERE id = ? AND user_id = ?',
                ideaId, req.portalUser.id,
            );
            if (!existing) return false;
            await tx.run('DELETE FROM portal_business_sales WHERE idea_id = ? AND user_id = ?', ideaId, req.portalUser.id);
            await tx.run('DELETE FROM portal_ideas WHERE id = ? AND user_id = ?', ideaId, req.portalUser.id);
            return true;
        });
        if (!deleted) {
            res.status(404).json({ error: 'Idee nicht gefunden.' });
            return;
        }
        res.status(204).end();
    } catch (error) {
        next(error);
    }
});

app.post('/api/first-income/blueprint', requireUser, async (req, res, next) => {
    try {
        const blueprint = buildFirstIncomeBlueprint(req.body);
        await rememberUserValue(req.portalUser.id, 'first_income', 'experience', String(req.body?.experience || '').slice(0, 300), 1);
        await rememberUserValue(req.portalUser.id, 'first_income', 'interests', String(req.body?.interests || '').slice(0, 300), 1);
        res.status(201).json({ blueprint });
    } catch (error) {
        if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
        next(error);
    }
});

async function storeGeneratedIdea(userId, input, idea) {
    const storedInput = {
        topic: input.topic,
        audience: input.audience,
        strengths: input.strengths,
        marketCountry: input.marketCountry,
        currency: input.currency,
        industry: input.industry,
        unitPrice: fromMinorUnits(input.unitPriceMinor, getCurrencyScale(input.currency)),
        expectedMonthlySales: input.expectedMonthlySales,
        variableCostPerSale: fromMinorUnits(input.variableCostPerSaleMinor, getCurrencyScale(input.currency)),
        monthlyFixedCosts: fromMinorUnits(input.monthlyFixedCostsMinor, getCurrencyScale(input.currency)),
    };
    const createdAt = Date.now();
    const result = await transaction(async tx => {
        const inserted = await tx.run(
            'INSERT INTO portal_ideas(user_id, input_json, idea_json, created_at) VALUES (?, ?, ?, ?)',
            userId, JSON.stringify(storedInput), JSON.stringify(idea), createdAt,
        );
        await ensureIdeaValidationActions(tx, inserted.lastID, userId, idea);
        const validationActions = await tx.all(
            `SELECT id, action_text AS actionText, position, status, due_date AS dueDate,
                    result_note AS resultNote, created_at AS createdAt, updated_at AS updatedAt
             FROM portal_idea_actions WHERE idea_id = ? AND user_id = ? ORDER BY position`,
            inserted.lastID, userId,
        );
        return { id: inserted.lastID, validationActions };
    });
    await Promise.all([
        rememberUserValue(userId, 'form', 'topic', storedInput.topic, 1),
        rememberUserValue(userId, 'form', 'audience', storedInput.audience, 1),
        rememberUserValue(userId, 'form', 'marketCountry', storedInput.marketCountry, 1),
        rememberUserValue(userId, 'form', 'industry', storedInput.industry, 1),
    ]);
    return {
        id: result.id,
        input: storedInput,
        idea,
        createdAt,
        salesSummary: { count: 0, revenue: 0, currency: input.currency },
        validationActions: result.validationActions,
    };
}

app.post(
    '/api/ideas/generate',
    requireUser,
    (req, res, next) => {
        const input = normalizeIdeaInput(req.body);
        if (!input) {
            res.status(400).json({
                error: 'Thema, Branche, Zielmarkt, ISO-Währung, Preis, erwartete Monatsverkäufe sowie variable und monatliche Fixkosten müssen gültig sein.',
            });
            return;
        }
        req.normalizedIdeaInput = input;
        next();
    },
    rateLimit('llm-user', llmRateLimit, 15 * 60 * 1000, req => String(req.portalUser.id)),
    rateLimit('llm-ip', llmRateLimit * 3, 15 * 60 * 1000, clientIp),
    async (req, res, next) => {
    const input = req.normalizedIdeaInput;

    let idea;
    try {
        idea = await generateLocalOutput(input, generateIdea);
    } catch (error) {
        logPortalError(error, req, req.portalUser.id);
        console.error('[Portal] Lokale Ideengenerierung fehlgeschlagen:', {
            status: error.status || null,
            code: error.code || null,
            message: error.message,
        });
        res.status(error.statusCode || 502).json({
            error: error.statusCode === 429
                ? error.message
                : 'Die lokale Ideenvorlage konnte gerade nicht erstellt werden. Bitte versuche es erneut.',
        });
        return;
    }
    try {
        const savedIdea = await storeGeneratedIdea(req.portalUser.id, input, idea);
        res.status(201).json({ idea: savedIdea });
    } catch (error) {
        next(error);
    }
    },
);

app.get('/api/workflows', requireUser, async (req, res, next) => {
    try {
        const rows = await all(
            'SELECT id, input_json, workflow_json, created_at FROM portal_workflows WHERE user_id = ? ORDER BY id DESC LIMIT 50',
            req.portalUser.id,
        );
        res.json({
            workflows: rows.map(row => ({
                id: row.id,
                input: JSON.parse(row.input_json),
                workflow: JSON.parse(row.workflow_json),
                createdAt: row.created_at,
            })),
        });
    } catch (error) {
        next(error);
    }
});

app.put('/api/workflows/:workflowId', requireUser, async (req, res, next) => {
    const workflowId = Number(req.params.workflowId);
    const { title, summary, steps, successMetric, approvalBoundary } = req.body || {};
    if (!Number.isSafeInteger(workflowId) || workflowId < 1
        || typeof title !== 'string' || !title.trim() || title.trim().length > 120
        || typeof summary !== 'string' || !summary.trim() || summary.trim().length > 1200
        || !isStringList(steps, 3, 7, 300)
        || typeof successMetric !== 'string' || !successMetric.trim() || successMetric.trim().length > 300
        || typeof approvalBoundary !== 'string' || !approvalBoundary.trim() || approvalBoundary.trim().length > 300) {
        res.status(400).json({ error: 'Der Workflow enthält ungültige oder zu lange Felder.' });
        return;
    }
    try {
        const existing = await get(
            'SELECT workflow_json FROM portal_workflows WHERE id = ? AND user_id = ?',
            workflowId, req.portalUser.id,
        );
        if (!existing) {
            res.status(404).json({ error: 'Workflow nicht gefunden.' });
            return;
        }
        const updatedWorkflow = {
            ...JSON.parse(existing.workflow_json),
            title: title.trim(),
            summary: summary.trim(),
            steps: steps.map(step => step.trim()),
            successMetric: successMetric.trim(),
            approvalBoundary: approvalBoundary.trim(),
        };
        await run(
            'UPDATE portal_workflows SET workflow_json = ? WHERE id = ? AND user_id = ?',
            JSON.stringify(updatedWorkflow), workflowId, req.portalUser.id,
        );
        res.json({ workflow: { id: workflowId, workflow: updatedWorkflow } });
    } catch (error) {
        next(error);
    }
});

app.delete('/api/workflows/:workflowId', requireUser, async (req, res, next) => {
    const workflowId = Number(req.params.workflowId);
    if (!Number.isSafeInteger(workflowId) || workflowId < 1) {
        res.status(400).json({ error: 'Ungültige Workflow-ID.' });
        return;
    }
    try {
        const result = await run(
            'DELETE FROM portal_workflows WHERE id = ? AND user_id = ?',
            workflowId, req.portalUser.id,
        );
        if (!result.changes) {
            res.status(404).json({ error: 'Workflow nicht gefunden.' });
            return;
        }
        res.status(204).end();
    } catch (error) {
        next(error);
    }
});

async function requirePremiumUser(req, res, next) {
    try {
        if (!await userHasProductScope(req.portalUser.id, 'portal:workflow')) {
            res.status(403).json({
                error: 'Der Workflow-Generator benötigt den separaten Portal-Premium-Entitlement.',
                code: 'PORTAL_PREMIUM_REQUIRED',
            });
            return;
        }
        next();
    } catch (error) {
        next(error);
    }
}

app.post(
    '/api/workflows/generate',
    requireUser,
    requirePremiumUser,
    rateLimit('llm-user', llmRateLimit, 15 * 60 * 1000, req => String(req.portalUser.id)),
    rateLimit('llm-ip', llmRateLimit * 3, 15 * 60 * 1000, clientIp),
    async (req, res, next) => {
    const input = normalizeWorkflowInput(req.body);
    if (!input) {
        res.status(400).json({ error: 'Ziel muss 3 bis 300 Zeichen lang sein; Zielgruppe und Rahmenbedingungen duerfen maximal 120 bzw. 300 Zeichen enthalten.' });
        return;
    }
    let workflow;
    try {
        workflow = await generateLocalOutput(input, generateWorkflow);
    } catch (error) {
        logPortalError(error, req, req.portalUser.id);
        console.error('[Portal] Lokale Workflowgenerierung fehlgeschlagen:', {
            status: error.status || null,
            code: error.code || null,
            message: error.message,
        });
        res.status(error.statusCode || 502).json({
            error: error.statusCode === 429
                ? error.message
                : 'Die lokale Workflowvorlage konnte gerade nicht erstellt werden. Bitte versuche es erneut.',
        });
        return;
    }
    try {
        const createdAt = Date.now();
        const result = await run(
            'INSERT INTO portal_workflows(user_id, input_json, workflow_json, created_at) VALUES (?, ?, ?, ?)',
            req.portalUser.id, JSON.stringify(input), JSON.stringify(workflow), createdAt,
        );
        await Promise.all([
            rememberUserValue(req.portalUser.id, 'form', 'workflow-goal', input.goal, 1),
            rememberUserValue(req.portalUser.id, 'form', 'workflow-audience', input.audience, 1),
            rememberUserValue(req.portalUser.id, 'form', 'workflow-constraints', input.constraints, 1),
        ]);
        res.status(201).json({ workflow: { id: result.lastID, input, workflow, createdAt } });
    } catch (error) {
        next(error);
    }
    },
);

app.get('/api/usage', requireUser, async (req, res, next) => {
    try {
        const monthKey = new Date().toISOString().slice(0, 7);
        const tokenLimit = await monthlyTokenLimitForUser(req.portalUser.id);
        const usage = await get(
            'SELECT used_tokens, reserved_tokens FROM portal_usage WHERE user_id = ? AND month_key = ?',
            req.portalUser.id, monthKey,
        );
        const usedTokens = usage?.used_tokens || 0;
        res.json({
            month: monthKey,
            usedTokens,
            limitTokens: tokenLimit,
            remainingTokens: Math.max(0, tokenLimit - usedTokens - (usage?.reserved_tokens || 0)),
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/products', (_req, res, next) => {
    try {
        const configuration = getPortalStripeConfiguration();
        res.json({
            checkoutReady: configuration.checkoutReady,
            products: configuration.products.map(({
                id, name, description, unitAmountCents, currency, recurringInterval,
                productDomain, stripeProductId, stripePriceId, entitlements, scopes, usageMeters,
            }) => ({
                id, name, description, unitAmountCents, currency, recurringInterval,
                productDomain, stripeProductId, stripePriceId, entitlements, scopes, usageMeters,
            })),
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/create-checkout-session', requireUser, async (req, res, next) => {
    if (!stripe) {
        res.status(503).json({ error: 'Stripe ist nicht konfiguriert.' });
        return;
    }
    let configuration;
    let baseUrl;
    try {
        configuration = getPortalStripeConfiguration();
        baseUrl = getPublicBaseUrl();
    } catch (error) {
        next(error);
        return;
    }
    if (!configuration.checkoutReady) {
        res.status(503).json({ error: 'Der Checkout ist noch nicht vollstaendig konfiguriert.' });
        return;
    }
    const product = configuration.products.find(item => item.id === req.body?.productId);
    if (!product) {
        res.status(400).json({ error: 'Bitte wähle ein gültiges Produkt aus dem konfigurierten Katalog.' });
        return;
    }
    try {
        if (product.stripePriceId) {
            const remotePrice = await stripe.prices.retrieve(product.stripePriceId);
            const recurringIntervalMatches = remotePrice.recurring?.interval === product.recurringInterval;
            const remoteProductId = stripeObjectId(remotePrice.product);
            if (!remotePrice.active
                || remoteProductId !== product.stripeProductId
                || remotePrice.currency !== product.currency
                || remotePrice.unit_amount !== product.unitAmountCents
                || !recurringIntervalMatches) {
                res.status(503).json({
                    error: 'Die konfigurierte Stripe-Price-ID stimmt nicht mit Produkt, Betrag oder Abrechnungsintervall überein.',
                    code: 'STRIPE_PRICE_CONFIGURATION_MISMATCH',
                });
                return;
            }
        }
        const session = await stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            line_items: [{
                ...(product.stripePriceId ? { price: product.stripePriceId } : { price_data: {
                    currency: product.currency,
                    product_data: {
                        name: product.name,
                        ...(product.description ? { description: product.description } : {}),
                    },
                    unit_amount: product.unitAmountCents,
                    ...(product.recurringInterval ? { recurring: { interval: product.recurringInterval } } : {}),
                } }),
                quantity: 1,
            }],
            mode: product.recurringInterval ? 'subscription' : 'payment',
            customer_email: req.portalUser.email,
            client_reference_id: String(req.portalUser.id),
            success_url: `${baseUrl}/dashboard?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${baseUrl}/dashboard?checkout=cancelled`,
            metadata: {
                productId: product.id,
                portalUserId: String(req.portalUser.id),
                ...(product.stripeProductId ? { stripeProductId: product.stripeProductId } : {}),
                ...(product.stripePriceId ? { stripePriceId: product.stripePriceId } : {}),
            },
            ...(product.recurringInterval ? {
                subscription_data: {
                    metadata: {
                        productId: product.id,
                        portalUserId: String(req.portalUser.id),
                        ...(product.stripeProductId ? { stripeProductId: product.stripeProductId } : {}),
                        ...(product.stripePriceId ? { stripePriceId: product.stripePriceId } : {}),
                    },
                },
            } : {}),
        });
        if (!session.url) {
            res.status(502).json({ error: 'Stripe hat keine Checkout-URL zurückgegeben.' });
            return;
        }
        const attribution = await get(
            `SELECT source, medium, campaign, variant FROM portal_funnel_events
             WHERE user_id = ? AND event_type = 'registration_started'
             ORDER BY created_at DESC LIMIT 1`,
            req.portalUser.id,
        );
        await recordFunnelEvent(req, 'checkout_started', attribution || campaignContext(req));
        res.json({ url: session.url });
    } catch (error) {
        logPortalError(error, req, req.portalUser.id);
        console.error('[Portal] Stripe-Checkout konnte nicht erstellt werden:', {
            type: error.type || null,
            code: error.code || null,
            statusCode: error.statusCode || null,
            requestId: error.requestId || null,
        });
        res.status(502).json({ error: 'Die Checkout-Sitzung konnte nicht erstellt werden.' });
    }
});

app.get('/api/billing/entitlements', requireUser, async (req, res, next) => {
    try {
        const rows = await all(
            `SELECT product_id AS productId, activated_at AS activatedAt
             FROM portal_access_grants WHERE user_id = ? AND revoked_at IS NULL
             UNION ALL
             SELECT product_id AS productId, activated_at AS activatedAt
             FROM portal_entitlements
             WHERE user_id = ? AND NOT EXISTS (
                 SELECT 1 FROM portal_access_grants
                 WHERE user_id = portal_entitlements.user_id
                   AND product_id = portal_entitlements.product_id
             )`,
            req.portalUser.id, req.portalUser.id,
        );
        const products = getStripeProducts();
        res.json({
            entitlements: rows.map(row => ({
                productId: row.productId,
                name: products.find(product => product.id === row.productId)?.name || row.productId,
                activatedAt: row.activatedAt,
                productDomain: products.find(product => product.id === row.productId)?.productDomain || 'unclassified',
                entitlements: products.find(product => product.id === row.productId)?.entitlements || [],
                scopes: products.find(product => product.id === row.productId)?.scopes || [],
            })),
            premiumEnabled: rows.some(row =>
                products.find(product => product.id === row.productId)?.scopes.includes('portal:workflow')
            ),
        });
    } catch (error) {
        next(error);
    }
});

const PRODUCT_API_CONTRACTS = Object.freeze({
    agent_firewall: {
        apiVersion: '2026-01',
        scopes: ['firewall:decide', 'firewall:history.read'],
        webhookEvents: ['firewall.decision.allowed', 'firewall.decision.blocked', 'firewall.approval.required'],
        exportFormats: ['json'],
        usageMeters: ['firewall.decisions'],
        externalEffects: false,
    },
    evidence_layer: {
        apiVersion: '2026-01',
        scopes: ['evidence:record.write', 'evidence:record.read', 'evidence:export', 'dispute:package.create'],
        webhookEvents: ['evidence.record.created', 'dispute.package.created', 'evidence.chain.invalid'],
        exportFormats: ['json', 'csv'],
        usageMeters: ['evidence.records', 'evidence.exports', 'dispute.packages'],
        externalEffects: false,
    },
});

app.get('/api/product-contracts', (_req, res) => {
    res.json({
        contracts: PRODUCT_API_CONTRACTS,
        bundle: {
            id: 'trust_suite',
            grants: ['agent_firewall', 'evidence_layer'],
            note: 'Trust Suite ist ein separates optionales Bundle und ersetzt die Einzel-SKUs nicht.',
        },
    });
});

app.post('/api/v1/firewall/decisions', requireUser, requireProductScope('firewall:decide'), async (req, res, next) => {
    try {
        const actionType = String(req.body?.actionType || '').trim();
        const targetUrl = String(req.body?.targetUrl || '').trim();
        const estimatedCostEur = Number(req.body?.estimatedCostEur || 0);
        const risk = String(req.body?.risk || 'medium').toLowerCase();
        if (!/^[a-z][a-z0-9_.:-]{2,80}$/i.test(actionType)
            || !Number.isFinite(estimatedCostEur) || estimatedCostEur < 0
            || !['low', 'medium', 'high', 'critical'].includes(risk)) {
            res.status(400).json({ error: 'Ungültige Firewall-Entscheidungsanfrage.' });
            return;
        }
        let targetHost = '';
        try {
            const parsed = new URL(targetUrl);
            if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) throw new Error();
            targetHost = parsed.hostname.toLowerCase();
        } catch {
            res.status(400).json({ error: 'targetUrl muss eine öffentliche HTTPS-URL ohne Zugangsdaten sein.' });
            return;
        }
        const maxActionEur = Number(process.env.PORTAL_FIREWALL_MAX_ACTION_EUR || 100);
        let outcome = 'allowed';
        let reason = 'Policy-vorbereitet; keine externe Aktion wurde ausgeführt.';
        if (estimatedCostEur > maxActionEur) {
            outcome = 'blocked';
            reason = 'Das konfigurierte Kostenlimit wurde überschritten.';
        } else if (risk === 'critical' || estimatedCostEur > Number(process.env.PORTAL_FIREWALL_APPROVAL_THRESHOLD_EUR || 10)) {
            outcome = 'approval_required';
            reason = 'Menschliche Freigabe ist vor einer externen Ausführung erforderlich.';
        }
        const result = await transaction(async tx => {
            const inserted = await tx.run(
                `INSERT INTO portal_firewall_decisions(
                user_id, action_type, target_host, estimated_cost_minor, risk, outcome, reason, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                req.portalUser.id, actionType, targetHost, Math.round(estimatedCostEur * 100), risk, outcome, reason, Date.now(),
            );
            await recordProductUsage(
                req.portalUser.id,
                req.productAuthorization.product,
                'firewall.decisions',
                1,
                tx,
            );
            return inserted;
        });
        res.status(201).json({
            decision: { id: result.lastID, outcome, reason, risk, externalActionExecuted: false },
            productDomain: 'agent_firewall',
            webhookEvent: outcome === 'approval_required'
                ? 'firewall.approval.required'
                : `firewall.decision.${outcome}`,
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/v1/firewall/decisions', requireUser, requireProductScope('firewall:history.read'), async (req, res, next) => {
    try {
        const decisions = await all(
            `SELECT id, action_type AS actionType, target_host AS targetHost, estimated_cost_minor AS estimatedCostMinor,
                    risk, outcome, reason, created_at AS createdAt
             FROM portal_firewall_decisions WHERE user_id = ? ORDER BY id DESC LIMIT 100`,
            req.portalUser.id,
        );
        res.json({ decisions, externalActionExecuted: false });
    } catch (error) {
        next(error);
    }
});

async function verifyEvidenceChainForUser(userId) {
    const records = await all(
        `SELECT id, record_type AS recordType, summary, payload_json AS payloadJson,
                previous_hash AS previousHash, record_hash AS recordHash, created_at AS createdAt
         FROM portal_evidence_records WHERE user_id = ? ORDER BY id`,
        userId,
    );
    let previousHash = '0'.repeat(64);
    const valid = records.every(record => {
        const canonical = JSON.stringify({
            payload: JSON.parse(record.payloadJson),
            createdAt: record.createdAt,
            previousHash,
            recordType: record.recordType,
            summary: record.summary,
            userId,
        });
        const expectedHash = crypto.createHash('sha256').update(canonical).digest('hex');
        const currentValid = record.previousHash === previousHash && record.recordHash === expectedHash;
        previousHash = record.recordHash;
        return currentValid;
    });
    return { records, valid };
}

function evidenceCsvCell(value) {
    const text = String(value ?? '');
    const safeText = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return `"${safeText.replaceAll('"', '""')}"`;
}

app.post('/api/v1/evidence/records', requireUser, requireProductScope('evidence:record.write'), async (req, res, next) => {
    try {
        const recordType = String(req.body?.recordType || '').trim();
        const summary = String(req.body?.summary || '').trim();
        const payload = req.body?.payload;
        const payloadJson = JSON.stringify(payload ?? {});
        if (!/^[a-z][a-z0-9_.:-]{2,60}$/i.test(recordType)
            || !summary || summary.length > 500
            || Buffer.byteLength(payloadJson) > 16_384) {
            res.status(400).json({ error: 'Evidenztyp, Zusammenfassung oder Payload sind ungültig.' });
            return;
        }
        const created = await transaction(async tx => {
            const last = await tx.get(
                'SELECT record_hash AS recordHash FROM portal_evidence_records WHERE user_id = ? ORDER BY id DESC LIMIT 1',
                req.portalUser.id,
            );
            const previousHash = last?.recordHash || '0'.repeat(64);
            const now = Date.now();
            const canonical = JSON.stringify({
                payload: payload ?? {},
                createdAt: now,
                previousHash,
                recordType,
                summary,
                userId: req.portalUser.id,
            });
            const recordHash = crypto.createHash('sha256').update(canonical).digest('hex');
            const inserted = await tx.run(
                `INSERT INTO portal_evidence_records(
                    user_id, record_type, summary, payload_json, previous_hash, record_hash, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                req.portalUser.id, recordType, summary, payloadJson, previousHash, recordHash, now,
            );
            await recordProductUsage(
                req.portalUser.id,
                req.productAuthorization.product,
                'evidence.records',
                1,
                tx,
            );
            return { id: inserted.lastID, previousHash, recordHash, createdAt: now };
        });
        res.status(201).json({
            record: { ...created, recordType, summary },
            webhookEvent: 'evidence.record.created',
            externalActionExecuted: false,
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/v1/evidence/records', requireUser, requireProductScope('evidence:record.read'), async (req, res, next) => {
    try {
        const { records, valid } = await verifyEvidenceChainForUser(req.portalUser.id);
        res.json({ records, chainValid: valid, webhookEvent: valid ? null : 'evidence.chain.invalid' });
    } catch (error) {
        next(error);
    }
});

app.get('/api/v1/evidence/export', requireUser, requireProductScope('evidence:export'), async (req, res, next) => {
    try {
        const format = String(req.query?.format || 'json').toLowerCase();
        if (!['json', 'csv'].includes(format)) return res.status(400).json({ error: 'Exportformat muss json oder csv sein.' });
        const { records, valid } = await verifyEvidenceChainForUser(req.portalUser.id);
        if (!valid) return res.status(409).json({ error: 'Die Evidenzkette ist ungültig; Export abgebrochen.' });
        await recordProductUsage(req.portalUser.id, req.productAuthorization.product, 'evidence.exports');
        if (format === 'csv') {
            res.attachment('evidence-audit-export.csv').type('text/csv').send([
                'id,recordType,summary,createdAt,previousHash,recordHash',
                ...records.map(record => [
                    evidenceCsvCell(record.id),
                    evidenceCsvCell(record.recordType),
                    evidenceCsvCell(record.summary),
                    evidenceCsvCell(record.createdAt),
                    evidenceCsvCell(record.previousHash),
                    evidenceCsvCell(record.recordHash),
                ].join(',')),
            ].join('\n'));
            return;
        }
        res.json({ contract: 'evidence.audit.export.v1', chainValid: true, records });
    } catch (error) {
        next(error);
    }
});

app.post('/api/v1/dispute/packages', requireUser, requireProductScope('dispute:package.create'), async (req, res, next) => {
    try {
        const { records, valid } = await verifyEvidenceChainForUser(req.portalUser.id);
        if (!valid) return res.status(409).json({ error: 'Die Evidenzkette ist ungültig; Dispute-Paket wurde nicht erstellt.' });
        await recordProductUsage(req.portalUser.id, req.productAuthorization.product, 'dispute.packages');
        res.status(201).json({
            package: {
                contract: 'evidence.dispute-package.v1',
                generatedAt: Date.now(),
                chainValid: true,
                recordCount: records.length,
                records,
            },
            webhookEvent: 'dispute.package.created',
            externalActionExecuted: false,
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/billing/product-usage', requireUser, async (req, res, next) => {
    try {
        const periodKey = new Date().toISOString().slice(0, 7);
        const usage = await all(
            `SELECT product_domain AS productDomain, meter_key AS meterKey, quantity, period_key AS periodKey
             FROM portal_product_usage WHERE user_id = ? AND period_key = ? ORDER BY product_domain, meter_key`,
            req.portalUser.id, periodKey,
        );
        res.json({ periodKey, usage });
    } catch (error) {
        next(error);
    }
});

app.get('/api/billing/invoices', requireUser, async (req, res, next) => {
    try {
        const invoices = await all(
            `SELECT stripe_invoice_id AS id, invoice_number AS number, status, amount_due AS amountDue,
                    amount_paid AS amountPaid, currency, hosted_invoice_url AS hostedInvoiceUrl,
                    invoice_pdf AS invoicePdf, created_at AS createdAt
             FROM portal_invoices WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`,
            req.portalUser.id,
        );
        res.json({ invoices });
    } catch (error) {
        next(error);
    }
});

app.get('/api/billing/usage', requireUser, async (req, res, next) => {
    try {
        const monthKey = new Date().toISOString().slice(0, 7);
        const tokenLimit = await monthlyTokenLimitForUser(req.portalUser.id);
        const usage = await get(
            'SELECT used_tokens AS usedTokens, reserved_tokens AS reservedTokens FROM portal_usage WHERE user_id = ? AND month_key = ?',
            req.portalUser.id, monthKey,
        );
        res.json({
            month: monthKey,
            usedTokens: usage?.usedTokens || 0,
            reservedTokens: usage?.reservedTokens || 0,
            monthlyLimit: tokenLimit,
        });
    } catch (error) {
        next(error);
    }
});

app.get('/api/billing/subscriptions', requireUser, async (req, res, next) => {
    try {
        const subscriptions = await all(
            `SELECT product_id AS productId, status, current_period_end AS currentPeriodEnd,
                    updated_at AS updatedAt
             FROM portal_subscriptions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50`,
            req.portalUser.id,
        );
        res.json({ subscriptions });
    } catch (error) {
        next(error);
    }
});

app.post('/api/billing/portal-session', requireUser, async (req, res, next) => {
    if (!stripe) {
        res.status(503).json({ error: 'Stripe Billing ist nicht konfiguriert.' });
        return;
    }
    try {
        const customer = await get(
            `SELECT stripe_customer_id FROM portal_subscriptions
             WHERE user_id = ? AND stripe_customer_id IS NOT NULL
             ORDER BY updated_at DESC LIMIT 1`,
            req.portalUser.id,
        );
        if (!customer?.stripe_customer_id) {
            res.status(404).json({ error: 'Für dieses Konto wurde noch kein Stripe-Abo angelegt.' });
            return;
        }
        const session = await stripe.billingPortal.sessions.create({
            customer: customer.stripe_customer_id,
            return_url: `${getPublicBaseUrl()}/dashboard`,
        });
        res.json({ url: session.url });
    } catch (error) {
        next(error);
    }
});

app.get('/api/billing/checkout-status', requireUser, async (req, res, next) => {
    const sessionId = typeof req.query.session_id === 'string' ? req.query.session_id : '';
    if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(sessionId)) {
        res.status(400).json({ error: 'Ungültige Checkout-Sitzungs-ID.' });
        return;
    }
    try {
        const order = await get(
            'SELECT product_id FROM portal_orders WHERE checkout_session_id = ? AND user_id = ? AND fulfillment_status = ?',
            sessionId, req.portalUser.id, 'fulfilled',
        );
        res.json({ fulfilled: Boolean(order), productId: order?.product_id || null });
    } catch (error) {
        next(error);
    }
});

app.get('/api/billing/connect-status', requireUser, async (req, res, next) => {
    try {
        const account = await get(`SELECT id, stripe_account_id AS stripeAccountId, country, currency, status,
                charges_enabled AS chargesEnabled, payouts_enabled AS payoutsEnabled,
                details_submitted AS detailsSubmitted, created_at AS createdAt, updated_at AS updatedAt
             FROM portal_connect_accounts WHERE user_id = ?`, req.portalUser.id);
        res.json({
            enabled: portalStripeConnectEnabled,
            mode: portalStripeConnectMode,
            live: portalStripeConnectLive,
            status: account?.status || 'not_started',
            account: account ? { ...account, chargesEnabled: Boolean(account.chargesEnabled), payoutsEnabled: Boolean(account.payoutsEnabled), detailsSubmitted: Boolean(account.detailsSubmitted) } : null,
            message: portalStripeConnectLive
                ? 'Stripe Connect Live ist aktiviert; Auszahlungen bleiben bis zur Kontofreigabe und zusätzlichen Admin-Freigabe gesperrt.'
                : portalStripeConnectEnabled
                    ? 'Stripe Connect Sandbox ist aktiv. Kein echtes Geld wird übertragen.'
                    : 'Stripe Connect ist deaktiviert.',
        });
    } catch (error) { next(error); }
});

app.post('/api/billing/connect/start', requireUser, async (req, res, next) => {
    if (!portalStripeConnectEnabled || !stripe) return res.status(409).json({ error: 'Stripe Connect ist nicht aktiviert.' });
    try {
        const country = String(req.body?.country || 'DE').trim().toUpperCase();
        if (!/^[A-Z]{2}$/.test(country)) return res.status(400).json({ error: 'Ländercode ist ungültig.' });
        let account = await get('SELECT * FROM portal_connect_accounts WHERE user_id = ?', req.portalUser.id);
        if (!account) {
            const portalUserEmail = String(req.portalUser.email || '').trim().toLowerCase();
            let connectedAccount = null;
            if (portalUserEmail) {
                const remoteAccounts = await stripe.accounts.list({ limit: 100 });
                connectedAccount = remoteAccounts.data.find(remote =>
                    String(remote.metadata?.portalUserEmail || '').trim().toLowerCase() === portalUserEmail
                ) || null;
            }
            if (!connectedAccount) {
                connectedAccount = await stripe.accounts.create({
                    type: 'express', country, capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
                    metadata: {
                        portalUserId: String(req.portalUser.id),
                        portalUserEmail,
                        portalEnvironment: portalStripeConnectMode,
                    },
                });
            }
            const now = Date.now();
            await run(`INSERT INTO portal_connect_accounts
                (user_id, stripe_account_id, country, currency, status, charges_enabled, payouts_enabled, details_submitted, created_at, updated_at)
                VALUES (?, ?, ?, ?, 'onboarding', ?, ?, ?, ?, ?)`, req.portalUser.id, connectedAccount.id, country,
                String(connectedAccount.default_currency || 'eur').toLowerCase(), Number(Boolean(connectedAccount.charges_enabled)),
                Number(Boolean(connectedAccount.payouts_enabled)), Number(Boolean(connectedAccount.details_submitted)), now, now);
            account = await get('SELECT * FROM portal_connect_accounts WHERE user_id = ?', req.portalUser.id);
        }
        const link = await stripe.accountLinks.create({
            account: account.stripe_account_id,
            refresh_url: `${getPublicBaseUrl()}/dashboard?module=account&connect=refresh`,
            return_url: `${getPublicBaseUrl()}/dashboard?module=account&connect=return`,
            type: 'account_onboarding',
        });
        res.json({ url: link.url, mode: portalStripeConnectMode });
    } catch (error) {
        console.error('[Stripe Connect Onboarding]', error.type || error.name, error.code || '', error.message);
        const stripeError = ['StripePermissionError', 'StripeInvalidRequestError', 'StripeConnectionError', 'StripeAPIError'].includes(error.type || '')
            ? { stripeCode: error.code || error.type }
            : {};
        res.status(502).json({ error: 'Stripe-Connect-Onboarding konnte nicht gestartet werden.', ...stripeError });
    }
});

app.post('/api/billing/connect/reconcile-revenue/:revenueId', requireUser, async (req, res, next) => {
    try {
        const revenueId = Number(req.params.revenueId);
        const result = await transaction(async tx => {
            const account = await tx.get(`SELECT id, stripe_account_id, status, currency FROM portal_connect_accounts WHERE user_id = ?`, req.portalUser.id);
            if (!account || account.status !== 'enabled') throw Object.assign(new Error('Stripe-Connect-Konto ist noch nicht auszahlungsfähig.'), { statusCode: 409 });
            const revenue = await tx.get(`SELECT id, amount_cents, platform_share_cents, owner_share_cents, status
                FROM portal_venture_revenue WHERE id = ? AND user_id = ?`, revenueId, req.portalUser.id);
            if (!revenue || revenue.status !== 'verified') throw Object.assign(new Error('Nur extern verifizierter Venture-Umsatz kann abgerechnet werden.'), { statusCode: 409 });
            const platformAmount = Math.round(revenue.amount_cents * PORTAL_CONNECT_PLATFORM_SHARE_BPS / 10000);
            const ownerAmount = revenue.amount_cents - platformAmount;
            if (ownerAmount !== revenue.owner_share_cents || platformAmount !== revenue.platform_share_cents) throw Object.assign(new Error('Gespeicherte 30/70-Anteile stimmen nicht mit der aktuellen Abrechnung überein.'), { statusCode: 409 });
            const inserted = await tx.run(`INSERT INTO portal_connect_settlements
                (user_id, connect_account_id, venture_revenue_id, gross_amount_minor, platform_amount_minor, owner_amount_minor,
                 currency, status, live_mode, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?)`, req.portalUser.id, account.id, revenue.id,
                revenue.amount_cents, platformAmount, ownerAmount, account.currency, Number(portalStripeConnectLive), Date.now(), Date.now());
            await tx.run(`INSERT INTO portal_connect_settlement_events(settlement_id, event_type, actor, payload_json, created_at)
                VALUES (?, 'settlement_created', ?, ?, ?)`, inserted.lastID, portalBusinessActor(req), JSON.stringify({ revenueId, mode: portalStripeConnectMode }), Date.now());
            return tx.get('SELECT * FROM portal_connect_settlements WHERE id = ?', inserted.lastID);
        });
        res.status(201).json({ settlement: result });
    } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ error: 'Für diesen verifizierten Umsatz besteht bereits eine Abrechnung.' });
        if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
        next(error);
    }
});

app.get('/api/billing/connect/settlements', requireUser, async (req, res, next) => {
    try {
        const settlements = await all(`SELECT id, gross_amount_minor AS grossAmountMinor, platform_amount_minor AS platformAmountMinor,
                owner_amount_minor AS ownerAmountMinor, currency, stripe_transfer_id AS stripeTransferId, status,
                live_mode AS liveMode, approval_actor AS approvalActor, approved_at AS approvedAt, error_message AS errorMessage,
                created_at AS createdAt, updated_at AS updatedAt
             FROM portal_connect_settlements WHERE user_id = ? ORDER BY id DESC`, req.portalUser.id);
        res.json({ settlements });
    } catch (error) { next(error); }
});

app.post('/api/billing/connect/settlements/:id/execute', requireUser, async (req, res, next) => {
    try {
        if (!portalStripeConnectLive) return res.status(409).json({ error: 'Live-Auszahlungen sind deaktiviert.' });
        const configuredAdminApproval = String(process.env.CONNECT_SETTLEMENT_ADMIN_APPROVAL || '').trim();
        if (!configuredAdminApproval || req.body?.adminSecondFactor !== configuredAdminApproval) {
            return res.status(403).json({ error: 'Zweite Ausführungsfreigabe fehlt oder ist nicht konfiguriert.' });
        }
        const settlementId = Number(req.params.id);
        const settlement = await get(`SELECT s.*, a.stripe_account_id AS stripeAccountId, a.payouts_enabled AS payoutsEnabled
            FROM portal_connect_settlements s JOIN portal_connect_accounts a ON a.id = s.connect_account_id
            WHERE s.id = ? AND s.user_id = ?`, settlementId, req.portalUser.id);
        if (!settlement || settlement.status !== 'approved' || !settlement.payoutsEnabled) return res.status(409).json({ error: 'Abrechnung ist nicht auszahlungsfähig.' });
        await run(`UPDATE portal_connect_settlements SET status = 'transferring', updated_at = ? WHERE id = ? AND status = 'approved'`, Date.now(), settlementId);
        try {
            const transfer = await stripe.transfers.create({
                amount: settlement.owner_amount_minor,
                currency: settlement.currency,
                destination: settlement.stripeAccountId,
                description: `NaturVitale 70% Venture Settlement ${settlement.id}`,
                metadata: { settlementId: String(settlement.id), ventureRevenueId: String(settlement.venture_revenue_id), share: 'owner_70_percent' },
            });
            await run(`UPDATE portal_connect_settlements SET stripe_transfer_id = ?, status = 'paid', updated_at = ? WHERE id = ?`, transfer.id, Date.now(), settlementId);
            await run(`INSERT INTO portal_connect_settlement_events(settlement_id, event_type, actor, payload_json, created_at) VALUES (?, 'transfer_paid', ?, ?, ?)`, settlementId, 'admin-second-approval', JSON.stringify({ transferId: transfer.id }), Date.now());
            res.json({ id: settlementId, status: 'paid', transferId: transfer.id });
        } catch (error) {
            await run(`UPDATE portal_connect_settlements SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?`, error.message.slice(0, 1000), Date.now(), settlementId);
            throw error;
        }
    } catch (error) { next(error); }
});

app.post('/api/billing/connect/settlements/:id/approve', requireUser, async (req, res, next) => {
    try {
        if (!portalStripeConnectLive) return res.status(409).json({ error: 'Live-Auszahlungen sind erst nach vollständiger Stripe- und Rechtsfreigabe verfügbar.' });
        const settlementId = Number(req.params.id);
        const approvalPhrase = String(req.body?.approvalPhrase || '');
        if (approvalPhrase !== 'LIVE-TRANSFER-70-30') return res.status(400).json({ error: 'Explizite Live-Transfer-Freigabe fehlt.' });
        const settlement = await get(`SELECT s.*, a.stripe_account_id AS stripeAccountId
            FROM portal_connect_settlements s JOIN portal_connect_accounts a ON a.id = s.connect_account_id
            WHERE s.id = ? AND s.user_id = ?`, settlementId, req.portalUser.id);
        if (!settlement || settlement.status !== 'pending_approval') return res.status(409).json({ error: 'Abrechnung ist nicht zur Freigabe verfügbar.' });
        if (portalBusinessActor(req) !== 'portal-user') return res.status(403).json({ error: 'Auszahlung erfordert einen berechtigten Benutzerkontext.' });
        await run(`UPDATE portal_connect_settlements SET status = 'approved', approval_actor = ?, approved_at = ?, updated_at = ? WHERE id = ?`, portalBusinessActor(req), Date.now(), Date.now(), settlementId);
        res.status(202).json({ id: settlementId, status: 'approved', message: 'Abrechnung freigegeben. Eine separate Admin-Ausführung mit Zwei-Personen-Prüfung ist weiterhin erforderlich.' });
    } catch (error) { next(error); }
});

app.post('/api/billing/connect/refresh', requireUser, async (req, res, next) => {
    try {
        const account = await get('SELECT * FROM portal_connect_accounts WHERE user_id = ?', req.portalUser.id);
        if (!account) return res.status(404).json({ error: 'Stripe-Connect-Konto wurde noch nicht gestartet.' });
        const remote = await stripe.accounts.retrieve(account.stripe_account_id);
        const status = remote.charges_enabled && remote.payouts_enabled && remote.details_submitted
            ? 'enabled' : remote.requirements?.disabled_reason ? 'restricted' : 'pending';
        await run(`UPDATE portal_connect_accounts SET country = ?, currency = ?, status = ?, charges_enabled = ?, payouts_enabled = ?, details_submitted = ?, updated_at = ? WHERE id = ?`,
            remote.country || account.country, remote.default_currency || account.currency, status,
            Number(Boolean(remote.charges_enabled)), Number(Boolean(remote.payouts_enabled)), Number(Boolean(remote.details_submitted)), Date.now(), account.id);
        res.json({ status, chargesEnabled: Boolean(remote.charges_enabled), payoutsEnabled: Boolean(remote.payouts_enabled), detailsSubmitted: Boolean(remote.details_submitted), currentlyDue: remote.requirements?.currently_due || [] });
    } catch (error) { next(error); }
});

app.get('/api/code-agent/tasks', requireUser, async (req, res, next) => {
    try {
        const tasks = await all(
            `SELECT id, title, task_type AS taskType, language, instructions, source, status, summary, result,
                    external_model_calls AS externalModelCalls, cost_cents AS costCents, created_at AS createdAt
             FROM portal_code_tasks WHERE user_id = ? ORDER BY id DESC LIMIT 50`,
            req.portalUser.id,
        );
        const monthStart = Date.parse(`${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`);
        const usage = await get(
            'SELECT COUNT(*) AS count FROM portal_code_tasks WHERE user_id = ? AND created_at >= ?',
            req.portalUser.id, monthStart,
        );
        const entitlement = await userHasProductScope(req.portalUser.id, 'portal:workflow');
        res.json({
            tasks,
            plan: entitlement ? 'premium' : 'free',
            costCents: 0,
            monthlyUsed: usage?.count || 0,
            monthlyLimit: entitlement ? codeAgentPremiumMonthlyLimit : codeAgentFreeMonthlyLimit,
        });
    } catch (error) {
        next(error);
    }
});

app.post('/api/code-agent/tasks', requireUser,
    rateLimit('code-agent-user', 30, 15 * 60 * 1000, req => String(req.portalUser.id)),
    async (req, res, next) => {
        try {
            const completed = executeCodeTask(req.body);
            const monthStart = Date.parse(`${new Date().toISOString().slice(0, 7)}-01T00:00:00.000Z`);
            const entitlement = await userHasProductScope(req.portalUser.id, 'portal:workflow');
            const limit = entitlement ? codeAgentPremiumMonthlyLimit : codeAgentFreeMonthlyLimit;
            const task = await transaction(async tx => {
                const usage = await tx.get(
                    'SELECT COUNT(*) AS count FROM portal_code_tasks WHERE user_id = ? AND created_at >= ?',
                    req.portalUser.id, monthStart,
                );
                if ((usage?.count || 0) >= limit) {
                    throw Object.assign(new Error('Das monatliche Limit des kostenlosen Code-Agenten ist erreicht.'), { statusCode: 429 });
                }
                const inserted = await tx.run(
                    `INSERT INTO portal_code_tasks
                        (user_id, title, task_type, language, instructions, source, status, summary, result,
                         external_model_calls, cost_cents, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    req.portalUser.id, completed.title, completed.taskType, completed.language,
                    completed.instructions, completed.source, completed.status, completed.summary,
                    completed.result, completed.externalModelCalls, completed.costCents, Date.now(),
                );
                return tx.get(
                    `SELECT id, title, task_type AS taskType, language, instructions, source, status, summary, result,
                            external_model_calls AS externalModelCalls, cost_cents AS costCents, created_at AS createdAt
                     FROM portal_code_tasks WHERE id = ? AND user_id = ?`,
                    inserted.lastID, req.portalUser.id,
                );
            });
            res.status(201).json({ task, plan: entitlement ? 'premium' : 'free', costCents: 0 });
        } catch (error) {
            if (Number.isSafeInteger(error.statusCode)) {
                res.status(error.statusCode).json({ error: error.message });
                return;
            }
            next(error);
        }
    },
);

app.delete('/api/code-agent/tasks/:taskId', requireUser, async (req, res, next) => {
    const taskId = Number(req.params.taskId);
    if (!Number.isSafeInteger(taskId) || taskId < 1) {
        res.status(400).json({ error: 'Ungültige Aufgaben-ID.' });
        return;
    }
    try {
        const result = await run('DELETE FROM portal_code_tasks WHERE id = ? AND user_id = ?', taskId, req.portalUser.id);
        if (!result.changes) {
            res.status(404).json({ error: 'Code-Aufgabe wurde nicht gefunden.' });
            return;
        }
        res.status(204).end();
    } catch (error) {
        next(error);
    }
});

app.get('/api/studio', requireUser, async (req, res, next) => {

    try {
        const [agents, agentRuns, productions, codeTasks, socialDrafts, ventures] = await Promise.all([
            all(`SELECT id, name, role, status, autonomy_level AS autonomyLevel, objective, created_at AS createdAt
                 FROM portal_studio_agents WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50`, req.portalUser.id),
            all(`SELECT r.id, r.agent_id AS agentId, a.name AS agentName, r.mission, r.status, r.result_json AS resultJson,
                        r.created_at AS createdAt, r.completed_at AS completedAt
                 FROM portal_studio_agent_runs r JOIN portal_studio_agents a ON a.id=r.agent_id
                 WHERE r.user_id = ? ORDER BY r.created_at DESC LIMIT 100`, req.portalUser.id),
            all(`SELECT id, kind, title, status, brief, output_json AS outputJson, created_at AS createdAt, updated_at AS updatedAt
                 FROM portal_studio_productions WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100`, req.portalUser.id),
            all(`SELECT id, title, status, summary, result, created_at AS createdAt
                 FROM portal_code_tasks WHERE user_id = ? ORDER BY id DESC LIMIT 50`, req.portalUser.id),
            all(`SELECT d.id, d.idea_id AS ideaId, d.draft_json AS draftJson, d.status, d.created_at AS createdAt
                 FROM portal_social_drafts d WHERE d.user_id = ? ORDER BY d.id DESC LIMIT 50`, req.portalUser.id),
            all(`SELECT id, name, stage, updated_at AS updatedAt FROM portal_ventures WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50`, req.portalUser.id),
        ]);
        const activity = [];
        for (const run of agentRuns) {
            let result = null; try { result = JSON.parse(run.resultJson); } catch {}
            activity.push({ id: `agent-run-${run.id}`, agent: run.agentName, type: 'agent', title: run.mission, status: run.status,
                summary: result?.summary || 'Der kontrollierte Agentenauftrag wurde gespeichert.', output: result, createdAt: run.completedAt || run.createdAt });
        }
        for (const task of codeTasks) activity.push({ id: `code-${task.id}`, agent: 'Code-Agent', type: 'code', title: task.title, status: task.status, summary: task.summary, output: task.result, createdAt: task.createdAt });
        for (const draft of socialDrafts) {
            let parsed = {}; try { parsed = JSON.parse(draft.draftJson); } catch {}
            activity.push({ id: `social-${draft.id}`, agent: 'Content-Agent', type: 'social', title: `${parsed.platform || 'Social'}-Entwurf`, status: draft.status, summary: parsed.post || parsed.summary || 'Inhalt wurde als Entwurf vorbereitet.', output: parsed, createdAt: draft.createdAt });
        }
        for (const venture of ventures) activity.push({ id: `venture-${venture.id}`, agent: 'Venture-Agent', type: 'venture', title: venture.name, status: venture.stage, summary: `Venturephase: ${venture.stage}.`, output: null, createdAt: venture.updatedAt });
        activity.sort((a, b) => b.createdAt - a.createdAt);
        const providers = {
            code: { status: 'live', label: 'Lokaler Code-Agent' },
            socialPublishing: { status: 'approval', label: 'Freigabegesteuert; Plattformverbindung erforderlich' },
            avatarCalls: { status: 'live', label: 'Lokale animierte KI-Person mit Browser-Stimme, Lippenbewegung, Kamera und Präsentation' },
            videoGeneration: { status: 'provider', label: 'Video-/Renderanbieter erforderlich' },
            payments: { status: 'live', label: 'Stripe-Prüfung und Umsatznachweise' },
            autonomousWorkforce: { status: 'approval', label: 'Digitale Rollen werden lokal erstellt, externe Aktionen bleiben freigabepflichtig' },
        };
        const roleCatalog = agentCatalog;
        const policy = {
            region: process.env.PORTAL_ALLOWED_REGION || 'EU',
            language: process.env.PORTAL_PRIMARY_LANGUAGE || 'de',
            minimumAge: 18,
            maxParallelAgents: !process.env.PORTAL_MAX_PARALLEL_AGENTS || process.env.PORTAL_MAX_PARALLEL_AGENTS === 'auto' ? 'auto' : Number(process.env.PORTAL_MAX_PARALLEL_AGENTS),
            externalContact: 'consent_required',
            publishing: 'approval_required',
            payments: 'approval_required',
            avatarDisclosure: 'required',
            autonomousMultiplication: 'adaptive_workforce',
            workforcePolicy: 'Agenten werden aus bestätigten Rollen, Budgets und Infrastrukturkapazität erzeugt; keine feste Obergrenze von 3 parallelen Agenten.',
        };
        res.json({ agents, agentRuns: agentRuns.map(run => ({ ...run, result: run.resultJson ? JSON.parse(run.resultJson) : null })), roleCatalog, roleGroups: agentGroups, productions: productions.map(item => ({ ...item, output: item.outputJson ? JSON.parse(item.outputJson) : null })), activity: activity.slice(0, 100), providers, policy });
    } catch (error) { next(error); }
});

app.get('/api/studio/local-gpu', requireUser, async (_req, res) => {
    res.json(await localGpuWorker.health());
});

app.get('/api/studio/video-gpu', requireUser, async (_req, res) => {
    res.json({ video: await runpodVideoWorker.health(), voice: voiceRenderer.config() });
});

app.post('/api/studio/local-gpu/render', requireUser, async (req, res, next) => {
    try {
        const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
        const language = req.body?.language === 'en' ? 'en' : 'de';
        if (text.length < 3 || text.length > 4000) return res.status(400).json({ error: 'Text für neuronales Rendering ist ungültig.' });
        const result = await localGpuWorker.createRender({ text, language, disclosure: true, avatarMode: 'synthetic' });
        res.status(202).json({ job: result });
    } catch (error) { if (error.statusCode) return res.status(error.statusCode).json({ error: error.message }); next(error); }
});

app.get('/api/studio/local-gpu/render/:jobId', requireUser, async (req, res, next) => {
    try { res.json({ job: await localGpuWorker.getRender(req.params.jobId) }); }
    catch (error) { if (error.statusCode) return res.status(error.statusCode).json({ error: error.message }); next(error); }
});

function guideChapterFor(question) {
    const text = question.toLowerCase();
    if (/agent|mitarbeiter|orchestrat/.test(text)) return 1;
    if (/code|app|programm|bauen|deploy/.test(text)) return 2;
    if (/geld|umsatz|venture|zahl|verkauf/.test(text)) return 3;
    if (/video|avatar|social|kurs|inhalt/.test(text)) return 4;
    if (/sicher|freigab|datenschutz|risiko/.test(text)) return 5;
    return 0;
}

function guideAnswerFor(question, language = 'de') {
    const chapter = guideChapterFor(question);
    const english = language === 'en';
    const chapters = english ? [
        'Let us start safely: define a concrete goal, a success measure and stop criteria. The overview then shows ideas, active agents, projects and verified revenue in one place.',
        'Under AI team you can instantiate individual roles or the complete workforce. Give each agent a concrete mission; planning steps and results appear in activity.',
        'Describe a system in the builder with inputs, outputs, limits and tests. The code agent can prepare a safe draft, while production changes remain review-gated.',
        'Venture revenue counts only after external proof. First define target customers, offer and pilot. Then proceed through consent, sale, payment, delivery and the 30/70 split.',
        'For video, social media and courses, the system prepares briefings, scripts, chapters and approvals. A connected production provider is only needed for external rendering or publishing.',
        'Safety stays simple: plan locally and require documented consent and approval externally. Money, personal data, publishing and risky changes remain visible and traceable.',
    ] : [
        'Lass uns am sichersten Punkt beginnen: Formuliere ein konkretes Ziel, definiere Erfolg und Abbruchkriterien. In der Übersicht siehst du danach Ideen, aktive Agenten, Projekte und verifizierte Umsätze auf einer Fläche.',
        'Sehr gern. Unter KI-Mitarbeiter findest du 60 Rollen. Du kannst einzelne Rollen instanziieren oder die vollständige Belegschaft anlegen. Gib anschließend jedem Agenten einen konkreten Auftrag; seine Schritte und Ergebnisse erscheinen in der Aktivität.',
        'Für ein eigenes System wechselst du in Apps und Systeme bauen. Beschreibe Eingaben, Ausgabe, Grenzen und Tests. Danach kann der Code-Agent einen Entwurf erzeugen. Änderungen werden erst nach Prüfungen und Freigabe produktiv.',
        'Im Venture-Bereich zählen nur externe Nachweise. Zuerst definierst du Zielkunde, Angebot und Pilot. Dann folgt Einwilligung, Verkauf, Zahlung, Leistung und erst anschließend die 30-70-Abrechnung. Ich werde nie selbstgemeldete Zahlen als garantiert darstellen.',
        'Für Video, Social Media und Kurse erstelle ich zunächst Briefing, Skript, Kapitel und Freigabeschritte. Echte Renderings, Avatare oder Veröffentlichungen benötigen den verbundenen Anbieter und eine menschliche Freigabe.',
        'Die Sicherheitsregel bleibt einfach: lokal planen und prüfen, extern nur mit dokumentierter Einwilligung und Freigabe. Geld, personenbezogene Daten, Veröffentlichungen und risikoreiche Änderungen bleiben sichtbar und rückverfolgbar.',
    ];
    return { chapter, answer: chapters[chapter] };
}

app.get('/api/studio/guide', requireUser, async (req, res, next) => {
    try {
        const history = await all(`SELECT role, message, created_at AS createdAt FROM portal_studio_guide_messages
            WHERE user_id=? ORDER BY id DESC LIMIT 80`, req.portalUser.id);
        res.json({ history: history.reverse(), disclosure: 'synthetic_ai_guide' });
    } catch (error) { next(error); }
});

app.post('/api/studio/guide', requireUser, async (req, res, next) => {
    try {
        const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
        const language = req.body?.language === 'en' ? 'en' : 'de';
        if (question.length < 3 || question.length > 2000) return res.status(400).json({ error: language === 'en' ? 'Question must contain 3 to 2000 characters.' : 'Frage muss zwischen 3 und 2000 Zeichen lang sein.' });
        const response = guideAnswerFor(question, language);
        const now = Date.now();
        await transaction(async tx => {
            await tx.run('INSERT INTO portal_studio_guide_messages(user_id,role,message,created_at) VALUES(?,?,?,?)', req.portalUser.id, 'user', question, now);
            await tx.run('INSERT INTO portal_studio_guide_messages(user_id,role,message,created_at) VALUES(?,?,?,?)', req.portalUser.id, 'guide', response.answer, now + 1);
        });
        const history = await all(`SELECT role, message, created_at AS createdAt FROM portal_studio_guide_messages
            WHERE user_id=? ORDER BY id DESC LIMIT 80`, req.portalUser.id);
        res.status(201).json({ ...response, history: history.reverse(), disclosure: 'synthetic_ai_guide' });
    } catch (error) { next(error); }
});

app.post('/api/studio/agents/bootstrap', requireUser, async (req, res, next) => {
    try {
        const existing = new Set((await all('SELECT name FROM portal_studio_agents WHERE user_id = ?', req.portalUser.id)).map(row => row.name));
        const now = Date.now();
        const created = await transaction(async tx => {
            let total = 0;
            for (const role of agentCatalog) {
                if (existing.has(role.name)) continue;
                await tx.run(`INSERT INTO portal_studio_agents(user_id,name,role,status,autonomy_level,objective,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`,
                    req.portalUser.id, role.name, role.role, 'ready', 'approved', role.objective, now, now);
                total += 1;
            }
            return total;
        });
        res.status(created ? 201 : 200).json({ created, total: agentCatalog.length });
    } catch (error) { next(error); }
});

app.post('/api/studio/agents', requireUser, async (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const role = typeof req.body?.role === 'string' ? req.body.role.trim() : '';
    const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : '';
    const autonomyLevel = ['suggest', 'approved', 'supervised'].includes(req.body?.autonomyLevel) ? req.body.autonomyLevel : 'suggest';
    if (name.length < 2 || name.length > 80 || role.length < 3 || role.length > 120 || objective.length < 10 || objective.length > 1000) return res.status(400).json({ error: 'Name, Rolle und Ziel sind ungültig.' });
    const configuredLimit = Number(process.env.PORTAL_MAX_WORKFORCE_AGENTS || 500);
    const count = await get('SELECT COUNT(*) AS count FROM portal_studio_agents WHERE user_id = ?', req.portalUser.id);
    if (Number.isFinite(configuredLimit) && configuredLimit > 0 && count.count >= configuredLimit) return res.status(409).json({ error: `Sicherheitskapazität von ${configuredLimit} digitalen Mitarbeitern erreicht.` });
    const now = Date.now();
    const result = await run(`INSERT INTO portal_studio_agents(user_id,name,role,status,autonomy_level,objective,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`, req.portalUser.id, name, role, 'ready', autonomyLevel, objective, now, now);
    res.status(201).json({ agent: { id: result.lastID, name, role, status: 'ready', autonomyLevel, objective, createdAt: now } });
});

app.post('/api/studio/agents/:agentId/run', requireUser, async (req, res, next) => {
    try {
        const agentId = Number(req.params.agentId);
        const mission = typeof req.body?.mission === 'string' ? req.body.mission.trim() : '';
        if (!Number.isSafeInteger(agentId) || mission.length < 10 || mission.length > 4000) return res.status(400).json({ error: 'Agent oder Auftrag ist ungültig.' });
        const agent = await get('SELECT id,name,role,status,autonomy_level AS autonomyLevel,objective FROM portal_studio_agents WHERE id=? AND user_id=?', agentId, req.portalUser.id);
        if (!agent) return res.status(404).json({ error: 'Agent wurde nicht gefunden.' });
        if (agent.status !== 'ready') return res.status(409).json({ error: 'Agent ist für diesen Lauf nicht bereit.' });
        const now = Date.now();
        const result = {
            summary: `${agent.name} hat den kontrollierten Arbeitsauftrag strukturiert.`,
            role: agent.role,
            autonomyLevel: agent.autonomyLevel,
            objective: agent.objective,
            mission,
            steps: [
                `Ziel und Erfolgskriterium für „${mission}“ festlegen.`,
                'Vorhandene interne Evidenz, Dateien, Freigaben und Abhängigkeiten sammeln.',
                'Kleinen testbaren Teilauftrag erstellen und gegen Leitplanken prüfen.',
                'Ergebnis, Risiken und offene Entscheidungen transparent zur Freigabe vorlegen.',
            ],
            approvalRequired: ['Externe Kontakte, Veröffentlichung, Geld, personenbezogene Daten und risikoreiche Änderungen benötigen weiterhin explizite Freigabe.'],
            nextAction: 'Auftrag in Code-, Workflow-, Venture- oder Produktionsmodul mit konkreten Dateien und Tests ausführen.',
            executionMode: 'local_controlled_plan',
        };
        const run = await transaction(async tx => {
            await tx.run("UPDATE portal_studio_agents SET status='working', updated_at=? WHERE id=? AND user_id=?", now, agentId, req.portalUser.id);
            const inserted = await tx.run(`INSERT INTO portal_studio_agent_runs(user_id,agent_id,mission,status,result_json,created_at,completed_at) VALUES(?,?,?,?,?,?,?)`,
                req.portalUser.id, agentId, mission, 'completed', JSON.stringify(result), now, now);
            await tx.run("UPDATE portal_studio_agents SET status='ready', updated_at=? WHERE id=? AND user_id=?", now, agentId, req.portalUser.id);
            return { id: inserted.lastID, agentId, mission, status: 'completed', result, createdAt: now, completedAt: now };
        });
        res.status(201).json({ run });
    } catch (error) { next(error); }
});

app.post('/api/studio/productions', requireUser, async (req, res) => {
    const kinds = ['custom_app', 'avatar', 'video_call', 'social_video', 'series', 'course', 'automation'];
    const kind = String(req.body?.kind || '');
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const brief = typeof req.body?.brief === 'string' ? req.body.brief.trim() : '';
    if (!kinds.includes(kind) || title.length < 3 || title.length > 160 || brief.length < 10 || brief.length > 4000) return res.status(400).json({ error: 'Produktionstyp oder Briefing ist ungültig.' });
    const now = Date.now();
    const providerRequired = ['avatar', 'video_call', 'social_video', 'series', 'course'].includes(kind);
    const status = providerRequired ? 'provider_required' : 'briefed';
    const output = providerRequired
        ? { nextStep: 'Wähle oder verbinde einen spezialisierten Provider. Bis dahin bleibt die Produktion als freigegebener Entwurf gespeichert.' }
        : { nextStep: 'Briefing ist gespeichert und kann im Code-Agenten oder Workflow-Modul umgesetzt werden.' };
    const result = await run(`INSERT INTO portal_studio_productions(user_id,kind,title,status,brief,output_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`, req.portalUser.id, kind, title, status, brief, JSON.stringify(output), now, now);
    res.status(201).json({ production: { id: result.lastID, kind, title, status, brief, output, createdAt: now, updatedAt: now } });
});

function exchangeTokens(...values) {
    return [...new Set(values.flatMap(value => String(value || '').toLowerCase()
        .normalize('NFKD').replace(/[^a-z0-9äöüß\s-]/gi, ' ').split(/\s+/)
        .map(token => token.trim()).filter(token => token.length >= 3)))] ;
}

function exchangeMatchScore(demand, capability) {
    const need = new Set(exchangeTokens(demand.title, demand.description, demand.tags_json));
    const supply = new Set(exchangeTokens(capability.title, capability.description, capability.tags_json));
    const overlap = [...need].filter(token => supply.has(token));
    let score = Math.min(65, overlap.length * 13);
    const sameMarket = String(demand.target_market).toLowerCase() === String(capability.target_market).toLowerCase();
    if (sameMarket) score += 20;
    const sameCategory = String(demand.category).toLowerCase() === String(capability.category).toLowerCase();
    if (sameCategory) score += 10;
    if (Number(demand.venture_id) !== Number(capability.venture_id)) score += 5;
    return { score: Math.min(100, score), overlap, sameMarket, sameCategory };
}

async function compileGlobalDemand() {
    const signals = await all(`SELECT id, problem_title, problem_description, category, target_market,
            currency, willingness_to_pay_minor, reservation_minor, urgency, verification_status, created_at
         FROM portal_global_demand_signals ORDER BY created_at DESC LIMIT 10000`);
    const compiled = demandCompiler.compileDemand(signals);
    await transaction(async tx => {
        await tx.run('DELETE FROM portal_global_demand_clusters');
        for (const cluster of compiled) {
            const now = Date.now();
            const reservation = await tx.get(`SELECT COALESCE(SUM(amount_minor), 0) AS amount
                FROM portal_global_demand_reservations WHERE cluster_key = ? AND status = 'paid'`, cluster.clusterKey);
            const verifiedReservationMinor = cluster.verifiedReservationMinor + Number(reservation?.amount || 0);
            await tx.run(`INSERT INTO portal_global_demand_clusters
                (title, description, category, target_market, currency, signal_count, willingness_to_pay_minor,
                 verified_reservation_minor, opportunity_score, status, cluster_key, source_signal_ids_json, compiled_at, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                cluster.title, cluster.description, cluster.category, cluster.targetMarket, cluster.currency,
                cluster.signalCount, cluster.willingnessToPayMinor, verifiedReservationMinor,
                cluster.opportunityScore, verifiedReservationMinor > 0 ? 'validation_candidate' : cluster.status,
                cluster.clusterKey, JSON.stringify(cluster.signalIds), now, now, now);
        }
    });
    return compiled;
}

app.post('/api/public/demand/signals', rateLimit('global-demand-ip', 20, 60 * 60 * 1000, clientIp), async (req, res, next) => {
    try {
        if (String(req.body?.website || '').trim()) return res.status(400).json({ error: 'Anfrage konnte nicht verarbeitet werden.' });
        if (req.body?.consent !== true) return res.status(400).json({ error: 'Bitte bestätige die anonyme öffentliche Auswertung.' });
        const title = String(req.body?.title || '').trim();
        const description = String(req.body?.description || '').trim();
        const category = String(req.body?.category || '').trim().toLowerCase();
        const targetMarket = String(req.body?.targetMarket || '').trim();
        const currency = normalizePortalCurrency(req.body?.currency, 'EUR');
        const willingnessMinor = parsePortalMinorAmount(req.body?.willingnessToPayMinor);
        const urgency = Number(req.body?.urgency);
        if (title.length < 5 || title.length > 160 || description.length < 20 || description.length > 2000
            || category.length < 2 || category.length > 80 || targetMarket.length < 2 || targetMarket.length > 120
            || willingnessMinor === null || !Number.isInteger(urgency) || urgency < 1 || urgency > 5) {
            return res.status(400).json({ error: 'Problem, Kategorie, Zielmarkt, Zahlungsbereitschaft oder Dringlichkeit sind ungültig.' });
        }
        const fingerprint = hashValue(`${category}|${targetMarket}|${willingnessMinor}|${demandCompiler.tokens(`${title} ${description}`).slice(0, 30).sort().join(' ')}`);
        const now = Date.now();
        const result = await run(`INSERT OR IGNORE INTO portal_global_demand_signals
            (problem_title, problem_description, category, target_market, currency, willingness_to_pay_minor,
             reservation_minor, urgency, verification_status, evidence_reference, fingerprint_hash, consent_at, source_hash, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'self_reported', '', ?, ?, ?, ?, ?)`,
            title, description, category, targetMarket, currency, willingnessMinor, urgency, fingerprint,
            now, hashValue(`${clientIp(req)}:${String(req.get('user-agent') || '')}`), now, now);
        if (!result.changes) return res.status(409).json({ error: 'Ein gleiches anonymes Nachfrage-Signal wurde bereits erfasst.' });
        await compileGlobalDemand();
        res.status(201).json({ success: true, signalId: Number(result.lastID), privacy: 'Ohne Name oder Kontakt; nur aggregierte Marktcluster werden öffentlich angezeigt.' });
    } catch (error) { next(error); }
});

app.get('/api/public/demand/opportunities', rateLimit('global-demand-read', 120, 15 * 60 * 1000, clientIp), async (_req, res, next) => {
    try {
        const rows = await all(`SELECT id, cluster_key AS clusterKey, title, description, category, target_market AS targetMarket, currency,
                signal_count AS signalCount, willingness_to_pay_minor AS willingnessToPayMinor,
                verified_reservation_minor AS verifiedReservationMinor, opportunity_score AS opportunityScore,
                status, compiled_at AS compiledAt
             FROM portal_global_demand_clusters ORDER BY opportunity_score DESC, signal_count DESC, compiled_at DESC LIMIT 50`);
        res.set('Cache-Control', 'public, max-age=60').json({ opportunities: rows, disclaimer: 'Aggregierte Bedarfssignale sind Hypothesen und keine Nachfrage- oder Gewinngarantie.' });
    } catch (error) { next(error); }
});

app.post('/api/public/demand/reservations', rateLimit('global-demand-reservation-ip', 10, 60 * 60 * 1000, clientIp), async (req, res, next) => {
    try {
        if (!stripe) return res.status(503).json({ error: 'Stripe-Reservierungen sind derzeit nicht verfügbar.' });
        if (req.body?.consent !== true || req.body?.refundPolicyAccepted !== true) return res.status(400).json({ error: 'Einwilligung und Refund-Regel müssen ausdrücklich bestätigt werden.' });
        const clusterId = Number(req.body?.clusterId);
        const cluster = await get(`SELECT * FROM portal_global_demand_clusters WHERE id = ?`, clusterId);
        if (!cluster || !cluster.cluster_key) return res.status(404).json({ error: 'Opportunity-Cluster wurde nicht gefunden.' });
        const email = String(req.body?.email || '').trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return res.status(400).json({ error: 'Für die Reservierungsbestätigung ist eine gültige E-Mail erforderlich.' });
        const baseUrl = getPublicBaseUrl();
        const reservationToken = crypto.randomUUID();
        const session = await stripe.checkout.sessions.create({
            mode: 'payment',
            customer_email: email,
            payment_method_types: ['card'],
            line_items: [{
                quantity: 1,
                price_data: {
                    currency: String(cluster.currency || 'EUR').toLowerCase(),
                    unit_amount: 100,
                    product_data: {
                        name: `Demand-Validierung: ${cluster.title}`.slice(0, 120),
                        description: 'Rückerstattbare 1-EUR-Reservierung für eine mögliche Opportunity-Validierung. Kein Produkt und kein Investmentvertrag.',
                    },
                },
            }],
            success_url: `${baseUrl}/opportunities?reservation=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${baseUrl}/opportunities?reservation=cancelled`,
            metadata: {
                kind: 'global_demand_reservation',
                clusterKey: cluster.cluster_key,
                clusterId: String(cluster.id),
                reservationToken,
            },
            payment_intent_data: { metadata: { kind: 'global_demand_reservation', clusterKey: cluster.cluster_key, reservationToken } },
            expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
        });
        await run(`INSERT INTO portal_global_demand_reservations
            (cluster_key, cluster_title, currency, amount_minor, email_hash, checkout_session_id, stripe_payment_intent_id,
             reservation_token, status, refund_due_at, created_at, updated_at)
            VALUES (?, ?, ?, 100, ?, ?, NULL, ?, 'pending', ?, ?, ?)`,
            cluster.cluster_key, cluster.title, String(cluster.currency || 'EUR').toUpperCase(), hashValue(email), session.id,
            reservationToken, Date.now() + 90 * 86400000, Date.now(), Date.now());
        res.status(201).json({ success: true, checkoutUrl: session.url, reservationToken });
    } catch (error) {
        console.error('[Demand Reservation] Checkout fehlgeschlagen:', error.message);
        res.status(502).json({ error: 'Die Reservierung konnte gerade nicht vorbereitet werden.' });
    }
});

app.post('/api/public/demand/recompile', async (req, res, next) => {
    try {
        const token = String(req.get('x-internal-agent-token') || '');
        if (!token || token !== String(process.env.INTERNAL_AGENT_API_TOKEN || '')) return res.status(403).json({ error: 'Interne Berechtigung fehlt.' });
        const clusters = await compileGlobalDemand();
        res.json({ clusterCount: clusters.length });
    } catch (error) { next(error); }
});

app.get('/api/demand-compiler', requireUser, async (req, res, next) => {
    try {
        const signals = await all(`SELECT * FROM portal_demand_signals WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000`, req.portalUser.id);
        const compiled = demandCompiler.compileDemand(signals);
        const clusters = await all(`SELECT id, title, category, target_market AS targetMarket, currency,
                signal_count AS signalCount, willingness_to_pay_minor AS willingnessToPayMinor,
                verified_reservation_minor AS verifiedReservationMinor, opportunity_score AS opportunityScore,
                status, compiled_at AS compiledAt, created_at AS createdAt
             FROM portal_demand_clusters WHERE user_id = ? ORDER BY opportunity_score DESC, updated_at DESC`, req.portalUser.id);
        res.json({ signals: signals.map(signal => ({ ...signal, problemTitle: signal.problem_title, problemDescription: signal.problem_description, problem_title: undefined, problem_description: undefined })), compiled, clusters });
    } catch (error) { next(error); }
});

app.post('/api/demand-compiler/signals', requireUser, async (req, res, next) => {
    try {
        const title = String(req.body?.title || '').trim();
        const description = String(req.body?.description || '').trim();
        const category = String(req.body?.category || '').trim().toLowerCase();
        const targetMarket = String(req.body?.targetMarket || 'Deutschland').trim();
        const currency = normalizePortalCurrency(req.body?.currency, 'EUR');
        const willingnessMinor = parsePortalMinorAmount(req.body?.willingnessToPayMinor);
        const reservationMinor = parsePortalMinorAmount(req.body?.reservationMinor);
        const urgency = Number(req.body?.urgency);
        const verificationStatus = String(req.body?.verificationStatus || 'self_reported');
        if (title.length < 5 || title.length > 160 || description.length < 20 || description.length > 2000
            || category.length < 2 || category.length > 80 || targetMarket.length < 2 || targetMarket.length > 120
            || willingnessMinor === null || reservationMinor === null
            || !Number.isInteger(urgency) || urgency < 1 || urgency > 5
            || !['self_reported', 'interviewed', 'purchase_intent', 'verified'].includes(verificationStatus)) {
            return res.status(400).json({ error: 'Demand-Signal enthält ungültige oder zu kurze Felder.' });
        }
        const fingerprint = hashValue(`${req.portalUser.id}|${category}|${targetMarket}|${demandCompiler.tokens(title + ' ' + description).slice(0, 20).sort().join(' ')}`);
        const now = Date.now();
        const result = await run(`INSERT OR IGNORE INTO portal_demand_signals
            (user_id, problem_title, problem_description, category, target_market, currency, willingness_to_pay_minor,
             reservation_minor, urgency, verification_status, evidence_reference, fingerprint_hash, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            req.portalUser.id, title, description, category, targetMarket, currency, willingnessMinor,
            reservationMinor, urgency, verificationStatus, String(req.body?.evidenceReference || '').trim().slice(0, 300), fingerprint, now, now);
        if (!result.changes) return res.status(409).json({ error: 'Ein gleiches Demand-Signal wurde bereits erfasst.' });
        res.status(201).json({ signalId: Number(result.lastID), verificationStatus });
    } catch (error) { next(error); }
});

app.post('/api/demand-compiler/compile', requireUser, async (req, res, next) => {
    try {
        const signals = await all(`SELECT * FROM portal_demand_signals WHERE user_id = ? ORDER BY created_at DESC LIMIT 1000`, req.portalUser.id);
        const compiled = demandCompiler.compileDemand(signals);
        await transaction(async tx => {
            await tx.run('DELETE FROM portal_demand_clusters WHERE user_id = ?', req.portalUser.id);
            for (const cluster of compiled) {
                await tx.run(`INSERT INTO portal_demand_clusters
                    (user_id, title, description, category, target_market, currency, signal_count, willingness_to_pay_minor,
                     verified_reservation_minor, opportunity_score, status, source_signal_ids_json, compiled_at, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    req.portalUser.id, cluster.title, cluster.description, cluster.category, cluster.targetMarket, cluster.currency,
                    cluster.signalCount, cluster.willingnessToPayMinor, cluster.verifiedReservationMinor, cluster.opportunityScore,
                    cluster.status, JSON.stringify(cluster.signalIds), Date.now(), Date.now(), Date.now());
            }
        });
        res.json({ clusters: compiled });
    } catch (error) { next(error); }
});

app.get('/api/economic-exchange', requireUser, async (req, res, next) => {
    try {
        const [listings, matches] = await Promise.all([
            all(`SELECT l.id, l.venture_id AS ventureId, v.name AS ventureName, l.side, l.title, l.description,
                    l.category, l.target_market AS targetMarket, l.price_model AS priceModel,
                    l.amount_minor AS amountMinor, l.currency, l.tags_json AS tagsJson, l.status,
                    l.created_at AS createdAt, l.updated_at AS updatedAt
                 FROM portal_economic_exchange_listings l
                 JOIN portal_ventures v ON v.id = l.venture_id AND v.user_id = l.user_id
                 WHERE l.user_id = ? ORDER BY l.updated_at DESC`, req.portalUser.id),
            all(`SELECT m.id, m.demand_listing_id AS demandListingId, m.capability_listing_id AS capabilityListingId,
                    m.score, m.rationale_json AS rationaleJson, m.status, m.created_at AS createdAt, m.updated_at AS updatedAt,
                    d.title AS demandTitle, c.title AS capabilityTitle, vd.name AS demandVenture, vc.name AS capabilityVenture
                 FROM portal_economic_exchange_matches m
                 JOIN portal_economic_exchange_listings d ON d.id = m.demand_listing_id AND d.user_id = m.user_id
                 JOIN portal_economic_exchange_listings c ON c.id = m.capability_listing_id AND c.user_id = m.user_id
                 JOIN portal_ventures vd ON vd.id = d.venture_id
                 JOIN portal_ventures vc ON vc.id = c.venture_id
                 WHERE m.user_id = ? ORDER BY m.score DESC, m.id DESC LIMIT 100`, req.portalUser.id),
        ]);
        res.json({
            listings: listings.map(item => ({ ...item, tags: JSON.parse(item.tagsJson || '[]'), tagsJson: undefined })),
            matches: matches.map(item => ({ ...item, rationale: JSON.parse(item.rationaleJson || '{}'), rationaleJson: undefined })),
        });
    } catch (error) { next(error); }
});

app.post('/api/economic-exchange/listings', requireUser, async (req, res, next) => {
    try {
        const ventureId = Number(req.body?.ventureId);
        const side = String(req.body?.side || '');
        const title = String(req.body?.title || '').trim();
        const description = String(req.body?.description || '').trim();
        const category = String(req.body?.category || '').trim();
        const targetMarket = String(req.body?.targetMarket || 'Deutschland').trim();
        const priceModel = String(req.body?.priceModel || 'negotiable').trim();
        const currency = normalizePortalCurrency(req.body?.currency, 'EUR');
        const amountMinor = parsePortalMinorAmount(req.body?.amountMinor);
        const tags = Array.isArray(req.body?.tags) ? req.body.tags.map(tag => String(tag).trim().slice(0, 40)).filter(Boolean).slice(0, 12) : [];
        if (!Number.isSafeInteger(ventureId) || ventureId < 1 || !['demand', 'capability'].includes(side)
            || title.length < 3 || title.length > 160 || description.length < 10 || description.length > 1500
            || !category || category.length > 80 || targetMarket.length < 2 || targetMarket.length > 120
            || !['fixed', 'hourly', 'revenue_share', 'negotiable', 'barter'].includes(priceModel)
            || (amountMinor !== null && !Number.isSafeInteger(amountMinor))) {
            return res.status(400).json({ error: 'Das Exchange-Angebot enthält ungültige oder zu lange Felder.' });
        }
        const venture = await get('SELECT id FROM portal_ventures WHERE id = ? AND user_id = ?', ventureId, req.portalUser.id);
        if (!venture) return res.status(404).json({ error: 'Venture wurde nicht gefunden.' });
        const now = Date.now();
        const result = await run(`INSERT INTO portal_economic_exchange_listings
            (user_id, venture_id, side, title, description, category, target_market, price_model, amount_minor, currency, tags_json, status, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
            req.portalUser.id, ventureId, side, title, description, category, targetMarket, priceModel,
            amountMinor, currency, JSON.stringify(tags), now, now);
        res.status(201).json({ listingId: Number(result.lastID) });
    } catch (error) { next(error); }
});

app.post('/api/economic-exchange/match', requireUser, async (req, res, next) => {
    try {
        const [demands, capabilities] = await Promise.all([
            all(`SELECT * FROM portal_economic_exchange_listings WHERE user_id = ? AND side = 'demand' AND status = 'active'`, req.portalUser.id),
            all(`SELECT * FROM portal_economic_exchange_listings WHERE user_id = ? AND side = 'capability' AND status = 'active'`, req.portalUser.id),
        ]);
        let created = 0;
        for (const demand of demands) {
            for (const capability of capabilities) {
                const match = exchangeMatchScore(demand, capability);
                if (match.score < 35) continue;
                const result = await run(`INSERT OR IGNORE INTO portal_economic_exchange_matches
                    (user_id, demand_listing_id, capability_listing_id, score, rationale_json, status, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, 'proposed', ?, ?)`, req.portalUser.id, demand.id, capability.id, match.score,
                    JSON.stringify({ matchingTerms: match.overlap, sameMarket: match.sameMarket, sameCategory: match.sameCategory, note: 'Kooperationsvorschlag, kein Vertrag und keine Leistungszusage.' }), Date.now(), Date.now());
                if (result.changes) created += 1;
            }
        }
        res.json({ compared: demands.length * capabilities.length, created });
    } catch (error) { next(error); }
});

app.post('/api/economic-exchange/matches/:id/status', requireUser, async (req, res, next) => {
    try {
        const matchId = Number(req.params.id);
        const status = String(req.body?.status || '');
        if (!['approved', 'rejected'].includes(status) || !Number.isSafeInteger(matchId)) return res.status(400).json({ error: 'Ungültige Match-ID oder Entscheidung.' });
        const now = Date.now();
        const result = await run(`UPDATE portal_economic_exchange_matches SET status = ?, updated_at = ?
            WHERE id = ? AND user_id = ? AND status = 'proposed'`, status, now, matchId, req.portalUser.id);
        if (!result.changes) return res.status(409).json({ error: 'Kooperationsvorschlag ist nicht mehr offen.' });
        res.json({ id: matchId, status, contractCreated: false });
    } catch (error) { next(error); }
});

app.get('/api/ventures', requireUser, async (req, res, next) => {
    try {
        const ventures = await all(`SELECT id, name, niche, target_market AS targetMarket, offer,
                monthly_goal_cents AS monthlyGoalCents, stage, verified_revenue_cents AS verifiedRevenueCents,
                platform_share_cents AS platformShareCents, owner_share_cents AS ownerShareCents,
                created_at AS createdAt, updated_at AS updatedAt
             FROM portal_ventures WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100`, req.portalUser.id);
        const totals = await get(`SELECT COUNT(*) AS ventures, COALESCE(SUM(verified_revenue_cents),0) AS revenueCents,
                COALESCE(SUM(platform_share_cents),0) AS platformShareCents,
                COALESCE(SUM(owner_share_cents),0) AS ownerShareCents FROM portal_ventures WHERE user_id = ?`, req.portalUser.id);
        const revenues = await all(`SELECT id, venture_id AS ventureId, amount_cents AS amountCents,
                platform_share_cents AS platformShareCents, owner_share_cents AS ownerShareCents,
                source, external_reference AS externalReference, status, verified_at AS verifiedAt, created_at AS createdAt
             FROM portal_venture_revenue WHERE user_id = ? ORDER BY created_at DESC LIMIT 100`, req.portalUser.id);
        res.json({ ventures, revenues, totals, platformShareRate: 0.30 });
    } catch (error) { next(error); }
});

app.post('/api/ventures', requireUser, async (req, res, next) => {
    try {
        const input = normalizeVenture(req.body);
        const now = Date.now();
        const result = await run(`INSERT INTO portal_ventures(user_id,name,niche,target_market,offer,monthly_goal_cents,created_at,updated_at)
             VALUES(?,?,?,?,?,?,?,?)`, req.portalUser.id, input.name, input.niche, input.targetMarket, input.offer, input.monthlyGoalCents, now, now);
        const venture = await get(`SELECT id,name,niche,target_market AS targetMarket,offer,monthly_goal_cents AS monthlyGoalCents,
            stage,verified_revenue_cents AS verifiedRevenueCents,platform_share_cents AS platformShareCents,
            owner_share_cents AS ownerShareCents,created_at AS createdAt,updated_at AS updatedAt
            FROM portal_ventures WHERE id=? AND user_id=?`, result.lastID, req.portalUser.id);
        res.status(201).json({ venture });
    } catch (error) { if (error.statusCode) return res.status(error.statusCode).json({ error: error.message }); next(error); }
});

app.post('/api/ventures/:ventureId/revenue', requireUser, async (req, res, next) => {
    const ventureId = Number(req.params.ventureId);
    try {
        const revenue = normalizeRevenue(req.body);
        const shares = calculateShare(revenue.amountCents);
        const result = await transaction(async tx => {
            const venture = await tx.get('SELECT id,verified_revenue_cents,stage FROM portal_ventures WHERE id=? AND user_id=?', ventureId, req.portalUser.id);
            if (!venture) return null;
            await tx.run(`INSERT INTO portal_venture_revenue(venture_id,user_id,amount_cents,platform_share_cents,owner_share_cents,source,external_reference,created_at)
                VALUES(?,?,?,?,?,?,?,?)`, ventureId, req.portalUser.id, revenue.amountCents, shares.platformShareCents,
                shares.ownerShareCents, revenue.source, revenue.externalReference, Date.now());
            await tx.run('UPDATE portal_ventures SET updated_at=? WHERE id=? AND user_id=?', Date.now(), ventureId, req.portalUser.id);
            return tx.get(`SELECT id,stage,verified_revenue_cents AS verifiedRevenueCents,platform_share_cents AS platformShareCents,
                owner_share_cents AS ownerShareCents FROM portal_ventures WHERE id=? AND user_id=?`, ventureId, req.portalUser.id);
        });
        if (!result) return res.status(404).json({ error: 'Venture nicht gefunden.' });
        res.status(201).json({ venture: result, revenue: { ...revenue, ...shares } });
    } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ error: 'Dieser externe Umsatz wurde bereits verbucht.' });
        if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
        next(error);
    }
});

function publicBase(req) {
    return String(process.env.SOCIAL_OAUTH_REDIRECT_BASE_URL || process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

app.get('/api/marketing/campaign-summary', requireUser, async (_req, res, next) => {
    try {
        const now = Date.now();
        const [last7d, last30d, bot30d, sources, funnel] = await Promise.all([
            get('SELECT COUNT(*) AS count FROM portal_campaign_clicks WHERE is_bot = 0 AND created_at >= ?', now - 7 * 86400000),
            get('SELECT COUNT(*) AS count FROM portal_campaign_clicks WHERE is_bot = 0 AND created_at >= ?', now - 30 * 86400000),
            get('SELECT COUNT(*) AS count FROM portal_campaign_clicks WHERE is_bot = 1 AND created_at >= ?', now - 30 * 86400000),
            all(`SELECT source, medium, COUNT(*) AS count
                 FROM portal_campaign_clicks WHERE is_bot = 0 AND created_at >= ?
                 GROUP BY source, medium ORDER BY count DESC LIMIT 20`, now - 30 * 86400000),
            all(`SELECT variant, event_type AS eventType, COUNT(*) AS count,
                        COUNT(DISTINCT visitor_hash) AS uniqueVisitors
                 FROM portal_funnel_events WHERE is_bot = 0 AND created_at >= ?
                 GROUP BY variant, event_type ORDER BY variant, event_type`, now - 30 * 86400000),
        ]);
        res.json({ last7d: Number(last7d?.count || 0), last30d: Number(last30d?.count || 0), bot30d: Number(bot30d?.count || 0), sources, funnel });
    } catch (error) { next(error); }
});

app.get('/api/social/overview', requireUser, async (req, res, next) => {
    try {
        const accounts = await all(`SELECT id, platform, provider_account_id AS providerAccountId, label, status, expires_at AS expiresAt, created_at AS createdAt FROM portal_social_accounts WHERE user_id = ? ORDER BY platform`, req.portalUser.id);
        const media = await all(`SELECT id, filename, media_type AS mediaType, bytes, created_at AS createdAt FROM portal_social_media WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`, req.portalUser.id);
        const mediaUsage = await get(`SELECT COALESCE(SUM(bytes), 0) AS bytes FROM portal_social_media WHERE user_id = ?`, req.portalUser.id);
        const clips = await all(`SELECT id, media_id AS mediaId, format, start_seconds AS startSeconds, duration_seconds AS durationSeconds, status, progress, error, bytes, created_at AS createdAt FROM portal_social_clips WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`, req.portalUser.id);
        const posts = await all(`SELECT p.id, p.account_id AS accountId, p.provider_post_id AS providerPostId, a.platform, a.label AS accountLabel, p.clip_id AS clipId, p.title, p.content, p.status, p.scheduled_at AS scheduledAt, p.provider_url AS providerUrl, p.error, p.error_code AS errorCode, p.error_kind AS errorKind, p.publish_attempts AS publishAttempts, p.next_attempt_at AS nextAttemptAt, p.last_attempt_at AS lastAttemptAt, p.idempotency_key AS idempotencyKey, p.created_at AS createdAt FROM portal_social_posts p JOIN portal_social_accounts a ON a.id = p.account_id WHERE p.user_id = ? ORDER BY p.created_at DESC LIMIT 100`, req.portalUser.id);
        const health = [];
        for (const account of accounts) {
            try {
                const fullAccount = await get(`SELECT * FROM portal_social_accounts WHERE id = ? AND user_id = ?`, account.id, req.portalUser.id);
                const checked = await socialAutomation.checkAccount(fullAccount);
                await run(`UPDATE portal_social_accounts SET token_ciphertext = ?, expires_at = ?, label = ?, status = 'active', updated_at = ? WHERE id = ?`, socialAutomation.encryptTokens(checked.tokens), checked.tokens.expiresAt || fullAccount.expires_at, checked.label || fullAccount.label, Date.now(), account.id);
                health.push({ accountId: account.id, platform: account.platform, healthy: true, label: checked.label });
            } catch (error) {
                await run(`UPDATE portal_social_accounts SET status = 'blocked', updated_at = ? WHERE id = ?`, Date.now(), account.id);
                account.status = 'blocked'; health.push({ accountId: account.id, platform: account.platform, healthy: false, error: error.message.slice(0, 500) });
            }
        }
        const metricsByAccount = new Map();
        for (const post of posts.filter(item => item.status === 'published' && item.providerPostId).slice(0, 10)) {
            try {
                if (!metricsByAccount.has(post.accountId)) {
                    const fullAccount = await get(`SELECT * FROM portal_social_accounts WHERE id = ? AND user_id = ?`, post.accountId, req.portalUser.id);
                    if (fullAccount) metricsByAccount.set(post.accountId, fullAccount);
                }
                const fullAccount = metricsByAccount.get(post.accountId);
                post.metrics = fullAccount ? await socialAutomation.getPostMetrics(fullAccount, post.providerPostId) : null;
            } catch (error) {
                post.metricsError = error.message.slice(0, 300);
            }
        }
        res.json({ accounts, accountHealth: health, media, mediaUsage: { bytes: Number(mediaUsage?.bytes || 0), limitBytes: socialMediaMaxBytesPerUser, retentionDays: socialMediaRetentionDays }, clips, posts, providers: [...socialAutomation.platforms].map(platform => ({ platform, label: socialAutomation.providerConfiguration(platform)?.label, configured: Boolean(socialAutomation.providerConfiguration(platform)?.configured) })) });
    } catch (error) { next(error); }
});

app.get('/api/social/oauth/:platform/start', requireUser, (req, res) => {
    const platform = req.params.platform;
    const state = crypto.randomBytes(32).toString('base64url');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const redirectUri = `${publicBase(req)}/api/social/oauth/${platform}/callback`;
    try {
        const url = socialAutomation.oauthStart(platform, redirectUri, state, verifier);
        run(`INSERT INTO portal_social_oauth_states(state, user_id, platform, redirect_uri, code_verifier, expires_at) VALUES (?, ?, ?, ?, ?, ?)`, state, req.portalUser.id, platform, redirectUri, verifier, Date.now() + 10 * 60_000)
            .then(() => res.redirect(url)).catch(error => res.status(400).json({ error: error.message }));
    } catch (error) { res.status(400).json({ error: error.message }); }
});

app.get('/api/social/oauth/:platform/callback', async (req, res) => {
    try {
        const state = String(req.query.state || '');
        const attempt = await get(`SELECT * FROM portal_social_oauth_states WHERE state = ? AND expires_at > ?`, state, Date.now());
        if (!attempt || attempt.platform !== req.params.platform || !req.query.code) throw new Error('OAuth-Anfrage ist ungültig oder abgelaufen.');
        await run('DELETE FROM portal_social_oauth_states WHERE state = ?', state);
        const tokens = await socialAutomation.exchangeCode(attempt.platform, attempt.redirect_uri, String(req.query.code), attempt.code_verifier);
        if (!tokens.providerAccountId) throw new Error('Der Anbieter lieferte keine eindeutige Konto-ID.');
        const account = await get(`SELECT id FROM portal_social_accounts WHERE user_id = ? AND platform = ? AND provider_account_id = ?`, attempt.user_id, attempt.platform, tokens.providerAccountId);
        if (account) await run(`UPDATE portal_social_accounts SET label = ?, token_ciphertext = ?, expires_at = ?, status = 'active', updated_at = ? WHERE id = ?`, tokens.label, socialAutomation.encryptTokens(tokens), tokens.expiresAt, Date.now(), account.id);
        else await run(`INSERT INTO portal_social_accounts(user_id, platform, provider_account_id, label, token_ciphertext, expires_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`, attempt.user_id, attempt.platform, tokens.providerAccountId, tokens.label, socialAutomation.encryptTokens(tokens), tokens.expiresAt, Date.now(), Date.now());
        await auditAccountEvent(attempt.user_id, 'social.connected', { platform: attempt.platform });
        res.redirect('/dashboard?module=social&oauth=connected');
    } catch (error) {
        console.error('[SocialOAuth]', error.message);
        res.redirect('/dashboard?module=social&oauth=failed');
    }
});

app.delete('/api/social/accounts/:id', requireUser, async (req, res, next) => {
    try {
        const result = await run(`UPDATE portal_social_accounts SET status = 'revoked', token_ciphertext = '', updated_at = ? WHERE id = ? AND user_id = ?`, Date.now(), Number(req.params.id), req.portalUser.id);
        if (!result.changes) return res.status(404).json({ error: 'Verbindung nicht gefunden.' });
        await auditAccountEvent(req.portalUser.id, 'social.disconnected', { accountId: Number(req.params.id) }, req);
        res.status(204).end();
    } catch (error) { next(error); }
});

app.post('/api/social/clips/plan', requireUser, async (req, res, next) => {
    try {
        const media = await get(`SELECT * FROM portal_social_media WHERE id = ? AND user_id = ?`, String(req.body?.mediaId || ''), req.portalUser.id);
        if (!media) return res.status(404).json({ error: 'Mediendatei nicht gefunden.' });
        const format = ['9:16', '1:1', '16:9'].includes(req.body?.format) ? req.body.format : '9:16';
        const segments = req.body?.automatic ? await socialAutomation.analyzeClipSegments(media.file_path) : socialAutomation.clipSegments(req.body?.segments);
        const created = [];
        for (const segment of segments) {
            const id = crypto.randomUUID();
            await run(`INSERT INTO portal_social_clips(id, user_id, media_id, public_token, public_token_expires_at, format, start_seconds, duration_seconds, status, progress, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, ?)`, id, req.portalUser.id, media.id, crypto.randomBytes(32).toString('hex'), Date.now() + 2 * 60 * 60 * 1000, format, segment.start, segment.duration, Date.now(), Date.now());
            created.push(id);
        }
        res.status(202).json({ clipIds: created, queued: created.length });
        setImmediate(processSocialClipQueue);
    } catch (error) {
        if (!error.statusCode) error.statusCode = 400;
        next(error);
    }
});

let clipQueueRunning = false;
async function processSocialClipQueue() {
    if (clipQueueRunning) return;
    clipQueueRunning = true;
    try {
        const jobs = await all(`SELECT c.*, m.file_path AS source_path FROM portal_social_clips c JOIN portal_social_media m ON m.id = c.media_id WHERE c.status = 'queued' ORDER BY c.created_at LIMIT 3`);
        for (const job of jobs) {
            await run(`UPDATE portal_social_clips SET status = 'processing', progress = 10, updated_at = ? WHERE id = ?`, Date.now(), job.id);
            const output = path.join(socialMediaRoot, String(job.user_id), 'clips', `${job.id}.mp4`);
            try {
                await socialAutomation.renderClip(job.source_path, output, { start: job.start_seconds, duration: job.duration_seconds }, job.format);
                const stat = await fs.promises.stat(output);
                await run(`UPDATE portal_social_clips SET status = 'ready', progress = 100, file_path = ?, bytes = ?, error = NULL, updated_at = ? WHERE id = ?`, output, stat.size, Date.now(), job.id);
                await auditAccountEvent(job.user_id, 'social_clip.rendered', { clipId: job.id, bytes: stat.size });
            } catch (error) {
                await run(`UPDATE portal_social_clips SET status = 'failed', error = ?, updated_at = ? WHERE id = ?`, error.message.slice(0, 1000), Date.now(), job.id);
            }
        }
    } finally { clipQueueRunning = false; }
}

app.post('/api/social/clips/:id/retry', requireUser, async (req, res, next) => {
    try {
        const result = await run(`UPDATE portal_social_clips SET status = 'queued', progress = 0, error = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'failed'`, Date.now(), req.params.id, req.portalUser.id);
        if (!result.changes) return res.status(409).json({ error: 'Nur fehlgeschlagene Clips können erneut gestartet werden.' });
        setImmediate(processSocialClipQueue); res.status(202).json({ status: 'queued' });
    } catch (error) { next(error); }
});

app.delete('/api/social/clips/:id', requireUser, async (req, res, next) => {
    try {
        const clip = await get(`SELECT file_path FROM portal_social_clips WHERE id = ? AND user_id = ? AND status IN ('queued','failed','ready')`, req.params.id, req.portalUser.id);
        if (!clip) return res.status(409).json({ error: 'Aktiver Clip kann nicht gelöscht werden.' });
        if (clip.file_path) await fs.promises.rm(clip.file_path, { force: true });
        await run(`DELETE FROM portal_social_clips WHERE id = ? AND user_id = ?`, req.params.id, req.portalUser.id);
        res.status(204).end();
    } catch (error) { next(error); }
});

app.post('/api/social/posts/:id/cancel', requireUser, async (req, res, next) => {
    try {
        const result = await run(`UPDATE portal_social_posts SET status = 'cancelled', updated_at = ? WHERE id = ? AND user_id = ? AND status IN ('draft','approved')`, Date.now(), Number(req.params.id), req.portalUser.id);
        if (!result.changes) return res.status(409).json({ error: 'Beitrag kann nicht mehr abgebrochen werden.' });
        res.json({ status: 'cancelled' });
    } catch (error) { next(error); }
});

app.get('/api/social/clips/:id/download', requireUser, async (req, res, next) => {
    try {
        const clip = await get(`SELECT * FROM portal_social_clips WHERE id = ? AND user_id = ? AND status = 'ready'`, req.params.id, req.portalUser.id);
        if (!clip) return res.status(404).json({ error: 'Fertiger Clip nicht gefunden.' });
        res.download(clip.file_path, `clip-${clip.id}.mp4`);
    } catch (error) { next(error); }
});
app.get('/api/social/clips/:id/thumbnail', requireUser, async (req, res, next) => {
    try {
        const clip = await get(`SELECT file_path AS filePath FROM portal_social_clips WHERE id = ? AND user_id = ? AND status = 'ready'`, req.params.id, req.portalUser.id);
        if (!clip) return res.status(404).json({ error: 'Fertiger Clip nicht gefunden.' });
        const thumbnailPath = clip.filePath.replace(/\.[^.]+$/, '') + '.jpg';
        if (!fs.existsSync(thumbnailPath)) return res.status(404).json({ error: 'Vorschaubild ist nicht verfügbar.' });
        res.type('image/jpeg').sendFile(thumbnailPath);
    } catch (error) { next(error); }
});
app.get('/api/social/clips/:id/manifest', requireUser, async (req, res, next) => {
    try {
        const clip = await get(`SELECT file_path AS filePath FROM portal_social_clips WHERE id = ? AND user_id = ? AND status = 'ready'`, req.params.id, req.portalUser.id);
        if (!clip) return res.status(404).json({ error: 'Fertiger Clip nicht gefunden.' });
        const manifestPath = `${clip.filePath}.manifest.json`;
        if (!fs.existsSync(manifestPath)) return res.status(404).json({ error: 'Render-Manifest ist nicht verfügbar.' });
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        delete manifest.outputPath;
        delete manifest.manifestPath;
        delete manifest.thumbnailPath;
        res.json(manifest);
    } catch (error) { next(error); }
});
app.get('/social-media/clips/:id/:token', async (req, res, next) => {
    try {
        const clip = await get(`SELECT * FROM portal_social_clips WHERE id = ? AND public_token = ? AND public_token_expires_at > ? AND status = 'ready'`, req.params.id, req.params.token, Date.now());
        if (!clip) return res.status(404).end();
        res.set('Cache-Control', 'private, max-age=300');
        res.type('video/mp4').sendFile(clip.file_path);
    } catch (error) { next(error); }
});

app.post('/api/social/posts/generate', requireUser, async (req, res, next) => {
    try {
        const account = await get(`SELECT platform FROM portal_social_accounts WHERE id = ? AND user_id = ? AND status = 'active'`, Number(req.body?.accountId), req.portalUser.id);
        if (!account) return res.status(400).json({ error: 'Aktives Konto ist erforderlich.' });
        const topic = String(req.body?.topic || '').trim();
        if (topic.length < 5 || topic.length > 500) return res.status(400).json({ error: 'Thema muss zwischen 5 und 500 Zeichen lang sein.' });
        const variants = {
            tiktok: `Hook: ${topic}\n\n3 zentrale Aussagen: [aus dem Clip ergänzen]\n\nCTA: Speichern und teilen.`,
            instagram: `${topic}\n\nDer wichtigste Punkt in einem Satz.\n\nWas ist deine Erfahrung dazu?`,
            youtube: `${topic}\n\nIn diesem Clip zeige ich die wichtigsten Erkenntnisse. Prüfe Fakten, Quellen und Rechte vor Veröffentlichung.`,
            facebook: `${topic}\n\nHier ist der Kernpunkt für unsere Community. Welche Perspektive hast du?`,
            x: topic.slice(0, 230) + ' Was ist deine Sicht?',
        };
        res.json({ content: variants[account.platform] || variants.instagram, title: topic.slice(0, 120) });
    } catch (error) { next(error); }
});

app.post('/api/social/posts', requireUser, async (req, res, next) => {
    try {
        const account = await get(`SELECT * FROM portal_social_accounts WHERE id = ? AND user_id = ? AND status = 'active'`, Number(req.body?.accountId), req.portalUser.id);
        if (!account) return res.status(400).json({ error: 'Aktive Plattformverbindung ist erforderlich.' });
        const clip = req.body?.clipId ? await get(`SELECT * FROM portal_social_clips WHERE id = ? AND user_id = ? AND status = 'ready'`, String(req.body.clipId), req.portalUser.id) : null;
        if (req.body?.clipId && !clip) return res.status(400).json({ error: 'Fertiger Clip ist erforderlich.' });
        const content = String(req.body?.content || '').trim();
        if (!content || content.length > 5000) return res.status(400).json({ error: 'Beitragstext muss 1 bis 5000 Zeichen lang sein.' });
        const scheduledAt = req.body?.scheduledAt ? Date.parse(req.body.scheduledAt) : null;
        if (req.body?.scheduledAt && !Number.isFinite(scheduledAt)) return res.status(400).json({ error: 'Ungültiger Veröffentlichungszeitpunkt.' });
        const result = await run(`INSERT INTO portal_social_posts(user_id, account_id, clip_id, title, content, status, scheduled_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?)`, req.portalUser.id, account.id, clip?.id || null, String(req.body?.title || '').slice(0, 120), content, scheduledAt, Date.now(), Date.now());
        res.status(201).json({ id: Number(result.lastID) });
    } catch (error) { next(error); }
});

app.post('/api/social/posts/:id/approve', requireUser, async (req, res, next) => {
    try {
        const result = await run(`UPDATE portal_social_posts SET status = 'approved', approved_at = ?, updated_at = ? WHERE id = ? AND user_id = ? AND status = 'draft'`, Date.now(), Date.now(), Number(req.params.id), req.portalUser.id);
        if (!result.changes) return res.status(409).json({ error: 'Beitrag ist nicht mehr als Entwurf verfügbar.' });
        await auditAccountEvent(req.portalUser.id, 'social_post.approved', { postId: Number(req.params.id) }, req);
        res.json({ status: 'approved' });
        setImmediate(publishDueSocialPosts);
    } catch (error) { next(error); }
});

app.post('/internal/social/owner-publish', async (req, res, next) => {
    try {
        const expectedToken = String(process.env.INTERNAL_AGENT_API_TOKEN || '');
        const receivedToken = String(req.get('x-internal-agent-token') || '');
        if (!expectedToken || receivedToken !== expectedToken) return res.status(403).json({ error: 'Interne Veröffentlichung ist nicht autorisiert.' });
        if (process.env.SOCIAL_PUBLISHING_ENABLED !== 'true') return res.status(409).json({ error: 'Social Publishing ist derzeit deaktiviert.' });
        const platform = String(req.body?.platform || '').toLowerCase();
        const content = String(req.body?.content || '').trim();
        if (!socialAutomation.platforms.has(platform) || !content || content.length > 5000) return res.status(400).json({ error: 'Ungültige Plattform oder Beitragstext.' });
        const configuredOwnerId = Number(process.env.PORTAL_SOCIAL_OWNER_USER_ID || 0);
        const query = `SELECT a.*, u.id AS owner_user_id FROM portal_social_accounts a JOIN portal_users u ON u.id = a.user_id
             WHERE a.platform = ? AND a.status = 'active' ${configuredOwnerId ? 'AND a.user_id = ?' : ''}
             ORDER BY a.updated_at DESC`;
        const candidates = configuredOwnerId
            ? await all(query, platform, configuredOwnerId)
            : await all(query, platform);
        const account = configuredOwnerId ? candidates[0] : candidates.length === 1 ? candidates[0] : null;
        if (!account) return res.status(409).json({ error: 'Für die automatische Veröffentlichung wurde kein eindeutiges aktives Betreiberkonto gefunden.' });
        const scheduledAt = req.body?.scheduledAt ? Date.parse(req.body.scheduledAt) : Date.now();
        if (!Number.isFinite(scheduledAt)) return res.status(400).json({ error: 'Ungültiger Veröffentlichungszeitpunkt.' });
        const now = Date.now();
        const suppliedIdempotencyKey = String(req.body?.idempotencyKey || '').trim();
        if (suppliedIdempotencyKey.length > 200) return res.status(400).json({ error: 'Idempotency-Key ist zu lang.' });
        const idempotencyKey = suppliedIdempotencyKey || `owner-social:${crypto.createHash('sha256').update(`${account.owner_user_id}\0${platform}\0${content}\0${scheduledAt}`).digest('hex')}`;
        const existing = await get(`SELECT id, status, scheduled_at, provider_post_id, provider_url, publish_attempts, next_attempt_at, error_code, error_kind, error FROM portal_social_posts WHERE user_id = ? AND idempotency_key = ?`, account.owner_user_id, idempotencyKey);
        if (existing) {
            return res.status(200).json({
                postId: Number(existing.id),
                status: existing.status,
                idempotencyKey,
                idempotentReplay: true,
                scheduledAt: existing.scheduled_at,
                providerPostId: existing.provider_post_id,
                providerUrl: existing.provider_url,
                publishAttempts: Number(existing.publish_attempts || 0),
                nextAttemptAt: existing.next_attempt_at,
                error: existing.error,
                errorCode: existing.error_code,
                errorKind: existing.error_kind,
            });
        }
        let result;
        try {
            result = await run(
                `INSERT INTO portal_social_posts(user_id, account_id, clip_id, title, content, status, scheduled_at, approved_at, idempotency_key, created_at, updated_at)
                 VALUES (?, ?, NULL, ?, ?, 'approved', ?, ?, ?, ?, ?)`,
                account.owner_user_id, account.id, String(req.body?.title || content).slice(0, 120), content, scheduledAt, now, idempotencyKey, now, now,
            );
        } catch (error) {
            if (error.code !== 'SQLITE_CONSTRAINT') throw error;
            const duplicate = await get(`SELECT * FROM portal_social_posts WHERE user_id = ? AND idempotency_key = ?`, account.owner_user_id, idempotencyKey);
            if (!duplicate) throw error;
            return res.status(200).json({ postId: Number(duplicate.id), status: duplicate.status, idempotencyKey, idempotentReplay: true, publishAttempts: Number(duplicate.publish_attempts || 0), errorCode: duplicate.error_code, errorKind: duplicate.error_kind });
        }
        await auditAccountEvent(account.owner_user_id, 'social_post.owner_automation_approved', { postId: Number(result.lastID), platform, idempotencyKey });
        if (scheduledAt <= now) setImmediate(publishDueSocialPosts);
        res.status(201).json({ postId: Number(result.lastID), status: scheduledAt <= now ? 'queued_for_publishing' : 'scheduled', idempotencyKey, idempotentReplay: false, publishAttempts: 0 });
    } catch (error) { next(error); }
});

let socialPublishQueueRunning = false;

async function publishDueSocialPosts() {
    if (process.env.SOCIAL_PUBLISHING_ENABLED !== 'true' || socialPublishQueueRunning) return;
    socialPublishQueueRunning = true;
    const now = Date.now();
    try {
        const stale = await all(`SELECT id, publish_attempts FROM portal_social_posts WHERE status = 'publishing' AND updated_at <= ?`, now - 5 * 60 * 1000);
        for (const post of stale) {
            const attempt = Number(post.publish_attempts || 0) + 1;
            const failure = socialAutomation.providerFailureMetadata({ name: 'TimeoutError', message: 'Veröffentlichung wurde nach einem Neustart oder Timeout sicher abgebrochen.' }, attempt, SOCIAL_PUBLISH_MAX_ATTEMPTS, SOCIAL_PUBLISH_RETRY_BASE_MS, SOCIAL_PUBLISH_RETRY_MAX_MS);
            await run(`UPDATE portal_social_posts SET status = ?, error = ?, error_code = ?, error_kind = ?, error_metadata_json = ?, publish_attempts = ?, last_attempt_at = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?`, failure.canRetry ? 'approved' : 'failed', 'Veröffentlichung wurde nach einem Neustart oder Timeout sicher abgebrochen.', failure.errorCode, failure.errorKind, JSON.stringify({ ...failure, recoveredAfterRestart: true }), attempt, now, failure.nextAttemptAt, now, post.id);
        }
        const posts = await all(`SELECT p.*, a.platform, a.provider_account_id, a.token_ciphertext, a.expires_at, a.status AS account_status, c.file_path AS clip_path, c.public_token FROM portal_social_posts p JOIN portal_social_accounts a ON a.id = p.account_id LEFT JOIN portal_social_clips c ON c.id = p.clip_id WHERE p.status = 'approved' AND (p.scheduled_at IS NULL OR p.scheduled_at <= ?) AND COALESCE(p.next_attempt_at, 0) <= ? AND a.status = 'active' ORDER BY p.created_at LIMIT 10`, now, now);
        for (const post of posts) {
            const claimed = await run(`UPDATE portal_social_posts SET status = 'publishing', last_attempt_at = ?, error = NULL, error_code = NULL, error_kind = NULL, error_metadata_json = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ? AND status = 'approved'`, Date.now(), Date.now(), post.id);
            if (!claimed.changes) continue;
            try {
                const mediaUrl = post.public_token ? `${publicBase({ protocol: 'https', get: () => '' })}/social-media/clips/${post.clip_id}/${post.public_token}` : null;
                const mediaBuffer = post.clip_path ? await fs.promises.readFile(post.clip_path) : null;
                const account = { ...post, token_ciphertext: post.token_ciphertext, expires_at: post.expires_at };
                const published = await socialAutomation.publishPost(account, post, mediaUrl, mediaBuffer);
                if (published.tokens) {
                    await run(`UPDATE portal_social_accounts SET token_ciphertext = ?, expires_at = ?, updated_at = ? WHERE id = ?`, socialAutomation.encryptTokens(published.tokens), published.tokens.expiresAt, Date.now(), post.account_id);
                }
                await run(`UPDATE portal_social_posts SET status = 'published', provider_post_id = ?, provider_url = ?, published_at = ?, error = NULL, error_code = NULL, error_kind = NULL, error_metadata_json = NULL, next_attempt_at = NULL, publish_attempts = publish_attempts + 1, updated_at = ? WHERE id = ?`, published.providerPostId, published.url, Date.now(), Date.now(), post.id);
                await auditAccountEvent(post.user_id, 'social_post.published', { postId: post.id, platform: post.platform, publishAttempts: Number(post.publish_attempts || 0) + 1, idempotencyKey: post.idempotency_key || null });
            } catch (error) {
                const attempt = Number(post.publish_attempts || 0) + 1;
                const failure = socialAutomation.providerFailureMetadata(error, attempt, SOCIAL_PUBLISH_MAX_ATTEMPTS, SOCIAL_PUBLISH_RETRY_BASE_MS, SOCIAL_PUBLISH_RETRY_MAX_MS);
                await run(`UPDATE portal_social_posts SET status = ?, error = ?, error_code = ?, error_kind = ?, error_metadata_json = ?, publish_attempts = ?, last_attempt_at = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?`, failure.canRetry ? 'approved' : 'failed', String(error?.message || 'Provider-Veröffentlichung fehlgeschlagen.').slice(0, 1000), failure.errorCode, failure.errorKind, JSON.stringify(failure), attempt, Date.now(), failure.nextAttemptAt, Date.now(), post.id);
                await auditAccountEvent(post.user_id, failure.canRetry ? 'social_post.retry_scheduled' : 'social_post.failed', { postId: post.id, platform: post.platform, errorCode: failure.errorCode, errorKind: failure.errorKind, publishAttempts: attempt, nextAttemptAt: failure.nextAttemptAt });
            }
        }
    } finally {
        socialPublishQueueRunning = false;
    }
}

app.post('/api/social/run', requireUser, async (_req, res, next) => {
    try { await processSocialClipQueue(); await publishDueSocialPosts(); res.json({ status: 'processed' }); }
    catch (error) { next(error); }
});

const workspaceFileTypes = /\.(?:js|mjs|cjs|ts|tsx|jsx|json|md|html|css|yml|yaml|toml|txt|sql|py)$/i;
function requireProject(req, res, next) {
    get(`SELECT * FROM portal_user_projects WHERE id = ? AND user_id = ? AND status = 'active'`, req.params.projectId, req.portalUser.id)
        .then(project => { if (!project) return res.status(404).json({ error: 'Projekt wurde nicht gefunden.' }); req.workspaceProject = project; req.workspaceRoot = userWorkspace.projectRoot(userWorkspaceRoot, req.portalUser.id, project.id); next(); })
        .catch(next);
}

app.get('/api/workspace/projects', requireUser, async (req, res, next) => {
    try { const projects = await all(`SELECT id, name, description, language, status, created_at AS createdAt, updated_at AS updatedAt FROM portal_user_projects WHERE user_id = ? ORDER BY updated_at DESC`, req.portalUser.id); res.json({ projects, capabilities: { editor: true, search: true, safeValidation: true, terminal: false, deployment: false } }); } catch (error) { next(error); }
});
app.post('/api/workspace/projects', requireUser, async (req, res, next) => {
    try {
        const name = String(req.body?.name || '').trim(); const language = String(req.body?.language || 'javascript');
        if (name.length < 3 || name.length > 80) return res.status(400).json({ error: 'Projektname muss 3 bis 80 Zeichen lang sein.' });
        if (!['javascript','typescript','python','html','css','sql','other'].includes(language)) return res.status(400).json({ error: 'Unbekannte Projektsprache.' });
        const count = await get(`SELECT COUNT(*) AS count FROM portal_user_projects WHERE user_id = ? AND status = 'active'`, req.portalUser.id);
        if ((count?.count || 0) >= 20) return res.status(409).json({ error: 'Maximal 20 aktive Projekte je Konto.' });
        const id = crypto.randomUUID(); const description = String(req.body?.description || '').slice(0, 1000); const now = Date.now();
        await run(`INSERT INTO portal_user_projects(id,user_id,name,description,language,status,created_at,updated_at) VALUES (?,?,?,?,?,'active',?,?)`, id, req.portalUser.id, name, description, language, now, now);
        const root = userWorkspace.projectRoot(userWorkspaceRoot, req.portalUser.id, id); await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
        await userWorkspace.write(root, 'README.md', `# ${name}\n\n${description || 'Dieses Projekt wird vom NaturVitale Agenten verwaltet.'}\n`);
        await auditAccountEvent(req.portalUser.id, 'workspace.project.created', { projectId: id, language }, req);
        res.status(201).json({ project: { id, name, description, language } });
    } catch (error) { next(error); }
});
app.get('/api/workspace/projects/:projectId/files', requireUser, requireProject, async (req, res, next) => { try { res.json({ files: await userWorkspace.list(req.workspaceRoot) }); } catch (error) { next(error); } });
app.get('/api/workspace/projects/:projectId/file', requireUser, requireProject, async (req, res, next) => { try { res.json({ file: await userWorkspace.read(req.workspaceRoot, String(req.query.path || '')) }); } catch (error) { next(error); } });
app.put('/api/workspace/projects/:projectId/file', requireUser, requireProject, async (req, res, next) => { try { if (!workspaceFileTypes.test(String(req.body?.path || ''))) return res.status(403).json({ error: 'Dieser Dateityp ist gesperrt.' }); const file = await userWorkspace.write(req.workspaceRoot, String(req.body?.path || ''), String(req.body?.content || ''), req.body?.revision); await run(`UPDATE portal_user_projects SET updated_at = ? WHERE id = ?`, Date.now(), req.workspaceProject.id); await auditAccountEvent(req.portalUser.id, 'workspace.file.saved', { projectId: req.workspaceProject.id, path: file.path }, req); res.json({ file }); } catch (error) { next(error); } });
app.delete('/api/workspace/projects/:projectId/file', requireUser, requireProject, async (req, res, next) => { try { res.json({ file: await userWorkspace.remove(req.workspaceRoot, String(req.query.path || '')) }); } catch (error) { next(error); } });
app.get('/api/workspace/projects/:projectId/search', requireUser, requireProject, async (req, res, next) => { try { res.json({ results: await userWorkspace.search(req.workspaceRoot, String(req.query.q || '')) }); } catch (error) { next(error); } });
app.post('/api/workspace/projects/:projectId/validate', requireUser, requireProject, async (req, res, next) => {
    try {
        const files = await userWorkspace.list(req.workspaceRoot); const sourceFiles = files.filter(item => item.type === 'file');
        const diagnostics = []; let bytes = 0;
        for (const file of sourceFiles) { const data = await userWorkspace.read(req.workspaceRoot, file.path); bytes += data.content.length; if (/TODO|FIXME|console\.log\(/.test(data.content)) diagnostics.push({ path: file.path, severity: 'warning', message: 'Offener TODO-, FIXME- oder Konsolenausgabefund.' }); if (/api[_-]?key\s*[:=]\s*["'][^"']+["']/i.test(data.content)) diagnostics.push({ path: file.path, severity: 'error', message: 'Möglicher eingebetteter API-Schlüssel.' }); }
        res.json({ status: diagnostics.some(item => item.severity === 'error') ? 'blocked' : diagnostics.length ? 'warning' : 'ready', files: sourceFiles.length, bytes, diagnostics, note: 'Sichere statische Prüfung. Beliebige Shell-Ausführung ist für Nutzerprojekte absichtlich nicht verfügbar.' });
    } catch (error) { next(error); }
});
app.get('/api/universal-agent/tasks', requireUser, async (req, res, next) => {
    try {
        const rows = await all(`SELECT id, title, status, brief, output_json AS outputJson, created_at AS createdAt, updated_at AS updatedAt
            FROM portal_studio_productions WHERE user_id = ? AND kind = 'automation' AND json_extract(output_json, '$.universalAgent') = 1
            ORDER BY updated_at DESC LIMIT 20`, req.portalUser.id);
        res.json({ tasks: rows.map(row => ({ ...row, output: JSON.parse(row.outputJson || '{}'), outputJson: undefined })) });
    } catch (error) { next(error); }
});

app.post('/api/universal-agent/tasks', requireUser, rateLimit('universal-agent-plan-v1', 30, 60 * 60 * 1000, req => String(req.portalUser.id)), async (req, res, next) => {
    try {
        const plan = universalAgent.planUniversalTask(req.body?.prompt);
        const now = Date.now();
        const output = { universalAgent: 1, ...plan, createdAt: now, completedActions: [] };
        const result = await run(`INSERT INTO portal_studio_productions(user_id, kind, title, status, brief, output_json, created_at, updated_at)
            VALUES (?, 'automation', ?, 'briefed', ?, ?, ?, ?)`, req.portalUser.id, `Universal-Agent: ${plan.title}`.slice(0, 160), plan.prompt, JSON.stringify(output), now, now);
        await auditAccountEvent(req.portalUser.id, 'universal_agent.task_created', { taskId: result.lastID, actionTypes: plan.actions.map(action => action.type) }, req);
        res.status(201).json({ task: { id: result.lastID, title: plan.title, status: 'briefed', output, createdAt: now, updatedAt: now } });
    } catch (error) { next(error); }
});

app.post('/api/universal-agent/tasks/:taskId/execute', requireUser, rateLimit('universal-agent-execute-v1', 60, 60 * 60 * 1000, req => String(req.portalUser.id)), (req, res, next) => {
    if (req.body?.actionId !== 'create-idea') return next();
    return rateLimit('llm-user', llmRateLimit, 15 * 60 * 1000, req => String(req.portalUser.id))(req, res, next);
}, (req, res, next) => {
    if (req.body?.actionId !== 'create-idea') return next();
    return rateLimit('llm-ip', llmRateLimit * 3, 15 * 60 * 1000, clientIp)(req, res, next);
}, async (req, res, next) => {
    try {
        const taskId = Number(req.params.taskId);
        const actionId = String(req.body?.actionId || '');
        const row = await get(`SELECT * FROM portal_studio_productions WHERE id = ? AND user_id = ? AND kind = 'automation'`, taskId, req.portalUser.id);
        if (!row) return res.status(404).json({ error: 'Universal-Agent-Auftrag wurde nicht gefunden.' });
        const output = JSON.parse(row.output_json || '{}');
        if (output.universalAgent !== 1) return res.status(400).json({ error: 'Der Auftrag gehört nicht zum Universal-Agenten.' });
        const action = (output.actions || []).find(item => item.id === actionId);
        if (!action) return res.status(400).json({ error: 'Unbekannter Agenten-Schritt.' });
        if (action.status === 'completed') return res.status(409).json({ error: 'Dieser Schritt ist bereits abgeschlossen.' });
        const now = Date.now();
        let result;
        if (action.type === 'series') {
            const recentSeries = await get(`SELECT COUNT(*) AS count FROM portal_studio_productions
                WHERE user_id = ? AND kind = 'series' AND created_at > ?`, req.portalUser.id, now - 24 * 60 * 60 * 1000);
            if (Number(recentSeries?.count || 0) >= 6) return res.status(429).json({ error: 'Das kostenlose Tageslimit von sechs Serienproduktionen ist erreicht.' });
            const plan = videoSeries.planSeries(action.topic, action.count);
            const seriesOutput = { topic: action.topic, count: action.count, accountId: null, autoPublish: false, qualityPreset: videoSeries.resolveQualityPreset().id, maxRenderRetries: 2, completed: 0, status: 'producing', seriesBible: plan[0]?.seriesBible || null, plan, universalAgentTaskId: taskId };
            const inserted = await run(`INSERT INTO portal_studio_productions(user_id, kind, title, status, brief, output_json, created_at, updated_at)
                VALUES (?, 'series', ?, 'producing', ?, ?, ?, ?)`, req.portalUser.id, `Universal-Agent-Serie: ${action.topic}`.slice(0, 160), action.topic, JSON.stringify(seriesOutput), now, now);
            setImmediate(() => { void renderVideoSeriesProduction(Number(inserted.lastID)); });
            result = { jobId: Number(inserted.lastID), status: 'producing', episodeCount: plan.length };
        } else if (action.type === 'workspace') {
            const count = await get(`SELECT COUNT(*) AS count FROM portal_user_projects WHERE user_id = ? AND status = 'active'`, req.portalUser.id);
            if (Number(count?.count || 0) >= 20) return res.status(409).json({ error: 'Das Limit von 20 aktiven Projekten ist erreicht.' });
            const projectId = crypto.randomUUID();
            const language = 'other';
            const description = String(action.descriptionText || action.description || output.prompt || '').slice(0, 1000);
            const name = String(action.name || output.title || 'Universal-Agent Projekt').trim().slice(0, 80);
            await run(`INSERT INTO portal_user_projects(id,user_id,name,description,language,status,created_at,updated_at) VALUES (?,?,?,?,?,'active',?,?)`, projectId, req.portalUser.id, name, description, language, now, now);
            const root = userWorkspace.projectRoot(userWorkspaceRoot, req.portalUser.id, projectId);
            await fs.promises.mkdir(root, { recursive: true, mode: 0o700 });
            await userWorkspace.write(root, 'README.md', `# ${name}\n\n${description}\n\n## Sicherer Arbeitsplan\n\n1. Ziel und Abnahmekriterium bestätigen.\n2. Ein kleines, prüfbares Ergebnis erstellen.\n3. Gefahren, Kosten, Rechte und externe Freigaben prüfen.\n4. Erst nach Nutzerfreigabe veröffentlichen oder verbinden.\n`);
            result = { projectId, name, status: 'ready' };
        } else if (action.type === 'idea') {
            const input = normalizeIdeaInput(action.input);
            if (!input) return res.status(400).json({ error: 'Der Ideentwurf enthält ungültige Startwerte.' });
            let idea;
            try {
                idea = await generateLocalOutput(input, generateIdea);
            } catch (error) {
                logPortalError(error, req, req.portalUser.id);
                console.error('[Portal] Agent-Ideengenerierung fehlgeschlagen:', {
                    status: error.status || null,
                    code: error.code || null,
                    message: error.message,
                });
                throw error;
            }
            result = await storeGeneratedIdea(req.portalUser.id, input, idea);
        } else if (action.type === 'browser') {
            const isWeb = action.platform === 'web';
            const target = isWeb ? universalAgent.parseUserTargetUrl(action.url) : null;
            if (isWeb && (!target || target.url !== action.url)) {
                return res.status(400).json({ error: 'Die Website-Adresse ist ungültig oder nicht freigegeben.' });
            }
            const steps = [
                { key: 'open', label: isWeb ? 'Angegebene Website im Nutzerbrowser öffnen' : `${action.platform}-Offiziellseite im Nutzerbrowser öffnen`, status: 'waiting_user', ...(target ? { url: target.url, hostname: target.hostname } : {}) },
                { key: 'login', label: 'Anmeldung, MFA und CAPTCHA durch Nutzer', status: 'waiting_user' },
                { key: 'consent', label: 'Berechtigungen ausdrücklich prüfen und bestätigen', status: 'waiting_user' },
                { key: 'verify', label: 'Verbindung im NaturVitale-Dashboard prüfen', status: 'waiting_user' },
            ];
            const browserTaskId = crypto.randomUUID();
            await run(`INSERT INTO portal_user_browser_tasks(id,user_id,platform,goal,current_step,status,steps_json,created_at,updated_at) VALUES (?,?,?,?,'open','waiting_user',?,?,?)`, browserTaskId, req.portalUser.id, action.platform, output.prompt.slice(0, 500), JSON.stringify(steps), now, now);
            result = { browserTaskId, platform: action.platform, url: action.url, status: 'waiting_user' };
        } else {
            return res.status(400).json({ error: 'Dieser Agenten-Schritt kann noch nicht ausgeführt werden.' });
        }
        action.status = 'completed';
        action.result = result;
        output.completedActions = output.completedActions || [];
        output.completedActions.push({ id: action.id, completedAt: now, result });
        await run(`UPDATE portal_studio_productions SET status = 'approved', output_json = ?, updated_at = ? WHERE id = ?`, JSON.stringify(output), now, taskId);
        await auditAccountEvent(req.portalUser.id, 'universal_agent.action_executed', { taskId, actionId, actionType: action.type }, req);
        res.json({ task: { id: taskId, status: 'approved', output }, result });
    } catch (error) { next(error); }
});

app.get('/api/workspace/browser/tasks', requireUser, async (req, res, next) => { try { const tasks = await all(`SELECT id, platform, goal, current_step AS currentStep, status, steps_json AS stepsJson, created_at AS createdAt, updated_at AS updatedAt FROM portal_user_browser_tasks WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50`, req.portalUser.id); res.json({ tasks: tasks.map(task => ({ ...task, steps: JSON.parse(task.stepsJson || '[]'), stepsJson: undefined })) }); } catch (error) { next(error); } });
app.post('/api/workspace/browser/tasks', requireUser, async (req, res, next) => {
    try {
        const platform = String(req.body?.platform || '');
        let goal = String(req.body?.goal || '').trim();
        if (goal.length < 5 || goal.length > 500) return res.status(400).json({ error: 'Ziel muss 5 bis 500 Zeichen lang sein.' });
        let target = null;
        if (platform === 'web') {
            target = universalAgent.parseUserTargetUrl(goal);
            if (!target) return res.status(400).json({ error: 'Bitte gib eine öffentliche HTTPS-Website an.' });
            goal = goal.replace(target.raw, target.url);
        } else if (!socialAutomation.platforms.has(platform)) {
            return res.status(400).json({ error: 'Unbekannte Plattform.' });
        }
        const steps = [
            { key: platform === 'web' ? 'open' : 'login', label: target ? 'Angegebene Website im Nutzerbrowser öffnen' : `${platform}-Seite im Nutzerbrowser öffnen`, status: 'waiting_user', ...(target ? { url: target.url, hostname: target.hostname } : {}) },
            { key: 'consent', label: 'Anmeldung, MFA, CAPTCHA und Einwilligung durch Nutzer', status: 'waiting_user' },
            { key: 'oauth', label: 'Offiziellen NaturVitale-OAuth-Ablauf ausführen', status: 'waiting_user' },
            { key: 'verify', label: 'Verbundene API im Dashboard prüfen', status: 'waiting_user' },
        ];
        const firstStep = steps[0].key;
        const id = crypto.randomUUID(); const now = Date.now(); await run(`INSERT INTO portal_user_browser_tasks(id,user_id,platform,goal,current_step,status,steps_json,created_at,updated_at) VALUES (?,?,?,?,?,'waiting_user',?,?,?)`, id, req.portalUser.id, platform, goal, firstStep, JSON.stringify(steps), now, now);
        res.status(201).json({ task: { id, platform, goal, status: 'waiting_user', currentStep: firstStep, steps } });
    } catch (error) { next(error); }
});
app.post('/api/workspace/browser/tasks/:taskId/observe', requireUser, async (req, res, next) => {
    try {
        const task = await get(`SELECT * FROM portal_user_browser_tasks WHERE id = ? AND user_id = ?`, req.params.taskId, req.portalUser.id);
        if (!task) return res.status(404).json({ error: 'Aufgabe nicht gefunden.' });
        const hostname = String(req.body?.hostname || '').toLowerCase().slice(0, 120);
        const allowedSocial = {
            youtube: /(^|\.)youtube\.com$/.test(hostname),
            tiktok: /(^|\.)tiktok\.com$/.test(hostname),
            instagram: /(^|\.)instagram\.com$/.test(hostname),
            facebook: /(^|\.)facebook\.com$/.test(hostname),
            x: /(^|\.)(x\.com|twitter\.com)$/.test(hostname),
        }[task.platform];
        const savedSteps = JSON.parse(task.steps_json || '[]');
        const webTarget = task.platform === 'web' ? savedSteps.find(item => item.url && item.hostname) : null;
        const allowed = task.platform === 'web' ? hostname === webTarget?.hostname : allowedSocial;
        if (!allowed) return res.status(403).json({ error: 'Nur Beobachtungen offizieller Plattform-Domains sind zulässig.' });
        const steps = savedSteps;
        const current = steps.find(item => item.key === task.current_step);
        if (current) current.observation = { hostname, visible: req.body?.visible === true, observedAt: Date.now() };
        await run(`UPDATE portal_user_browser_tasks SET steps_json = ?, updated_at = ? WHERE id = ?`, JSON.stringify(steps), Date.now(), task.id);
        res.json({ status: task.status, currentStep: task.current_step, observation: current?.observation || null });
    } catch (error) { next(error); }
});

app.post('/api/workspace/browser/tasks/:taskId/advance', requireUser, async (req, res, next) => {
    try {
        const task = await get(`SELECT * FROM portal_user_browser_tasks WHERE id = ? AND user_id = ?`, req.params.taskId, req.portalUser.id); if (!task) return res.status(404).json({ error: 'Aufgabe nicht gefunden.' });
        const step = String(req.body?.step || ''); const steps = JSON.parse(task.steps_json || '[]'); const index = steps.findIndex(item => item.key === step); if (index < 0) return res.status(400).json({ error: 'Unbekannter Schritt.' });
        if (task.status === 'completed') return res.status(409).json({ error: 'Die Aufgabe ist bereits abgeschlossen.' });
        if (step !== task.current_step) return res.status(409).json({ error: 'Dieser Schritt ist noch nicht freigegeben.' });
        steps[index].status = 'completed'; const nextStep = steps[index + 1]; const status = nextStep ? 'waiting_user' : 'completed';
        await run(`UPDATE portal_user_browser_tasks SET current_step = ?, status = ?, steps_json = ?, updated_at = ? WHERE id = ?`, nextStep?.key || 'completed', status, JSON.stringify(steps), Date.now(), task.id);
        res.json({ status, currentStep: nextStep?.key || 'completed', steps });
    } catch (error) { next(error); }
});

app.get('/dashboard', (req, res) => {
    if (!req.portalUser) {
        res.redirect(302, '/login');
        return;
    }
    res.sendFile(path.join(__dirname, 'index.html'));
});

function escapeLegal(value) {
    return String(value || '').replace(/[&<>\"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}
function legalPage(title, content) {
    const safeCompany = escapeLegal(process.env.COMPANY_LEGAL_NAME || 'Natur Vitale');
    return `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · NaturVitale</title><link rel="icon" href="/assets/favicon.png" type="image/png"><style>:root{--bg:#f4f8f2;--paper:#fff;--ink:#173124;--muted:#587064;--green:#176b43;--line:#d4e2d8}*{box-sizing:border-box}body{margin:0;font:17px/1.7 system-ui;color:var(--ink);background:var(--bg)}header{display:flex;align-items:center;justify-content:space-between;gap:15px;padding:18px max(20px,calc((100vw - 920px)/2));border-bottom:1px solid var(--line);background:#fff}.brand{font-weight:850;color:var(--ink);text-decoration:none}main{max-width:920px;margin:0 auto;padding:46px 20px 60px}a{color:var(--green)}h1,h2,h3{line-height:1.2}h1{overflow-wrap:anywhere}h1{margin:0 0 14px;font-size:clamp(38px,7vw,62px);letter-spacing:-.04em;overflow-wrap:anywhere}h2{margin-top:2em}.intro{padding:18px;border:1px solid var(--line);border-radius:16px;background:var(--paper)}.notice{padding:14px;background:#fff4d6;border-left:4px solid #d9a632;border-radius:8px}.legal-nav{display:flex;flex-wrap:wrap;gap:14px;margin:32px 0 0;padding-top:24px;border-top:1px solid var(--line)}.legal-nav a{white-space:nowrap}.muted{color:var(--muted)}table{border-collapse:collapse;width:100%;overflow-wrap:anywhere}th,td{border:1px solid #ced9d2;padding:10px;text-align:left;vertical-align:top}input,select,textarea,button{font:inherit}input,select,textarea{width:100%;padding:11px;border:1px solid #b9cbc0;border-radius:10px;background:#fff}button{min-height:44px;padding:10px 16px;border:0;border-radius:10px;background:var(--green);color:#fff;font-weight:750;cursor:pointer}</style><header><a class="brand" href="/">◈ NaturVitale</a><a href="/support">Hilfe</a></header><main><p class="muted"><a href="/">Startseite</a> · ${title}</p><h1>${title}</h1><div class="intro"><strong>Kurz gesagt:</strong> Hier findest du die vollständigen Informationen. Lies zuerst den kurzen Einstieg und öffne bei Fragen die Hilfeseite.</div><p class="muted">Stand: 6. Dezember 2026</p>${content}<nav class="legal-nav" aria-label="Weitere Informationen"><a href="/imprint">Impressum</a><a href="/privacy">Datenschutz</a><a href="/terms">Bedingungen</a><a href="/support">Hilfe</a><a href="/status">Status</a></nav><p class="muted">${safeCompany}</p></main></html>`;
}
function imprintContent() {
    return `<p><strong>${escapeLegal(process.env.COMPANY_LEGAL_NAME || 'Natur Vitale')}</strong><br>${escapeLegal(process.env.COMPANY_STREET)}<br>${escapeLegal(process.env.COMPANY_POSTAL_CODE)} ${escapeLegal(process.env.COMPANY_CITY)}<br>${escapeLegal(process.env.COMPANY_COUNTRY)}</p>
    <h2>Vertretung</h2><p>Vertretungsberechtigte Geschäftsführung: ${escapeLegal(process.env.COMPANY_MANAGING_DIRECTOR || 'Sawsan Safi')}</p>
    <h2>Register</h2><p>${escapeLegal(process.env.COMPANY_REGISTER_COURT || 'Amtsgericht Bremen')}<br>${escapeLegal(process.env.COMPANY_REGISTER_NUMBER || '')}</p>
    <h2>Kontakt</h2><p>E-Mail: <a href="mailto:${escapeLegal(process.env.SUPPORT_EMAIL || 'kontakt@natur-vitale.de')}">${escapeLegal(process.env.SUPPORT_EMAIL || 'kontakt@natur-vitale.de')}</a>${process.env.SUPPORT_PHONE ? `<br>Telefon: ${escapeLegal(process.env.SUPPORT_PHONE)}` : ''}<br>Website: <a href="https://naturvitale.tech">https://naturvitale.tech</a></p>
    <h2>Umsatzsteuer</h2><p>${escapeLegal(process.env.COMPANY_VAT_NOTICE || 'Umsatzsteuerangaben sind in der jeweils erteilten Rechnung maßgeblich.')}</p>
    <h2>Verantwortlich für redaktionelle Inhalte</h2><p>${escapeLegal(process.env.CONTENT_RESPONSIBLE_NAME || 'Sawsan Safi')}<br>${escapeLegal(process.env.CONTENT_RESPONSIBLE_ADDRESS || '')}</p>
    <h2>Verbraucherstreitbeilegung</h2><p>Wir sind nicht verpflichtet und grundsätzlich nicht bereit, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen, soweit keine gesetzliche Verpflichtung besteht. Gesetzliche Ansprüche bleiben unberührt.</p>`;
}
function privacyContent() {
    const email = escapeLegal(process.env.SUPPORT_EMAIL || 'kontakt@natur-vitale.de');
    return `<h2>1. Verantwortlicher</h2><p>Verantwortlich im Sinne der Datenschutz-Grundverordnung (DSGVO) ist ${escapeLegal(process.env.COMPANY_LEGAL_NAME || 'Natur Vitale')}, ${escapeLegal(process.env.COMPANY_STREET)} , ${escapeLegal(process.env.COMPANY_POSTAL_CODE)} ${escapeLegal(process.env.COMPANY_CITY)}, ${escapeLegal(process.env.COMPANY_COUNTRY)}. Datenschutz- und Betroffenenanfragen: <a href="mailto:${email}">${email}</a> oder über <a href="/support">die Supportseite</a>. Es ist derzeit kein Datenschutzbeauftragter bestellt, sofern dies nicht gesetzlich vorgeschrieben ist.</p>
    <h2>2. Welche Daten wir verarbeiten</h2><p>Je nach Nutzung verarbeiten wir Konto- und Anmeldedaten (E-Mail-Adresse, gesalzener Passwort-Hash, E-Mail-Bestätigung), Sitzungs- und Sicherheitsdaten, vom Nutzer eingegebene Projekte, Dateien, Ideen, Produktionsdaten, Supportnachrichten sowie technische Protokolle. Für Social-Media-Verbindungen können Plattformkonto-ID, Anzeigename, Avatar-URL, verschlüsselte OAuth-Zugriffsdaten, Ablaufzeiten, Berechtigungs- und Veröffentlichungstatus verarbeitet werden. Passwörter von Drittplattformen, MFA-Codes und CAPTCHA-Lösungen werden nicht erhoben.</p>
    <h2>3. Zwecke und Rechtsgrundlagen</h2><table><thead><tr><th>Zweck</th><th>Beispiele</th><th>Rechtsgrundlage</th></tr></thead><tbody><tr><td>Kontobetrieb und Vertrag</td><td>Anmeldung, Kontosicherheit, Funktionen und Support</td><td>Art. 6 Abs. 1 lit. b DSGVO</td></tr><tr><td>Einwilligungsbasierte Verbindungen</td><td>Verknüpfung und Veröffentlichung über TikTok, Meta, YouTube oder X</td><td>Art. 6 Abs. 1 lit. a DSGVO</td></tr><tr><td>Sicherheit und Missbrauchsschutz</td><td>Rate-Limits, Sitzungsprüfung, Fehlerdiagnose, Sicherheitsprotokolle</td><td>Art. 6 Abs. 1 lit. f DSGVO</td></tr><tr><td>Gesetzliche Pflichten</td><td>Abrechnung und Aufbewahrung erforderlicher Nachweise</td><td>Art. 6 Abs. 1 lit. c DSGVO</td></tr></tbody></table>
    <h2>4. Social-Media- und TikTok-Verknüpfung</h2><p>Eine Plattform wird erst nach Einwilligung und dem offiziellen OAuth-Verfahren verbunden. Für TikTok können Open ID, grundlegende Profildaten, Videoupload- oder Veröffentlichungsberechtigungen verarbeitet werden, soweit sie bei der Verbindung angezeigt und durch den Nutzer freigegeben wurden. Upload, Planung oder Veröffentlichung kann durch eine zusätzliche aktive Freigabe im Portal erforderlich sein. Tokens werden verschlüsselt gespeichert und können durch Trennen des Kontos, Löschen des Nutzerkontos oder über die jeweilige Drittplattform entzogen werden.</p><p>Datensendungen und Datenverarbeitung bei einer Drittplattform erfolgen dann zusätzlich nach deren eigener Datenschutzinformation. Nutzer können Berechtigungen jederzeit im Drittanbieterkonto widerrufen. OAuth-Anmeldung und externe Inhalte werden nicht dazu benutzt, Drittanbieter-Zugangsdaten auszulesen.</p>
    <h2>5. Empfänger und Auftragsverarbeiter</h2><p>Je nach tatsächlicher Nutzung können Hosting- und Infrastrukturbetreiber, E-Mail-Zustelldienste, Zahlungsdienstleister, verbundene Social-Media-Plattformen und autorisierte Supportpersonen Daten verarbeiten. Eine Weitergabe zu Werbezwecken findet nicht statt. Anbieter werden nur eingesetzt, soweit erforderlich und vertraglich oder organisatorisch abgesichert. Bei Anbietern außerhalb des Europäischen Wirtschaftsraums kann eine Übermittlung auf Grundlage gesetzlicher Zulässigkeit, Angemessenheit oder Standardvertragsklauseln erfolgen.</p>
    <h2>6. Cookies, lokaler Speicher und Browser-Begleiter</h2><p>Das Portal verwendet technisch notwendige, sichere Cookies für Sitzung und CSRF-Schutz. Für weitere Websites erhält der Browser-Begleiter keine dauerhafte Berechtigung. Nach einem Klick auf das Erweiterungssymbol und Eingabe einer vom Nutzer angegebenen HTTPS-Adresse kann er für den exakt passenden aktiven Website-Origin höchstens 6.000 Zeichen sichtbaren Text lesen. Formularfelder, Schaltflächen, versteckte Inhalte und bearbeitbare Felder werden ausgelassen. Nach einer zusätzlichen Nutzeraktion kann der Text kurzzeitig sitzungsgebunden im Erweiterungsspeicher für das Dashboard bereitgestellt werden. Er ist zehn Minuten nutzbar und wird beim nächsten Dashboard-Aufruf oder spätestens mit Ende der Browser-Sitzung verworfen. Er wird nicht automatisch übertragen; erst nach Prüfung und Absenden eines Agenten-Auftrags wird er an NaturVitale gesendet und wie ein normaler Nutzerauftrag verarbeitet. Passwörter, Cookies, Zugangstoken, CAPTCHA-Lösungen und Sitzungsdaten werden nicht gelesen. Für bisherige Social-Setup-Aufträge bleiben feste Content-Scripts auf NaturVitale und offiziellen Plattformdomains beschränkt; Fortschrittsdaten können lokal zwischengespeichert und nach Anmeldung an das Portal übermittelt werden. Es werden ohne zusätzliche Einwilligung keine Werbe- oder Analyse-Cookies gesetzt.</p>
    <h2>7. Speicherdauer</h2><p>Kontodaten werden bis zur Löschung des Kontos gespeichert. Sitzungen enden mit Ablauf oder Widerruf. Fehlerereignisse werden standardmäßig bis zu 90 Tage und verschlüsselte Sicherungen bis zu 30 Tage rotiert. Social-Media-Dateien und Clips werden standardmäßig nach 30 Tagen bereinigt, sofern nicht früher gelöscht. Gesetzlich aufzubewahrende Buchungs- oder Abrechnungsdaten bleiben für die erforderliche Frist gespeichert; danach werden sie gelöscht oder gesperrt.</p>
    <h2>8. Bereitstellung und Minderjährige</h2><p>Konto- und Vertragsdaten sind für die jeweilige Leistung erforderlich. Daten für nicht aktivierte optionale Verbindungen müssen nicht bereitgestellt werden. Das Portal richtet sich an geschäftsfähige Nutzer ab 18 Jahren; bei jüngeren Nutzern ist die Zustimmung der Erziehungsberechtigten und die Einhaltung der Regeln der jeweiligen Plattform erforderlich.</p>
    <h2>9. Rechte</h2><p>Nutzer haben nach Maßgabe der DSGVO Rechte auf Bestätigung, Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit und Widerspruch. Erteilte Einwilligungen können für die Zukunft widerrufen werden. Das Konto bietet Export- und Löschfunktionen; darüber hinausgehende Anfragen können über Support gestellt werden. Es besteht ein Beschwerderecht bei einer Datenschutzaufsichtsbehörde, insbesondere am gewöhnlichen Aufenthaltsort, Arbeitsplatz oder Ort des möglichen Verstoßes.</p>
    <h2>10. Aktualisierung</h2><p>Diese Erklärung wird geändert, wenn Funktionen, Dienstleister oder Rechtsanforderungen dies erfordern. Die aktuelle Version ist jederzeit unter <a href="/privacy">https://naturvitale.tech/privacy</a> abrufbar.</p>`;
}
function termsContent() {
    return `<h2>1. Geltungsbereich</h2><p>Diese Bedingungen gelten für die Nutzung des Webportals NaturVitale einschließlich Nutzer-Workspace, Agenten-, Medien-, Clipping- und Social-Media-Funktionen. Abweichende individuelle Vertragsbedingungen haben Vorrang. Die Plattform richtet sich an geschäftsfähige Nutzer.</p>
    <h2>2. Leistungsbeschreibung</h2><p>NaturVitale stellt Werkzeuge zur Organisation von Ideen, Projekten, Dateien, Produktionen, Social-Media-Verbindungen und genehmigten Veröffentlichungen bereit. Agentenausgaben und Vorschläge sind Entwürfe. Sie sind keine Rechts-, Steuer-, Medizin-, Anlage-, Finanz- oder Erfolgsgarantie und müssen vor Verwendung geprüft werden.</p>
    <h2>3. Konto und Zugang</h2><p>Nutzer müssen richtige Kontaktdaten verwenden, Zugangsdaten geschützt aufbewahren und unbefugte Nutzung melden. Die Weitergabe von Konten oder Sitzungen ist nur erlaubt, wenn dies ausdrücklich vom Dienst unterstützt und vereinbart wird. Bei Sicherheits- oder Missbrauchsverdacht können Funktionen vorübergehend eingeschränkt werden.</p>
    <h2>4. Inhalte und Rechte</h2><p>Nutzer sind dafür verantwortlich, erforderliche Rechte, Einwilligungen und gesetzliche Grundlagen für Texte, Bilder, Audio-, Video- und Personendaten zu besitzen. Verboten sind insbesondere rechtswidrige, verletzende, irreführende, diskriminierende oder gefährliche Inhalte, Spam, Malware, Umgehung von Plattformregeln und unautorisierte Personenabbildungen oder Nachahmungen.</p>
    <h2>5. Social-Media-Verbindungen und Veröffentlichungen</h2><p>Die Verbindung erfolgt ausschließlich über die offiziellen OAuth-Verfahren der jeweiligen Plattform. Nutzer müssen Umfang und Berechtigungen selbst bestätigen. NaturVitale ruft keine Drittanbieter-Passwörter, MFA-Codes oder CAPTCHA-Lösungen ab. Eine Veröffentlichung findet nur statt, wenn die Funktion konfiguriert, berechtigt und durch eine aktive Nutzerfreigabe vorgesehen ist. Plattformlimits, Prüfungen, technische Fehler oder Sperrungen können Veröffentlichungen verhindern. NaturVitale kontrolliert Entscheidungen und Verfügbarkeit externer Plattformen nicht.</p>
    <h2>6. TikTok-Integration</h2><p>TikTok-Funktionen sind erst nach Freigabe der Entwickleranwendung und Zustimmung des Kontoinhabers verfügbar. Verarbeitet werden nur die im angezeigten OAuth-Dialog genannten Berechtigungen, etwa grundlegende Profilinformationen, Video-Upload als Entwurf oder direkte Veröffentlichung. Nutzer dürfen ausschließlich Inhalte veröffentlichen, für die sie alle Rechte besitzen, und müssen die TikTok-Regeln einhalten. Berechtigungen können in TikTok oder im NaturVitale-Konto getrennt und widerrufen werden.</p>
    <h2>7. Zahlungen, Reservierungen und Umsatz</h2><p>Bezahlte Leistungen und Umsatzbeteiligungen richten sich nach den jeweils unmittelbar vor Abschluss angezeigten Preisen und Vertragsdetails. Rechnerisch ausgewiesene Markt-, Umsatz- oder Venture-Prognosen sind keine Garantie. Eine Opportunity-Reservierung von 1 EUR dient ausschließlich der verifizierten Nachfrageprüfung; sie ist kein Investment, keine Beteiligung, kein Produktkauf und kein Venture-Vertrag. Wird die zugehörige Opportunity nicht innerhalb von 90 Tagen in einen genehmigten Validierungs- oder Entwicklungsprozess überführt, wird der vollständige Reservierungsbetrag automatisch an das ursprüngliche Zahlungsmittel zurückerstattet. Gesetzliche Widerrufs-, Gewährleistungs- und Verbraucherschutzrechte bleiben unberührt; weitergehende individuelle Rechte werden dadurch nicht eingeschränkt.</p>
    <h2>8. Verfügbarkeit und Änderungen</h2><p>Wir bemühen uns um sichere und verfügbare Abläufe. Wartung, Sicherheitsmaßnahmen, höhere Gewalt, Infrastruktur- oder Anbieterfehler können Dienste vorübergehend beeinträchtigen. Funktionen können angepasst werden, wenn Rechtslage, Sicherheit oder Plattformvorgaben dies erfordern. Über wesentliche vertragsrelevante Änderungen wird angemessen informiert.</p>
    <h2>9. Kündigung, Sperrung und Löschung</h2><p>Konto und Verknüpfungen können jederzeit beendet werden. Bei schwerem oder wiederholtem Missbrauch, Sicherheitsgefahren oder Rechtsverstößen dürfen wir betroffene Funktionen sperren. Gesetzlich aufzubewahrende Daten werden nicht vorzeitig gelöscht. Sicherungen verfallen nach ihrem vorgesehenen Rotationszeitraum.</p>
    <h2>10. Haftung</h2><p>Für Vorsatz und grobe Fahrlässigkeit sowie bei Verletzung von Leben, Körper oder Gesundheit haften wir nach den gesetzlichen Vorschriften. Bei einfacher Fahrlässigkeit haften wir nur bei Verletzung wesentlicher Vertragspflichten und begrenzt auf den vertragstypisch vorhersehbaren Schaden. Gesetzlich zwingende Haftung, insbesondere nach dem Produkthaftungsrecht, bleibt unberührt.</p>
    <h2>11. Support, Datenschutz und anwendbares Recht</h2><p>Support und Meldungen: <a href="/support">https://naturvitale.tech/support</a>. Datenschutzinformationen: <a href="/privacy">https://naturvitale.tech/privacy</a>. Es gilt deutsches Recht unter Ausschluss des UN-Kaufrechts, soweit zwingende Verbraucherschutzvorschriften nicht entgegenstehen.</p>`;
}
app.get(['/imprint', '/impressum', '/legal/imprint'], (_req, res) => res.send(legalPage('Impressum', imprintContent())));
app.get(['/privacy', '/datenschutz', '/legal/privacy', '/privacy-policy'], (_req, res) => res.send(legalPage('Datenschutzerklärung', privacyContent())));
app.get(['/terms', '/agb', '/nutzungsbedingungen', '/legal/terms', '/terms-of-service'], (_req, res) => res.send(legalPage('Nutzungsbedingungen und Leistungsumfang', termsContent())));
app.get('/support', (_req, res) => res.send(legalPage('Support und Meldestelle', `<p>Für Kontohilfe oder Missbrauchsmeldungen: <a href="mailto:${encodeURIComponent(process.env.SUPPORT_EMAIL || '')}">${escapeLegal(process.env.SUPPORT_EMAIL)}</a></p><form id="support-form"><label>Kategorie<select name="category" required><option value="account">Konto</option><option value="technical">Technisches Problem</option><option value="billing">Zahlung und Rechnung</option><option value="privacy">Datenschutz</option><option value="abuse">Missbrauch melden</option><option value="feedback">Verbesserungsvorschlag</option></select></label><label>E-Mail für Rückfragen <small>(optional)</small><input name="email" type="email" maxlength="254"></label><label>Nachricht<textarea name="message" required minlength="10" maxlength="4000" rows="7"></textarea></label><label style="position:absolute;left:-9999px">Website<input name="website" tabindex="-1" autocomplete="off"></label><button type="submit">Sichere Anfrage senden</button><p id="support-result" class="notice"></p></form><p>Gib keine Passwörter, Zugangstoken, Zahlungsdaten oder vollständigen personenbezogenen Datensätze weiter.</p><script>document.querySelector('#support-form').onsubmit=async event=>{event.preventDefault();const button=event.currentTarget.querySelector('button');button.disabled=true;const result=document.querySelector('#support-result');try{const csrf=document.cookie.split('; ').find(row=>row.startsWith('nv_portal_csrf='))?.split('=')[1];const response=await fetch('/api/support',{method:'POST',headers:{'content-type':'application/json','x-csrf-token':decodeURIComponent(csrf||'')},body:JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)))});const data=await response.json();if(!response.ok)throw new Error(data.error||'Anfrage fehlgeschlagen.');event.currentTarget.reset();result.textContent='Anfrage gespeichert. Referenz: #'+data.id;}catch(error){result.textContent=error.message;}finally{button.disabled=false}}</script>`)));

app.post('/api/support', rateLimit('support-ip', 5, 60 * 60 * 1000, clientIp), async (req, res, next) => {
    try {
        const category = String(req.body?.category || '').trim();
        const email = String(req.body?.email || '').trim().toLowerCase();
        const message = String(req.body?.message || '').trim();
        if (req.body?.website) return res.status(400).json({ error: 'Anfrage konnte nicht verarbeitet werden.' });
        if (!['account', 'technical', 'billing', 'privacy', 'abuse', 'feedback'].includes(category)) return res.status(400).json({ error: 'Ungültige Supportkategorie.' });
        if (email && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)) return res.status(400).json({ error: 'Bitte eine gültige E-Mail-Adresse eingeben.' });
        if (message.length < 10 || message.length > 4000) return res.status(400).json({ error: 'Die Nachricht muss zwischen 10 und 4000 Zeichen lang sein.' });
        const result = await run(
            `INSERT INTO portal_support_requests(user_id, category, email, message, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)`,
            req.portalUser?.id || null, category, email || null, message, Date.now(),
        );
        res.status(201).json({ id: Number(result.lastID), status: 'open' });
    } catch (error) { next(error); }
});
app.get('/status', (_req, res) => res.send(legalPage('Systemstatus', `<div class="intro"><h2 style="margin:0 0 8px">Ist NaturVitale gerade erreichbar?</h2><p>Aktueller Status: <strong id="system-status">wird geprüft …</strong></p></div><details style="margin-top:22px"><summary>Technische Einzelheiten anzeigen</summary><ul id="system-capabilities"></ul></details><p class="muted">Diese Anzeige prüft technische Konfigurationen. Sie ist keine Rechts-, Zahlungs- oder Leistungszusage.</p><script>fetch('/api/public-status').then(r=>r.json()).then(data=>{document.querySelector('#system-status').textContent=data.status==='operational'?'Ja, der Kern funktioniert.':'Teilweise eingeschränkt.';document.querySelector('#system-capabilities').innerHTML=Object.entries(data.capabilities||{}).map(([key,value])=>'<li>'+key+': '+(value?'bereit':'offen')+'</li>').join('')}).catch(()=>document.querySelector('#system-status').textContent='Gerade nicht erreichbar.')</script>`)));
app.get('/opportunities', (_req, res) => {
    res.send(`<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Opportunity Genesis · NaturVitale</title><meta name="description" content="Melde anonym ein ungelöstes Problem. NaturVitale bündelt ähnliche Signale zu überprüfbaren Marktchancen."><style>body{margin:0;background:#07120d;color:#eef5ef;font:16px system-ui}.wrap{max-width:1050px;margin:auto;padding:32px 20px}.hero{display:grid;grid-template-columns:1.1fr .9fr;gap:24px;align-items:start}.card{padding:20px;border:1px solid #294336;border-radius:14px;background:#0d1d15}input,textarea,select,button{box-sizing:border-box;width:100%;margin:7px 0 14px;padding:11px;border:1px solid #395644;border-radius:8px;background:#102319;color:#eef5ef;font:inherit}button{background:#a7efbd;color:#102017;font-weight:700;cursor:pointer}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}.muted{color:#aac0b2}.score{color:#a7efbd;font-weight:800}.notice{padding:10px;border-left:4px solid #a7efbd}.consent{display:flex;gap:8px;align-items:flex-start}.consent input{width:auto}.small{font-size:13px}.honeypot{position:absolute;left:-9999px}@media(max-width:800px){.hero{grid-template-columns:1fr}}</style></head><body><main class="wrap"><p><a style="color:#a7efbd" href="/">← NaturVitale</a></p><div class="hero"><section><p>DEMAND COMPILER · OPPORTUNITY GENESIS</p><h1>Welches Problem braucht einen Markt?</h1><p>Beschreibe ein echtes, ungelöstes Problem. NaturVitale bündelt ähnliche Signale anonym zu Chancen-Clustern. Erst verifizierte Nachfrage kann eine Venture-Entscheidung begründen.</p><p class="muted">Keine Namen, Kontaktdaten oder Kundendaten eingeben. Dieses Formular erzeugt weder Vertrag noch Zahlung.</p></section><form id="form" class="card"><input class="honeypot" name="website" aria-label="Website – leer lassen" aria-hidden="true" tabindex="-1" autocomplete="off"><label>Unerfülltes Problem<input id="title" minlength="5" maxlength="160" required></label><label>Konkreter Kontext<textarea id="description" minlength="20" maxlength="2000" required rows="4"></textarea></label><label>Kategorie<input id="category" minlength="2" maxlength="80" required placeholder="z. B. finance, health, education"></label><label>Land / Markt<input id="market" value="Deutschland" required maxlength="120"></label><label>Monatliche Zahlungsbereitschaft in EUR<input id="willingness" type="number" min="0" step="0.01" required value="49"></label><label>Dringlichkeit<select id="urgency"><option value="1">1 gering</option><option value="2">2</option><option value="3" selected>3 mittel</option><option value="4">4</option><option value="5">5 akut</option></select></label><label class="consent"><input id="consent" type="checkbox" required><span>Ich stimme der anonymen, öffentlichen Auswertung und Bündelung dieses Problems zu. Keine personenbezogenen Daten.</span></label><button>Problem anonym melden</button><div id="notice" class="notice" role="status"></div></form></div><section><h2>Aktuell gebündelte Chancen</h2><div id="clusters" class="grid"></div><p class="small muted">Signale sind Hypothesen. Verifizierte Kaufabsicht, Wirtschaftlichkeit, Kosten, Risiken und menschliche Freigaben sind erforderlich, bevor daraus ein Venture oder eine Investition werden kann.</p></section></main><script>const e=s=>document.querySelector(s);async function load(){const r=await fetch('/api/public/demand/opportunities');const d=await r.json();e('#clusters').innerHTML=d.opportunities.map(x=>'<article class="card"><div class="score">'+x.opportunityScore+'/100 · '+x.status+'</div><h3></h3><p class="muted"></p><p></p><label>E-Mail für Reservierungsbestätigung<input type="email" data-reservation-email="'+x.id+'"></label><label class="consent"><input type="checkbox" data-reservation-terms="'+x.id+'"><span class="small">Ich zahle 1 € zur verifizierten Nachfrageprüfung. Nichtanlage oder Nichtstart wird binnen 90 Tagen erstattet; dies ist kein Investmentvertrag.</span></label><button type="button" data-reserve="'+x.id+'">1 € Nachfrage verifizieren</button></article>').join('')||'<p>Noch keine aggregierten Chancen.</p>';[...e('#clusters').querySelectorAll('article')].forEach((a,i)=>{const x=d.opportunities[i];a.querySelector('h3').textContent=x.title;a.querySelectorAll('p')[0].textContent=x.category+' · '+x.targetMarket+' · '+x.signalCount+' Signale';a.querySelectorAll('p')[1].textContent=x.description}) ; document.querySelectorAll('[data-reserve]').forEach(b=>b.onclick=async()=>{const id=Number(b.dataset.reserve),email=document.querySelector('[data-reservation-email="'+id+'"]').value,accepted=document.querySelector('[data-reservation-terms="'+id+'"]').checked;try{const r=await fetch('/api/public/demand/reservations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({clusterId:id,email,consent:true,refundPolicyAccepted:accepted})});const x=await r.json();if(!r.ok)throw new Error(x.error);location.assign(x.checkoutUrl)}catch(err){alert(err.message)}})}e('#form').onsubmit=async ev=>{ev.preventDefault();e('#notice').textContent='Wird anonym erfasst …';try{const r=await fetch('/api/public/demand/signals',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({title:e('#title').value,description:e('#description').value,category:e('#category').value,targetMarket:e('#market').value,willingnessToPayMinor:Math.round(Number(e('#willingness').value)*100),urgency:Number(e('#urgency').value),consent:e('#consent').checked,website:e('input[name=website]').value})});const d=await r.json();if(!r.ok)throw new Error(d.error);e('#notice').textContent='Signal anonym erfasst. Danke – es wird mit ähnlichen Problemen verglichen.';ev.currentTarget.reset();await load()}catch(x){e('#notice').textContent=x.message}};load()</script></body></html>`);
});

app.get('/owner', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'owner-entry.html'));
});

app.get(['/login', '/register', '/verify-email', '/reset-password', '/'], (_req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.use('/assets', express.static(path.join(__dirname, 'assets'), { fallthrough: false, maxAge: '1h' }));

app.use((error, req, res, _next) => {
    logPortalError(error, req, req.portalUser?.id || null);
    const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    res.status(status).json({ error: status < 500 ? error.message : 'Ein interner Fehler ist aufgetreten.' });
});

const schema = `
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS portal_users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        email_verified_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS portal_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        created_at INTEGER,
        ip_address TEXT,
        user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS portal_sessions_expiry ON portal_sessions(expires_at);
    CREATE TABLE IF NOT EXISTS portal_ideas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        input_json TEXT NOT NULL,
        idea_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_ideas_owner ON portal_ideas(user_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_business_sales (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idea_id INTEGER NOT NULL REFERENCES portal_ideas(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
        currency TEXT NOT NULL CHECK (length(currency) = 3),
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_business_sales_owner ON portal_business_sales(user_id, idea_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_idea_actions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idea_id INTEGER NOT NULL REFERENCES portal_ideas(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
        action_text TEXT NOT NULL CHECK (length(action_text) BETWEEN 1 AND 300),
        status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'done')),
        due_date TEXT,
        result_note TEXT NOT NULL DEFAULT '' CHECK (length(result_note) <= 500),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE (idea_id, position)
    );
    CREATE INDEX IF NOT EXISTS portal_idea_actions_owner ON portal_idea_actions(user_id, idea_id, position);
    CREATE TABLE IF NOT EXISTS portal_social_drafts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idea_id INTEGER NOT NULL REFERENCES portal_ideas(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        draft_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
        scheduled_at TEXT,
        approved_at INTEGER,
        approved_by_user_id INTEGER REFERENCES portal_users(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_social_drafts_owner ON portal_social_drafts(user_id, idea_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_social_connections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        provider TEXT NOT NULL CHECK (provider IN ('instagram', 'facebook', 'tiktok', 'linkedin', 'x')),
        provider_account_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        scopes_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'revoked')),
        connected_at INTEGER NOT NULL,
        revoked_at INTEGER,
        UNIQUE (user_id, provider, provider_account_id)
    );
    CREATE INDEX IF NOT EXISTS portal_social_connections_owner ON portal_social_connections(user_id, provider, status);
    CREATE TABLE IF NOT EXISTS portal_market_benchmark_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idea_id INTEGER NOT NULL REFERENCES portal_ideas(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        country TEXT NOT NULL,
        industry TEXT NOT NULL,
        source TEXT NOT NULL,
        source_url TEXT NOT NULL,
        as_of TEXT NOT NULL,
        benchmark_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_market_benchmarks_owner ON portal_market_benchmark_snapshots(user_id, idea_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_workflows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        input_json TEXT NOT NULL,
        workflow_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_workflows_owner ON portal_workflows(user_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stripe_event_id TEXT NOT NULL UNIQUE,
        checkout_session_id TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        amount_total INTEGER NOT NULL,
        currency TEXT NOT NULL CHECK (currency = 'eur'),
        fulfillment_status TEXT NOT NULL,
        stripe_payment_intent_id TEXT,
        stripe_subscription_id TEXT,
        stripe_customer_id TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_connect_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL UNIQUE REFERENCES portal_users(id) ON DELETE CASCADE,
        stripe_account_id TEXT NOT NULL UNIQUE,
        country TEXT NOT NULL,
        currency TEXT NOT NULL CHECK (length(currency) = 3),
        status TEXT NOT NULL CHECK (status IN ('onboarding', 'pending', 'enabled', 'restricted')),
        charges_enabled INTEGER NOT NULL DEFAULT 0 CHECK (charges_enabled IN (0, 1)),
        payouts_enabled INTEGER NOT NULL DEFAULT 0 CHECK (payouts_enabled IN (0, 1)),
        details_submitted INTEGER NOT NULL DEFAULT 0 CHECK (details_submitted IN (0, 1)),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_marketplace_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        idea_id INTEGER NOT NULL REFERENCES portal_ideas(id) ON DELETE RESTRICT,
        seller_user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE RESTRICT,
        connect_account_id INTEGER NOT NULL REFERENCES portal_connect_accounts(id) ON DELETE RESTRICT,
        stripe_payment_intent_id TEXT NOT NULL UNIQUE,
        stripe_transfer_id TEXT UNIQUE,
        gross_amount_minor INTEGER NOT NULL CHECK (gross_amount_minor > 0),
        platform_fee_minor INTEGER NOT NULL CHECK (platform_fee_minor >= 0),
        seller_net_minor INTEGER NOT NULL CHECK (seller_net_minor >= 0 AND gross_amount_minor = platform_fee_minor + seller_net_minor),
        currency TEXT NOT NULL CHECK (length(currency) = 3),
        status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'refunded', 'failed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_marketplace_transactions_seller ON portal_marketplace_transactions(seller_user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_entitlements (
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        order_id INTEGER NOT NULL REFERENCES portal_orders(id),
        activated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS portal_user_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL CHECK (purpose IN ('email_verification', 'password_reset')),
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_user_tokens_owner ON portal_user_tokens(user_id, purpose);
    CREATE TABLE IF NOT EXISTS portal_rate_limits (
        scope TEXT NOT NULL,
        rate_key TEXT NOT NULL,
        window_started_at INTEGER NOT NULL,
        request_count INTEGER NOT NULL,
        PRIMARY KEY (scope, rate_key)
    );
    CREATE TABLE IF NOT EXISTS portal_usage (
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        month_key TEXT NOT NULL,
        used_tokens INTEGER NOT NULL DEFAULT 0,
        reserved_tokens INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, month_key)
    );
    CREATE TABLE IF NOT EXISTS portal_access_grants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        source_id TEXT NOT NULL,
        activated_at INTEGER NOT NULL,
        revoked_at INTEGER,
        UNIQUE (source_type, source_id)
    );
    CREATE INDEX IF NOT EXISTS portal_access_grants_owner ON portal_access_grants(user_id, product_id, revoked_at);
    CREATE TABLE IF NOT EXISTS portal_subscriptions (
        stripe_subscription_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        product_id TEXT NOT NULL,
        stripe_customer_id TEXT,
        status TEXT NOT NULL,
        current_period_end INTEGER,
        last_event_created INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_subscriptions_owner ON portal_subscriptions(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_invoices (
        stripe_invoice_id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        stripe_subscription_id TEXT,
        payment_intent_id TEXT,
        invoice_number TEXT,
        status TEXT NOT NULL,
        amount_due INTEGER NOT NULL DEFAULT 0,
        amount_paid INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL,
        hosted_invoice_url TEXT,
        invoice_pdf TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_invoices_owner ON portal_invoices(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS portal_invoices_payment ON portal_invoices(payment_intent_id);
    CREATE TABLE IF NOT EXISTS portal_refunded_invoices (
        stripe_invoice_id TEXT PRIMARY KEY,
        event_created INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_stripe_events (
        stripe_event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_error_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES portal_users(id) ON DELETE SET NULL,
        request_path TEXT NOT NULL,
        message TEXT NOT NULL,
        stack TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_error_events_created ON portal_error_events(created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_ventures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        niche TEXT NOT NULL,
        target_market TEXT NOT NULL,
        offer TEXT NOT NULL,
        monthly_goal_cents INTEGER NOT NULL,
        stage TEXT NOT NULL DEFAULT 'discovery' CHECK (stage IN ('discovery','validate','build','pilot','scale','paused')),
        verified_revenue_cents INTEGER NOT NULL DEFAULT 0,
        platform_share_cents INTEGER NOT NULL DEFAULT 0,
        owner_share_cents INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_ventures_owner ON portal_ventures(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_venture_revenue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venture_id INTEGER NOT NULL REFERENCES portal_ventures(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        amount_cents INTEGER NOT NULL,
        platform_share_cents INTEGER NOT NULL,
        owner_share_cents INTEGER NOT NULL,
        source TEXT NOT NULL,
        external_reference TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','failed','reversed')),
        verified_at INTEGER,
        created_at INTEGER NOT NULL,
        UNIQUE(source, external_reference)
    );
    CREATE INDEX IF NOT EXISTS portal_venture_revenue_owner ON portal_venture_revenue(user_id, venture_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_code_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 120),
        task_type TEXT NOT NULL CHECK (task_type IN ('explain', 'review', 'scaffold', 'test-plan')),
        language TEXT NOT NULL,
        instructions TEXT NOT NULL CHECK (length(instructions) BETWEEN 10 AND 2000),
        source TEXT NOT NULL DEFAULT '' CHECK (length(source) <= 12000),
        status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
        summary TEXT NOT NULL,
        result TEXT NOT NULL,
        external_model_calls INTEGER NOT NULL DEFAULT 0,
        cost_cents INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_code_tasks_owner ON portal_code_tasks(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_studio_agents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        role TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('ready','paused','working','waiting_approval')),
        autonomy_level TEXT NOT NULL CHECK(autonomy_level IN ('suggest','approved','supervised')),
        objective TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_studio_agents_owner ON portal_studio_agents(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_studio_agent_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        agent_id INTEGER NOT NULL REFERENCES portal_studio_agents(id) ON DELETE CASCADE,
        mission TEXT NOT NULL CHECK(length(mission) BETWEEN 10 AND 4000),
        status TEXT NOT NULL CHECK(status IN ('running','completed','failed','waiting_approval')),
        result_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS portal_studio_agent_runs_owner ON portal_studio_agent_runs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS portal_studio_agent_runs_agent ON portal_studio_agent_runs(agent_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_studio_productions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('custom_app','avatar','video_call','social_video','series','course','automation')),
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('briefed','provider_required','approved','producing','completed','failed')),
        brief TEXT NOT NULL,
        output_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_studio_productions_owner ON portal_studio_productions(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_studio_guide_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user','guide')),
        message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 4000),
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_studio_guide_messages_owner ON portal_studio_guide_messages(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_support_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES portal_users(id) ON DELETE SET NULL,
        category TEXT NOT NULL CHECK(category IN ('account','technical','billing','privacy','abuse','feedback')),
        email TEXT,
        message TEXT NOT NULL CHECK(length(message) BETWEEN 10 AND 4000),
        status TEXT NOT NULL CHECK(status IN ('open','in_progress','resolved')),
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_support_requests_status ON portal_support_requests(status, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_social_oauth_states (
        state TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        code_verifier TEXT,
        expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_social_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        provider_account_id TEXT,
        label TEXT NOT NULL,
        token_ciphertext TEXT NOT NULL,
        expires_at INTEGER,
        status TEXT NOT NULL CHECK(status IN ('active','blocked','revoked')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(user_id, platform, provider_account_id)
    );
    CREATE TABLE IF NOT EXISTS portal_social_media (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        file_path TEXT NOT NULL,
        filename TEXT NOT NULL,
        media_type TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        rights_confirmed_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_social_media_owner ON portal_social_media(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_social_clips (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        media_id TEXT NOT NULL REFERENCES portal_social_media(id) ON DELETE CASCADE,
        file_path TEXT,
        public_token TEXT,
        public_token_expires_at INTEGER,
        progress INTEGER NOT NULL DEFAULT 0,
        format TEXT NOT NULL,
        start_seconds REAL NOT NULL,
        duration_seconds REAL NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','processing','ready','failed')),
        error TEXT,
        bytes INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_social_clips_owner ON portal_social_clips(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_social_posts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        account_id INTEGER NOT NULL REFERENCES portal_social_accounts(id) ON DELETE CASCADE,
        clip_id TEXT REFERENCES portal_social_clips(id) ON DELETE SET NULL,
        title TEXT,
        content TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('draft','approved','publishing','published','failed','cancelled')),
        scheduled_at INTEGER,
        provider_post_id TEXT,
        provider_url TEXT,
        error TEXT,
        error_code TEXT,
        error_kind TEXT,
        error_metadata_json TEXT,
        idempotency_key TEXT,
        publish_attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER,
        last_attempt_at INTEGER,
        approved_at INTEGER,
        published_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_social_posts_owner ON portal_social_posts(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_user_projects (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        language TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('active','archived')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_user_projects_owner ON portal_user_projects(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_user_browser_tasks (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        goal TEXT NOT NULL,
        current_step TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('waiting_user','in_progress','completed','cancelled','failed')),
        steps_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_user_browser_tasks_owner ON portal_user_browser_tasks(user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_account_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        ip_address TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_account_audit_owner ON portal_account_audit(user_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_autonomy_profiles (
        user_id INTEGER PRIMARY KEY REFERENCES portal_users(id) ON DELETE CASCADE,
        autonomy_level TEXT NOT NULL CHECK(autonomy_level IN ('manual', 'assist', 'autonomous')),
        profile_json TEXT NOT NULL DEFAULT '{}',
        memory_json TEXT NOT NULL DEFAULT '{}',
        last_autonomous_run_at INTEGER,
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_autonomy_memories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        memory_type TEXT NOT NULL,
        memory_key TEXT NOT NULL,
        memory_value TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(user_id, memory_type, memory_key, memory_value)
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_memories_owner ON portal_autonomy_memories(user_id, score DESC, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_autonomy_suggestions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        context_type TEXT NOT NULL,
        context_key TEXT NOT NULL,
        suggestion_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending', 'applied', 'accepted', 'rejected')),
        feedback_note TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_suggestions_owner ON portal_autonomy_suggestions(user_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_autonomy_feedback (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        suggestion_id INTEGER NOT NULL REFERENCES portal_autonomy_suggestions(id) ON DELETE CASCADE,
        action TEXT NOT NULL CHECK(action IN ('apply', 'accept', 'reject')),
        context_type TEXT NOT NULL,
        feature_key TEXT,
        feature_value TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_feedback_owner ON portal_autonomy_feedback(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_autonomy_missions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        mission_key TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        priority INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'completed', 'cancelled')),
        requires_external_approval INTEGER NOT NULL CHECK(requires_external_approval IN (0, 1)),
        approval_status TEXT NOT NULL CHECK(approval_status IN ('not_required', 'pending', 'approved', 'rejected')),
        external_action_type TEXT,
        confidence REAL NOT NULL DEFAULT 0,
        risk_level TEXT NOT NULL DEFAULT 'medium',
        amount_cents INTEGER,
        source TEXT NOT NULL,
        due_date TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_missions_owner ON portal_autonomy_missions(user_id, priority DESC, id DESC);
    CREATE TABLE IF NOT EXISTS portal_autonomy_approvals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        mission_id INTEGER NOT NULL REFERENCES portal_autonomy_missions(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        prompt TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected')),
        note TEXT,
        resolved_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_approvals_owner ON portal_autonomy_approvals(user_id, status, id DESC);
    CREATE TABLE IF NOT EXISTS portal_autonomy_standing_policies (
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
        require_high_confidence INTEGER NOT NULL CHECK(require_high_confidence IN (0, 1)),
        require_checks_passed INTEGER NOT NULL CHECK(require_checks_passed IN (0, 1)),
        expires_at INTEGER,
        scope TEXT NOT NULL DEFAULT '',
        payment_per_action_cap_cents INTEGER,
        payment_daily_cap_cents INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, action_type)
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_standing_policies_owner ON portal_autonomy_standing_policies(user_id, enabled, action_type);
    CREATE TABLE IF NOT EXISTS portal_autonomy_control_checks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        check_type TEXT NOT NULL,
        passed INTEGER NOT NULL CHECK(passed IN (0, 1)),
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_control_checks_owner ON portal_autonomy_control_checks(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_autonomy_controls (
        user_id INTEGER PRIMARY KEY REFERENCES portal_users(id) ON DELETE CASCADE,
        emergency_stop_enabled INTEGER NOT NULL CHECK(emergency_stop_enabled IN (0, 1)),
        reason TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS portal_autonomy_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        action_type TEXT,
        amount_cents INTEGER,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_autonomy_audit_owner ON portal_autonomy_audit(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_dna_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        label TEXT NOT NULL,
        dna_json TEXT NOT NULL,
        created_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        UNIQUE(user_id, tenant_id, version_number)
    );
    CREATE INDEX IF NOT EXISTS portal_business_dna_versions_owner ON portal_business_dna_versions(user_id, tenant_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_governed_missions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_dna_version_id INTEGER NOT NULL REFERENCES portal_business_dna_versions(id) ON DELETE RESTRICT,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        safe_task_command TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval'
            CHECK(status IN ('pending_approval', 'approved_for_execution', 'running', 'awaiting_evidence', 'awaiting_completion_approval', 'completed', 'failed', 'rejected')),
        next_action_type TEXT NOT NULL DEFAULT 'approve_execution'
            CHECK(next_action_type IN ('approve_execution', 'record_evidence', 'approve_completion', 'none')),
        next_action_status TEXT NOT NULL DEFAULT 'pending'
            CHECK(next_action_status IN ('pending', 'completed', 'rejected', 'not_required')),
        execution_result_json TEXT,
        execution_error TEXT,
        completed_at INTEGER,
        created_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_governed_missions_owner ON portal_governed_missions(user_id, tenant_id, status, id DESC);
    CREATE TABLE IF NOT EXISTS portal_mission_evidence_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        mission_id INTEGER NOT NULL REFERENCES portal_governed_missions(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        evidence_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_mission_evidence_owner ON portal_mission_evidence_records(user_id, mission_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_mission_action_approvals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        mission_id INTEGER NOT NULL REFERENCES portal_governed_missions(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        decision TEXT NOT NULL CHECK(decision IN ('approved', 'rejected')),
        note TEXT NOT NULL DEFAULT '',
        actor TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_mission_action_approvals_owner ON portal_mission_action_approvals(user_id, mission_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_demand_validation_experiments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_dna_version_id INTEGER REFERENCES portal_business_dna_versions(id) ON DELETE SET NULL,
        mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
        hypothesis TEXT NOT NULL,
        target TEXT NOT NULL,
        budget_minor INTEGER NOT NULL CHECK(budget_minor >= 0),
        currency TEXT NOT NULL CHECK(length(currency) = 3),
        channel TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'planned'
            CHECK(status IN ('planned', 'running', 'validated', 'invalidated', 'inconclusive')),
        outcome TEXT NOT NULL DEFAULT '',
        evidence_mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
        evidence_record_id INTEGER REFERENCES portal_mission_evidence_records(id) ON DELETE SET NULL,
        evidence_link TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_demand_validation_experiments_owner ON portal_demand_validation_experiments(user_id, tenant_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_verified_outcomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        source_system TEXT NOT NULL,
        external_event_id TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        outcome_type TEXT NOT NULL CHECK(outcome_type IN ('revenue', 'conversion', 'retention', 'other')),
        status TEXT NOT NULL CHECK(status IN ('verified', 'pending', 'rejected')),
        business_dna_version_id INTEGER REFERENCES portal_business_dna_versions(id) ON DELETE SET NULL,
        mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
        evidence_record_id INTEGER REFERENCES portal_mission_evidence_records(id) ON DELETE SET NULL,
        amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
        currency TEXT NOT NULL CHECK(length(currency) = 3),
        occurred_at INTEGER NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(user_id, tenant_id, source_system, external_event_id)
    );
    CREATE INDEX IF NOT EXISTS portal_verified_outcomes_owner ON portal_verified_outcomes(user_id, tenant_id, occurred_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_webhook_keys (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        label TEXT NOT NULL,
        key_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
        created_at INTEGER NOT NULL,
        last_used_at INTEGER,
        revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS portal_business_webhook_keys_owner ON portal_business_webhook_keys(user_id, tenant_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_webhook_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        event_key TEXT,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_business_webhook_events_owner ON portal_business_webhook_events(user_id, tenant_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_integration_connections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        provider TEXT NOT NULL CHECK(provider IN ('generic_webhook', 'stripe', 'crm', 'outbound_email')),
        status TEXT NOT NULL DEFAULT 'inactive' CHECK(status IN ('inactive', 'active', 'error', 'disabled')),
        config_json TEXT NOT NULL DEFAULT '{}',
        secret_ciphertext TEXT,
        secret_nonce TEXT,
        last_error TEXT,
        last_success_at INTEGER,
        created_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(user_id, tenant_id, business_user_id, provider)
    );
    CREATE INDEX IF NOT EXISTS portal_integration_connections_scope ON portal_integration_connections(user_id, tenant_id, business_user_id, provider);
    CREATE TABLE IF NOT EXISTS portal_integration_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id INTEGER NOT NULL REFERENCES portal_integration_connections(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        provider TEXT NOT NULL CHECK(provider IN ('generic_webhook', 'stripe', 'crm', 'outbound_email')),
        source_event_id TEXT,
        dedupe_key TEXT NOT NULL,
        event_type TEXT NOT NULL,
        direction TEXT NOT NULL DEFAULT 'inbound' CHECK(direction IN ('inbound', 'outbound')),
        payload_json TEXT NOT NULL DEFAULT '{}',
        payload_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'received'
            CHECK(status IN ('received', 'processed', 'ignored', 'duplicate', 'failed', 'blocked')),
        process_attempts INTEGER NOT NULL DEFAULT 0,
        processing_note TEXT,
        converted_outcome_id INTEGER REFERENCES portal_verified_outcomes(id) ON DELETE SET NULL,
        received_at INTEGER NOT NULL,
        processed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(user_id, tenant_id, dedupe_key)
    );
    CREATE INDEX IF NOT EXISTS portal_integration_events_scope ON portal_integration_events(user_id, tenant_id, business_user_id, provider, received_at DESC);
    CREATE INDEX IF NOT EXISTS portal_integration_events_status ON portal_integration_events(user_id, tenant_id, status, received_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_user_integration_policies (
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        require_explicit_consent INTEGER NOT NULL DEFAULT 1 CHECK(require_explicit_consent IN (0, 1)),
        require_sensitive_approval INTEGER NOT NULL DEFAULT 1 CHECK(require_sensitive_approval IN (0, 1)),
        allow_outbound_email INTEGER NOT NULL DEFAULT 0 CHECK(allow_outbound_email IN (0, 1)),
        allow_contract_actions INTEGER NOT NULL DEFAULT 0 CHECK(allow_contract_actions IN (0, 1)),
        allow_payment_actions INTEGER NOT NULL DEFAULT 0 CHECK(allow_payment_actions IN (0, 1)),
        allow_publishing_actions INTEGER NOT NULL DEFAULT 0 CHECK(allow_publishing_actions IN (0, 1)),
        updated_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, tenant_id, business_user_id)
    );
    CREATE INDEX IF NOT EXISTS portal_business_user_integration_policies_scope ON portal_business_user_integration_policies(user_id, tenant_id, business_user_id);
    CREATE TABLE IF NOT EXISTS portal_business_operating_plans (
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        goals_json TEXT NOT NULL DEFAULT '[]',
        kpis_json TEXT NOT NULL DEFAULT '[]',
        constraints_json TEXT NOT NULL DEFAULT '[]',
        autonomy_level TEXT NOT NULL DEFAULT 'manual' CHECK(autonomy_level IN ('manual', 'assist', 'autonomous')),
        per_day_run_limit INTEGER NOT NULL DEFAULT 6,
        minimum_interval_minutes INTEGER NOT NULL DEFAULT 60,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'stopped')),
        emergency_stop_enabled INTEGER NOT NULL DEFAULT 0 CHECK(emergency_stop_enabled IN (0, 1)),
        emergency_stop_reason TEXT NOT NULL DEFAULT '',
        updated_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, tenant_id, business_user_id)
    );
    CREATE INDEX IF NOT EXISTS portal_business_operating_plans_scope ON portal_business_operating_plans(user_id, tenant_id, business_user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_playbooks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'stopped', 'failed')),
        governed INTEGER NOT NULL DEFAULT 1 CHECK(governed IN (0, 1)),
        stop_on_failure INTEGER NOT NULL DEFAULT 1 CHECK(stop_on_failure IN (0, 1)),
        require_evidence INTEGER NOT NULL DEFAULT 1 CHECK(require_evidence IN (0, 1)),
        interval_minutes INTEGER NOT NULL DEFAULT 60,
        operations_json TEXT NOT NULL,
        next_run_at INTEGER,
        last_run_at INTEGER,
        last_success_at INTEGER,
        failure_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_business_playbooks_due ON portal_business_playbooks(status, next_run_at);
    CREATE INDEX IF NOT EXISTS portal_business_playbooks_scope ON portal_business_playbooks(user_id, tenant_id, business_user_id, updated_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_playbook_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        playbook_id INTEGER NOT NULL REFERENCES portal_business_playbooks(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        trigger_type TEXT NOT NULL CHECK(trigger_type IN ('scheduled', 'manual')),
        status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed', 'stopped', 'skipped')),
        action_count INTEGER NOT NULL DEFAULT 0,
        evidence_required INTEGER NOT NULL DEFAULT 1 CHECK(evidence_required IN (0, 1)),
        evidence_satisfied INTEGER NOT NULL DEFAULT 0 CHECK(evidence_satisfied IN (0, 1)),
        evidence_mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
        evidence_record_id INTEGER REFERENCES portal_mission_evidence_records(id) ON DELETE SET NULL,
        linked_integration_event_id INTEGER REFERENCES portal_integration_events(id) ON DELETE SET NULL,
        linked_outcome_id INTEGER REFERENCES portal_verified_outcomes(id) ON DELETE SET NULL,
        run_summary TEXT NOT NULL DEFAULT '',
        details_json TEXT NOT NULL DEFAULT '{}',
        error_message TEXT,
        started_at INTEGER NOT NULL,
        completed_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_business_playbook_runs_scope ON portal_business_playbook_runs(playbook_id, started_at DESC);
    CREATE INDEX IF NOT EXISTS portal_business_playbook_runs_user_scope ON portal_business_playbook_runs(user_id, tenant_id, business_user_id, started_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_optimization_recommendations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        playbook_id INTEGER REFERENCES portal_business_playbooks(id) ON DELETE SET NULL,
        run_id INTEGER REFERENCES portal_business_playbook_runs(id) ON DELETE SET NULL,
        category TEXT NOT NULL CHECK(category IN ('throughput', 'evidence', 'kpi', 'safety')),
        title TEXT NOT NULL,
        recommendation TEXT NOT NULL,
        expected_impact TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'applied', 'dismissed')),
        evidence_json TEXT NOT NULL DEFAULT '{}',
        created_by TEXT NOT NULL DEFAULT 'portal-user',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_business_recommendations_scope ON portal_business_optimization_recommendations(user_id, tenant_id, business_user_id, status, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_business_playbook_alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL,
        business_user_id TEXT NOT NULL,
        playbook_id INTEGER REFERENCES portal_business_playbooks(id) ON DELETE SET NULL,
        run_id INTEGER REFERENCES portal_business_playbook_runs(id) ON DELETE SET NULL,
        severity TEXT NOT NULL CHECK(severity IN ('warning', 'critical')),
        message TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'acknowledged')),
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        acknowledged_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS portal_business_playbook_alerts_scope ON portal_business_playbook_alerts(user_id, tenant_id, business_user_id, status, created_at DESC);
    CREATE TABLE IF NOT EXISTS portal_product_usage (
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        product_domain TEXT NOT NULL CHECK(product_domain IN ('agent_firewall', 'evidence_layer', 'portal')),
        meter_key TEXT NOT NULL,
        period_key TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity >= 0),
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, product_domain, meter_key, period_key)
    );
    CREATE TABLE IF NOT EXISTS portal_firewall_decisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        action_type TEXT NOT NULL,
        target_host TEXT NOT NULL,
        estimated_cost_minor INTEGER NOT NULL CHECK(estimated_cost_minor >= 0),
        risk TEXT NOT NULL CHECK(risk IN ('low', 'medium', 'high', 'critical')),
        outcome TEXT NOT NULL CHECK(outcome IN ('allowed', 'blocked', 'approval_required')),
        reason TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_firewall_decisions_owner ON portal_firewall_decisions(user_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_evidence_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
        record_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        previous_hash TEXT NOT NULL,
        record_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS portal_evidence_records_owner ON portal_evidence_records(user_id, id DESC);
    CREATE TABLE IF NOT EXISTS portal_schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
    );
`;

db.exec(schema, error => {
    if (error) throw error;
    (async () => {
        await transaction(async tx => {
            const applied = await tx.all('SELECT version FROM portal_schema_migrations');
            const versions = new Set(applied.map(row => row.version));
            const columnsToEnsure = [
                ['portal_users', 'email_verified_at', 'INTEGER'],
                ['portal_social_clips', 'public_token_expires_at', 'INTEGER'],
                ['portal_social_clips', 'progress', 'INTEGER NOT NULL DEFAULT 0'],
                ['portal_sessions', 'created_at', 'INTEGER'],
                ['portal_sessions', 'ip_address', 'TEXT'],
                ['portal_sessions', 'user_agent', 'TEXT'],
                ['portal_social_drafts', 'status', "TEXT NOT NULL DEFAULT 'draft'"],
                ['portal_social_drafts', 'scheduled_at', 'TEXT'],
                ['portal_social_drafts', 'approved_at', 'INTEGER'],
                ['portal_social_drafts', 'approved_by_user_id', 'INTEGER'],
                ['portal_social_posts', 'error_code', 'TEXT'],
                ['portal_social_posts', 'error_kind', 'TEXT'],
                ['portal_social_posts', 'error_metadata_json', 'TEXT'],
                ['portal_social_posts', 'idempotency_key', 'TEXT'],
                ['portal_social_posts', 'publish_attempts', 'INTEGER NOT NULL DEFAULT 0'],
                ['portal_social_posts', 'next_attempt_at', 'INTEGER'],
                ['portal_social_posts', 'last_attempt_at', 'INTEGER'],
                ['portal_orders', 'stripe_payment_intent_id', 'TEXT'],
                ['portal_orders', 'stripe_subscription_id', 'TEXT'],
                ['portal_orders', 'stripe_customer_id', 'TEXT'],
                ['portal_autonomy_missions', 'confidence', 'REAL NOT NULL DEFAULT 0'],
                ['portal_autonomy_missions', 'risk_level', "TEXT NOT NULL DEFAULT 'medium'"],
                ['portal_autonomy_missions', 'amount_cents', 'INTEGER'],
                ['portal_autonomy_audit', 'action_type', 'TEXT'],
                ['portal_autonomy_audit', 'amount_cents', 'INTEGER'],
            ];
            for (const [table, column, definition] of columnsToEnsure) {
                const columns = await tx.all(`PRAGMA table_info(${table})`);
                if (!columns.some(item => item.name === column)) {
                    await tx.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
                }
            }
            if (!versions.has(1)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 1, Date.now());
            }
            if (!versions.has(2)) {
                await tx.run(
                    `INSERT OR IGNORE INTO portal_access_grants(user_id, product_id, source_type, source_id, activated_at, revoked_at)
                     SELECT entitlements.user_id, entitlements.product_id, 'purchase',
                            orders.checkout_session_id, entitlements.activated_at, NULL
                     FROM portal_entitlements AS entitlements
                     JOIN portal_orders AS orders ON orders.id = entitlements.order_id`,
                );
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 2, Date.now());
            }
            if (!versions.has(3)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 3, Date.now());
            }
            if (!versions.has(4)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 4, Date.now());
            }
            if (!versions.has(5)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 5, Date.now());
            }
            if (!versions.has(6)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 6, Date.now());
            }
            if (!versions.has(7)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 7, Date.now());
            }
            if (!versions.has(8)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 8, Date.now());
            }
            if (!versions.has(9)) {
                const revenueColumns = await tx.all('PRAGMA table_info(portal_venture_revenue)');
                if (!revenueColumns.some(item => item.name === 'status')) {
                    await tx.run("ALTER TABLE portal_venture_revenue ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'");
                }
                if (!revenueColumns.some(item => item.name === 'verified_at')) {
                    await tx.run('ALTER TABLE portal_venture_revenue ADD COLUMN verified_at INTEGER');
                }
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 9, Date.now());
            }
            if (!versions.has(10)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 10, Date.now());
            }
            if (!versions.has(11)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 11, Date.now());
            }
            if (!versions.has(12)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 12, Date.now());
            }
            if (!versions.has(13)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 13, Date.now());
            }
            if (!versions.has(14)) {
                await tx.run('UPDATE portal_sessions SET created_at = COALESCE(created_at, ?)', Date.now());
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 14, Date.now());
            }
            if (!versions.has(15)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 15, Date.now());
            }
            if (!versions.has(16)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 16, Date.now());
            }
            if (!versions.has(17)) {
                await tx.run(`UPDATE portal_social_clips SET public_token_expires_at = COALESCE(public_token_expires_at, ?), progress = CASE status WHEN 'ready' THEN 100 WHEN 'processing' THEN 10 ELSE 0 END WHERE public_token_expires_at IS NULL`, Date.now() + 2 * 60 * 60 * 1000);
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 17, Date.now());
            }
            if (!versions.has(18)) {
                const tableDefinition = await tx.get(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'portal_social_accounts'`);
                if (tableDefinition?.sql?.includes('UNIQUE(user_id, platform)')) {
                    await tx.run(`CREATE TABLE portal_social_accounts_v18 (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                        platform TEXT NOT NULL,
                        provider_account_id TEXT,
                        label TEXT NOT NULL,
                        token_ciphertext TEXT NOT NULL,
                        expires_at INTEGER,
                        status TEXT NOT NULL CHECK(status IN ('active','blocked','revoked')),
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL,
                        UNIQUE(user_id, platform, provider_account_id)
                    )`);
                    await tx.run(`INSERT INTO portal_social_accounts_v18(id, user_id, platform, provider_account_id, label, token_ciphertext, expires_at, status, created_at, updated_at) SELECT id, user_id, platform, provider_account_id, label, token_ciphertext, expires_at, status, created_at, updated_at FROM portal_social_accounts`);
                    await tx.run(`CREATE TABLE portal_social_posts_v18 (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                        account_id INTEGER NOT NULL REFERENCES portal_social_accounts_v18(id) ON DELETE CASCADE,
                        clip_id TEXT REFERENCES portal_social_clips(id) ON DELETE SET NULL,
                        title TEXT,
                        content TEXT NOT NULL,
                        status TEXT NOT NULL CHECK(status IN ('draft','approved','publishing','published','failed','cancelled')),
                        scheduled_at INTEGER,
                        provider_post_id TEXT,
                        provider_url TEXT,
                        error TEXT,
                        approved_at INTEGER,
                        published_at INTEGER,
                        created_at INTEGER NOT NULL,
                        updated_at INTEGER NOT NULL
                    )`);
                    await tx.run(`INSERT INTO portal_social_posts_v18 SELECT * FROM portal_social_posts`);
                    await tx.run(`DROP TABLE portal_social_posts`);
                    await tx.run(`DROP TABLE portal_social_accounts`);
                    await tx.run(`ALTER TABLE portal_social_accounts_v18 RENAME TO portal_social_accounts`);
                    await tx.run(`ALTER TABLE portal_social_posts_v18 RENAME TO portal_social_posts`);
                    await tx.run(`CREATE INDEX portal_social_posts_owner ON portal_social_posts(user_id, created_at DESC)`);
                }
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 18, Date.now());
            }
            if (!versions.has(19)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 19, Date.now());
            }
            if (!versions.has(20)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 20, Date.now());
            }
            if (!versions.has(21)) {
                await tx.run(
                    `UPDATE portal_autonomy_standing_policies
                     SET enabled = 0
                     WHERE action_type = 'payment' AND (
                        scope = ''
                        OR payment_per_action_cap_cents IS NULL
                        OR payment_daily_cap_cents IS NULL
                     )`,
                );
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 21, Date.now());
            }
            if (!versions.has(22)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_dna_versions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    version_number INTEGER NOT NULL,
                    label TEXT NOT NULL,
                    dna_json TEXT NOT NULL,
                    created_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    UNIQUE(user_id, tenant_id, version_number)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_dna_versions_owner ON portal_business_dna_versions(user_id, tenant_id, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_governed_missions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_dna_version_id INTEGER NOT NULL REFERENCES portal_business_dna_versions(id) ON DELETE RESTRICT,
                    title TEXT NOT NULL,
                    objective TEXT NOT NULL,
                    safe_task_command TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending_approval'
                        CHECK(status IN ('pending_approval', 'approved_for_execution', 'running', 'awaiting_evidence', 'awaiting_completion_approval', 'completed', 'failed', 'rejected')),
                    next_action_type TEXT NOT NULL DEFAULT 'approve_execution'
                        CHECK(next_action_type IN ('approve_execution', 'record_evidence', 'approve_completion', 'none')),
                    next_action_status TEXT NOT NULL DEFAULT 'pending'
                        CHECK(next_action_status IN ('pending', 'completed', 'rejected', 'not_required')),
                    execution_result_json TEXT,
                    execution_error TEXT,
                    completed_at INTEGER,
                    created_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_governed_missions_owner ON portal_governed_missions(user_id, tenant_id, status, id DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_mission_evidence_records (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    mission_id INTEGER NOT NULL REFERENCES portal_governed_missions(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    evidence_type TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    created_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_mission_evidence_owner ON portal_mission_evidence_records(user_id, mission_id, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_mission_action_approvals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    mission_id INTEGER NOT NULL REFERENCES portal_governed_missions(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    action_type TEXT NOT NULL,
                    decision TEXT NOT NULL CHECK(decision IN ('approved', 'rejected')),
                    note TEXT NOT NULL DEFAULT '',
                    actor TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_mission_action_approvals_owner ON portal_mission_action_approvals(user_id, mission_id, created_at DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 22, Date.now());
            }
            if (!versions.has(23)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_demand_validation_experiments (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_dna_version_id INTEGER REFERENCES portal_business_dna_versions(id) ON DELETE SET NULL,
                    mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
                    hypothesis TEXT NOT NULL,
                    target TEXT NOT NULL,
                    budget_minor INTEGER NOT NULL CHECK(budget_minor >= 0),
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    channel TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'planned'
                        CHECK(status IN ('planned', 'running', 'validated', 'invalidated', 'inconclusive')),
                    outcome TEXT NOT NULL DEFAULT '',
                    evidence_mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
                    evidence_record_id INTEGER REFERENCES portal_mission_evidence_records(id) ON DELETE SET NULL,
                    evidence_link TEXT NOT NULL DEFAULT '',
                    created_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_demand_validation_experiments_owner ON portal_demand_validation_experiments(user_id, tenant_id, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_verified_outcomes (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    source_system TEXT NOT NULL,
                    external_event_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL,
                    outcome_type TEXT NOT NULL CHECK(outcome_type IN ('revenue', 'conversion', 'retention', 'other')),
                    status TEXT NOT NULL CHECK(status IN ('verified', 'pending', 'rejected')),
                    business_dna_version_id INTEGER REFERENCES portal_business_dna_versions(id) ON DELETE SET NULL,
                    mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
                    evidence_record_id INTEGER REFERENCES portal_mission_evidence_records(id) ON DELETE SET NULL,
                    amount_minor INTEGER NOT NULL CHECK(amount_minor >= 0),
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    occurred_at INTEGER NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(user_id, tenant_id, source_system, external_event_id)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_verified_outcomes_owner ON portal_verified_outcomes(user_id, tenant_id, occurred_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_webhook_keys (
                    id TEXT PRIMARY KEY,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    label TEXT NOT NULL,
                    key_hash TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
                    created_at INTEGER NOT NULL,
                    last_used_at INTEGER,
                    revoked_at INTEGER
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_webhook_keys_owner ON portal_business_webhook_keys(user_id, tenant_id, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_webhook_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    event_key TEXT,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    created_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_webhook_events_owner ON portal_business_webhook_events(user_id, tenant_id, created_at DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 23, Date.now());
            }
            if (!versions.has(24)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_integration_connections (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    provider TEXT NOT NULL CHECK(provider IN ('generic_webhook', 'stripe', 'crm', 'outbound_email')),
                    status TEXT NOT NULL DEFAULT 'inactive' CHECK(status IN ('inactive', 'active', 'error', 'disabled')),
                    config_json TEXT NOT NULL DEFAULT '{}',
                    secret_ciphertext TEXT,
                    secret_nonce TEXT,
                    last_error TEXT,
                    last_success_at INTEGER,
                    created_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(user_id, tenant_id, business_user_id, provider)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_integration_connections_scope ON portal_integration_connections(user_id, tenant_id, business_user_id, provider)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_integration_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    connection_id INTEGER NOT NULL REFERENCES portal_integration_connections(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    provider TEXT NOT NULL CHECK(provider IN ('generic_webhook', 'stripe', 'crm', 'outbound_email')),
                    source_event_id TEXT,
                    dedupe_key TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    direction TEXT NOT NULL DEFAULT 'inbound' CHECK(direction IN ('inbound', 'outbound')),
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    payload_hash TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'received'
                        CHECK(status IN ('received', 'processed', 'ignored', 'duplicate', 'failed', 'blocked')),
                    process_attempts INTEGER NOT NULL DEFAULT 0,
                    processing_note TEXT,
                    converted_outcome_id INTEGER REFERENCES portal_verified_outcomes(id) ON DELETE SET NULL,
                    received_at INTEGER NOT NULL,
                    processed_at INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(user_id, tenant_id, dedupe_key)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_integration_events_scope ON portal_integration_events(user_id, tenant_id, business_user_id, provider, received_at DESC)');
                await tx.run('CREATE INDEX IF NOT EXISTS portal_integration_events_status ON portal_integration_events(user_id, tenant_id, status, received_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_user_integration_policies (
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    require_explicit_consent INTEGER NOT NULL DEFAULT 1 CHECK(require_explicit_consent IN (0, 1)),
                    require_sensitive_approval INTEGER NOT NULL DEFAULT 1 CHECK(require_sensitive_approval IN (0, 1)),
                    allow_outbound_email INTEGER NOT NULL DEFAULT 0 CHECK(allow_outbound_email IN (0, 1)),
                    allow_contract_actions INTEGER NOT NULL DEFAULT 0 CHECK(allow_contract_actions IN (0, 1)),
                    allow_payment_actions INTEGER NOT NULL DEFAULT 0 CHECK(allow_payment_actions IN (0, 1)),
                    allow_publishing_actions INTEGER NOT NULL DEFAULT 0 CHECK(allow_publishing_actions IN (0, 1)),
                    updated_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY(user_id, tenant_id, business_user_id)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_user_integration_policies_scope ON portal_business_user_integration_policies(user_id, tenant_id, business_user_id)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 24, Date.now());
            }
            if (!versions.has(25)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_operating_plans (
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    goals_json TEXT NOT NULL DEFAULT '[]',
                    kpis_json TEXT NOT NULL DEFAULT '[]',
                    constraints_json TEXT NOT NULL DEFAULT '[]',
                    autonomy_level TEXT NOT NULL DEFAULT 'manual' CHECK(autonomy_level IN ('manual', 'assist', 'autonomous')),
                    per_day_run_limit INTEGER NOT NULL DEFAULT 6,
                    minimum_interval_minutes INTEGER NOT NULL DEFAULT 60,
                    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'stopped')),
                    emergency_stop_enabled INTEGER NOT NULL DEFAULT 0 CHECK(emergency_stop_enabled IN (0, 1)),
                    emergency_stop_reason TEXT NOT NULL DEFAULT '',
                    updated_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY(user_id, tenant_id, business_user_id)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_operating_plans_scope ON portal_business_operating_plans(user_id, tenant_id, business_user_id, updated_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_playbooks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'stopped', 'failed')),
                    governed INTEGER NOT NULL DEFAULT 1 CHECK(governed IN (0, 1)),
                    stop_on_failure INTEGER NOT NULL DEFAULT 1 CHECK(stop_on_failure IN (0, 1)),
                    require_evidence INTEGER NOT NULL DEFAULT 1 CHECK(require_evidence IN (0, 1)),
                    interval_minutes INTEGER NOT NULL DEFAULT 60,
                    operations_json TEXT NOT NULL,
                    next_run_at INTEGER,
                    last_run_at INTEGER,
                    last_success_at INTEGER,
                    failure_count INTEGER NOT NULL DEFAULT 0,
                    last_error TEXT,
                    created_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_playbooks_due ON portal_business_playbooks(status, next_run_at)');
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_playbooks_scope ON portal_business_playbooks(user_id, tenant_id, business_user_id, updated_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_playbook_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    playbook_id INTEGER NOT NULL REFERENCES portal_business_playbooks(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    trigger_type TEXT NOT NULL CHECK(trigger_type IN ('scheduled', 'manual')),
                    status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed', 'stopped', 'skipped')),
                    action_count INTEGER NOT NULL DEFAULT 0,
                    evidence_required INTEGER NOT NULL DEFAULT 1 CHECK(evidence_required IN (0, 1)),
                    evidence_satisfied INTEGER NOT NULL DEFAULT 0 CHECK(evidence_satisfied IN (0, 1)),
                    evidence_mission_id INTEGER REFERENCES portal_governed_missions(id) ON DELETE SET NULL,
                    evidence_record_id INTEGER REFERENCES portal_mission_evidence_records(id) ON DELETE SET NULL,
                    linked_integration_event_id INTEGER REFERENCES portal_integration_events(id) ON DELETE SET NULL,
                    linked_outcome_id INTEGER REFERENCES portal_verified_outcomes(id) ON DELETE SET NULL,
                    run_summary TEXT NOT NULL DEFAULT '',
                    details_json TEXT NOT NULL DEFAULT '{}',
                    error_message TEXT,
                    started_at INTEGER NOT NULL,
                    completed_at INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_playbook_runs_scope ON portal_business_playbook_runs(playbook_id, started_at DESC)');
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_playbook_runs_user_scope ON portal_business_playbook_runs(user_id, tenant_id, business_user_id, started_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_optimization_recommendations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    playbook_id INTEGER REFERENCES portal_business_playbooks(id) ON DELETE SET NULL,
                    run_id INTEGER REFERENCES portal_business_playbook_runs(id) ON DELETE SET NULL,
                    category TEXT NOT NULL CHECK(category IN ('throughput', 'evidence', 'kpi', 'safety')),
                    title TEXT NOT NULL,
                    recommendation TEXT NOT NULL,
                    expected_impact TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'applied', 'dismissed')),
                    evidence_json TEXT NOT NULL DEFAULT '{}',
                    created_by TEXT NOT NULL DEFAULT 'portal-user',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_recommendations_scope ON portal_business_optimization_recommendations(user_id, tenant_id, business_user_id, status, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_business_playbook_alerts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    tenant_id TEXT NOT NULL,
                    business_user_id TEXT NOT NULL,
                    playbook_id INTEGER REFERENCES portal_business_playbooks(id) ON DELETE SET NULL,
                    run_id INTEGER REFERENCES portal_business_playbook_runs(id) ON DELETE SET NULL,
                    severity TEXT NOT NULL CHECK(severity IN ('warning', 'critical')),
                    message TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'acknowledged')),
                    metadata_json TEXT NOT NULL DEFAULT '{}',
                    created_at INTEGER NOT NULL,
                    acknowledged_at INTEGER
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_business_playbook_alerts_scope ON portal_business_playbook_alerts(user_id, tenant_id, business_user_id, status, created_at DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', 25, Date.now());
            }
            if (!versions.has(PORTAL_CAMPAIGN_METRICS_MIGRATION_VERSION)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_campaign_clicks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source TEXT NOT NULL,
                    medium TEXT NOT NULL,
                    campaign TEXT NOT NULL,
                    referrer_host TEXT NOT NULL DEFAULT '',
                    ip_hash TEXT NOT NULL,
                    user_agent_hash TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_campaign_clicks_time ON portal_campaign_clicks(created_at DESC)');
                await tx.run('CREATE INDEX IF NOT EXISTS portal_campaign_clicks_source ON portal_campaign_clicks(source, campaign, created_at DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_CAMPAIGN_METRICS_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_CAMPAIGN_BOT_FILTER_MIGRATION_VERSION)) {
                const clickColumns = await tx.all('PRAGMA table_info(portal_campaign_clicks)');
                if (!clickColumns.some(column => column.name === 'is_bot')) {
                    await tx.run('ALTER TABLE portal_campaign_clicks ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0 CHECK(is_bot IN (0, 1))');
                }
                await tx.run('UPDATE portal_campaign_clicks SET is_bot = 1 WHERE is_bot = 0 AND source = ? AND medium = ? AND referrer_host = ?', 'healthcheck', 'system', '');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_CAMPAIGN_BOT_FILTER_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_CAMPAIGN_HISTORY_FILTER_MIGRATION_VERSION)) {
                await tx.run(`UPDATE portal_campaign_clicks SET is_bot = 1
                     WHERE is_bot = 0 AND source = 'facebook'
                       AND (referrer_host = '' OR (referrer_host NOT LIKE '%facebook.com' AND referrer_host NOT LIKE '%facebook.net'))`);
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_CAMPAIGN_HISTORY_FILTER_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_ECONOMIC_EXCHANGE_MIGRATION_VERSION)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_economic_exchange_listings (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    venture_id INTEGER NOT NULL REFERENCES portal_ventures(id) ON DELETE CASCADE,
                    side TEXT NOT NULL CHECK(side IN ('demand', 'capability')),
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    category TEXT NOT NULL,
                    target_market TEXT NOT NULL,
                    price_model TEXT NOT NULL CHECK(price_model IN ('fixed', 'hourly', 'revenue_share', 'negotiable', 'barter')),
                    amount_minor INTEGER CHECK(amount_minor IS NULL OR amount_minor >= 0),
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('draft', 'active', 'paused', 'closed')),
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_economic_exchange_listings_owner ON portal_economic_exchange_listings(user_id, side, status, updated_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_economic_exchange_matches (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    demand_listing_id INTEGER NOT NULL REFERENCES portal_economic_exchange_listings(id) ON DELETE CASCADE,
                    capability_listing_id INTEGER NOT NULL REFERENCES portal_economic_exchange_listings(id) ON DELETE CASCADE,
                    score INTEGER NOT NULL CHECK(score BETWEEN 0 AND 100),
                    rationale_json TEXT NOT NULL DEFAULT '{}',
                    status TEXT NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed', 'approved', 'rejected', 'completed')),
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(demand_listing_id, capability_listing_id)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_economic_exchange_matches_owner ON portal_economic_exchange_matches(user_id, status, score DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_ECONOMIC_EXCHANGE_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_DEMAND_COMPILER_MIGRATION_VERSION)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_demand_signals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    problem_title TEXT NOT NULL,
                    problem_description TEXT NOT NULL,
                    category TEXT NOT NULL,
                    target_market TEXT NOT NULL,
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    willingness_to_pay_minor INTEGER NOT NULL CHECK(willingness_to_pay_minor >= 0),
                    reservation_minor INTEGER NOT NULL DEFAULT 0 CHECK(reservation_minor >= 0),
                    urgency INTEGER NOT NULL CHECK(urgency BETWEEN 1 AND 5),
                    verification_status TEXT NOT NULL CHECK(verification_status IN ('self_reported', 'interviewed', 'purchase_intent', 'verified')),
                    evidence_reference TEXT NOT NULL DEFAULT '',
                    fingerprint_hash TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    UNIQUE(user_id, fingerprint_hash)
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_demand_signals_owner ON portal_demand_signals(user_id, category, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_demand_clusters (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    category TEXT NOT NULL,
                    target_market TEXT NOT NULL,
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    signal_count INTEGER NOT NULL CHECK(signal_count > 0),
                    willingness_to_pay_minor INTEGER NOT NULL DEFAULT 0 CHECK(willingness_to_pay_minor >= 0),
                    verified_reservation_minor INTEGER NOT NULL DEFAULT 0 CHECK(verified_reservation_minor >= 0),
                    opportunity_score INTEGER NOT NULL CHECK(opportunity_score BETWEEN 0 AND 100),
                    status TEXT NOT NULL CHECK(status IN ('early_signal', 'validation_candidate', 'investment_candidate')),
                    source_signal_ids_json TEXT NOT NULL DEFAULT '[]',
                    compiled_at INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_demand_clusters_owner ON portal_demand_clusters(user_id, opportunity_score DESC, updated_at DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_DEMAND_COMPILER_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_GLOBAL_DEMAND_MIGRATION_VERSION)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_global_demand_signals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    problem_title TEXT NOT NULL,
                    problem_description TEXT NOT NULL,
                    category TEXT NOT NULL,
                    target_market TEXT NOT NULL,
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    willingness_to_pay_minor INTEGER NOT NULL CHECK(willingness_to_pay_minor >= 0),
                    reservation_minor INTEGER NOT NULL DEFAULT 0 CHECK(reservation_minor >= 0),
                    urgency INTEGER NOT NULL CHECK(urgency BETWEEN 1 AND 5),
                    verification_status TEXT NOT NULL CHECK(verification_status IN ('self_reported', 'interviewed', 'purchase_intent', 'verified')),
                    evidence_reference TEXT NOT NULL DEFAULT '',
                    fingerprint_hash TEXT NOT NULL UNIQUE,
                    consent_at INTEGER NOT NULL,
                    source_hash TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_global_demand_signals_scope ON portal_global_demand_signals(category, target_market, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_global_demand_clusters (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL,
                    category TEXT NOT NULL,
                    target_market TEXT NOT NULL,
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    signal_count INTEGER NOT NULL CHECK(signal_count > 0),
                    willingness_to_pay_minor INTEGER NOT NULL DEFAULT 0 CHECK(willingness_to_pay_minor >= 0),
                    verified_reservation_minor INTEGER NOT NULL DEFAULT 0 CHECK(verified_reservation_minor >= 0),
                    opportunity_score INTEGER NOT NULL CHECK(opportunity_score BETWEEN 0 AND 100),
                    status TEXT NOT NULL CHECK(status IN ('early_signal', 'validation_candidate', 'investment_candidate')),
                    source_signal_ids_json TEXT NOT NULL DEFAULT '[]',
                    compiled_at INTEGER NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_global_demand_clusters_score ON portal_global_demand_clusters(opportunity_score DESC, signal_count DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_GLOBAL_DEMAND_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_DEMAND_RESERVATION_MIGRATION_VERSION)) {
                const clusterColumns = await tx.all('PRAGMA table_info(portal_global_demand_clusters)');
                if (!clusterColumns.some(column => column.name === 'cluster_key')) {
                    await tx.run("ALTER TABLE portal_global_demand_clusters ADD COLUMN cluster_key TEXT NOT NULL DEFAULT ''");
                }
                await tx.run('CREATE INDEX IF NOT EXISTS portal_global_demand_clusters_key ON portal_global_demand_clusters(cluster_key)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_global_demand_reservations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    cluster_key TEXT NOT NULL,
                    cluster_title TEXT NOT NULL,
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
                    email_hash TEXT NOT NULL,
                    checkout_session_id TEXT NOT NULL UNIQUE,
                    stripe_payment_intent_id TEXT UNIQUE,
                    stripe_event_id TEXT,
                    reservation_token TEXT NOT NULL UNIQUE,
                    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'paid', 'refunded', 'converted', 'expired')),
                    refund_due_at INTEGER NOT NULL,
                    paid_at INTEGER,
                    refunded_at INTEGER,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_global_demand_reservations_due ON portal_global_demand_reservations(status, refund_due_at)');
                await tx.run('CREATE INDEX IF NOT EXISTS portal_global_demand_reservations_cluster ON portal_global_demand_reservations(cluster_key, status)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_DEMAND_RESERVATION_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_STRIPE_CONNECT_MIGRATION_VERSION)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_connect_settlements (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
                    connect_account_id INTEGER NOT NULL REFERENCES portal_connect_accounts(id) ON DELETE RESTRICT,
                    venture_revenue_id INTEGER NOT NULL UNIQUE REFERENCES portal_venture_revenue(id) ON DELETE RESTRICT,
                    gross_amount_minor INTEGER NOT NULL CHECK(gross_amount_minor > 0),
                    platform_amount_minor INTEGER NOT NULL CHECK(platform_amount_minor >= 0),
                    owner_amount_minor INTEGER NOT NULL CHECK(owner_amount_minor >= 0),
                    currency TEXT NOT NULL CHECK(length(currency) = 3),
                    stripe_transfer_id TEXT UNIQUE,
                    status TEXT NOT NULL DEFAULT 'pending_approval' CHECK(status IN ('pending_approval', 'approved', 'transferring', 'paid', 'failed', 'reversed', 'cancelled')),
                    live_mode INTEGER NOT NULL CHECK(live_mode IN (0, 1)),
                    approval_actor TEXT,
                    approved_at INTEGER,
                    error_message TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_connect_settlements_scope ON portal_connect_settlements(user_id, status, created_at DESC)');
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_connect_settlement_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    settlement_id INTEGER NOT NULL REFERENCES portal_connect_settlements(id) ON DELETE CASCADE,
                    event_type TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    payload_json TEXT NOT NULL DEFAULT '{}',
                    created_at INTEGER NOT NULL
                )`);
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_STRIPE_CONNECT_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_FUNNEL_EVENTS_MIGRATION_VERSION)) {
                await tx.run(`CREATE TABLE IF NOT EXISTS portal_funnel_events (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    event_type TEXT NOT NULL CHECK(event_type IN ('landing_view','cta_click','registration_started','checkout_started','checkout_completed')),
                    source TEXT NOT NULL,
                    medium TEXT NOT NULL,
                    campaign TEXT NOT NULL,
                    variant TEXT NOT NULL,
                    visitor_hash TEXT NOT NULL,
                    is_bot INTEGER NOT NULL DEFAULT 0 CHECK(is_bot IN (0,1)),
                    user_id INTEGER REFERENCES portal_users(id) ON DELETE SET NULL,
                    created_at INTEGER NOT NULL
                )`);
                await tx.run('CREATE INDEX IF NOT EXISTS portal_funnel_events_time ON portal_funnel_events(event_type, created_at DESC)');
                await tx.run('CREATE INDEX IF NOT EXISTS portal_funnel_events_campaign ON portal_funnel_events(campaign, variant, event_type, created_at DESC)');
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_FUNNEL_EVENTS_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_SOCIAL_RELIABILITY_MIGRATION_VERSION)) {
                await tx.run(`CREATE UNIQUE INDEX IF NOT EXISTS portal_social_posts_idempotency ON portal_social_posts(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL`);
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_SOCIAL_RELIABILITY_MIGRATION_VERSION, Date.now());
            }
            if (!versions.has(PORTAL_PRODUCT_SEPARATION_MIGRATION_VERSION)) {
                await tx.run('INSERT INTO portal_schema_migrations(version, applied_at) VALUES (?, ?)', PORTAL_PRODUCT_SEPARATION_MIGRATION_VERSION, Date.now());
            }
        });
        await cleanupExpiredData();
        await compileGlobalDemand();
    })().then(() => {
        const socialTimer = setInterval(() => {
            Promise.all([processSocialClipQueue(), publishDueSocialPosts(), processVideoSeriesQueue()]).catch(error => console.error('[Social] Automatik fehlgeschlagen:', error.message));
        }, 30_000);
        socialTimer.unref();
        const cleanupTimer = setInterval(() => {
            cleanupExpiredData().catch(cleanupError => {
                console.error('[Portal] Bereinigung abgelaufener Daten fehlgeschlagen:', cleanupError.message);
            });
        }, 60 * 60 * 1000);
        cleanupTimer.unref();
        const autonomyTimer = setInterval(() => {
            Promise.all([
                runAutonomousPlanner(),
                compileGlobalDemand(),
                processDueDemandReservationRefunds(),
            ]).catch(error => {
                console.error('[Portal] Autonomie-Planlauf fehlgeschlagen:', error.message);
            });
        }, 60 * 60 * 1000);
        autonomyTimer.unref();
        const businessPlaybookTimer = setInterval(() => {
            runDuePortalBusinessPlaybooks().catch(error => {
                console.error('[Portal] Business-Playbook-Lauf fehlgeschlagen:', error.message);
            });
        }, PORTAL_PLAYBOOK_SCHEDULER_INTERVAL_MS);
        businessPlaybookTimer.unref();
        app.listen(port, '0.0.0.0', () => {
            console.log(`[Portal] listening on ${port}`);
        });
    }).catch(initializationError => {
        console.error('[Portal] Datenbankmigration fehlgeschlagen:', initializationError);
        process.exitCode = 1;
    });
});

async function cleanupExpiredData() {
    const now = Date.now();
    await run('DELETE FROM portal_sessions WHERE expires_at <= ?', now);
    await run('DELETE FROM portal_user_tokens WHERE expires_at <= ?', now);
    await run('DELETE FROM portal_rate_limits WHERE window_started_at < ?', now - 24 * 60 * 60 * 1000);
    await run('DELETE FROM portal_error_events WHERE created_at < ?', now - errorRetentionDays * 24 * 60 * 60 * 1000);
    await run(`DELETE FROM portal_social_oauth_states WHERE expires_at <= ?`, now);
    const expiredMedia = await all(`SELECT id, file_path FROM portal_social_media WHERE created_at < ? AND id NOT IN (SELECT media_id FROM portal_social_clips WHERE media_id IS NOT NULL)`, now - socialMediaRetentionDays * 24 * 60 * 60 * 1000);
    for (const media of expiredMedia) {
        await fs.promises.rm(media.file_path, { force: true });
        await run(`DELETE FROM portal_social_media WHERE id = ?`, media.id);
    }
    const expiredClips = await all(`SELECT id, file_path FROM portal_social_clips WHERE created_at < ?`, now - socialMediaRetentionDays * 24 * 60 * 60 * 1000);
    for (const clip of expiredClips) {
        if (clip.file_path) await fs.promises.rm(clip.file_path, { force: true });
        await run(`DELETE FROM portal_social_clips WHERE id = ?`, clip.id);
    }
    await run(`DELETE FROM portal_autonomy_feedback WHERE created_at < ?`, now - 365 * 24 * 60 * 60 * 1000);
    await run(`DELETE FROM portal_autonomy_suggestions WHERE updated_at < ?`, now - 180 * 24 * 60 * 60 * 1000);
    await run(
        `DELETE FROM portal_autonomy_approvals
         WHERE status IN ('approved', 'rejected') AND updated_at < ?`,
        now - 365 * 24 * 60 * 60 * 1000,
    );
    await run(`DELETE FROM portal_autonomy_control_checks WHERE created_at < ?`, now - 90 * 24 * 60 * 60 * 1000);
    await run(`DELETE FROM portal_autonomy_audit WHERE created_at < ?`, now - 365 * 24 * 60 * 60 * 1000);
}

async function runAutonomousPlanner() {
    const now = Date.now();
    const dueProfiles = await all(
        `SELECT user_id AS userId FROM portal_autonomy_profiles
         WHERE autonomy_level = 'autonomous'
           AND (last_autonomous_run_at IS NULL OR last_autonomous_run_at <= ?)
         ORDER BY COALESCE(last_autonomous_run_at, 0) ASC
         LIMIT 50`,
        now - 24 * 60 * 60 * 1000,
    );
    for (const profile of dueProfiles) {
        await runAutonomyPlannerForUser(profile.userId, 'autonomous_daily');
    }
}
