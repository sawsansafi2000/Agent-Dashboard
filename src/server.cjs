const express = require('express');
const fs = require('node:fs');
const path = require('path');
const { spawn } = require('node:child_process');
const { createCipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const sqlite3 = require('sqlite3').verbose();
const kernel = require('./agent-kernel.cjs');
const { submitDeveloperTask } = require('./developerAgent.cjs');
const { getStripeProducts } = require('./stripeCatalog.cjs');
const {
    workspaceRoot,
    listWorkspace,
    readWorkspaceFile,
    readWorkspaceFileBefore,
    writeWorkspaceFile,
    deleteWorkspaceFile,
    createWorkspaceDirectory,
    searchWorkspace,
    runValidation,
} = require('./adminDevWorkspace.cjs');
const { executeCodingTask, executeAutonomously } = require('./codingAgent.cjs');
const { rollbackPromotion } = require('./gitCodingWorkspace.cjs');
const { systemReadiness } = require('./systemReadiness.cjs');
const { parseLocalTaskCommand, executeLocalTaskCommand, LocalTaskInputError } = require('./localTaskExecutor.cjs');
const {
    funnelEvents,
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
} = require('./revenueFoundation.cjs');

let stripe = null;
try {
    if (process.env.STRIPE_SECRET_KEY) {
        stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
    }
} catch (e) {
    console.warn('[SERVER] Stripe Modul oder API-Key nicht verfügbar. Checkout läuft im Fallback-Modus.');
}

const app = express();
const PORT = process.env.PORT || 3000;
const APP_BASIC_AUTH = process.env.APP_BASIC_AUTH === 'true';
const DASHBOARD_USERNAME = process.env.DASHBOARD_USERNAME || '';
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || '';
const DASHBOARD_PROXY_TOKEN = process.env.DASHBOARD_PROXY_TOKEN || '';
const ADMIN_DEV_USERNAME = process.env.ADMIN_DEV_USERNAME || '';
const ADMIN_DEV_PASSWORD = process.env.ADMIN_DEV_PASSWORD || '';
const ADMIN_DEV_WRITE_ENABLED = process.env.ADMIN_DEV_WRITE_ENABLED === 'true';
const DEFAULT_PUBLIC_URL = `http://localhost:${PORT}`;
const TASK_API_PORT = Number.parseInt(process.env.INTERNAL_AGENT_API_PORT || '3101', 10);
const TASK_API_URL = `http://127.0.0.1:${TASK_API_PORT}`;
const MAX_DISPATCH_RETRY_MS = 5 * 60 * 1000;
const DISPATCH_RETRY_INTERVAL_MS = 10 * 1000;
const MAX_BUSINESS_DNA_BYTES = 48_000;
const BUSINESS_OS_PHASE4_MIGRATION_VERSION = 24;
const BUSINESS_OS_PHASE5_MIGRATION_VERSION = 25;
const BUSINESS_OS_SCHEMA_VERSION = BUSINESS_OS_PHASE5_MIGRATION_VERSION;
const PLAYBOOK_SCHEDULER_INTERVAL_MS = 15 * 1000;
const PLAYBOOK_MAX_OPERATIONS_PER_RUN = 12;
const INTEGRATION_PROVIDERS = ['generic_webhook', 'stripe', 'crm', 'outbound_email'];
const SENSITIVE_OUTBOUND_ACTIONS = new Set(['contract', 'payment', 'publishing', 'email_send']);
const PLAYBOOK_OPERATION_TYPES = new Set([
    'create_mission',
    'approve_mission_execution',
    'execute_mission_safe_task',
    'record_mission_evidence',
    'approve_mission_completion',
    'request_integration_outbound_action',
]);
const OUTBOUND_ACTION_ALLOWLIST = new Set(['email_send', 'crm_note', 'webhook_dispatch', 'contract', 'payment', 'publishing']);
const FORBIDDEN_DIRECT_ACTION_TYPES = new Set(['shell', 'browser', 'arbitrary_browser', 'publish', 'payment_execute', 'contract_sign']);
let runnerProcess = null;
let runnerRestartTimer = null;
let runnerRestartCount = 0;
let shuttingDown = false;

if (APP_BASIC_AUTH && (!DASHBOARD_USERNAME || !DASHBOARD_PASSWORD)) {
    throw new Error('APP_BASIC_AUTH erfordert DASHBOARD_USERNAME und DASHBOARD_PASSWORD.');
}
if (DASHBOARD_PROXY_TOKEN && !/^[a-f0-9]{64}$/i.test(DASHBOARD_PROXY_TOKEN)) {
    throw new Error('DASHBOARD_PROXY_TOKEN muss aus genau 64 hexadezimalen Zeichen bestehen.');
}

function hashValue(input) {
    return createHash('sha256').update(String(input || ''), 'utf8').digest('hex');
}

function sanitizeMetadata(input) {
    if (!input || typeof input !== 'object') return {};
    const entries = Object.entries(input).slice(0, 20).map(([key, value]) => {
        const safeKey = String(key).trim().slice(0, 80);
        let safeValue = null;
        if (typeof value === 'string') safeValue = value.slice(0, 500);
        else if (typeof value === 'number' || typeof value === 'boolean') safeValue = value;
        else if (Array.isArray(value)) safeValue = value.slice(0, 30).map(item => String(item).slice(0, 120));
        else if (value && typeof value === 'object') safeValue = Object.fromEntries(Object.entries(value).slice(0, 20).map(([nestedKey, nestedValue]) => [String(nestedKey).slice(0, 80), Array.isArray(nestedValue) ? nestedValue.slice(0, 30).map(item => String(item).slice(0, 120)) : typeof nestedValue === 'string' ? nestedValue.slice(0, 500) : typeof nestedValue === 'number' || typeof nestedValue === 'boolean' ? nestedValue : null]));
        return [safeKey, safeValue];
    }).filter(([key]) => Boolean(key));
    return Object.fromEntries(entries);
}

function referralFeePercentForRole(role) {
    const model = configuredSuccessFeeModel();
    const normalizedRole = typeof role === 'string' ? role.trim().toLowerCase() : '';
    const configured = Number(model.roleOverrides[normalizedRole]);
    if (Number.isFinite(configured)) return configured;
    return model.defaultPercent;
}

function trackFunnelEvent({ eventName, sessionId, userId = null, metadata = {} }, callback) {
    if (!isValidFunnelEvent(eventName)) {
        callback(new Error(`Unbekanntes Funnel-Event: ${eventName}`));
        return;
    }
    const safeSessionId = typeof sessionId === 'string' ? sessionId.trim().slice(0, 120) : '';
    if (!safeSessionId) {
        callback(new Error('sessionId ist erforderlich.'));
        return;
    }
    db.run(
        `INSERT INTO funnel_events (event_name, session_id, user_id, metadata_json)
         VALUES (?, ?, ?, ?)`,
        [eventName, safeSessionId, userId, JSON.stringify(sanitizeMetadata(metadata))],
        callback,
    );
}

function getStripeConfiguration() {
    const issues = [];
    if (!/^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(process.env.STRIPE_SECRET_KEY || '')) {
        issues.push('STRIPE_SECRET_KEY fehlt oder hat kein gültiges Stripe-Secret-Key-Format.');
    }

    if (!/^whsec_[A-Za-z0-9]+$/.test(process.env.STRIPE_WEBHOOK_SECRET || '')) {
        issues.push('STRIPE_WEBHOOK_SECRET fehlt oder hat kein gültiges Stripe-Signaturformat.');
    }

    let products = [];
    try {
        products = getStripeProducts();
        if (!products.some(product => !product.recurringInterval)) {
            issues.push('STRIPE_PRODUCT_CATALOG enthält noch kein einmaliges Dashboard-Angebot.');
        }
    } catch (error) {
        issues.push(error.message);
    }

    const configuredBaseUrl = process.env.PUBLIC_BASE_URL
        || (process.env.NODE_ENV === 'production' ? '' : DEFAULT_PUBLIC_URL);
    if (!configuredBaseUrl) {
        issues.push('PUBLIC_BASE_URL fehlt im Produktionsbetrieb.');
    } else {
        try {
            const publicUrl = new URL(configuredBaseUrl);
            if (!['http:', 'https:'].includes(publicUrl.protocol)
                || publicUrl.username
                || publicUrl.password
                || (process.env.NODE_ENV === 'production' && publicUrl.protocol !== 'https:')) {
                issues.push('PUBLIC_BASE_URL muss eine gültige öffentliche HTTPS-URL ohne Zugangsdaten sein.');
            }
        } catch (error) {
            issues.push('PUBLIC_BASE_URL ist keine gültige URL.');
        }
    }

    return {
        issues,
        products,
        secretReady: /^(?:sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(process.env.STRIPE_SECRET_KEY || ''),
        webhookReady: /^whsec_[A-Za-z0-9]+$/.test(process.env.STRIPE_WEBHOOK_SECRET || '')
    };
}

app.post('/api/stripe-webhook', express.raw({ type: 'application/json', limit: '1mb' }), (req, res) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripe || !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret || '')) {
        return res.status(503).json({ success: false, error: 'Stripe-Webhooks sind nicht konfiguriert.' });
    }

    let event;
    try {
        event = stripe.webhooks.constructEvent(req.body, req.get('stripe-signature'), webhookSecret);
    } catch (error) {
        console.warn('[STRIPE WEBHOOK] Signatur oder Payload ungültig.');
        return res.status(400).json({ success: false, error: 'Ungültige Stripe-Webhook-Signatur oder Payload.' });
    }

    if (!['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type)) {
        return res.json({ success: true, received: true });
    }

    const session = event.data.object;
    if (session.payment_status !== 'paid') {
        return res.json({ success: true, received: true, paid: false });
    }

    let product;
    try {
        product = getStripeProducts().find((item) => item.id === session.metadata?.productId);
    } catch (error) {
        console.error('[STRIPE WEBHOOK] Product catalog validation failed:', error.message);
        return res.status(500).json({ success: false, error: 'Produktkatalog kann nicht validiert werden.' });
    }

    const expectedMode = product?.recurringInterval ? 'subscription' : 'payment';
    if (!product
        || session.mode !== expectedMode
        || session.currency !== product.currency
        || session.amount_total !== product.unitAmountCents) {
        console.error('[STRIPE WEBHOOK] Paid checkout does not match configured catalog:', event.id);
        return res.status(400).json({ success: false, error: 'Die bezahlte Sitzung stimmt nicht mit dem Produktkatalog überein.' });
    }

    const customerEmail = session.customer_details?.email || session.customer_email || null;
    const referralClaimId = typeof session.metadata?.referralClaimId === 'string'
        ? session.metadata.referralClaimId.trim()
        : '';
    const funnelSessionId = typeof session.metadata?.funnelSessionId === 'string'
        ? session.metadata.funnelSessionId.trim()
        : '';
    db.serialize(() => {
        db.run('BEGIN IMMEDIATE', (beginError) => {
            if (beginError) {
                console.error('[STRIPE WEBHOOK] Could not begin transaction:', beginError.message);
                return res.status(500).json({ success: false, error: 'Zahlung konnte nicht gespeichert werden.' });
            }

            db.get(
                'SELECT id FROM paid_orders WHERE stripe_event_id = ? OR checkout_session_id = ?',
                [event.id, session.id],
                (lookupError, existing) => {
                    if (lookupError) {
                        return rollbackWebhook(lookupError, res);
                    }
                    if (existing) {
                        return db.run('COMMIT', (commitError) => {
                            if (commitError) {
                                return rollbackWebhook(commitError, res);
                            }
                            res.json({ success: true, received: true, duplicate: true });
                        });
                    }

                    db.run(
                        `INSERT INTO paid_orders
                            (stripe_event_id, checkout_session_id, stripe_customer_id, customer_email, product_id, product_name, amount_total, currency, fulfillment_status, referral_claim_id)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
                        [
                            event.id,
                            session.id,
                            session.customer || null,
                            customerEmail,
                            product.id,
                            product.name,
                            session.amount_total,
                            session.currency,
                            referralClaimId || null
                        ],
                        function (insertError) {
                            if (insertError) {
                                return rollbackWebhook(insertError, res);
                            }
                            const orderId = this.lastID;
                            const finalizeCommit = () => {
                                db.run('COMMIT', (commitError) => {
                                    if (commitError) {
                                        return rollbackWebhook(commitError, res);
                                    }
                                    const trackFirstRevenue = () => trackFunnelEvent({
                                        eventName: 'first_verified_revenue',
                                        sessionId: funnelSessionId,
                                        metadata: { orderId, amountTotal: session.amount_total, productId: product.id },
                                    }, (eventError) => {
                                        if (eventError) console.error('[FUNNEL] first_verified_revenue konnte nicht gespeichert werden:', eventError.message);
                                    });
                                    if (funnelSessionId) trackFirstRevenue();
                                    console.log(`[STRIPE WEBHOOK] Zahlung für Bestellung ${orderId} bestätigt; Bereitstellung ausstehend.`);
                                    res.json({ success: true, received: true, orderId, fulfillmentStatus: 'pending' });
                                });
                            };
                            const auditAndCommit = () => {
                                db.run(
                                    'INSERT INTO audit_log (action, details) VALUES (?, ?)',
                                    ['STRIPE_PAYMENT_CONFIRMED', `Bestellung ${orderId}: ${product.id}, ${session.amount_total} ${session.currency}. Bereitstellung ausstehend.`],
                                    (auditError) => auditError ? rollbackWebhook(auditError, res) : finalizeCommit()
                                );
                            };
                            if (!referralClaimId) {
                                auditAndCommit();
                                return;
                            }
                            db.get(
                                `SELECT id, referral_code, role, status
                                 FROM referral_claims
                                 WHERE id = ?`,
                                [referralClaimId],
                                (claimLookupError, claim) => {
                                    if (claimLookupError) return rollbackWebhook(claimLookupError, res);
                                    if (!claim || claim.status === 'blocked') {
                                        auditAndCommit();
                                        return;
                                    }
                                    db.get(
                                        `SELECT id FROM referral_claims
                                         WHERE customer_email = ?
                                           AND referral_code != ?
                                           AND status IN ('attributed', 'verified')
                                         LIMIT 1`,
                                        [customerEmail, claim.referral_code],
                                        (fraudLookupError, existingDifferentClaim) => {
                                            if (fraudLookupError) return rollbackWebhook(fraudLookupError, res);
                                            if (existingDifferentClaim) {
                                                db.run(
                                                    `UPDATE referral_claims
                                                     SET status = 'blocked', blocked_reason = ?, updated_at = CURRENT_TIMESTAMP
                                                     WHERE id = ?`,
                                                    ['E-Mail ist bereits einer anderen Attribution zugeordnet.', claim.id],
                                                    (blockError) => blockError ? rollbackWebhook(blockError, res) : auditAndCommit()
                                                );
                                                return;
                                            }
                                            const feePercent = referralFeePercentForRole(claim.role);
                                            const successFeeCents = Math.round(session.amount_total * feePercent / 100);
                                            db.run(
                                                `UPDATE referral_claims
                                                 SET status = 'attributed',
                                                     checkout_session_id = ?,
                                                     stripe_event_id = ?,
                                                     order_id = ?,
                                                     customer_email = ?,
                                                     attributable_amount_total = ?,
                                                     success_fee_percent = ?,
                                                     success_fee_cents = ?,
                                                     updated_at = CURRENT_TIMESTAMP
                                                 WHERE id = ?`,
                                                [session.id, event.id, orderId, customerEmail, session.amount_total, feePercent, successFeeCents, claim.id],
                                                (claimUpdateError) => claimUpdateError ? rollbackWebhook(claimUpdateError, res) : auditAndCommit()
                                            );
                                        }
                                    );
                                }
                            );
                        }
                    );
                }
            );
        });
    });
});

app.use(express.json({ limit: '600kb' }));
app.use((req, res, next) => {
    res.set({
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'same-origin',
        'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
        'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
        'Cache-Control': 'no-store',
    });
    let csrfToken = cookieValue(req, 'nv_admin_csrf');
    if (!csrfToken && ['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        csrfToken = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
        res.cookie('nv_admin_csrf', csrfToken, {
            httpOnly: false,
            sameSite: 'strict',
            secure: process.env.NODE_ENV === 'production',
            path: '/',
            maxAge: 24 * 60 * 60_000,
        });
    }
    const browserRequest = Boolean(req.get('origin') || req.get('sec-fetch-site'));
    if (process.env.NODE_ENV !== 'test' && browserRequest && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
        && req.path.startsWith('/api/') && req.path !== '/api/stripe-webhook'
        && req.get('x-csrf-token') !== csrfToken) {
        res.status(403).json({ success: false, error: 'Ungültiger oder fehlender CSRF-Token.' });
        return;
    }
    next();
});

const adminDevSessions = new Map();
const adminDevAttempts = new Map();

function secureEqual(left, right) {
    const leftBuffer = Buffer.from(String(left));
    const rightBuffer = Buffer.from(String(right));
    return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function cookieValue(req, name) {
    const prefix = `${name}=`;
    const pair = (req.get('cookie') || '').split(';').map(value => value.trim()).find(value => value.startsWith(prefix));
    return pair ? decodeURIComponent(pair.slice(prefix.length)) : '';
}

function adminDevAuthenticated(req) {
    const token = cookieValue(req, 'nv_admin_dev');
    const session = adminDevSessions.get(token);
    if (!session || session.expiresAt <= Date.now()) {
        if (session) adminDevSessions.delete(token);
        return false;
    }
    req.adminDevActor = session.actor;
    return true;
}

function requireAdminDev(req, res, next) {
    if (!ADMIN_DEV_USERNAME || !ADMIN_DEV_PASSWORD) {
        res.status(503).json({ success: false, error: 'Admin-Entwicklungszugang ist nicht konfiguriert.' });
        return;
    }
    if (!adminDevAuthenticated(req)) {
        res.status(401).json({ success: false, error: 'Zusätzliche Admin-Anmeldung erforderlich.' });
        return;
    }
    if (req.method !== 'GET' && req.get('sec-fetch-site') === 'cross-site') {
        res.status(403).json({ success: false, error: 'Cross-Site-Anfragen sind nicht zulässig.' });
        return;
    }
    next();
}

app.use((req, res, next) => {
    if (req.path === '/agenten-intern' || req.path.startsWith('/agenten-intern/')) {
        req.url = req.url.slice('/agenten-intern'.length) || '/';
    }
    next();
});

app.use((req, res, next) => {
    req.dashboardAuthenticated = false;
    if (!APP_BASIC_AUTH || req.path === '/health') return next();

    const authorization = req.get('authorization') || '';
    const match = authorization.match(/^Basic ([A-Za-z0-9+/]+=*)$/);
    if (match) {
        const supplied = Buffer.from(match[1], 'base64');
        const expected = Buffer.from(`${DASHBOARD_USERNAME}:${DASHBOARD_PASSWORD}`);
        if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) {
            req.dashboardAuthenticated = true;
            return next();
        }
    }

    res.set('WWW-Authenticate', 'Basic realm="Agent Dashboard"');
    return res.status(401).json({ success: false, error: 'Authentifizierung erforderlich.' });
});
app.get('/admin-dev', (_req, res) => {
    res.sendFile(path.join(__dirname, '../public/admin-dev.html'));
});
app.use(express.static(path.join(__dirname, '../public')));

const db = new sqlite3.Database(process.env.DATABASE_PATH || path.join(__dirname, '../database.sqlite'), (err) => {
    if (err) console.error('Datenbankfehler:', err.message);
    else console.log('[DB] SQLite verbunden.');
});
db.configure('busyTimeout', 10_000);

let databaseReady;
let adminWorkspaceReconciled = false;
const missionDispatches = new Map();
db.serialize(() => {
    db.run('PRAGMA journal_mode = WAL', (error) => {
        if (error) console.error('[DB] WAL-Modus konnte nicht aktiviert werden:', error.message);
    });
    db.run('PRAGMA synchronous = FULL', (error) => {
        if (error) console.error('[DB] Volle SQLite-Synchronisierung konnte nicht aktiviert werden:', error.message);
    });
    db.run(`CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT,
        details TEXT,
        timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS admin_dev_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL,
        action TEXT NOT NULL CHECK (action IN ('saved', 'deleted', 'directory')),
        file_path TEXT NOT NULL,
        before_content TEXT NOT NULL DEFAULT '',
        after_content TEXT NOT NULL DEFAULT '',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS admin_coding_runs (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        title TEXT NOT NULL,
        prompt TEXT NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('deterministic', 'local')),
        model TEXT NOT NULL,
        cost_cents INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS admin_copilot_messages (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        message TEXT NOT NULL,
        run_id TEXT REFERENCES admin_coding_runs(id) ON DELETE SET NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run('CREATE INDEX IF NOT EXISTS admin_copilot_messages_actor_time ON admin_copilot_messages(actor, created_at DESC)');

    db.run(`CREATE TABLE IF NOT EXISTS runner_control_audit (
        id TEXT PRIMARY KEY,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        result TEXT NOT NULL CHECK (result IN ('requested', 'succeeded', 'failed')),
        details TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS pending_marketing_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT,
        content TEXT,
        status TEXT DEFAULT 'draft',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS marketing_publication_schedule (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        queue_id INTEGER NOT NULL UNIQUE,
        platform TEXT NOT NULL,
        approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
        approved_by TEXT,
        approved_at DATETIME,
        scheduled_for DATETIME,
        publish_status TEXT NOT NULL DEFAULT 'awaiting_approval' CHECK (publish_status IN ('awaiting_approval', 'ready_for_dispatch', 'dispatched', 'cancelled')),
        publish_note TEXT,
        dispatch_attempts INTEGER NOT NULL DEFAULT 0,
        dispatch_retry_after TEXT,
        dispatch_last_error_code TEXT,
        dispatch_last_error_kind TEXT,
        dispatch_last_attempt_at TEXT,
        portal_post_id INTEGER,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS pending_missions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mission TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        runner_task_id TEXT,
        execution_result TEXT,
        execution_error TEXT,
        dispatch_retry_after TEXT,
        dispatch_attempts INTEGER NOT NULL DEFAULT 0
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS paid_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        stripe_event_id TEXT NOT NULL UNIQUE,
        checkout_session_id TEXT NOT NULL UNIQUE,
        stripe_customer_id TEXT,
        customer_email TEXT,
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        amount_total INTEGER NOT NULL,
        currency TEXT NOT NULL CHECK (currency = 'eur'),
        referral_claim_id TEXT,
        fulfillment_status TEXT NOT NULL DEFAULT 'pending',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS funnel_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_name TEXT NOT NULL,
        session_id TEXT NOT NULL,
        user_id TEXT,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run('CREATE INDEX IF NOT EXISTS funnel_events_event_time ON funnel_events(event_name, created_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS funnel_events_session_time ON funnel_events(session_id, created_at DESC)');

    db.run(`CREATE TABLE IF NOT EXISTS referral_claims (
        id TEXT PRIMARY KEY,
        referral_code TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'affiliate',
        funnel_session_id TEXT,
        attribution_key TEXT NOT NULL,
        fingerprint_hash TEXT NOT NULL,
        ip_hash TEXT NOT NULL,
        user_agent_hash TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'claimed' CHECK (status IN ('claimed', 'attributed', 'verified', 'blocked')),
        blocked_reason TEXT,
        checkout_session_id TEXT,
        stripe_event_id TEXT,
        order_id INTEGER,
        customer_email TEXT,
        attributable_amount_total INTEGER,
        success_fee_percent REAL,
        success_fee_cents INTEGER,
        verified_by TEXT,
        external_reference TEXT,
        verification_note TEXT,
        external_verified_at DATETIME,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run('CREATE UNIQUE INDEX IF NOT EXISTS referral_claims_attribution_key ON referral_claims(attribution_key)');
    db.run('CREATE INDEX IF NOT EXISTS referral_claims_fingerprint ON referral_claims(fingerprint_hash, created_at DESC)');
    db.run('CREATE INDEX IF NOT EXISTS referral_claims_status ON referral_claims(status, created_at DESC)');

    db.run(`CREATE TABLE IF NOT EXISTS autonomy_policies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        policy_scope TEXT NOT NULL CHECK (policy_scope IN ('owner', 'tenant')),
        tenant_id TEXT NOT NULL DEFAULT 'default',
        mode TEXT NOT NULL CHECK (mode IN ('manual', 'approval', 'autonomous')),
        require_post_approval INTEGER NOT NULL DEFAULT 1 CHECK (require_post_approval IN (0, 1)),
        emergency_stop INTEGER NOT NULL DEFAULT 0 CHECK (emergency_stop IN (0, 1)),
        allow_external_contact INTEGER NOT NULL DEFAULT 0 CHECK (allow_external_contact IN (0, 1)),
        consent_required INTEGER NOT NULL DEFAULT 1 CHECK (consent_required IN (0, 1)),
        spam_guard_enabled INTEGER NOT NULL DEFAULT 1 CHECK (spam_guard_enabled IN (0, 1)),
        allowlist_json TEXT NOT NULL DEFAULT '[]',
        blocked_terms_json TEXT NOT NULL DEFAULT '[]',
        daily_budget_cents INTEGER NOT NULL DEFAULT 0,
        monthly_budget_cents INTEGER NOT NULL DEFAULT 0,
        payment_cap_cents INTEGER NOT NULL DEFAULT 0,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run('CREATE INDEX IF NOT EXISTS autonomy_policies_scope ON autonomy_policies(policy_scope, tenant_id, updated_at DESC)');

    db.run(`CREATE TABLE IF NOT EXISTS growth_optimization_proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        area TEXT NOT NULL CHECK (area IN ('content', 'targeting', 'experiment')),
        title TEXT NOT NULL,
        hypothesis TEXT NOT NULL,
        change_plan TEXT NOT NULL,
        measurement_plan TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'tested', 'approved', 'rejected', 'applied')),
        test_result_json TEXT,
        approved_by TEXT,
        approved_at DATETIME,
        applied_at DATETIME,
        created_by TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    db.run(`CREATE TABLE IF NOT EXISTS business_dna_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        label TEXT NOT NULL,
        dna_json TEXT NOT NULL,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (tenant_id, version_number)
    )`);
    db.run('CREATE INDEX IF NOT EXISTS business_dna_tenant_created ON business_dna_versions(tenant_id, created_at DESC)');

    db.run(`CREATE TABLE IF NOT EXISTS governed_missions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tenant_id TEXT NOT NULL,
        business_dna_version_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        objective TEXT NOT NULL,
        safe_task_command TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval'
            CHECK (status IN ('pending_approval', 'approved_for_execution', 'running', 'awaiting_evidence', 'awaiting_completion_approval', 'completed', 'failed', 'rejected')),
        next_action_type TEXT NOT NULL DEFAULT 'approve_execution'
            CHECK (next_action_type IN ('approve_execution', 'record_evidence', 'approve_completion', 'none')),
        next_action_status TEXT NOT NULL DEFAULT 'pending'
            CHECK (next_action_status IN ('pending', 'completed', 'rejected', 'not_required')),
        execution_result_json TEXT,
        execution_error TEXT,
        completed_at DATETIME,
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (business_dna_version_id) REFERENCES business_dna_versions(id)
    )`);
    db.run('CREATE INDEX IF NOT EXISTS governed_missions_tenant_status ON governed_missions(tenant_id, status, created_at DESC)');

    db.run(`CREATE TABLE IF NOT EXISTS mission_evidence_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mission_id INTEGER NOT NULL,
        tenant_id TEXT NOT NULL,
        evidence_type TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL DEFAULT '{}',
        created_by TEXT NOT NULL DEFAULT 'system',
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (mission_id) REFERENCES governed_missions(id)
    )`);
    db.run('CREATE INDEX IF NOT EXISTS mission_evidence_by_mission ON mission_evidence_records(mission_id, created_at DESC)');

    db.run(`CREATE TABLE IF NOT EXISTS mission_action_approvals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mission_id INTEGER NOT NULL,
        tenant_id TEXT NOT NULL,
        action_type TEXT NOT NULL,
        decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
        note TEXT NOT NULL DEFAULT '',
        actor TEXT NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (mission_id) REFERENCES governed_missions(id)
    )`);
    db.run('CREATE INDEX IF NOT EXISTS mission_approvals_by_mission ON mission_action_approvals(mission_id, created_at DESC)');

    databaseReady = new Promise((resolve, reject) => {
        db.all('PRAGMA table_info(pending_missions)', [], (error, columns) => {
            if (error) return reject(error);
            const existing = new Set(columns.map(column => column.name));
            const additions = [
                ['runner_task_id', 'TEXT'],
                ['execution_result', 'TEXT'],
                ['execution_error', 'TEXT'],
                ['dispatch_retry_after', 'TEXT'],
                ['dispatch_attempts', 'INTEGER NOT NULL DEFAULT 0']
            ].filter(([name]) => !existing.has(name));
            const addNextMissionColumn = (index) => {
                if (index >= additions.length) return migrateMarketingSchedule();
                const [name, type] = additions[index];
                db.run(`ALTER TABLE pending_missions ADD COLUMN ${name} ${type}`, (alterError) => {
                    if (alterError) return reject(alterError);
                    addNextMissionColumn(index + 1);
                });
            };
            const migrateMarketingSchedule = () => {
                db.all('PRAGMA table_info(marketing_publication_schedule)', [], (scheduleError, scheduleColumns) => {
                    if (scheduleError) return reject(scheduleError);
                    const existingSchedule = new Set(scheduleColumns.map(column => column.name));
                    const scheduleAdditions = [
                        ['dispatch_attempts', 'INTEGER NOT NULL DEFAULT 0'],
                        ['dispatch_retry_after', 'TEXT'],
                        ['dispatch_last_error_code', 'TEXT'],
                        ['dispatch_last_error_kind', 'TEXT'],
                        ['dispatch_last_attempt_at', 'TEXT'],
                        ['portal_post_id', 'INTEGER'],
                    ].filter(([name]) => !existingSchedule.has(name));
                    const addNextScheduleColumn = (index) => {
                        if (index >= scheduleAdditions.length) return migratePaidOrders();
                        const [name, type] = scheduleAdditions[index];
                        db.run(`ALTER TABLE marketing_publication_schedule ADD COLUMN ${name} ${type}`, (alterError) => {
                            if (alterError) return reject(alterError);
                            addNextScheduleColumn(index + 1);
                        });
                    };
                    addNextScheduleColumn(0);
                });
            };
            const migratePaidOrders = () => {
                db.all('PRAGMA table_info(paid_orders)', [], (ordersError, orderColumns) => {
                    if (ordersError) return reject(ordersError);
                    if (orderColumns.some(column => column.name === 'referral_claim_id')) {
                        seedDefaultPolicies();
                        return;
                    }
                    db.run('ALTER TABLE paid_orders ADD COLUMN referral_claim_id TEXT', (alterError) => {
                        if (alterError) return reject(alterError);
                        seedDefaultPolicies();
                    });
                });
            };
            const seedDefaultPolicies = () => {
                db.run(
                    `INSERT INTO autonomy_policies
                        (policy_scope, tenant_id, mode, require_post_approval, emergency_stop, allow_external_contact, consent_required, spam_guard_enabled, allowlist_json, blocked_terms_json, daily_budget_cents, monthly_budget_cents, payment_cap_cents, metadata_json)
                     SELECT 'owner', 'owner', 'approval', 1, 0, 0, 1, 1, '[]', '["spam","scrape","buy leads"]', 10000, 300000, 50000, '{"source":"default"}'
                     WHERE NOT EXISTS (SELECT 1 FROM autonomy_policies WHERE policy_scope = 'owner')`,
                    (ownerSeedError) => {
                        if (ownerSeedError) return reject(ownerSeedError);
                        db.run(
                            `INSERT INTO autonomy_policies
                                (policy_scope, tenant_id, mode, require_post_approval, emergency_stop, allow_external_contact, consent_required, spam_guard_enabled, allowlist_json, blocked_terms_json, daily_budget_cents, monthly_budget_cents, payment_cap_cents, metadata_json)
                             SELECT 'tenant', 'default', 'manual', 1, 0, 0, 1, 1, '[]', '["spam","cold outreach"]', 0, 0, 0, '{"source":"default"}'
                             WHERE NOT EXISTS (SELECT 1 FROM autonomy_policies WHERE policy_scope = 'tenant' AND tenant_id = 'default')`,
                            (tenantSeedError) => {
                                if (tenantSeedError) return reject(tenantSeedError);
                                applyBusinessOsPhase4Migration()
                                    .then(() => applyBusinessOsPhase5Migration())
                                    .then(resolve)
                                    .catch(reject);
                            }
                        );
                    }
                );
            };
            addNextMissionColumn(0);
        });
    });
});

async function reconcileAdminWorkspaceChanges() {
    if (adminWorkspaceReconciled) return;
    adminWorkspaceReconciled = true;
    const changes = await new Promise((resolve, reject) => db.all(
        `SELECT latest.action, latest.file_path AS path, latest.after_content AS content
         FROM admin_dev_changes AS latest
         WHERE latest.id = (
             SELECT MAX(history.id) FROM admin_dev_changes AS history WHERE history.file_path = latest.file_path
         )
         AND latest.action IN ('saved', 'deleted')
         ORDER BY latest.id`,
        [], (error, rows) => error ? reject(error) : resolve(rows),
    ));
    for (const change of changes) {
        if (change.action === 'deleted') {
            await deleteWorkspaceFile(change.path).catch(error => {
                if (error.statusCode !== 404) throw error;
            });
        } else {
            await writeWorkspaceFile(change.path, change.content);
        }
    }
    if (changes.length) kernel.logAudit('ADMIN_DEV_WORKSPACE_RECONCILED', `${changes.length} persistierte Admin-Änderungen erneut angewendet.`);
}

app.use((req, res, next) => {
    databaseReady.then(async () => {
        await reconcileAdminWorkspaceChanges();
        next();
    }).catch((error) => {
        console.error('[DB] Datenbankinitialisierung fehlgeschlagen:', error.message);
        res.status(500).json({ success: false, error: 'Datenbankinitialisierung fehlgeschlagen.' });
    });
});

app.get('/health', async (req, res) => {
    try {
        await databaseReady;
        const response = await fetch(`${TASK_API_URL}/tasks`, {
            headers: getTaskApiHeaders(),
            signal: AbortSignal.timeout(3000)
        });
        const runner = await response.json().catch(() => ({}));
        const runnerAvailable = response.ok && Array.isArray(runner.tasks);
        res.status(runnerAvailable ? 200 : 503).json({
            status: runnerAvailable ? 'ok' : 'degraded',
            runnerAvailable,
            runnerProcess: runnerProcess ? 'running' : 'stopped',
            runnerRestartCount,
            ...(!APP_BASIC_AUTH || req.dashboardAuthenticated
                ? { control: runner.control || null }
                : {}),
            error: runnerAvailable
                ? null
                : !APP_BASIC_AUTH || req.dashboardAuthenticated
                    ? runner.error || 'Runner-API nicht erreichbar.'
                    : 'Runner nicht verfügbar.'
        });
    } catch (error) {
        const cause = error && typeof error === 'object' && error.cause instanceof Error
            ? error.cause.message
            : null;
        res.status(503).json({
            status: 'degraded',
            runnerAvailable: false,
            runnerProcess: runnerProcess ? 'running' : 'stopped',
            runnerRestartCount,
            error: !APP_BASIC_AUTH || req.dashboardAuthenticated
                ? cause || (error instanceof Error ? error.message : 'Runner nicht verfügbar.')
                : 'Runner nicht verfügbar.'
        });
    }
});

function rollbackWebhook(error, res) {
    console.error('[STRIPE WEBHOOK] Transaction failed:', error.message);
    db.run('ROLLBACK', (rollbackError) => {
        if (rollbackError) {
            console.error('[STRIPE WEBHOOK] Rollback failed:', rollbackError.message);
        }
        if (!res.headersSent) {
            res.status(500).json({ success: false, error: 'Zahlung konnte nicht sicher gespeichert werden.' });
        }
    });
}

function getTaskApiHeaders() {
    const token = process.env.INTERNAL_AGENT_API_TOKEN;
    if (!token) {
        throw new Error('INTERNAL_AGENT_API_TOKEN fehlt; der Agent-Runner ist nicht verbunden.');
    }
    return {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json'
    };
}

function isDashboardAuthenticated(req) {
    if (req.dashboardAuthenticated) return true;
    if (DASHBOARD_PROXY_TOKEN) {
        const proxyToken = Buffer.from(req.get('x-dashboard-proxy-auth') || '');
        const expectedProxyToken = Buffer.from(DASHBOARD_PROXY_TOKEN);
        if (proxyToken.length === expectedProxyToken.length && timingSafeEqual(proxyToken, expectedProxyToken)) {
            req.dashboardActor = (req.get('x-dashboard-actor') || DASHBOARD_USERNAME || 'admin').slice(0, 100);
            return true;
        }
    }
    if (!DASHBOARD_USERNAME || !DASHBOARD_PASSWORD) return false;
    const match = (req.get('authorization') || '').match(/^Basic ([A-Za-z0-9+/]+=*)$/);
    if (!match) return false;
    const supplied = Buffer.from(match[1], 'base64');
    const expected = Buffer.from(`${DASHBOARD_USERNAME}:${DASHBOARD_PASSWORD}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return false;
    req.dashboardActor = DASHBOARD_USERNAME;
    return true;
}

function parseJsonOrDefault(input, fallback) {
    try {
        return JSON.parse(input);
    } catch {
        return fallback;
    }
}

function dbRun(sql, values = []) {
    return new Promise((resolve, reject) => {
        db.run(sql, values, function onRun(error) {
            if (error) return reject(error);
            resolve(this);
        });
    });
}

function dbGet(sql, values = []) {
    return new Promise((resolve, reject) => {
        db.get(sql, values, (error, row) => error ? reject(error) : resolve(row || null));
    });
}

function dbAll(sql, values = []) {
    return new Promise((resolve, reject) => {
        db.all(sql, values, (error, rows) => error ? reject(error) : resolve(rows || []));
    });
}

function isSqliteConstraintError(error) {
    return Boolean(error && typeof error === 'object'
        && (error.code === 'SQLITE_CONSTRAINT' || String(error.message || '').includes('UNIQUE constraint failed')));
}

function integrationEncryptionKey() {
    const raw = String(process.env.BUSINESS_OS_SECRET_KEY || process.env.PORTAL_BACKUP_KEY || '').trim();
    if (!raw) return null;
    if (/^[a-f0-9]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
    const asBase64 = Buffer.from(raw, 'base64');
    if (asBase64.length === 32 && asBase64.toString('base64').replace(/=+$/g, '') === raw.replace(/=+$/g, '')) {
        return asBase64;
    }
    return createHash('sha256').update(raw, 'utf8').digest();
}

function encryptIntegrationSecret(secretValue) {
    const key = integrationEncryptionKey();
    if (!key || key.length !== 32) {
        throw new Error('BUSINESS_OS_SECRET_KEY oder PORTAL_BACKUP_KEY muss für Integration-Secrets konfiguriert sein.');
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(secretValue, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
        ciphertext: Buffer.concat([ciphertext, authTag]).toString('base64'),
        nonce: iv.toString('base64'),
    };
}

function normalizeBusinessOsUserId(input) {
    const userId = typeof input === 'string' ? input.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9._-]{1,79}$/.test(userId)) {
        return null;
    }
    return userId;
}

function normalizeIntegrationProvider(input) {
    const provider = typeof input === 'string' ? input.trim().toLowerCase() : '';
    return INTEGRATION_PROVIDERS.includes(provider) ? provider : null;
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

function parseJsonObjectOrEmpty(input) {
    const parsed = parseJsonOrDefault(input, {});
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function mapIntegrationConnection(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        userId: row.user_id,
        provider: row.provider,
        status: row.status,
        config: redactIntegrationConfig(parseJsonObjectOrEmpty(row.config_json)),
        secretConfigured: Boolean(row.secret_ciphertext),
        secretMasked: row.secret_ciphertext ? '***' : null,
        lastError: row.last_error,
        lastSuccessAt: row.last_success_at,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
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
    const missionId = Number(payload.missionId ?? payload.mission_id ?? payload.metadata?.missionId);
    const outcome = payload.outcome && typeof payload.outcome === 'object' && !Array.isArray(payload.outcome) ? payload.outcome : {};
    const revenue = payload.revenue && typeof payload.revenue === 'object' && !Array.isArray(payload.revenue) ? payload.revenue : {};

    if (provider === 'stripe') {
        const session = payload?.data?.object || {};
        const stripeType = typeof payload.type === 'string' ? payload.type : eventType;
        const paid = session.payment_status === 'paid';
        return {
            eventType: stripeType,
            sourceEventId: sourceEventId || (typeof payload.id === 'string' ? payload.id.trim() : ''),
            verified: paid && ['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(stripeType),
            missionId: Number(session?.metadata?.missionId || missionId),
            summary: paid
                ? `Stripe-Checkout ${session.id || ''} bezahlt (${Number(session.amount_total || 0)} ${String(session.currency || 'eur').toUpperCase()}).`
                : `Stripe-Event ${stripeType} ohne bestätigte Zahlung.`,
            outcomeType: paid ? 'revenue_signal' : 'neutral',
            metricName: paid ? 'stripe_paid_checkout' : 'stripe_event',
            metricValue: paid ? 1 : 0,
            amountCents: Number(session.amount_total || 0),
            currency: String(session.currency || 'eur').toLowerCase(),
            revenueReference: typeof session.id === 'string' ? session.id : null,
            customerEmail: session.customer_details?.email || session.customer_email || null,
        };
    }

    if (provider === 'crm') {
        const crmStage = String(payload.stage || payload.status || '').toLowerCase();
        const verified = payload.verified === true || crmStage === 'won' || crmStage === 'qualified';
        return {
            eventType,
            sourceEventId,
            verified,
            missionId,
            summary: typeof payload.summary === 'string' && payload.summary.trim()
                ? payload.summary.trim().slice(0, 1000)
                : `CRM-Event ${eventType} (${crmStage || 'n/a'}) verarbeitet.`,
            outcomeType: crmStage === 'won' ? 'experiment_win' : crmStage === 'lost' ? 'experiment_loss' : 'neutral',
            metricName: typeof outcome.metricName === 'string' ? outcome.metricName : 'crm_event',
            metricValue: Number.isFinite(Number(outcome.metricValue)) ? Number(outcome.metricValue) : (verified ? 1 : 0),
            amountCents: Number.isSafeInteger(Number(revenue.amountCents)) ? Number(revenue.amountCents) : 0,
            currency: typeof revenue.currency === 'string' ? revenue.currency.toLowerCase() : 'eur',
            revenueReference: typeof revenue.reference === 'string' ? revenue.reference.slice(0, 160) : null,
            customerEmail: typeof payload.customerEmail === 'string' ? payload.customerEmail.slice(0, 160) : null,
        };
    }

    if (provider === 'outbound_email') {
        const delivery = String(payload.deliveryStatus || payload.status || '').toLowerCase();
        return {
            eventType,
            sourceEventId,
            verified: payload.verified === true || delivery === 'delivered',
            missionId,
            summary: typeof payload.summary === 'string' && payload.summary.trim()
                ? payload.summary.trim().slice(0, 1000)
                : `Outbound-E-Mail-Event ${eventType} (${delivery || 'n/a'}) verarbeitet.`,
            outcomeType: delivery === 'delivered' ? 'experiment_win' : 'neutral',
            metricName: 'outbound_email_delivery',
            metricValue: delivery === 'delivered' ? 1 : 0,
            amountCents: 0,
            currency: 'eur',
            revenueReference: null,
            customerEmail: typeof payload.to === 'string' ? payload.to.slice(0, 160) : null,
        };
    }

    return {
        eventType,
        sourceEventId,
        verified: payload.verified === true,
        missionId,
        summary: typeof payload.summary === 'string' && payload.summary.trim()
            ? payload.summary.trim().slice(0, 1000)
            : `Webhook-Event ${eventType} verarbeitet.`,
        outcomeType: typeof outcome.type === 'string' ? outcome.type : 'neutral',
        metricName: typeof outcome.metricName === 'string' ? outcome.metricName : 'generic_event',
        metricValue: Number.isFinite(Number(outcome.metricValue)) ? Number(outcome.metricValue) : (payload.verified === true ? 1 : 0),
        amountCents: Number.isSafeInteger(Number(revenue.amountCents)) ? Number(revenue.amountCents) : 0,
        currency: typeof revenue.currency === 'string' ? revenue.currency.toLowerCase() : 'eur',
        revenueReference: typeof revenue.reference === 'string' ? revenue.reference.slice(0, 160) : null,
        customerEmail: typeof payload.customerEmail === 'string' ? payload.customerEmail.slice(0, 160) : null,
    };
}

function eventDedupeKey(provider, sourceEventId, payload) {
    if (sourceEventId) return `${provider}:${sourceEventId}`;
    return `${provider}:${hashValue(JSON.stringify(payload || {}))}`;
}

function defaultBusinessOsUserPolicy(tenantId, userId) {
    return {
        tenantId,
        userId,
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

function mapBusinessOsUserPolicy(row, tenantId, userId) {
    if (!row) return defaultBusinessOsUserPolicy(tenantId, userId);
    return {
        tenantId: row.tenant_id,
        userId: row.user_id,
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

async function getBusinessOsUserPolicy(tenantId, userId) {
    const row = await dbGet(
        `SELECT *
         FROM business_os_user_policies
         WHERE tenant_id = ? AND user_id = ?`,
        [tenantId, userId],
    );
    return mapBusinessOsUserPolicy(row, tenantId, userId);
}

async function applyBusinessOsPhase4Migration() {
    await dbRun(`CREATE TABLE IF NOT EXISTS business_os_migrations (
        version INTEGER PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    const existing = await dbGet('SELECT version FROM business_os_migrations WHERE version = ?', [BUSINESS_OS_PHASE4_MIGRATION_VERSION]);
    if (existing) return;

    await dbRun('BEGIN IMMEDIATE');
    try {
        await dbRun(`CREATE TABLE IF NOT EXISTS integration_connections (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            provider TEXT NOT NULL CHECK (provider IN ('generic_webhook', 'stripe', 'crm', 'outbound_email')),
            status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('inactive', 'active', 'error', 'disabled')),
            config_json TEXT NOT NULL DEFAULT '{}',
            secret_ciphertext TEXT,
            secret_nonce TEXT,
            last_error TEXT,
            last_success_at DATETIME,
            created_by TEXT NOT NULL DEFAULT 'system',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE (tenant_id, user_id, provider)
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS integration_connections_scope ON integration_connections(tenant_id, user_id, provider)');

        await dbRun(`CREATE TABLE IF NOT EXISTS integration_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            connection_id INTEGER NOT NULL,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            provider TEXT NOT NULL CHECK (provider IN ('generic_webhook', 'stripe', 'crm', 'outbound_email')),
            source_event_id TEXT,
            dedupe_key TEXT NOT NULL,
            event_type TEXT NOT NULL,
            direction TEXT NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound', 'outbound')),
            payload_json TEXT NOT NULL DEFAULT '{}',
            payload_hash TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'received'
                CHECK (status IN ('received', 'processed', 'ignored', 'duplicate', 'failed', 'blocked')),
            process_attempts INTEGER NOT NULL DEFAULT 0,
            processing_note TEXT,
            converted_evidence_id INTEGER,
            converted_outcome_id INTEGER,
            converted_revenue_id INTEGER,
            received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            processed_at DATETIME,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (connection_id) REFERENCES integration_connections(id),
            UNIQUE (tenant_id, dedupe_key)
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS integration_events_scope ON integration_events(tenant_id, user_id, provider, received_at DESC)');
        await dbRun('CREATE INDEX IF NOT EXISTS integration_events_status ON integration_events(status, received_at DESC)');

        await dbRun(`CREATE TABLE IF NOT EXISTS business_experiment_outcomes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            mission_id INTEGER,
            business_dna_version_id INTEGER,
            integration_event_id INTEGER NOT NULL,
            outcome_type TEXT NOT NULL CHECK (outcome_type IN ('experiment_win', 'experiment_loss', 'neutral', 'revenue_signal')),
            metric_name TEXT NOT NULL,
            metric_value REAL NOT NULL DEFAULT 0,
            amount_cents INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'eur',
            summary TEXT NOT NULL,
            verified_external INTEGER NOT NULL DEFAULT 0 CHECK (verified_external IN (0, 1)),
            created_by TEXT NOT NULL DEFAULT 'integration-hub',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (mission_id) REFERENCES governed_missions(id),
            FOREIGN KEY (business_dna_version_id) REFERENCES business_dna_versions(id),
            FOREIGN KEY (integration_event_id) REFERENCES integration_events(id)
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS business_experiment_outcomes_scope ON business_experiment_outcomes(tenant_id, user_id, created_at DESC)');

        await dbRun(`CREATE TABLE IF NOT EXISTS business_revenue_attributions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            integration_event_id INTEGER NOT NULL,
            mission_id INTEGER,
            business_dna_version_id INTEGER,
            source_reference TEXT,
            amount_cents INTEGER NOT NULL,
            currency TEXT NOT NULL DEFAULT 'eur',
            customer_email TEXT,
            verification_status TEXT NOT NULL DEFAULT 'verified' CHECK (verification_status IN ('verified', 'pending', 'rejected')),
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (integration_event_id) REFERENCES integration_events(id),
            FOREIGN KEY (mission_id) REFERENCES governed_missions(id),
            FOREIGN KEY (business_dna_version_id) REFERENCES business_dna_versions(id)
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS business_revenue_attribution_scope ON business_revenue_attributions(tenant_id, user_id, created_at DESC)');

        await dbRun(`CREATE TABLE IF NOT EXISTS business_os_user_policies (
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            require_explicit_consent INTEGER NOT NULL DEFAULT 1 CHECK (require_explicit_consent IN (0, 1)),
            require_sensitive_approval INTEGER NOT NULL DEFAULT 1 CHECK (require_sensitive_approval IN (0, 1)),
            allow_outbound_email INTEGER NOT NULL DEFAULT 0 CHECK (allow_outbound_email IN (0, 1)),
            allow_contract_actions INTEGER NOT NULL DEFAULT 0 CHECK (allow_contract_actions IN (0, 1)),
            allow_payment_actions INTEGER NOT NULL DEFAULT 0 CHECK (allow_payment_actions IN (0, 1)),
            allow_publishing_actions INTEGER NOT NULL DEFAULT 0 CHECK (allow_publishing_actions IN (0, 1)),
            updated_by TEXT NOT NULL DEFAULT 'system',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (tenant_id, user_id)
        )`);

        await dbRun(
            'INSERT INTO business_os_migrations (version, description) VALUES (?, ?)',
            [BUSINESS_OS_PHASE4_MIGRATION_VERSION, 'Business OS Phase 4: controlled integration hub and outcome-driven operations'],
        );
        await dbRun('COMMIT');
    } catch (error) {
        await dbRun('ROLLBACK').catch(() => {});
        throw error;
    }
}

async function applyBusinessOsPhase5Migration() {
    await dbRun(`CREATE TABLE IF NOT EXISTS business_os_migrations (
        version INTEGER PRIMARY KEY,
        description TEXT NOT NULL,
        applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);
    const existing = await dbGet('SELECT version FROM business_os_migrations WHERE version = ?', [BUSINESS_OS_PHASE5_MIGRATION_VERSION]);
    if (existing) return;

    await dbRun('BEGIN IMMEDIATE');
    try {
        await dbRun(`CREATE TABLE IF NOT EXISTS business_os_operating_plans (
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            goals_json TEXT NOT NULL DEFAULT '[]',
            kpis_json TEXT NOT NULL DEFAULT '[]',
            constraints_json TEXT NOT NULL DEFAULT '[]',
            autonomy_level TEXT NOT NULL DEFAULT 'manual' CHECK (autonomy_level IN ('manual', 'assist', 'autonomous')),
            per_day_run_limit INTEGER NOT NULL DEFAULT 6,
            minimum_interval_minutes INTEGER NOT NULL DEFAULT 60,
            status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'stopped')),
            updated_by TEXT NOT NULL DEFAULT 'system',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (tenant_id, user_id)
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS business_os_operating_plans_scope ON business_os_operating_plans(tenant_id, user_id, updated_at DESC)');

        await dbRun(`CREATE TABLE IF NOT EXISTS business_os_playbooks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            operating_plan_tenant_id TEXT NOT NULL,
            operating_plan_user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'stopped', 'failed')),
            governed INTEGER NOT NULL DEFAULT 1 CHECK (governed IN (0, 1)),
            stop_on_failure INTEGER NOT NULL DEFAULT 1 CHECK (stop_on_failure IN (0, 1)),
            require_evidence INTEGER NOT NULL DEFAULT 1 CHECK (require_evidence IN (0, 1)),
            interval_minutes INTEGER NOT NULL DEFAULT 60,
            operations_json TEXT NOT NULL,
            next_run_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_run_at DATETIME,
            last_success_at DATETIME,
            failure_count INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            created_by TEXT NOT NULL DEFAULT 'system',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (operating_plan_tenant_id, operating_plan_user_id)
                REFERENCES business_os_operating_plans(tenant_id, user_id)
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS business_os_playbooks_due ON business_os_playbooks(status, next_run_at)');
        await dbRun('CREATE INDEX IF NOT EXISTS business_os_playbooks_scope ON business_os_playbooks(tenant_id, user_id, updated_at DESC)');

        await dbRun(`CREATE TABLE IF NOT EXISTS business_os_playbook_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            playbook_id INTEGER NOT NULL,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
            status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'stopped', 'skipped')),
            action_count INTEGER NOT NULL DEFAULT 0,
            evidence_required INTEGER NOT NULL DEFAULT 1 CHECK (evidence_required IN (0, 1)),
            evidence_satisfied INTEGER NOT NULL DEFAULT 0 CHECK (evidence_satisfied IN (0, 1)),
            evidence_mission_id INTEGER REFERENCES governed_missions(id) ON DELETE SET NULL,
            evidence_record_id INTEGER REFERENCES mission_evidence_records(id) ON DELETE SET NULL,
            linked_integration_event_id INTEGER REFERENCES integration_events(id) ON DELETE SET NULL,
            linked_outcome_id INTEGER REFERENCES business_experiment_outcomes(id) ON DELETE SET NULL,
            run_summary TEXT NOT NULL DEFAULT '',
            details_json TEXT NOT NULL DEFAULT '{}',
            error_message TEXT,
            started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            completed_at DATETIME,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (playbook_id) REFERENCES business_os_playbooks(id) ON DELETE CASCADE
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS business_os_playbook_runs_scope ON business_os_playbook_runs(playbook_id, started_at DESC)');
        await dbRun('CREATE INDEX IF NOT EXISTS business_os_playbook_runs_user_scope ON business_os_playbook_runs(tenant_id, user_id, started_at DESC)');

        await dbRun(`CREATE TABLE IF NOT EXISTS business_os_optimization_recommendations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            playbook_id INTEGER,
            run_id INTEGER,
            category TEXT NOT NULL CHECK (category IN ('throughput', 'evidence', 'kpi', 'safety')),
            title TEXT NOT NULL,
            recommendation TEXT NOT NULL,
            expected_impact TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'applied', 'dismissed')),
            evidence_json TEXT NOT NULL DEFAULT '{}',
            created_by TEXT NOT NULL DEFAULT 'system',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (playbook_id) REFERENCES business_os_playbooks(id) ON DELETE SET NULL,
            FOREIGN KEY (run_id) REFERENCES business_os_playbook_runs(id) ON DELETE SET NULL
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS business_os_recommendations_scope ON business_os_optimization_recommendations(tenant_id, user_id, status, created_at DESC)');

        await dbRun(`CREATE TABLE IF NOT EXISTS business_os_playbook_alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            playbook_id INTEGER,
            run_id INTEGER,
            severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
            message TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged')),
            metadata_json TEXT NOT NULL DEFAULT '{}',
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            acknowledged_at DATETIME,
            FOREIGN KEY (playbook_id) REFERENCES business_os_playbooks(id) ON DELETE SET NULL,
            FOREIGN KEY (run_id) REFERENCES business_os_playbook_runs(id) ON DELETE SET NULL
        )`);
        await dbRun('CREATE INDEX IF NOT EXISTS business_os_playbook_alerts_scope ON business_os_playbook_alerts(tenant_id, user_id, status, created_at DESC)');

        await dbRun(
            'INSERT INTO business_os_migrations (version, description) VALUES (?, ?)',
            [BUSINESS_OS_PHASE5_MIGRATION_VERSION, 'Business OS Phase 5: autonomous operations and closed-loop optimization'],
        );
        await dbRun('COMMIT');
    } catch (error) {
        await dbRun('ROLLBACK').catch(() => {});
        throw error;
    }
}

function normalizeTenantId(input) {
    const tenantId = typeof input === 'string' ? input.trim().toLowerCase() : '';
    if (!/^[a-z0-9][a-z0-9_-]{1,79}$/.test(tenantId)) {
        return null;
    }
    return tenantId;
}

function normalizeMissionCommand(command) {
    const safeCommand = typeof command === 'string' ? command.trim() : '';
    if (!safeCommand || safeCommand.length > 4000) return null;
    try {
        parseLocalTaskCommand(safeCommand);
    } catch {
        return null;
    }
    return safeCommand;
}

function isSafeTaskCommandAllowed(command) {
    return Boolean(normalizeMissionCommand(command));
}

function normalizeDnaPayload(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const serialized = JSON.stringify(input);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_BUSINESS_DNA_BYTES) return null;
    return input;
}

function readWorkspaceRoot() {
    return process.env.AGENT_WORKSPACE_ROOT || path.join(__dirname, '..');
}

function mapGovernedMission(row) {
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
        executionResult: row.execution_result_json ? parseJsonOrDefault(row.execution_result_json, row.execution_result_json) : null,
        executionError: row.execution_error,
        completedAt: row.completed_at,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        evidenceCount: Number(row.evidence_count || 0),
    };
}

function formatSqliteDate(value) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    return date.toISOString().replace('T', ' ').slice(0, 19);
}

function nextSqliteDateMinutes(minutes) {
    return formatSqliteDate(Date.now() + Math.max(1, Number(minutes) || 1) * 60 * 1000);
}

function normalizeStringList(input, maxItems = 12, maxLength = 220) {
    if (!Array.isArray(input)) return [];
    return input
        .map((item) => typeof item === 'string' ? item.trim() : '')
        .filter(Boolean)
        .slice(0, maxItems)
        .map((item) => item.slice(0, maxLength));
}

function defaultOperatingPlan(tenantId, userId) {
    return {
        tenantId,
        userId,
        goals: [],
        kpis: [],
        constraints: [],
        autonomyLevel: 'manual',
        perDayRunLimit: 6,
        minimumIntervalMinutes: 60,
        status: 'active',
        updatedBy: 'system-default',
        updatedAt: null,
    };
}

function mapOperatingPlan(row, tenantId, userId) {
    if (!row) return defaultOperatingPlan(tenantId, userId);
    return {
        tenantId: row.tenant_id,
        userId: row.user_id,
        goals: normalizeStringList(parseJsonOrDefault(row.goals_json, [])),
        kpis: normalizeStringList(parseJsonOrDefault(row.kpis_json, [])),
        constraints: normalizeStringList(parseJsonOrDefault(row.constraints_json, []), 20, 260),
        autonomyLevel: row.autonomy_level,
        perDayRunLimit: Number(row.per_day_run_limit || 6),
        minimumIntervalMinutes: Number(row.minimum_interval_minutes || 60),
        status: row.status,
        updatedBy: row.updated_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function getOperatingPlan(tenantId, userId) {
    const row = await dbGet(
        `SELECT *
         FROM business_os_operating_plans
         WHERE tenant_id = ? AND user_id = ?`,
        [tenantId, userId],
    );
    return mapOperatingPlan(row, tenantId, userId);
}

function normalizePlaybookOperations(input) {
    if (!Array.isArray(input) || input.length < 1 || input.length > PLAYBOOK_MAX_OPERATIONS_PER_RUN) {
        throw new Error(`operations muss 1 bis ${PLAYBOOK_MAX_OPERATIONS_PER_RUN} Einträge enthalten.`);
    }
    return input.map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new Error(`Operation #${index + 1} muss ein Objekt sein.`);
        }
        const operationType = typeof item.operationType === 'string' ? item.operationType.trim() : '';
        if (!PLAYBOOK_OPERATION_TYPES.has(operationType)) {
            throw new Error(`Operation #${index + 1} verwendet keinen erlaubten internen Typ.`);
        }
        const payload = item.payload && typeof item.payload === 'object' && !Array.isArray(item.payload)
            ? sanitizeMetadata(item.payload)
            : {};
        const label = typeof item.label === 'string' ? item.label.trim().slice(0, 180) : operationType;
        return { operationType, payload, label };
    });
}

function mapPlaybook(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        userId: row.user_id,
        name: row.name,
        description: row.description,
        status: row.status,
        governed: Boolean(row.governed),
        stopOnFailure: Boolean(row.stop_on_failure),
        requireEvidence: Boolean(row.require_evidence),
        intervalMinutes: Number(row.interval_minutes || 60),
        operations: parseJsonOrDefault(row.operations_json, []),
        nextRunAt: row.next_run_at,
        lastRunAt: row.last_run_at,
        lastSuccessAt: row.last_success_at,
        failureCount: Number(row.failure_count || 0),
        lastError: row.last_error,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function mapPlaybookRun(row) {
    return {
        id: row.id,
        playbookId: row.playbook_id,
        tenantId: row.tenant_id,
        userId: row.user_id,
        triggerType: row.trigger_type,
        status: row.status,
        actionCount: Number(row.action_count || 0),
        evidenceRequired: Boolean(row.evidence_required),
        evidenceSatisfied: Boolean(row.evidence_satisfied),
        evidenceMissionId: row.evidence_mission_id,
        evidenceRecordId: row.evidence_record_id,
        linkedIntegrationEventId: row.linked_integration_event_id,
        linkedOutcomeId: row.linked_outcome_id,
        runSummary: row.run_summary,
        details: parseJsonOrDefault(row.details_json, {}),
        errorMessage: row.error_message,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

function mapOptimizationRecommendation(row) {
    return {
        id: row.id,
        tenantId: row.tenant_id,
        userId: row.user_id,
        playbookId: row.playbook_id,
        runId: row.run_id,
        category: row.category,
        title: row.title,
        recommendation: row.recommendation,
        expectedImpact: row.expected_impact,
        status: row.status,
        evidence: parseJsonOrDefault(row.evidence_json, {}),
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
    };
}

async function createPlaybookAlert({ tenantId, userId, playbookId = null, runId = null, severity = 'critical', message, metadata = {} }) {
    const result = await dbRun(
        `INSERT INTO business_os_playbook_alerts
            (tenant_id, user_id, playbook_id, run_id, severity, message, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [tenantId, userId, playbookId, runId, severity, String(message || '').slice(0, 1000), JSON.stringify(sanitizeMetadata(metadata))],
    );
    kernel.logAudit('BUSINESS_OS_PLAYBOOK_ALERT', `${tenantId}/${userId} playbook=${playbookId || 'n/a'} severity=${severity}: ${String(message || '').slice(0, 200)}`);
    return result.lastID;
}

async function isBusinessOsEmergencyStopActive(tenantId) {
    const ownerPolicy = await dbGet(
        `SELECT emergency_stop
         FROM autonomy_policies
         WHERE policy_scope = 'owner'
         ORDER BY updated_at DESC
         LIMIT 1`,
        [],
    );
    if (Boolean(ownerPolicy?.emergency_stop)) return true;
    const tenantPolicy = await dbGet(
        `SELECT emergency_stop
         FROM autonomy_policies
         WHERE policy_scope = 'tenant' AND tenant_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`,
        [tenantId],
    );
    return Boolean(tenantPolicy?.emergency_stop);
}

async function processIntegrationEventRecord(eventId) {
    const event = await dbGet(
        `SELECT id, connection_id, tenant_id, user_id, provider, event_type, payload_json, source_event_id
         FROM integration_events
         WHERE id = ?`,
        [eventId],
    );
    if (!event) throw new Error('Integration-Event wurde nicht gefunden.');
    const payload = parseJsonObjectOrEmpty(event.payload_json);
    const normalized = integrationEventFromPayload(event.provider, payload);
    const attempts = await dbRun(
        `UPDATE integration_events
         SET process_attempts = process_attempts + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [event.id],
    );
    if (attempts.changes !== 1) throw new Error('Integration-Event konnte nicht reserviert werden.');

    if (!normalized.verified) {
        await dbRun(
            `UPDATE integration_events
             SET status = 'ignored',
                 processing_note = ?,
                 processed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            ['Event ist nicht extern verifiziert und wird nur protokolliert.', event.id],
        );
        return { status: 'ignored', note: 'Event nicht extern verifiziert.' };
    }

    let evidenceId = null;
    let outcomeId = null;
    let revenueId = null;

    if (Number.isSafeInteger(normalized.missionId) && normalized.missionId > 0) {
        const mission = await dbGet(
            `SELECT id, tenant_id, business_dna_version_id
             FROM governed_missions
             WHERE id = ? AND tenant_id = ?`,
            [normalized.missionId, event.tenant_id],
        );
        if (mission) {
            const evidenceResult = await dbRun(
                `INSERT INTO mission_evidence_records
                    (mission_id, tenant_id, evidence_type, summary, payload_json, created_by)
                 VALUES (?, ?, ?, ?, ?, 'integration-hub')`,
                [
                    mission.id,
                    mission.tenant_id,
                    `external-${event.provider}`,
                    normalized.summary.slice(0, 1000),
                    JSON.stringify(sanitizeMetadata(payload)),
                ],
            );
            evidenceId = evidenceResult.lastID;
            await dbRun(
                `UPDATE governed_missions
                 SET status = 'awaiting_completion_approval',
                     next_action_type = 'approve_completion',
                     next_action_status = 'pending',
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                   AND status IN ('awaiting_evidence', 'awaiting_completion_approval')`,
                [mission.id],
            );
        }
    }

    const latestDna = await dbGet(
        `SELECT id
         FROM business_dna_versions
         WHERE tenant_id = ?
         ORDER BY version_number DESC
         LIMIT 1`,
        [event.tenant_id],
    );
    const outcomeResult = await dbRun(
        `INSERT INTO business_experiment_outcomes
            (tenant_id, user_id, mission_id, business_dna_version_id, integration_event_id, outcome_type, metric_name, metric_value, amount_cents, currency, summary, verified_external)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [
            event.tenant_id,
            event.user_id,
            Number.isSafeInteger(normalized.missionId) && normalized.missionId > 0 ? normalized.missionId : null,
            latestDna?.id || null,
            event.id,
            normalized.outcomeType,
            normalized.metricName.slice(0, 160),
            Number(normalized.metricValue || 0),
            Number(normalized.amountCents || 0),
            String(normalized.currency || 'eur').slice(0, 12).toLowerCase(),
            normalized.summary.slice(0, 1000),
        ],
    );
    outcomeId = outcomeResult.lastID;

    if (Number(normalized.amountCents || 0) > 0) {
        const revenueResult = await dbRun(
            `INSERT INTO business_revenue_attributions
                (tenant_id, user_id, integration_event_id, mission_id, business_dna_version_id, source_reference, amount_cents, currency, customer_email, verification_status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified')`,
            [
                event.tenant_id,
                event.user_id,
                event.id,
                Number.isSafeInteger(normalized.missionId) && normalized.missionId > 0 ? normalized.missionId : null,
                latestDna?.id || null,
                normalized.revenueReference,
                Number(normalized.amountCents),
                String(normalized.currency || 'eur').slice(0, 12).toLowerCase(),
                normalized.customerEmail,
            ],
        );
        revenueId = revenueResult.lastID;
    }

    await dbRun(
        `UPDATE integration_events
         SET status = 'processed',
             processing_note = ?,
             converted_evidence_id = ?,
             converted_outcome_id = ?,
             converted_revenue_id = ?,
             processed_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
            'Verifiziertes Event wurde in Evidence/Outcome/Revenue überführt.',
            evidenceId,
            outcomeId,
            revenueId,
            event.id,
        ],
    );
    await dbRun(
        `UPDATE integration_connections
         SET status = 'active',
             last_error = NULL,
             last_success_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [event.connection_id],
    );

    return {
        status: 'processed',
        evidenceId,
        outcomeId,
        revenueAttributionId: revenueId,
    };
}

async function createOptimizationRecommendation({
    tenantId,
    userId,
    playbookId = null,
    runId = null,
    category,
    title,
    recommendation,
    expectedImpact,
    evidence = {},
    createdBy = 'playbook-worker',
}) {
    const existing = await dbGet(
        `SELECT id
         FROM business_os_optimization_recommendations
         WHERE tenant_id = ? AND user_id = ? AND category = ? AND title = ? AND status = 'open'
         ORDER BY created_at DESC
         LIMIT 1`,
        [tenantId, userId, category, title],
    );
    if (existing) return existing.id;
    const inserted = await dbRun(
        `INSERT INTO business_os_optimization_recommendations
            (tenant_id, user_id, playbook_id, run_id, category, title, recommendation, expected_impact, evidence_json, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            tenantId,
            userId,
            playbookId,
            runId,
            category,
            title.slice(0, 180),
            recommendation.slice(0, 1200),
            expectedImpact.slice(0, 600),
            JSON.stringify(sanitizeMetadata(evidence)),
            createdBy.slice(0, 120),
        ],
    );
    return inserted.lastID;
}

async function executePlaybookOperation({ playbook, operation, context, actor }) {
    if (operation.operationType === 'create_mission') {
        const title = typeof operation.payload.title === 'string' ? operation.payload.title.trim() : '';
        const objective = typeof operation.payload.objective === 'string' ? operation.payload.objective.trim() : '';
        const safeTaskCommand = normalizeMissionCommand(operation.payload.safeTaskCommand);
        if (!title || title.length > 160) throw new Error('create_mission: title muss 1 bis 160 Zeichen haben.');
        if (!objective || objective.length < 10 || objective.length > 2000) throw new Error('create_mission: objective muss 10 bis 2000 Zeichen haben.');
        if (!safeTaskCommand || !isSafeTaskCommandAllowed(safeTaskCommand)) {
            throw new Error('create_mission: safeTaskCommand muss ein erlaubter /local-Befehl sein.');
        }
        let businessDnaVersionId = Number(operation.payload.businessDnaVersionId);
        if (!Number.isSafeInteger(businessDnaVersionId) || businessDnaVersionId < 1) {
            const latestDna = await dbGet(
                `SELECT id
                 FROM business_dna_versions
                 WHERE tenant_id = ?
                 ORDER BY version_number DESC
                 LIMIT 1`,
                [playbook.tenant_id],
            );
            businessDnaVersionId = Number(latestDna?.id || 0);
        }
        if (!Number.isSafeInteger(businessDnaVersionId) || businessDnaVersionId < 1) {
            throw new Error('create_mission: Keine Business-DNA-Version für den Tenant verfügbar.');
        }
        const inserted = await dbRun(
            `INSERT INTO governed_missions
                (tenant_id, business_dna_version_id, title, objective, safe_task_command, status, next_action_type, next_action_status, created_by)
             VALUES (?, ?, ?, ?, ?, 'pending_approval', 'approve_execution', 'pending', ?)`,
            [playbook.tenant_id, businessDnaVersionId, title, objective, safeTaskCommand, actor],
        );
        context.lastMissionId = inserted.lastID;
        return { missionId: inserted.lastID };
    }

    if (operation.operationType === 'approve_mission_execution' || operation.operationType === 'approve_mission_completion') {
        const missionId = Number(operation.payload.missionId || context.lastMissionId);
        if (!Number.isSafeInteger(missionId) || missionId < 1) throw new Error(`${operation.operationType}: missionId fehlt.`);
        const mission = await dbGet(
            `SELECT mission.*,
                    (SELECT COUNT(*) FROM mission_evidence_records evidence WHERE evidence.mission_id = mission.id) AS evidence_count
             FROM governed_missions mission
             WHERE mission.id = ? AND mission.tenant_id = ?`,
            [missionId, playbook.tenant_id],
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
        const updated = await dbRun(
            `UPDATE governed_missions
             SET status = ?,
                 next_action_type = ?,
                 next_action_status = ?,
                 completed_at = CASE WHEN ? = 1 THEN CURRENT_TIMESTAMP ELSE completed_at END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND next_action_type = ? AND next_action_status = 'pending'`,
            [nextState.status, nextState.nextActionType, nextState.nextActionStatus, nextState.complete, mission.id, expectedType],
        );
        if (updated.changes !== 1) throw new Error(`${operation.operationType}: Mission konnte nicht freigegeben werden.`);
        await dbRun(
            `INSERT INTO mission_action_approvals (mission_id, tenant_id, action_type, decision, note, actor)
             VALUES (?, ?, ?, 'approved', ?, ?)`,
            [mission.id, playbook.tenant_id, expectedType, `Auto-Approval via playbook ${playbook.id}`, actor],
        );
        context.lastMissionId = mission.id;
        return { missionId: mission.id };
    }

    if (operation.operationType === 'execute_mission_safe_task') {
        const missionId = Number(operation.payload.missionId || context.lastMissionId);
        if (!Number.isSafeInteger(missionId) || missionId < 1) throw new Error('execute_mission_safe_task: missionId fehlt.');
        const mission = await dbGet(
            `SELECT *
             FROM governed_missions
             WHERE id = ? AND tenant_id = ?`,
            [missionId, playbook.tenant_id],
        );
        if (!mission) throw new Error('execute_mission_safe_task: Mission wurde nicht gefunden.');
        if (mission.status !== 'approved_for_execution' || mission.next_action_type !== 'approve_execution' || mission.next_action_status !== 'completed') {
            throw new Error('execute_mission_safe_task: Mission ist nicht freigegeben.');
        }
        if (!isSafeTaskCommandAllowed(mission.safe_task_command)) {
            throw new Error('execute_mission_safe_task: safe_task_command ist nicht zulässig.');
        }
        const claim = await dbRun(
            `UPDATE governed_missions
             SET status = 'running',
                 execution_error = NULL,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = 'approved_for_execution'`,
            [mission.id],
        );
        if (claim.changes !== 1) throw new Error('execute_mission_safe_task: Mission wurde bereits gestartet.');
        try {
            const result = await executeLocalTaskCommand(mission.safe_task_command, readWorkspaceRoot());
            await dbRun(
                `UPDATE governed_missions
                 SET status = 'awaiting_evidence',
                     next_action_type = 'record_evidence',
                     next_action_status = 'pending',
                     execution_result_json = ?,
                     execution_error = NULL,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [JSON.stringify(result), mission.id],
            );
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await dbRun(
                `UPDATE governed_missions
                 SET status = 'failed',
                     execution_error = ?,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [message, mission.id],
            );
            throw error;
        }
        context.lastMissionId = mission.id;
        return { missionId: mission.id };
    }

    if (operation.operationType === 'record_mission_evidence') {
        const missionId = Number(operation.payload.missionId || context.lastMissionId);
        if (!Number.isSafeInteger(missionId) || missionId < 1) throw new Error('record_mission_evidence: missionId fehlt.');
        const mission = await dbGet('SELECT * FROM governed_missions WHERE id = ? AND tenant_id = ?', [missionId, playbook.tenant_id]);
        if (!mission) throw new Error('record_mission_evidence: Mission wurde nicht gefunden.');
        if (!['awaiting_evidence', 'awaiting_completion_approval'].includes(mission.status)) {
            throw new Error('record_mission_evidence: Mission akzeptiert aktuell keine Evidence-Einträge.');
        }
        const evidenceType = typeof operation.payload.evidenceType === 'string' ? operation.payload.evidenceType.trim() : '';
        const summary = typeof operation.payload.summary === 'string' ? operation.payload.summary.trim() : '';
        if (!/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(evidenceType)) throw new Error('record_mission_evidence: evidenceType ist ungültig.');
        if (!summary || summary.length > 1000) throw new Error('record_mission_evidence: summary muss 1 bis 1000 Zeichen lang sein.');
        const payload = normalizeDnaPayload(operation.payload.payload || {});
        if (payload == null) throw new Error(`record_mission_evidence: payload muss ein JSON-Objekt bis ${MAX_BUSINESS_DNA_BYTES} Bytes sein.`);
        const inserted = await dbRun(
            `INSERT INTO mission_evidence_records
                (mission_id, tenant_id, evidence_type, summary, payload_json, created_by)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [mission.id, playbook.tenant_id, evidenceType, summary, JSON.stringify(payload), actor],
        );
        await dbRun(
            `UPDATE governed_missions
             SET status = 'awaiting_completion_approval',
                 next_action_type = 'approve_completion',
                 next_action_status = 'pending',
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [mission.id],
        );
        context.lastMissionId = mission.id;
        context.evidenceMissionId = mission.id;
        context.evidenceRecordId = inserted.lastID;
        return { missionId: mission.id, evidenceRecordId: inserted.lastID };
    }

    if (operation.operationType === 'request_integration_outbound_action') {
        const provider = normalizeIntegrationProvider(operation.payload.provider);
        const actionType = typeof operation.payload.actionType === 'string' ? operation.payload.actionType.trim().toLowerCase() : '';
        if (!provider || !actionType) {
            throw new Error('request_integration_outbound_action: provider und actionType sind erforderlich.');
        }
        if (FORBIDDEN_DIRECT_ACTION_TYPES.has(actionType) || actionType.includes('shell') || actionType.includes('browser')) {
            throw new Error('request_integration_outbound_action: Direkte Shell- oder Browser-Aktionen sind verboten.');
        }
        if (!OUTBOUND_ACTION_ALLOWLIST.has(actionType)) {
            throw new Error('request_integration_outbound_action: actionType ist nicht auf der Allowlist.');
        }
        if (['contract', 'payment', 'publishing'].includes(actionType)) {
            throw new Error(`request_integration_outbound_action: ${actionType} ist in autonomen Playbooks nur mit expliziter Policy zulässig.`);
        }
        const policy = await getBusinessOsUserPolicy(playbook.tenant_id, playbook.user_id);
        if (policy.requireExplicitConsent && operation.payload.consentGranted !== true) {
            throw new Error('request_integration_outbound_action: Explizite Zustimmung ist erforderlich.');
        }
        if (provider === 'outbound_email' && !policy.allowOutboundEmail) {
            throw new Error('request_integration_outbound_action: Outbound-E-Mail ist für den Benutzer deaktiviert.');
        }
        if (actionType === 'contract' && !policy.allowContractActions) throw new Error('request_integration_outbound_action: Vertragsaktionen sind blockiert.');
        if (actionType === 'payment' && !policy.allowPaymentActions) throw new Error('request_integration_outbound_action: Zahlungsaktionen sind blockiert.');
        if (actionType === 'publishing' && !policy.allowPublishingActions) throw new Error('request_integration_outbound_action: Publishing ist blockiert.');
        if (SENSITIVE_OUTBOUND_ACTIONS.has(actionType) && policy.requireSensitiveApproval) {
            throw new Error('request_integration_outbound_action: Sensitive Aktion benötigt manuelle Admin-Freigabe.');
        }
        const connection = await dbGet(
            `SELECT *
             FROM integration_connections
             WHERE tenant_id = ? AND user_id = ? AND provider = ?`,
            [playbook.tenant_id, playbook.user_id, provider],
        );
        if (!connection) throw new Error('request_integration_outbound_action: Integration-Connection fehlt.');
        const created = await createIntegrationEvent({
            connection,
            tenantId: playbook.tenant_id,
            userId: playbook.user_id,
            provider,
            sourceEventId: `playbook-outbound-${randomUUID()}`,
            eventType: `outbound.${actionType}`,
            direction: 'outbound',
            payload: {
                actionType,
                consentGranted: operation.payload.consentGranted === true,
                approvedBy: operation.payload.approvedBy || null,
                payload: sanitizeMetadata(operation.payload.payload || {}),
            },
        });
        await dbRun(
            `UPDATE integration_events
             SET status = 'blocked',
                 processing_note = ?,
                 processed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            ['Automatische Ausführung in Playbooks ist deaktiviert; Aktion bleibt manuell.', created.id],
        );
        context.linkedIntegrationEventId = created.id;
        return { integrationEventId: created.id };
    }

    throw new Error(`Unbekannte Playbook-Operation: ${operation.operationType}`);
}

async function runBusinessOsPlaybook(playbookId, triggerType = 'scheduled') {
    const playbook = await dbGet(
        `SELECT *
         FROM business_os_playbooks
         WHERE id = ?`,
        [playbookId],
    );
    if (!playbook) return { skipped: true, reason: 'Playbook nicht gefunden.' };
    const operations = normalizePlaybookOperations(parseJsonOrDefault(playbook.operations_json, []));
    const operatingPlan = await getOperatingPlan(playbook.tenant_id, playbook.user_id);
    if (triggerType === 'scheduled' && operatingPlan.autonomyLevel === 'manual') {
        return { skipped: true, reason: 'Autonomie-Level ist manuell.' };
    }
    const runInsert = await dbRun(
        `INSERT INTO business_os_playbook_runs
            (playbook_id, tenant_id, user_id, trigger_type, status, evidence_required)
         VALUES (?, ?, ?, ?, 'running', ?)`,
        [playbook.id, playbook.tenant_id, playbook.user_id, triggerType, playbook.require_evidence ? 1 : 0],
    );
    const runId = runInsert.lastID;
    const nowDate = formatSqliteDate(new Date());
    const runContext = { outputs: [] };
    const startedAtMs = Date.now();

    try {
        if (operatingPlan.status !== 'active') {
            throw new Error(`Operating Plan ist ${operatingPlan.status}.`);
        }
        if (await isBusinessOsEmergencyStopActive(playbook.tenant_id)) {
            throw new Error('Emergency Stop ist aktiv.');
        }
        const todayRuns = await dbGet(
            `SELECT COUNT(*) AS count
             FROM business_os_playbook_runs
             WHERE tenant_id = ? AND user_id = ? AND date(started_at) = date('now')`,
            [playbook.tenant_id, playbook.user_id],
        );
        if (Number(todayRuns?.count || 0) > Number(operatingPlan.perDayRunLimit || 6)) {
            await dbRun(
                `UPDATE business_os_playbook_runs
                 SET status = 'skipped',
                     run_summary = ?,
                     details_json = ?,
                     completed_at = CURRENT_TIMESTAMP,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                ['Tageslimit erreicht.', JSON.stringify({ perDayRunLimit: operatingPlan.perDayRunLimit }), runId],
            );
            await createPlaybookAlert({
                tenantId: playbook.tenant_id,
                userId: playbook.user_id,
                playbookId: playbook.id,
                runId,
                severity: 'warning',
                message: `Playbook ${playbook.name} wurde wegen Tageslimit übersprungen.`,
                metadata: { perDayRunLimit: operatingPlan.perDayRunLimit },
            });
            return { runId, status: 'skipped' };
        }

        for (const operation of operations) {
            const output = await executePlaybookOperation({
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

        const durationMs = Date.now() - startedAtMs;
        await dbRun(
            `UPDATE business_os_playbook_runs
             SET status = 'completed',
                 action_count = ?,
                 evidence_satisfied = ?,
                 evidence_mission_id = ?,
                 evidence_record_id = ?,
                 linked_integration_event_id = ?,
                 linked_outcome_id = ?,
                 run_summary = ?,
                 details_json = ?,
                 completed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [
                operations.length,
                playbook.require_evidence ? 1 : Number.isSafeInteger(runContext.evidenceRecordId) ? 1 : 0,
                runContext.evidenceMissionId || runContext.lastMissionId || null,
                runContext.evidenceRecordId || null,
                runContext.linkedIntegrationEventId || null,
                runContext.linkedOutcomeId || null,
                'Playbook erfolgreich ausgeführt.',
                JSON.stringify({ outputs: runContext.outputs, durationMs }),
                runId,
            ],
        );
        await dbRun(
            `UPDATE business_os_playbooks
             SET last_run_at = ?,
                 last_success_at = ?,
                 next_run_at = ?,
                 last_error = NULL,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [nowDate, nowDate, nextSqliteDateMinutes(playbook.interval_minutes), playbook.id],
        );
        return { runId, status: 'completed' };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await dbRun(
            `UPDATE business_os_playbook_runs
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
                 completed_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [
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
                runId,
            ],
        );
        if (playbook.stop_on_failure) {
            await dbRun(
                `UPDATE business_os_playbooks
                 SET status = 'failed',
                     failure_count = failure_count + 1,
                     last_error = ?,
                     last_run_at = ?,
                     next_run_at = ?,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [message.slice(0, 1000), nowDate, nextSqliteDateMinutes(playbook.interval_minutes), playbook.id],
            );
        } else {
            await dbRun(
                `UPDATE business_os_playbooks
                 SET failure_count = failure_count + 1,
                     last_error = ?,
                     last_run_at = ?,
                     next_run_at = ?,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [message.slice(0, 1000), nowDate, nextSqliteDateMinutes(playbook.interval_minutes), playbook.id],
            );
        }
        await createPlaybookAlert({
            tenantId: playbook.tenant_id,
            userId: playbook.user_id,
            playbookId: playbook.id,
            runId,
            severity: 'critical',
            message: `Playbook ${playbook.name} gestoppt: ${message}`,
            metadata: { triggerType },
        });
        await createOptimizationRecommendation({
            tenantId: playbook.tenant_id,
            userId: playbook.user_id,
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
        throw error;
    }
}

async function runDueBusinessOsPlaybooks() {
    const duePlaybooks = await dbAll(
        `SELECT id, interval_minutes
         FROM business_os_playbooks
         WHERE status = 'active'
           AND next_run_at <= CURRENT_TIMESTAMP
         ORDER BY next_run_at ASC
         LIMIT 12`,
        [],
    );
    for (const candidate of duePlaybooks) {
        const claimed = await dbRun(
            `UPDATE business_os_playbooks
             SET next_run_at = ?,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?
               AND status = 'active'
               AND next_run_at <= CURRENT_TIMESTAMP`,
            [nextSqliteDateMinutes(candidate.interval_minutes), candidate.id],
        );
        if (claimed.changes !== 1) continue;
        try {
            await runBusinessOsPlaybook(candidate.id, 'scheduled');
        } catch (error) {
            console.error('[BUSINESS OS PLAYBOOK]', error instanceof Error ? error.message : String(error));
        }
    }
}

async function createIntegrationEvent({
    connection,
    tenantId,
    userId,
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
        const insert = await dbRun(
            `INSERT INTO integration_events
                (connection_id, tenant_id, user_id, provider, source_event_id, dedupe_key, event_type, direction, payload_json, payload_hash, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received')`,
            [
                connection.id,
                tenantId,
                userId,
                provider,
                sourceEventId || null,
                dedupeKey,
                eventType.slice(0, 160),
                direction,
                payloadJson,
                payloadHash,
            ],
        );
        return { id: insert.lastID, duplicate: false };
    } catch (error) {
        if (!isSqliteConstraintError(error)) throw error;
        const existing = await dbGet(
            `SELECT id, status, processing_note
             FROM integration_events
             WHERE tenant_id = ? AND dedupe_key = ?`,
            [tenantId, dedupeKey],
        );
        if (!existing) throw error;
        await dbRun(
            `UPDATE integration_events
             SET status = 'duplicate',
                 processing_note = ?,
                 processed_at = COALESCE(processed_at, CURRENT_TIMESTAMP),
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            ['Event-Duplikat erkannt; keine erneute Verarbeitung.', existing.id],
        );
        return { id: existing.id, duplicate: true, status: 'duplicate' };
    }
}

function businessOsAuditMap() {
    return [
        {
            capability: 'Business DNA',
            status: 'present',
            existing: ['business_dna_versions', 'src/server.cjs#/api/business-os/tenants/:tenantId/business-dna/versions'],
            gap: 'Branchenspezifische Schemata und Versionsvergleich stehen noch aus.',
        },
        {
            capability: 'Evidence Engine',
            status: 'present',
            existing: ['mission_evidence_records', 'src/server.cjs#/api/business-os/missions/:id/evidence'],
            gap: 'Externe CRM- und Umsatznachweise sind noch nicht verknüpft.',
        },
        {
            capability: 'Governed Autonomy',
            status: 'present',
            existing: ['src/localTaskExecutor.ts', 'mission_action_approvals', 'governed_missions', 'business_os_playbooks', 'business_os_playbook_runs'],
            gap: 'Keine - Phase 5 ergänzt recurring governed Playbooks inklusive Stop-on-Failure.',
        },
        {
            capability: 'Demand Validation',
            status: 'present',
            existing: ['src/revenueFoundation.cjs', 'src/server.cjs#/api/business-os/test-company/bootstrap'],
            gap: 'Echte Kunden- und CRM-Signale fehlen noch; der Vertikalschnitt bleibt lokal deterministisch.',
        },
        {
            capability: 'Outcome Analytics',
            status: 'present',
            existing: ['src/server.cjs#/api/funnel/summary', 'src/server.cjs#/api/dashboard-stats', 'business_os_playbook_runs', 'business_os_optimization_recommendations'],
            gap: 'Keine - Run-Ledger und Recommendations liefern den Closed-Loop-Rollup.',
        },
        {
            capability: 'Command Center',
            status: 'present',
            existing: ['public/index.html#business-os', 'src/server.cjs#/api/business-os', 'src/server.cjs#/api/runner/control'],
            gap: 'Tenant-Wechsel, Versionsvergleich und operative Rollups sind Phase-2-Themen.',
        },
        {
            capability: 'AI Orchestrator',
            status: 'present',
            existing: ['src/agentLoop.ts', 'src/taskQueue.ts', 'src/agentWorker.ts'],
            gap: 'Kein DNA-gebundener Orchestrierungsvertrag für tenant-spezifische Ziele.',
        },
        {
            capability: 'Agent Teams',
            status: 'partial',
            existing: ['src/businessAgents.ts', 'portal/agentCatalog.cjs'],
            gap: 'Team-Output wird nicht über missionsspezifische Evidence-Gates harmonisiert.',
        },
        {
            capability: 'Integration Hub',
            status: 'present',
            existing: ['integration_connections', 'integration_events', 'business_os_user_policies'],
            gap: 'Provider-spezifische bidirektionale Aktionen bleiben bewusst manuell freizugeben.',
        },
    ];
}

function getOwnerAutonomyPolicy(callback) {
    db.get(
        `SELECT * FROM autonomy_policies
         WHERE policy_scope = 'owner'
         ORDER BY updated_at DESC
         LIMIT 1`,
        [],
        (error, row) => {
            if (error) return callback(error);
            callback(null, row);
        },
    );
}

function getTenantAutonomyPolicy(tenantId, callback) {
    db.get(
        `SELECT * FROM autonomy_policies
         WHERE policy_scope = 'tenant' AND tenant_id = ?
         ORDER BY updated_at DESC
         LIMIT 1`,
        [tenantId],
        (error, row) => {
            if (error) return callback(error);
            callback(null, row);
        },
    );
}

function effectivePolicy(row, fallback) {
    if (!row) return fallback;
    return {
        policyScope: row.policy_scope,
        tenantId: row.tenant_id,
        mode: row.mode,
        requirePostApproval: Boolean(row.require_post_approval),
        emergencyStop: Boolean(row.emergency_stop),
        allowExternalContact: Boolean(row.allow_external_contact),
        consentRequired: Boolean(row.consent_required),
        spamGuardEnabled: Boolean(row.spam_guard_enabled),
        allowlist: parseJsonOrDefault(row.allowlist_json, []),
        blockedTerms: parseJsonOrDefault(row.blocked_terms_json, []),
        dailyBudgetCents: Number(row.daily_budget_cents),
        monthlyBudgetCents: Number(row.monthly_budget_cents),
        paymentCapCents: Number(row.payment_cap_cents),
        metadataJson: parseJsonOrDefault(row.metadata_json, {}),
    };
}

function violatesPolicy(content, policy) {
    if (!policy.spamGuardEnabled) return null;
    const text = String(content || '').toLowerCase();
    const blockedTerm = (policy.blockedTerms || []).find((term) => typeof term === 'string' && term && text.includes(term.toLowerCase()));
    if (blockedTerm) return `Beitrag enthält blockierten Begriff: ${blockedTerm}`;
    if (text.length > 2000) return 'Beitrag überschreitet die maximale Länge für autonome Veröffentlichung.';
    return null;
}

function writeRunnerControlAudit(id, status, details) {
    return new Promise((resolve, reject) => {
        db.run(
            'UPDATE runner_control_audit SET result = ?, details = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [status, details, id],
            function onRun(error) {
                if (error) return reject(error);
                if (this.changes !== 1) return reject(new Error('Runner-Audit-Eintrag wurde nicht gefunden.'));
                resolve();
            }
        );
    });
}

function createRunnerControlAudit(id, actor, action) {
    return new Promise((resolve, reject) => {
        db.run(
            `INSERT INTO runner_control_audit (id, actor, action, result, details)
             VALUES (?, ?, ?, 'requested', 'Steuerungsanfrage wird verarbeitet.')`,
            [id, actor, action],
            error => error ? reject(error) : resolve()
        );
    });
}

function missionStatusFromTask(task) {
    return ['queued', 'running', 'completed', 'failed'].includes(task.status) ? task.status : 'pending';
}

async function dispatchMissionToRunner(mission) {
    if (missionDispatches.has(mission.id)) return missionDispatches.get(mission.id);
    const dispatch = (async () => {
        const response = await fetch(`${TASK_API_URL}/tasks`, {
            method: 'POST',
            headers: getTaskApiHeaders(),
            body: JSON.stringify({
                message: mission.mission,
                targetAgent: 'master-orchestrator',
                clientRequestId: `dashboard-mission-${mission.id}`
            }),
            signal: AbortSignal.timeout(5000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.task || typeof data.task.id !== 'string') {
            throw new Error(data.error || `Runner-Übergabe fehlgeschlagen (HTTP ${response.status}).`);
        }

        const task = data.task;
        await new Promise((resolve, reject) => {
            db.run(
                `UPDATE pending_missions
                 SET status = ?, runner_task_id = ?, execution_result = ?, execution_error = NULL,
                     dispatch_retry_after = NULL, dispatch_attempts = dispatch_attempts + 1
                 WHERE id = ?`,
                [
                    missionStatusFromTask(task),
                    task.id,
                    task.result == null ? null : JSON.stringify(task.result),
                    mission.id
                ],
                (error) => error ? reject(error) : resolve()
            );
        });
        kernel.logAudit('MISSION_DISPATCHED', `Mission ${mission.id} an Agent-Task ${task.id} übergeben.`);
        return task;
    })();
    missionDispatches.set(mission.id, dispatch);
    try {
        return await dispatch;
    } finally {
        missionDispatches.delete(mission.id);
    }
}

async function recordMissionDispatchFailure(mission, error) {
    const message = error instanceof Error ? error.message : String(error);
    const attempts = Number(mission.dispatch_attempts || 0) + 1;
    const retryDelay = Math.min(MAX_DISPATCH_RETRY_MS, 15_000 * (2 ** Math.min(attempts - 1, 5)));
    await new Promise((resolve, reject) => {
        db.run(
            `UPDATE pending_missions
             SET execution_error = ?, dispatch_attempts = ?, dispatch_retry_after = ?
             WHERE id = ?`,
            [message, attempts, new Date(Date.now() + retryDelay).toISOString(), mission.id],
            (updateError) => updateError ? reject(updateError) : resolve()
        );
    });
    kernel.logAudit('MISSION_DISPATCH_FAILED', `Mission ${mission.id}, Versuch ${attempts}: ${message}`);
    return message;
}

async function getRunnerTasks() {
    const response = await fetch(`${TASK_API_URL}/tasks`, {
        headers: getTaskApiHeaders(),
        signal: AbortSignal.timeout(5000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !Array.isArray(data.tasks)) {
        throw new Error(data.error || `Runner-Status konnte nicht geladen werden (HTTP ${response.status}).`);
    }
    return data;
}

async function syncMissionWithRunner(mission, task) {
    const status = missionStatusFromTask(task);
    const result = task.result == null ? null : JSON.stringify(task.result);
    const error = typeof task.error === 'string' ? task.error : null;
    if (mission.status === status
        && mission.runner_task_id === task.id
        && mission.execution_result === result
        && mission.execution_error === error) return;

    await new Promise((resolve, reject) => {
        db.run(
            `UPDATE pending_missions
             SET status = ?, runner_task_id = ?, execution_result = ?, execution_error = ?
             WHERE id = ?`,
            [status, task.id, result, error, mission.id],
            (updateError) => updateError ? reject(updateError) : resolve()
        );
    });
}

async function retryPendingMissions() {
    try {
        await databaseReady;
        const missions = await new Promise((resolve, reject) => {
            db.all(
                `SELECT id, mission, dispatch_attempts FROM pending_missions
                 WHERE status = 'pending'
                   AND (dispatch_retry_after IS NULL OR dispatch_retry_after <= ?)
                 ORDER BY id ASC LIMIT 25`,
                [new Date().toISOString()],
                (error, rows) => error ? reject(error) : resolve(rows)
            );
        });
        await Promise.all(missions.map(async (mission) => {
            try {
                await dispatchMissionToRunner(mission);
            } catch (error) {
                await recordMissionDispatchFailure(mission, error);
            }
        }));
    } catch (error) {
        console.error('[MISSIONS] Automatischer Retry fehlgeschlagen:', error.message);
    }
}

app.get('/api/email-readiness', async (req, res) => {
    if (!isDashboardAuthenticated(req)) return res.status(403).json({ success: false, error: 'E-Mail-Prüfung ist nur im Admin-Bereich verfügbar.' });
    const token = String(process.env.PORTAL_ERROR_TOKEN || '');
    if (token.length < 32) return res.status(503).json({ ready: false, reason: 'Interner E-Mail-Prüftoken fehlt.' });
    try {
        const response = await fetch('http://portal:3200/internal/email-readiness', { headers: { 'x-portal-error-token': token }, signal: AbortSignal.timeout(20_000) });
        const body = await response.json().catch(() => ({}));
        res.status(response.status).json(body);
    } catch (error) {
        res.status(502).json({ ready: false, reason: `Portal-E-Mail-Prüfung nicht erreichbar: ${error.message}` });
    }
});

app.get('/api/products', (req, res) => {
    try {
        const configuration = getStripeConfiguration();
        const checkoutReady = Boolean(stripe && configuration.secretReady && configuration.issues.length === 0);
        const growthPlan = getGrowthPlanConfiguration(configuration.products, checkoutReady);
        const tierCatalog = configuredTierCatalog().map((tier) => ({
            ...tier,
            annualPriceCents: annualPriceCents(tier.monthlyPriceCents, tier.annualDiscountPercent),
        }));
        res.json({
            success: true,
            checkoutReady,
            webhookReady: configuration.webhookReady,
            configurationIssues: configuration.issues,
            products: configuration.products.map(({ id, name, description, unitAmountCents, currency }) => ({
                id, name, description, unitAmountCents, currency
            })),
            growthPlan,
            pricingTiers: tierCatalog,
            successFeeModel: configuredSuccessFeeModel(),
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/create-checkout-session', async (req, res) => {
    if (!stripe) {
        return res.status(503).json({
            success: false,
            error: 'Stripe ist nicht konfiguriert. STRIPE_SECRET_KEY muss gesetzt sein.'
        });
    }

    try {
        const configuration = getStripeConfiguration();
        if (!configuration.secretReady || configuration.issues.length) {
            return res.status(503).json({
                success: false,
                error: configuration.issues.join(' ')
            });
        }
        const product = configuration.products.find((item) => item.id === req.body?.productId);
        if (!product) {
            return res.status(400).json({ success: false, error: 'Bitte wähle ein gültiges Produkt aus dem konfigurierten Katalog.' });
        }
        const publicUrl = new URL(process.env.PUBLIC_BASE_URL || DEFAULT_PUBLIC_URL);
        if (process.env.NODE_ENV === 'production' && publicUrl.protocol !== 'https:') {
            return res.status(503).json({ success: false, error: 'Im Produktionsbetrieb ist eine öffentliche HTTPS-URL für PUBLIC_BASE_URL erforderlich.' });
        }
        const baseUrl = publicUrl.origin;
        const referralClaimId = typeof req.body?.referralClaimId === 'string' ? req.body.referralClaimId.trim() : '';
        const funnelSessionId = typeof req.body?.funnelSessionId === 'string' ? req.body.funnelSessionId.trim() : '';
        if (referralClaimId) {
            const claim = await new Promise((resolve, reject) => {
                db.get(
                    `SELECT id, status FROM referral_claims WHERE id = ?`,
                    [referralClaimId],
                    (error, row) => error ? reject(error) : resolve(row),
                );
            });
            if (!claim || claim.status === 'blocked') {
                return res.status(400).json({ success: false, error: 'Referral-Attribution ist ungültig oder blockiert.' });
            }
        }
        const checkoutMode = product.recurringInterval ? 'subscription' : 'payment';
        const session = await stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            line_items: [{
                price_data: {
                    currency: product.currency,
                    product_data: {
                        name: product.name,
                        ...(product.description ? { description: product.description } : {})
                    },
                    unit_amount: product.unitAmountCents,
                    ...(product.recurringInterval ? { recurring: { interval: product.recurringInterval } } : {}),
                },
                quantity: 1,
            }],
            mode: checkoutMode,
            success_url: `${baseUrl}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${baseUrl}/?checkout=cancelled`,
            metadata: {
                productId: product.id,
                ...(referralClaimId ? { referralClaimId } : {}),
                ...(funnelSessionId ? { funnelSessionId } : {}),
            },
        });
        if (funnelSessionId) {
            trackFunnelEvent({
                eventName: 'checkout_started',
                sessionId: funnelSessionId,
                metadata: { productId: product.id, mode: checkoutMode },
            }, (eventError) => {
                if (eventError) console.error('[FUNNEL] checkout_started konnte nicht gespeichert werden:', eventError.message);
            });
        }
        res.json({ success: true, url: session.url });
    } catch (error) {
        console.error('[CHECKOUT ERROR]', {
            type: error.type || 'unknown',
            code: error.code || null,
            statusCode: error.statusCode || null,
            requestId: error.requestId || null
        });
        res.status(500).json({ success: false, error: 'Die Checkout-Sitzung konnte nicht erstellt werden.' });
    }
});

app.get('/api/marketing-queue', (req, res) => {
    db.all(`SELECT * FROM pending_marketing_queue ORDER BY created_at DESC`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ success: true, queue: rows });
    });
});

app.get('/api/revenue-foundation/config', (_req, res) => {
    try {
        const stripeConfiguration = getStripeConfiguration();
        const checkoutReady = Boolean(stripe && stripeConfiguration.secretReady && stripeConfiguration.issues.length === 0);
        const pricingTiers = configuredTierCatalog().map((tier) => ({
            ...tier,
            annualPriceCents: annualPriceCents(tier.monthlyPriceCents, tier.annualDiscountPercent),
        }));
        res.json({
            success: true,
            growthPlan: getGrowthPlanConfiguration(stripeConfiguration.products, checkoutReady),
            pricingTiers,
            successFeeModel: configuredSuccessFeeModel(),
            funnelEvents,
            industryProfiles: getIndustryProfiles(),
            defaultSimulation: defaultSimulatorAssumptions(),
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/funnel/track', (req, res) => {
    const eventName = typeof req.body?.eventName === 'string' ? req.body.eventName.trim() : '';
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
    if (!isValidFunnelEvent(eventName)) {
        return res.status(400).json({ success: false, error: 'Unbekanntes Funnel-Event.' });
    }
    if (!sessionId || sessionId.length > 120) {
        return res.status(400).json({ success: false, error: 'sessionId ist erforderlich und darf maximal 120 Zeichen lang sein.' });
    }
    trackFunnelEvent({
        eventName,
        sessionId,
        metadata: req.body?.metadata || {},
    }, (error) => {
        if (error) return res.status(500).json({ success: false, error: error.message });
        res.status(201).json({ success: true });
    });
});

app.get('/api/funnel/summary', (_req, res) => {
    db.all(
        `SELECT event_name, COUNT(*) AS count
         FROM funnel_events
         GROUP BY event_name`,
        [],
        (error, rows) => {
            if (error) return res.status(500).json({ success: false, error: error.message });
            const counts = Object.fromEntries(rows.map((row) => [row.event_name, Number(row.count)]));
            const landing = counts.landing_visit || 0;
            const registrations = counts.registration || 0;
            const checkouts = counts.checkout_started || 0;
            const activations = counts.activation || 0;
            const firstRevenue = counts.first_verified_revenue || 0;
            res.json({
                success: true,
                counts,
                conversion: {
                    landingToRegistrationPercent: landing ? Number((registrations * 100 / landing).toFixed(2)) : 0,
                    registrationToCheckoutPercent: registrations ? Number((checkouts * 100 / registrations).toFixed(2)) : 0,
                    checkoutToActivationPercent: checkouts ? Number((activations * 100 / checkouts).toFixed(2)) : 0,
                    activationToFirstRevenuePercent: activations ? Number((firstRevenue * 100 / activations).toFixed(2)) : 0,
                },
            });
        }
    );
});

app.post('/api/referrals/claims', (req, res) => {
    const referralCode = typeof req.body?.referralCode === 'string' ? req.body.referralCode.trim().toLowerCase() : '';
    const role = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : 'affiliate';
    const attributionKey = typeof req.body?.attributionKey === 'string' ? req.body.attributionKey.trim() : '';
    const funnelSessionId = typeof req.body?.funnelSessionId === 'string' ? req.body.funnelSessionId.trim() : '';
    if (!/^[a-z0-9][a-z0-9_-]{2,39}$/.test(referralCode)) {
        return res.status(400).json({ success: false, error: 'referralCode ist ungültig.' });
    }
    if (!attributionKey || attributionKey.length > 120) {
        return res.status(400).json({ success: false, error: 'attributionKey ist erforderlich und darf maximal 120 Zeichen lang sein.' });
    }
    const ipHash = hashValue(req.ip);
    const userAgentHash = hashValue(req.get('user-agent') || '');
    const fingerprintHash = hashValue(`${ipHash}:${userAgentHash}:${referralCode}`);
    db.get(
        `SELECT COUNT(*) AS attempts
         FROM referral_claims
         WHERE ip_hash = ? AND created_at >= datetime('now', '-1 day')`,
        [ipHash],
        (attemptError, attemptRow) => {
            if (attemptError) return res.status(500).json({ success: false, error: attemptError.message });
            if (Number(attemptRow.attempts) >= 5) {
                return res.status(429).json({ success: false, error: 'Zu viele Referral-Versuche von derselben Quelle.' });
            }
            db.get(
                `SELECT COUNT(DISTINCT referral_code) AS codes
                 FROM referral_claims
                 WHERE user_agent_hash = ? AND created_at >= datetime('now', '-30 day')`,
                [userAgentHash],
                (fraudError, fraudRow) => {
                    if (fraudError) return res.status(500).json({ success: false, error: fraudError.message });
                    if (Number(fraudRow.codes) >= 3) {
                        return res.status(409).json({ success: false, error: 'Attribution wurde aus Anti-Fraud-Gründen blockiert.' });
                    }
                    const id = randomUUID();
                    db.run(
                        `INSERT INTO referral_claims
                            (id, referral_code, role, funnel_session_id, attribution_key, fingerprint_hash, ip_hash, user_agent_hash, status)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'claimed')`,
                        [id, referralCode, role, funnelSessionId || null, attributionKey, fingerprintHash, ipHash, userAgentHash],
                        (insertError) => {
                            if (insertError) {
                                const statusCode = /UNIQUE/.test(insertError.message) ? 409 : 500;
                                return res.status(statusCode).json({
                                    success: false,
                                    error: statusCode === 409
                                        ? 'Die Attribution wurde bereits registriert.'
                                        : insertError.message,
                                });
                            }
                            res.status(201).json({
                                success: true,
                                claim: { id, referralCode, role, status: 'claimed', feePercent: referralFeePercentForRole(role) },
                            });
                        }
                    );
                }
            );
        }
    );
});

app.post('/api/referrals/:id/verify', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Verifizierung ist nur im authentifizierten Admin-Bereich verfügbar.' });
    }
    const claimId = req.params.id;
    const externalReference = typeof req.body?.externalReference === 'string' ? req.body.externalReference.trim() : '';
    const verificationNote = typeof req.body?.verificationNote === 'string' ? req.body.verificationNote.trim() : '';
    if (!externalReference || externalReference.length > 200) {
        return res.status(400).json({ success: false, error: 'Eine externe Referenz ist erforderlich.' });
    }
    db.get(
        `SELECT id, status, attributable_amount_total, success_fee_percent
         FROM referral_claims
         WHERE id = ?`,
        [claimId],
        (lookupError, claim) => {
            if (lookupError) return res.status(500).json({ success: false, error: lookupError.message });
            if (!claim) return res.status(404).json({ success: false, error: 'Referral-Claim nicht gefunden.' });
            if (claim.status !== 'attributed' && claim.status !== 'verified') {
                return res.status(409).json({ success: false, error: 'Nur attribuierte Claims können extern verifiziert werden.' });
            }
            db.run(
                `UPDATE referral_claims
                 SET status = 'verified',
                     verified_by = ?,
                     external_reference = ?,
                     verification_note = ?,
                     external_verified_at = CURRENT_TIMESTAMP,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [req.dashboardActor || DASHBOARD_USERNAME || 'admin', externalReference, verificationNote.slice(0, 500), claimId],
                (updateError) => {
                    if (updateError) return res.status(500).json({ success: false, error: updateError.message });
                    res.json({
                        success: true,
                        claim: {
                            id: claimId,
                            status: 'verified',
                            attributableAmountTotal: claim.attributable_amount_total,
                            successFeePercent: claim.success_fee_percent,
                        },
                    });
                }
            );
        }
    );
});

app.get('/api/referrals/revenue-share', (_req, res) => {
    db.all(
        `SELECT id, referral_code, role, customer_email, attributable_amount_total, success_fee_percent, success_fee_cents, external_reference, external_verified_at
         FROM referral_claims
         WHERE status = 'verified'
         ORDER BY external_verified_at DESC`,
        [],
        (error, rows) => {
            if (error) return res.status(500).json({ success: false, error: error.message });
            const totals = rows.reduce((aggregate, item) => {
                aggregate.revenueCents += Number(item.attributable_amount_total || 0);
                aggregate.successFeeCents += Number(item.success_fee_cents || 0);
                return aggregate;
            }, { revenueCents: 0, successFeeCents: 0 });
            res.json({ success: true, claims: rows, totals });
        }
    );
});

app.get('/api/policies/owner', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Owner-Policy ist nur im Admin-Bereich sichtbar.' });
    }
    getOwnerAutonomyPolicy((error, row) => {
        if (error) return res.status(500).json({ success: false, error: error.message });
        res.json({ success: true, policy: effectivePolicy(row, null) });
    });
});

function updateOwnerPolicy(req, res) {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Owner-Policy kann nur im Admin-Bereich geändert werden.' });
    }
    const mode = typeof req.body?.mode === 'string' ? req.body.mode : 'approval';
    if (!['manual', 'approval', 'autonomous'].includes(mode)) {
        return res.status(400).json({ success: false, error: 'Ungültiger Modus.' });
    }
    const allowlist = Array.isArray(req.body?.allowlist) ? req.body.allowlist.slice(0, 30) : [];
    const blockedTerms = Array.isArray(req.body?.blockedTerms) ? req.body.blockedTerms.slice(0, 30) : ['spam', 'cold outreach'];
    const values = [
        mode,
        req.body?.requirePostApproval === false ? 0 : 1,
        req.body?.emergencyStop === true ? 1 : 0,
        req.body?.allowExternalContact === true ? 1 : 0,
        req.body?.consentRequired === false ? 0 : 1,
        req.body?.spamGuardEnabled === false ? 0 : 1,
        JSON.stringify(allowlist),
        JSON.stringify(blockedTerms),
        Number.isSafeInteger(req.body?.dailyBudgetCents) ? req.body.dailyBudgetCents : 10_000,
        Number.isSafeInteger(req.body?.monthlyBudgetCents) ? req.body.monthlyBudgetCents : 300_000,
        Number.isSafeInteger(req.body?.paymentCapCents) ? req.body.paymentCapCents : 50_000,
        JSON.stringify(sanitizeMetadata(req.body?.metadata || {})),
    ];
    db.run(
        `INSERT INTO autonomy_policies
            (policy_scope, tenant_id, mode, require_post_approval, emergency_stop, allow_external_contact, consent_required, spam_guard_enabled, allowlist_json, blocked_terms_json, daily_budget_cents, monthly_budget_cents, payment_cap_cents, metadata_json)
         VALUES ('owner', 'owner', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        values,
        (error) => error
            ? res.status(500).json({ success: false, error: error.message })
            : res.status(201).json({ success: true })
    );
}
app.put('/api/policies/owner', updateOwnerPolicy);
app.post('/api/policies/owner', updateOwnerPolicy);

app.get('/api/policies/tenant/:tenantId', (req, res) => {
    getTenantAutonomyPolicy(req.params.tenantId, (error, row) => {
        if (error) return res.status(500).json({ success: false, error: error.message });
        res.json({
            success: true,
            policy: effectivePolicy(row, {
                policyScope: 'tenant',
                tenantId: req.params.tenantId,
                mode: 'manual',
                requirePostApproval: true,
                emergencyStop: false,
                allowExternalContact: false,
                consentRequired: true,
                spamGuardEnabled: true,
                allowlist: [],
                blockedTerms: ['spam', 'cold outreach'],
                dailyBudgetCents: 0,
                monthlyBudgetCents: 0,
                paymentCapCents: 0,
                metadataJson: {},
            }),
        });
    });
});

app.put('/api/policies/tenant/:tenantId', (req, res) => {
    const tenantId = req.params.tenantId.slice(0, 80);
    const mode = typeof req.body?.mode === 'string' ? req.body.mode : 'manual';
    if (!['manual', 'approval', 'autonomous'].includes(mode)) {
        return res.status(400).json({ success: false, error: 'Ungültiger Tenant-Modus.' });
    }
    db.run(
        `INSERT INTO autonomy_policies
            (policy_scope, tenant_id, mode, require_post_approval, emergency_stop, allow_external_contact, consent_required, spam_guard_enabled, allowlist_json, blocked_terms_json, daily_budget_cents, monthly_budget_cents, payment_cap_cents, metadata_json)
         VALUES ('tenant', ?, ?, ?, 0, 0, 1, 1, '[]', '["spam","cold outreach"]', ?, ?, ?, '{}')`,
        [
            tenantId,
            mode,
            mode === 'manual' ? 1 : req.body?.requirePostApproval === true ? 1 : 0,
            Number.isSafeInteger(req.body?.dailyBudgetCents) ? req.body.dailyBudgetCents : 0,
            Number.isSafeInteger(req.body?.monthlyBudgetCents) ? req.body.monthlyBudgetCents : 0,
            Number.isSafeInteger(req.body?.paymentCapCents) ? req.body.paymentCapCents : 0,
        ],
        (error) => error
            ? res.status(500).json({ success: false, error: error.message })
            : res.status(201).json({ success: true })
    );
});

app.post('/api/policies/owner/emergency-stop', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Emergency Stop ist nur im Admin-Bereich erlaubt.' });
    }
    const enabled = req.body?.enabled === true;
    db.run(
        `INSERT INTO autonomy_policies
            (policy_scope, tenant_id, mode, require_post_approval, emergency_stop, allow_external_contact, consent_required, spam_guard_enabled, allowlist_json, blocked_terms_json, daily_budget_cents, monthly_budget_cents, payment_cap_cents, metadata_json)
         SELECT 'owner', tenant_id, mode, require_post_approval, ?, allow_external_contact, consent_required, spam_guard_enabled, allowlist_json, blocked_terms_json, daily_budget_cents, monthly_budget_cents, payment_cap_cents, metadata_json
         FROM autonomy_policies
         WHERE policy_scope = 'owner'
         ORDER BY updated_at DESC
         LIMIT 1`,
        [enabled ? 1 : 0],
        (error) => error
            ? res.status(500).json({ success: false, error: error.message })
            : res.status(201).json({ success: true, emergencyStop: enabled })
    );
});

app.get('/api/onboarding/profiles', (_req, res) => {
    res.json({ success: true, profiles: getIndustryProfiles() });
});

app.post('/api/onboarding/roadmap', (req, res) => {
    try {
        const roadmap = buildOnboardingRoadmap({
            industryId: req.body?.industryId,
            goal: req.body?.goal,
            currentStage: req.body?.currentStage,
        });
        res.json({ success: true, roadmap });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

app.post('/api/revenue/simulate', (req, res) => {
    try {
        res.json({ success: true, simulation: simulateRevenueScenario(req.body || {}) });
    } catch (error) {
        res.status(400).json({ success: false, error: error.message });
    }
});

app.post('/api/marketing/autonomous-draft', (req, res) => {
    const industry = typeof req.body?.industry === 'string' ? req.body.industry.trim() : '';
    const offer = typeof req.body?.offer === 'string' ? req.body.offer.trim() : '';
    const audience = typeof req.body?.audience === 'string' ? req.body.audience.trim() : '';
    const tenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId.trim().slice(0, 80) : 'default';
    const platforms = Array.isArray(req.body?.platforms) && req.body.platforms.length
        ? req.body.platforms.map((item) => String(item))
        : ['LinkedIn'];
    const scheduledFor = typeof req.body?.scheduledFor === 'string' ? req.body.scheduledFor : null;
    const checkoutUrl = typeof req.body?.checkoutUrl === 'string' ? req.body.checkoutUrl.trim() : '';
    let checkoutHostname = '';
    try { checkoutHostname = checkoutUrl ? new URL(checkoutUrl).hostname : ''; } catch {}
    if (checkoutUrl && (!/^https:\/\//.test(checkoutUrl) || !['buy.stripe.com', 'checkout.stripe.com', 'naturvitale.tech'].includes(checkoutHostname))) {
        return res.status(400).json({ success: false, error: 'Checkout-URL ist nicht freigegeben.' });
    }
    if ([industry, offer, audience].some((value) => value.length > 120)) {
        return res.status(400).json({ success: false, error: 'Branche, Angebot und Zielgruppe dürfen jeweils höchstens 120 Zeichen lang sein.' });
    }
    getOwnerAutonomyPolicy((ownerError, ownerRow) => {
        if (ownerError) return res.status(500).json({ success: false, error: ownerError.message });
        getTenantAutonomyPolicy(tenantId, (tenantError, tenantRow) => {
            if (tenantError) return res.status(500).json({ success: false, error: tenantError.message });
            const ownerPolicy = effectivePolicy(ownerRow, null);
            const tenantPolicy = effectivePolicy(tenantRow, {
                mode: 'manual',
                requirePostApproval: true,
                emergencyStop: false,
                spamGuardEnabled: true,
                blockedTerms: ['spam', 'cold outreach'],
            });
            const ownerAutonomousAllowed = Boolean(ownerPolicy
                && ownerPolicy.mode === 'autonomous'
                && !ownerPolicy.emergencyStop
                && ownerPolicy.allowExternalContact
                && ownerPolicy.consentRequired);
            const generated = [];
            const runNext = (index) => {
                if (index >= platforms.length) {
                    return res.status(201).json({ success: true, generated });
                }
                const platform = platforms[index];
                kernel.generateMarketingDraft({ platform, industry, offer, audience, checkoutUrl }, (draftError, queueId) => {
                    if (draftError) return res.status(500).json({ success: false, error: draftError.message });
                    const contentForPolicy = `${industry} ${offer} ${audience}`;
                    const activePolicy = ownerAutonomousAllowed ? ownerPolicy : tenantPolicy;
                    const platformAllowed = !Array.isArray(activePolicy.allowlist) || !activePolicy.allowlist.length
                        || activePolicy.allowlist.map(value => String(value).toLowerCase()).includes(String(platform).toLowerCase());
                    const policyViolation = !platformAllowed
                        ? `Plattform ${platform} ist nicht in der Allowlist.`
                        : violatesPolicy(contentForPolicy, activePolicy);
                    const requireApproval = ownerAutonomousAllowed
                        ? Boolean(ownerPolicy.requirePostApproval) || Boolean(policyViolation)
                        : tenantPolicy.mode !== 'autonomous' || Boolean(tenantPolicy.requirePostApproval) || Boolean(policyViolation);
                    const approvalStatus = requireApproval ? 'pending' : 'approved';
                    const publishStatus = requireApproval ? 'awaiting_approval' : 'ready_for_dispatch';
                    const approvedBy = requireApproval ? null : ownerAutonomousAllowed ? 'owner-standing-policy' : `tenant-policy:${tenantId}`;
                    db.run(
                        `INSERT OR REPLACE INTO marketing_publication_schedule
                            (queue_id, platform, approval_status, approved_by, approved_at, scheduled_for, publish_status, publish_note, updated_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
                        [
                            queueId,
                            platform,
                            approvalStatus,
                            approvedBy,
                            approvedBy ? new Date().toISOString() : null,
                            scheduledFor,
                            publishStatus,
                            policyViolation || null,
                        ],
                        (scheduleError) => {
                            if (scheduleError) return res.status(500).json({ success: false, error: scheduleError.message });
                            db.run(
                                'UPDATE pending_marketing_queue SET status = ? WHERE id = ?',
                                [requireApproval ? 'awaiting_approval' : 'approved_for_dispatch', queueId],
                                (updateError) => {
                                    if (updateError) return res.status(500).json({ success: false, error: updateError.message });
                                    generated.push({
                                        queueId,
                                        platform,
                                        approvalStatus,
                                        publishStatus,
                                        policyMode: ownerAutonomousAllowed ? 'owner-autonomous' : tenantPolicy.mode,
                                        policyViolation,
                                    });
                                    runNext(index + 1);
                                }
                            );
                        }
                    );
                });
            };
            runNext(0);
        });
    });
});

app.get('/api/marketing/schedule', (_req, res) => {
    db.all(
        `SELECT schedule.*, queue.content, queue.status AS queue_status
         FROM marketing_publication_schedule AS schedule
         JOIN pending_marketing_queue AS queue ON queue.id = schedule.queue_id
         ORDER BY schedule.created_at DESC
         LIMIT 100`,
        [],
        (error, rows) => error
            ? res.status(500).json({ success: false, error: error.message })
            : res.json({ success: true, items: rows })
    );
});

app.post('/api/marketing/schedule/:queueId/approve', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Freigaben sind nur im Admin-Bereich möglich.' });
    }
    const queueId = Number(req.params.queueId);
    if (!Number.isSafeInteger(queueId)) return res.status(400).json({ success: false, error: 'Ungültige Queue-ID.' });
    db.run(
        `UPDATE marketing_publication_schedule
         SET approval_status = 'approved', approved_by = ?, approved_at = CURRENT_TIMESTAMP,
             publish_status = 'ready_for_dispatch', updated_at = CURRENT_TIMESTAMP
         WHERE queue_id = ?`,
        [req.dashboardActor || DASHBOARD_USERNAME || 'admin', queueId],
        function onRun(error) {
            if (error) return res.status(500).json({ success: false, error: error.message });
            if (this.changes !== 1) return res.status(404).json({ success: false, error: 'Eintrag nicht gefunden.' });
            db.run('UPDATE pending_marketing_queue SET status = ? WHERE id = ?', ['approved_for_dispatch', queueId], () => {
                res.json({ success: true });
            });
        }
    );
});

app.post('/api/marketing/schedule/:queueId/reject', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Ablehnungen sind nur im Admin-Bereich möglich.' });
    }
    const queueId = Number(req.params.queueId);
    if (!Number.isSafeInteger(queueId)) return res.status(400).json({ success: false, error: 'Ungültige Queue-ID.' });
    db.run(
        `UPDATE marketing_publication_schedule
         SET approval_status = 'rejected', publish_status = 'cancelled', updated_at = CURRENT_TIMESTAMP
         WHERE queue_id = ?`,
        [queueId],
        function onRun(error) {
            if (error) return res.status(500).json({ success: false, error: error.message });
            if (this.changes !== 1) return res.status(404).json({ success: false, error: 'Eintrag nicht gefunden.' });
            db.run('UPDATE pending_marketing_queue SET status = ? WHERE id = ?', ['rejected', queueId], () => {
                res.json({ success: true });
            });
        }
    );
});

app.post('/api/marketing/schedule/:queueId/dispatch', async (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Dispatch ist nur im Admin-Bereich möglich.' });
    }
    const queueId = Number(req.params.queueId);
    if (!Number.isSafeInteger(queueId)) return res.status(400).json({ success: false, error: 'Ungültige Queue-ID.' });
    getOwnerAutonomyPolicy((ownerError, ownerRow) => {
        if (ownerError) return res.status(500).json({ success: false, error: ownerError.message });
        const ownerPolicy = effectivePolicy(ownerRow, null);
        if (!ownerPolicy || ownerPolicy.emergencyStop) {
            return res.status(409).json({ success: false, error: 'Emergency Stop aktiv: kein Dispatch möglich.' });
        }
        db.get(
            `SELECT schedule.*, queue.content, queue.platform
             FROM marketing_publication_schedule AS schedule
             JOIN pending_marketing_queue AS queue ON queue.id = schedule.queue_id
             WHERE schedule.queue_id = ?`,
            [queueId],
            async (lookupError, item) => {
                if (lookupError) return res.status(500).json({ success: false, error: lookupError.message });
                if (!item) return res.status(404).json({ success: false, error: 'Eintrag nicht gefunden.' });
                if (item.approval_status !== 'approved') return res.status(409).json({ success: false, error: 'Nur freigegebene Einträge dürfen dispatcht werden.' });
                if (item.scheduled_for && Date.parse(item.scheduled_for) > Date.now()) return res.status(409).json({ success: false, error: 'Geplanter Zeitpunkt noch nicht erreicht.' });
                try {
                    const internalToken = String(process.env.INTERNAL_AGENT_API_TOKEN || '');
                    if (!internalToken) return res.status(503).json({ success: false, error: 'Interner Publishing-Connector ist nicht konfiguriert.' });
                    const response = await fetch('http://portal:3200/internal/social/owner-publish', {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', 'x-internal-agent-token': internalToken },
                        body: JSON.stringify({ platform: item.platform, content: item.content, scheduledAt: item.scheduled_for, idempotencyKey: `owner-marketing:${item.queue_id}` }),
                        signal: AbortSignal.timeout(30_000),
                    });
                    const result = await response.json().catch(() => ({}));
                    if (!response.ok) return res.status(502).json({ success: false, error: result.error || 'Publishing-Connector fehlgeschlagen.' });
                    db.run(
                        `UPDATE marketing_publication_schedule
                         SET publish_status = 'dispatched', updated_at = CURRENT_TIMESTAMP, publish_note = ?
                         WHERE queue_id = ?`,
                        [`Portal-Post ${result.postId || ''} wurde zur Veröffentlichung übergeben.`, queueId],
                        (updateError) => {
                            if (updateError) return res.status(500).json({ success: false, error: updateError.message });
                            db.run('UPDATE pending_marketing_queue SET status = ? WHERE id = ?', ['dispatched', queueId], () => res.json({ success: true, portalPostId: result.postId }));
                        }
                    );
                } catch (error) {
                    res.status(502).json({ success: false, error: `Publishing-Connector nicht erreichbar: ${error.message}` });
                }
            }
        );
    });
});

app.get('/api/growth/optimization/proposals', (_req, res) => {
    db.all(
        `SELECT id, area, title, hypothesis, change_plan AS changePlan, measurement_plan AS measurementPlan,
                status, test_result_json AS testResultJson, approved_by AS approvedBy, approved_at AS approvedAt,
                applied_at AS appliedAt, created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt
         FROM growth_optimization_proposals
         ORDER BY id DESC
         LIMIT 100`,
        [],
        (error, rows) => error
            ? res.status(500).json({ success: false, error: error.message })
            : res.json({
                success: true,
                proposals: rows.map((row) => ({
                    ...row,
                    testResult: row.testResultJson ? parseJsonOrDefault(row.testResultJson, {}) : null,
                })),
                policy: {
                    note: 'Selbstoptimierung läuft nur über Proposal/Test/Approval. Keine autonome Code-Deployment-Garantie.',
                },
            })
    );
});

app.post('/api/growth/optimization/proposals', (req, res) => {
    const area = typeof req.body?.area === 'string' ? req.body.area : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const hypothesis = typeof req.body?.hypothesis === 'string' ? req.body.hypothesis.trim() : '';
    const changePlan = typeof req.body?.changePlan === 'string' ? req.body.changePlan.trim() : '';
    const measurementPlan = typeof req.body?.measurementPlan === 'string' ? req.body.measurementPlan.trim() : '';
    const createdBy = typeof req.body?.createdBy === 'string' ? req.body.createdBy.trim().slice(0, 120) : 'system';
    if (!['content', 'targeting', 'experiment'].includes(area)) {
        return res.status(400).json({ success: false, error: 'area muss content, targeting oder experiment sein.' });
    }
    if ([title, hypothesis, changePlan, measurementPlan].some((value) => value.length < 10 || value.length > 2000)) {
        return res.status(400).json({ success: false, error: 'title, hypothesis, changePlan und measurementPlan müssen 10 bis 2000 Zeichen lang sein.' });
    }
    db.run(
        `INSERT INTO growth_optimization_proposals
            (area, title, hypothesis, change_plan, measurement_plan, created_by)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [area, title, hypothesis, changePlan, measurementPlan, createdBy],
        function onRun(error) {
            if (error) return res.status(500).json({ success: false, error: error.message });
            res.status(201).json({ success: true, proposalId: this.lastID });
        }
    );
});

app.post('/api/growth/optimization/proposals/:id/test', (req, res) => {
    const proposalId = Number(req.params.id);
    if (!Number.isSafeInteger(proposalId) || proposalId < 1) {
        return res.status(400).json({ success: false, error: 'Ungültige Proposal-ID.' });
    }
    const baseline = Number(req.body?.baselineValue);
    const variant = Number(req.body?.variantValue);
    if (!Number.isFinite(baseline) || !Number.isFinite(variant) || baseline <= 0) {
        return res.status(400).json({ success: false, error: 'baselineValue und variantValue müssen numerisch sein; baselineValue > 0.' });
    }
    const upliftPercent = Number((((variant - baseline) / baseline) * 100).toFixed(2));
    const sampleSize = Number(req.body?.sampleSize);
    const passed = upliftPercent >= Number(req.body?.minUpliftPercent ?? 0) && Number.isFinite(sampleSize) && sampleSize >= 30;
    const result = {
        baselineValue: baseline,
        variantValue: variant,
        upliftPercent,
        sampleSize: Number.isFinite(sampleSize) ? sampleSize : null,
        passed,
        note: 'Automatische Bewertung ersetzt keine fachliche Abnahme.',
    };
    db.run(
        `UPDATE growth_optimization_proposals
         SET status = 'tested', test_result_json = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status IN ('proposed', 'tested')`,
        [JSON.stringify(result), proposalId],
        function onRun(error) {
            if (error) return res.status(500).json({ success: false, error: error.message });
            if (this.changes !== 1) return res.status(409).json({ success: false, error: 'Proposal ist nicht im testbaren Status.' });
            res.json({ success: true, result });
        }
    );
});

app.post('/api/growth/optimization/proposals/:id/approve', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Freigaben sind nur im Admin-Bereich möglich.' });
    }
    const proposalId = Number(req.params.id);
    if (!Number.isSafeInteger(proposalId) || proposalId < 1) {
        return res.status(400).json({ success: false, error: 'Ungültige Proposal-ID.' });
    }
    const decision = req.body?.approve === false ? 'rejected' : 'approved';
    db.run(
        `UPDATE growth_optimization_proposals
         SET status = ?, approved_by = ?, approved_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status IN ('tested', 'approved')`,
        [decision, req.dashboardActor || DASHBOARD_USERNAME || 'admin', proposalId],
        function onRun(error) {
            if (error) return res.status(500).json({ success: false, error: error.message });
            if (this.changes !== 1) return res.status(409).json({ success: false, error: 'Proposal ist nicht freigabefähig.' });
            res.json({ success: true, status: decision });
        }
    );
});

app.post('/api/growth/optimization/proposals/:id/apply', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Apply ist nur im Admin-Bereich möglich.' });
    }
    const proposalId = Number(req.params.id);
    if (!Number.isSafeInteger(proposalId) || proposalId < 1) {
        return res.status(400).json({ success: false, error: 'Ungültige Proposal-ID.' });
    }
    db.run(
        `UPDATE growth_optimization_proposals
         SET status = 'applied', applied_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND status = 'approved'`,
        [proposalId],
        function onRun(error) {
            if (error) return res.status(500).json({ success: false, error: error.message });
            if (this.changes !== 1) return res.status(409).json({ success: false, error: 'Nur freigegebene Proposals können angewendet werden.' });
            kernel.logAudit('GROWTH_OPTIMIZATION_APPLIED', `Proposal ${proposalId} wurde nach Test und Freigabe angewendet.`);
            res.json({ success: true, status: 'applied' });
        }
    );
});

app.get('/api/dashboard-stats', (req, res) => {
    db.get(`SELECT
        (SELECT COUNT(*) FROM pending_missions WHERE status IN ('pending', 'queued', 'running')) AS pendingMissions,
        (SELECT COUNT(*) FROM pending_marketing_queue WHERE status = 'draft') AS marketingDrafts,
        (SELECT COUNT(*) FROM marketing_publication_schedule WHERE approval_status = 'pending') AS pendingMarketingApprovals,
        (SELECT COUNT(*) FROM paid_orders) AS paidOrders,
        (SELECT COUNT(*) FROM paid_orders WHERE fulfillment_status = 'pending') AS pendingFulfillment,
        (SELECT COALESCE(SUM(amount_total), 0) FROM paid_orders) AS revenueCents,
        (SELECT COUNT(*) FROM funnel_events WHERE event_name = 'landing_visit') AS funnelLandingVisits,
        (SELECT COUNT(*) FROM funnel_events WHERE event_name = 'registration') AS funnelRegistrations,
        (SELECT COUNT(*) FROM funnel_events WHERE event_name = 'checkout_started') AS funnelCheckoutStarts,
        (SELECT COUNT(*) FROM funnel_events WHERE event_name = 'activation') AS funnelActivations,
        (SELECT COUNT(*) FROM funnel_events WHERE event_name = 'first_verified_revenue') AS funnelFirstRevenue,
        (SELECT COALESCE(SUM(success_fee_cents), 0) FROM referral_claims WHERE status = 'verified') AS verifiedSuccessFeeCents`,
    [], (err, row) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({
            success: true,
            stats: {
                agentCount: 1,
                pendingMissions: row.pendingMissions,
                marketingDrafts: row.marketingDrafts,
                pendingMarketingApprovals: row.pendingMarketingApprovals,
                paidOrders: row.paidOrders,
                revenueCents: row.revenueCents,
                pendingFulfillment: row.pendingFulfillment,
                funnelLandingVisits: row.funnelLandingVisits,
                funnelRegistrations: row.funnelRegistrations,
                funnelCheckoutStarts: row.funnelCheckoutStarts,
                funnelActivations: row.funnelActivations,
                funnelFirstRevenue: row.funnelFirstRevenue,
                verifiedSuccessFeeCents: row.verifiedSuccessFeeCents,
            }
        });
    });
});

app.get('/api/business-os/audit-map', (_req, res) => {
        res.json({
            success: true,
            generatedAt: new Date().toISOString(),
            map: businessOsAuditMap(),
        });
    });

    app.post('/api/business-os/tenants/:tenantId/business-dna/versions', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            if (!tenantId) return res.status(400).json({ success: false, error: 'tenantId ist ungültig.' });
            const payload = normalizeDnaPayload(req.body?.dna);
            if (!payload) {
                return res.status(400).json({ success: false, error: `dna muss ein JSON-Objekt bis ${MAX_BUSINESS_DNA_BYTES} Bytes sein.` });
            }
            const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
            if (!label || label.length > 120) {
                return res.status(400).json({ success: false, error: 'label muss 1 bis 120 Zeichen lang sein.' });
            }
            const createdBy = (req.dashboardActor || req.body?.createdBy || 'system').toString().slice(0, 120);
            await dbRun('BEGIN IMMEDIATE');
            const latest = await dbGet(
                'SELECT COALESCE(MAX(version_number), 0) AS maxVersion FROM business_dna_versions WHERE tenant_id = ?',
                [tenantId],
            );
            const versionNumber = Number(latest?.maxVersion || 0) + 1;
            const inserted = await dbRun(
                `INSERT INTO business_dna_versions (tenant_id, version_number, label, dna_json, created_by)
                 VALUES (?, ?, ?, ?, ?)`,
                [tenantId, versionNumber, label, JSON.stringify(payload), createdBy],
            );
            await dbRun('COMMIT');
            res.status(201).json({
                success: true,
                businessDnaVersion: {
                    id: inserted.lastID,
                    tenantId,
                    versionNumber,
                    label,
                    dna: payload,
                    createdBy,
                },
            });
        } catch (error) {
            await dbRun('ROLLBACK').catch(() => {});
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/business-dna/versions', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            if (!tenantId) return res.status(400).json({ success: false, error: 'tenantId ist ungültig.' });
            const versions = await dbAll(
                `SELECT id, tenant_id, version_number, label, dna_json, created_by, created_at
                 FROM business_dna_versions
                 WHERE tenant_id = ?
                 ORDER BY version_number DESC
                 LIMIT 30`,
                [tenantId],
            );
            res.json({
                success: true,
                versions: versions.map((item) => ({
                    id: item.id,
                    tenantId: item.tenant_id,
                    versionNumber: item.version_number,
                    label: item.label,
                    dna: parseJsonOrDefault(item.dna_json, {}),
                    createdBy: item.created_by,
                    createdAt: item.created_at,
                })),
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/missions', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.body?.tenantId);
            if (!tenantId) return res.status(400).json({ success: false, error: 'tenantId ist ungültig.' });
            const businessDnaVersionId = Number(req.body?.businessDnaVersionId);
            if (!Number.isSafeInteger(businessDnaVersionId) || businessDnaVersionId < 1) {
                return res.status(400).json({ success: false, error: 'businessDnaVersionId ist ungültig.' });
            }
            const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
            const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : '';
            const safeTaskCommand = normalizeMissionCommand(req.body?.safeTaskCommand);
            if (!title || title.length > 160) return res.status(400).json({ success: false, error: 'title muss 1 bis 160 Zeichen lang sein.' });
            if (!objective || objective.length < 10 || objective.length > 2000) {
                return res.status(400).json({ success: false, error: 'objective muss 10 bis 2000 Zeichen lang sein.' });
            }
            if (!safeTaskCommand || !isSafeTaskCommandAllowed(safeTaskCommand)) {
                return res.status(400).json({ success: false, error: 'safeTaskCommand muss ein erlaubter /local-Befehl sein.' });
            }
            const dnaVersion = await dbGet(
                'SELECT id FROM business_dna_versions WHERE id = ? AND tenant_id = ?',
                [businessDnaVersionId, tenantId],
            );
            if (!dnaVersion) return res.status(404).json({ success: false, error: 'Business-DNA-Version wurde nicht gefunden.' });
            const createdBy = (req.dashboardActor || req.body?.createdBy || 'system').toString().slice(0, 120);
            const inserted = await dbRun(
                `INSERT INTO governed_missions
                    (tenant_id, business_dna_version_id, title, objective, safe_task_command, status, next_action_type, next_action_status, created_by)
                 VALUES (?, ?, ?, ?, ?, 'pending_approval', 'approve_execution', 'pending', ?)`,
                [tenantId, businessDnaVersionId, title, objective, safeTaskCommand, createdBy],
            );
            const mission = await dbGet(
                `SELECT mission.*, 0 AS evidence_count
                 FROM governed_missions AS mission
                 WHERE mission.id = ?`,
                [inserted.lastID],
            );
            res.status(201).json({ success: true, mission: mapGovernedMission(mission) });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/missions', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            if (!tenantId) return res.status(400).json({ success: false, error: 'tenantId ist ungültig.' });
            const missions = await dbAll(
                `SELECT mission.*,
                        (SELECT COUNT(*) FROM mission_evidence_records evidence WHERE evidence.mission_id = mission.id) AS evidence_count
                 FROM governed_missions AS mission
                 WHERE mission.tenant_id = ?
                 ORDER BY mission.id DESC
                 LIMIT 100`,
                [tenantId],
            );
            res.json({ success: true, missions: missions.map(mapGovernedMission) });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/missions/:id/approvals', async (req, res) => {
        if (!isDashboardAuthenticated(req)) {
            return res.status(403).json({ success: false, error: 'Freigaben sind nur im authentifizierten Admin-Bereich verfügbar.' });
        }
        try {
            const missionId = Number(req.params.id);
            if (!Number.isSafeInteger(missionId) || missionId < 1) {
                return res.status(400).json({ success: false, error: 'Ungültige Mission-ID.' });
            }
            const requestedDecision = typeof req.body?.decision === 'string' ? req.body.decision.trim().toLowerCase() : '';
            if (!['approve', 'reject'].includes(requestedDecision)) {
                return res.status(400).json({ success: false, error: 'decision muss approve oder reject sein.' });
            }
            const decision = requestedDecision === 'reject' ? 'rejected' : 'approved';
            const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 500) : '';
            const mission = await dbGet(
                `SELECT mission.*,
                        (SELECT COUNT(*) FROM mission_evidence_records evidence WHERE evidence.mission_id = mission.id) AS evidence_count
                 FROM governed_missions AS mission
                 WHERE mission.id = ?`,
                [missionId],
            );
            if (!mission) return res.status(404).json({ success: false, error: 'Mission wurde nicht gefunden.' });
            if (mission.next_action_status !== 'pending') {
                return res.status(409).json({ success: false, error: 'Für diese Mission liegt keine offene Freigabe vor.' });
            }

            const actor = (req.dashboardActor || DASHBOARD_USERNAME || 'admin').slice(0, 120);
            if (decision === 'approved' && mission.next_action_type === 'approve_completion' && Number(mission.evidence_count || 0) < 1) {
                return res.status(409).json({ success: false, error: 'Mindestens ein Evidence-Eintrag ist für den Abschluss erforderlich.' });
            }

            const nextState = decision === 'rejected'
                ? { status: 'rejected', nextActionType: mission.next_action_type, nextActionStatus: 'rejected', completedAt: false }
                : mission.next_action_type === 'approve_execution'
                    ? { status: 'approved_for_execution', nextActionType: 'approve_execution', nextActionStatus: 'completed', completedAt: false }
                    : mission.next_action_type === 'approve_completion'
                        ? { status: 'completed', nextActionType: 'none', nextActionStatus: 'completed', completedAt: true }
                        : null;
            if (!nextState) return res.status(409).json({ success: false, error: 'Diese Action ist nicht freigabefähig.' });

            await dbRun('BEGIN IMMEDIATE');
            try {
                const updated = await dbRun(
                    `UPDATE governed_missions
                     SET status = ?,
                         next_action_type = ?,
                         next_action_status = ?,
                         completed_at = CASE WHEN ? THEN CURRENT_TIMESTAMP ELSE completed_at END,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = ?
                       AND next_action_type = ?
                       AND next_action_status = 'pending'`,
                    [
                        nextState.status,
                        nextState.nextActionType,
                        nextState.nextActionStatus,
                        nextState.completedAt ? 1 : 0,
                        mission.id,
                        mission.next_action_type,
                    ],
                );
                if (updated.changes !== 1) {
                    await dbRun('ROLLBACK');
                    return res.status(409).json({ success: false, error: 'Für diese Mission liegt keine offene Freigabe mehr vor.' });
                }
                await dbRun(
                    `INSERT INTO mission_action_approvals (mission_id, tenant_id, action_type, decision, note, actor)
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [mission.id, mission.tenant_id, mission.next_action_type, decision, note, actor],
                );
                await dbRun('COMMIT');
            } catch (error) {
                await dbRun('ROLLBACK').catch(() => {});
                throw error;
            }

            return res.json({ success: true, missionId: mission.id, decision, status: nextState.status });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/missions/:id/execute-safe-task', async (req, res) => {
        try {
            const missionId = Number(req.params.id);
            if (!Number.isSafeInteger(missionId) || missionId < 1) {
                return res.status(400).json({ success: false, error: 'Ungültige Mission-ID.' });
            }
            const mission = await dbGet(
                `SELECT *
                 FROM governed_missions
                 WHERE id = ?`,
                [missionId],
            );
            if (!mission) return res.status(404).json({ success: false, error: 'Mission wurde nicht gefunden.' });
            if (mission.status !== 'approved_for_execution' || mission.next_action_type !== 'approve_execution' || mission.next_action_status !== 'completed') {
                return res.status(409).json({ success: false, error: 'Mission ist nicht zur sicheren Ausführung freigegeben.' });
            }
            if (!isSafeTaskCommandAllowed(mission.safe_task_command)) {
                return res.status(400).json({ success: false, error: 'safe_task_command ist nicht sicher/zulässig.' });
            }
            const executionClaim = await dbRun(
                `UPDATE governed_missions
                 SET status = 'running',
                     execution_error = NULL,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?
                   AND status = 'approved_for_execution'
                   AND next_action_type = 'approve_execution'
                   AND next_action_status = 'completed'`,
                [mission.id],
            );
            if (executionClaim.changes !== 1) {
                return res.status(409).json({ success: false, error: 'Mission wurde bereits gestartet oder ist nicht mehr freigegeben.' });
            }
            try {
                const result = await executeLocalTaskCommand(mission.safe_task_command, readWorkspaceRoot());
                await dbRun(
                    `UPDATE governed_missions
                     SET status = 'awaiting_evidence',
                         next_action_type = 'record_evidence',
                         next_action_status = 'pending',
                         execution_result_json = ?,
                         execution_error = NULL,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = ?`,
                    [JSON.stringify(result), mission.id],
                );
                res.json({ success: true, missionId: mission.id, status: 'awaiting_evidence', result });
            } catch (executionError) {
                const message = executionError instanceof Error ? executionError.message : String(executionError);
                await dbRun(
                    `UPDATE governed_missions
                     SET status = 'failed',
                         execution_error = ?,
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = ?`,
                    [message, mission.id],
                );
                const status = executionError instanceof LocalTaskInputError ? 400 : 500;
                res.status(status).json({ success: false, error: message });
            }
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/missions/:id/evidence', async (req, res) => {
        try {
            const missionId = Number(req.params.id);
            if (!Number.isSafeInteger(missionId) || missionId < 1) {
                return res.status(400).json({ success: false, error: 'Ungültige Mission-ID.' });
            }
            const mission = await dbGet('SELECT * FROM governed_missions WHERE id = ?', [missionId]);
            if (!mission) return res.status(404).json({ success: false, error: 'Mission wurde nicht gefunden.' });
            if (!['awaiting_evidence', 'awaiting_completion_approval'].includes(mission.status)) {
                return res.status(409).json({ success: false, error: 'Mission erwartet derzeit keine Evidence-Einträge.' });
            }
            const evidenceType = typeof req.body?.evidenceType === 'string' ? req.body.evidenceType.trim() : '';
            const summary = typeof req.body?.summary === 'string' ? req.body.summary.trim() : '';
            if (!/^[a-z0-9][a-z0-9_-]{1,39}$/i.test(evidenceType)) {
                return res.status(400).json({ success: false, error: 'evidenceType ist ungültig.' });
            }
            if (!summary || summary.length > 1000) {
                return res.status(400).json({ success: false, error: 'summary muss 1 bis 1000 Zeichen lang sein.' });
            }
            const payload = normalizeDnaPayload(req.body?.payload || {});
            if (payload == null) {
                return res.status(400).json({ success: false, error: `payload muss ein JSON-Objekt bis ${MAX_BUSINESS_DNA_BYTES} Bytes sein.` });
            }
            const createdBy = (req.dashboardActor || req.body?.createdBy || 'system').toString().slice(0, 120);
            const inserted = await dbRun(
                `INSERT INTO mission_evidence_records
                    (mission_id, tenant_id, evidence_type, summary, payload_json, created_by)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [mission.id, mission.tenant_id, evidenceType, summary, JSON.stringify(payload), createdBy],
            );
            await dbRun(
                `UPDATE governed_missions
                 SET status = 'awaiting_completion_approval',
                     next_action_type = 'approve_completion',
                     next_action_status = 'pending',
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [mission.id],
            );
            res.status(201).json({ success: true, missionId: mission.id, evidenceId: inserted.lastID, nextActionType: 'approve_completion' });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/missions/:id/evidence', async (req, res) => {
        try {
            const missionId = Number(req.params.id);
            if (!Number.isSafeInteger(missionId) || missionId < 1) {
                return res.status(400).json({ success: false, error: 'Ungültige Mission-ID.' });
            }
            const evidence = await dbAll(
                `SELECT id, mission_id, tenant_id, evidence_type, summary, payload_json, created_by, created_at
                 FROM mission_evidence_records
                 WHERE mission_id = ?
                 ORDER BY id DESC`,
                [missionId],
            );
            res.json({
                success: true,
                evidence: evidence.map((item) => ({
                    id: item.id,
                    missionId: item.mission_id,
                    tenantId: item.tenant_id,
                    evidenceType: item.evidence_type,
                    summary: item.summary,
                    payload: parseJsonOrDefault(item.payload_json, {}),
                    createdBy: item.created_by,
                    createdAt: item.created_at,
                })),
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/test-company/bootstrap', async (req, res) => {
        try {
            const tenantId = 'natur-vitale-test-company';
            const actor = (req.dashboardActor || req.body?.createdBy || 'system').toString().slice(0, 120);
            await dbRun('BEGIN IMMEDIATE');
            let dnaVersion = await dbGet(
                `SELECT id, tenant_id, version_number, label, dna_json, created_by, created_at
                 FROM business_dna_versions
                 WHERE tenant_id = ?
                 ORDER BY version_number DESC
                 LIMIT 1`,
                [tenantId],
            );
            if (!dnaVersion) {
                const dnaSeed = {
                    businessModel: 'B2B service + recurring growth support',
                    promise: 'Keine Umsatzgarantie; evidenzbasierte operative Verbesserung.',
                    constraints: ['Keine irreversiblen Aktionen ohne Freigabe', 'Keine Zahlungs-/Vertragsausführung ohne Freigabe', 'Evidence-Pflicht für Abschluss'],
                    demandValidation: ['Lead-Hypothese', 'Aktivierungsmetrik', 'Erstumsatznachweis extern verifiziert'],
                    missionTemplate: 'Lokal deterministische Analyse- und Entwurfsaufgaben',
                };
                const insertedDna = await dbRun(
                    `INSERT INTO business_dna_versions (tenant_id, version_number, label, dna_json, created_by)
                     VALUES (?, 1, 'Phase1-Test-Baseline', ?, ?)`,
                    [tenantId, JSON.stringify(dnaSeed), actor],
                );
                dnaVersion = await dbGet(
                    `SELECT id, tenant_id, version_number, label, dna_json, created_by, created_at
                     FROM business_dna_versions WHERE id = ?`,
                    [insertedDna.lastID],
                );
            }
            let mission = await dbGet(
                `SELECT *
                 FROM governed_missions
                 WHERE tenant_id = ?
                 ORDER BY id DESC
                 LIMIT 1`,
                [tenantId],
            );
            if (!mission || mission.status === 'completed' || mission.status === 'failed' || mission.status === 'rejected') {
                const insertedMission = await dbRun(
                    `INSERT INTO governed_missions
                        (tenant_id, business_dna_version_id, title, objective, safe_task_command, status, next_action_type, next_action_status, created_by)
                     VALUES (?, ?, ?, ?, ?, 'pending_approval', 'approve_execution', 'pending', ?)`,
                    [
                        tenantId,
                        dnaVersion.id,
                        'Demand-Validation Sprint',
                        'Erzeuge einen reproduzierbaren lokalen Entwicklungsentwurf zur Demand-Validation ohne externe Nebenwirkungen.',
                        '/local draft development -- Demand-Validation für Natur Vitale Test Company',
                        actor,
                    ],
                );
                mission = await dbGet('SELECT * FROM governed_missions WHERE id = ?', [insertedMission.lastID]);
            }
            await dbRun('COMMIT');
            res.status(201).json({
                success: true,
                tenantId,
                businessDnaVersion: {
                    id: dnaVersion.id,
                    versionNumber: dnaVersion.version_number,
                    label: dnaVersion.label,
                    dna: parseJsonOrDefault(dnaVersion.dna_json, {}),
                },
                mission: {
                    id: mission.id,
                    status: mission.status,
                    nextActionType: mission.next_action_type,
                    nextActionStatus: mission.next_action_status,
                },
                nextSteps: [
                    '1) POST /api/business-os/missions/:id/approvals mit decision=approve',
                    '2) POST /api/business-os/missions/:id/execute-safe-task',
                    '3) POST /api/business-os/missions/:id/evidence',
                    '4) POST /api/business-os/missions/:id/approvals mit decision=approve',
                ],
            });
        } catch (error) {
            await dbRun('ROLLBACK').catch(() => {});
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/users/:userId/policies/integrations', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const policy = await getBusinessOsUserPolicy(tenantId, userId);
            res.json({ success: true, policy });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.put('/api/business-os/tenants/:tenantId/users/:userId/policies/integrations', async (req, res) => {
        if (!isDashboardAuthenticated(req)) {
            return res.status(403).json({ success: false, error: 'Policy-Änderungen sind nur im authentifizierten Admin-Bereich verfügbar.' });
        }
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const updatedBy = (req.dashboardActor || DASHBOARD_USERNAME || 'admin').slice(0, 120);
            await dbRun(
                `INSERT INTO business_os_user_policies
                    (tenant_id, user_id, require_explicit_consent, require_sensitive_approval, allow_outbound_email, allow_contract_actions, allow_payment_actions, allow_publishing_actions, updated_by, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT(tenant_id, user_id)
                 DO UPDATE SET
                    require_explicit_consent = excluded.require_explicit_consent,
                    require_sensitive_approval = excluded.require_sensitive_approval,
                    allow_outbound_email = excluded.allow_outbound_email,
                    allow_contract_actions = excluded.allow_contract_actions,
                    allow_payment_actions = excluded.allow_payment_actions,
                    allow_publishing_actions = excluded.allow_publishing_actions,
                    updated_by = excluded.updated_by,
                    updated_at = CURRENT_TIMESTAMP`,
                [
                    tenantId,
                    userId,
                    req.body?.requireExplicitConsent === false ? 0 : 1,
                    req.body?.requireSensitiveApproval === false ? 0 : 1,
                    req.body?.allowOutboundEmail === true ? 1 : 0,
                    req.body?.allowContractActions === true ? 1 : 0,
                    req.body?.allowPaymentActions === true ? 1 : 0,
                    req.body?.allowPublishingActions === true ? 1 : 0,
                    updatedBy,
                ],
            );
            const policy = await getBusinessOsUserPolicy(tenantId, userId);
            res.status(201).json({ success: true, policy });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/users/:userId/operating-plan', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const plan = await getOperatingPlan(tenantId, userId);
            res.json({ success: true, plan });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.put('/api/business-os/tenants/:tenantId/users/:userId/operating-plan', async (req, res) => {
        if (!isDashboardAuthenticated(req)) {
            return res.status(403).json({ success: false, error: 'Operating-Plan-Änderungen sind nur im Admin-Bereich verfügbar.' });
        }
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const goals = normalizeStringList(req.body?.goals, 16, 280);
            const kpis = normalizeStringList(req.body?.kpis, 16, 280);
            const constraints = normalizeStringList(req.body?.constraints, 20, 320);
            const autonomyLevel = typeof req.body?.autonomyLevel === 'string' ? req.body.autonomyLevel.trim() : 'manual';
            const status = typeof req.body?.status === 'string' ? req.body.status.trim() : 'active';
            const perDayRunLimit = Number(req.body?.perDayRunLimit);
            const minimumIntervalMinutes = Number(req.body?.minimumIntervalMinutes);
            if (!['manual', 'assist', 'autonomous'].includes(autonomyLevel)) {
                return res.status(400).json({ success: false, error: 'autonomyLevel muss manual, assist oder autonomous sein.' });
            }
            if (!['active', 'paused', 'stopped'].includes(status)) {
                return res.status(400).json({ success: false, error: 'status muss active, paused oder stopped sein.' });
            }
            if (!Number.isInteger(perDayRunLimit) || perDayRunLimit < 1 || perDayRunLimit > 96) {
                return res.status(400).json({ success: false, error: 'perDayRunLimit muss zwischen 1 und 96 liegen.' });
            }
            if (!Number.isInteger(minimumIntervalMinutes) || minimumIntervalMinutes < 5 || minimumIntervalMinutes > 10_080) {
                return res.status(400).json({ success: false, error: 'minimumIntervalMinutes muss zwischen 5 und 10080 liegen.' });
            }
            const updatedBy = (req.dashboardActor || DASHBOARD_USERNAME || 'admin').slice(0, 120);
            await dbRun(
                `INSERT INTO business_os_operating_plans
                    (tenant_id, user_id, goals_json, kpis_json, constraints_json, autonomy_level, per_day_run_limit, minimum_interval_minutes, status, updated_by, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT(tenant_id, user_id)
                 DO UPDATE SET
                    goals_json = excluded.goals_json,
                    kpis_json = excluded.kpis_json,
                    constraints_json = excluded.constraints_json,
                    autonomy_level = excluded.autonomy_level,
                    per_day_run_limit = excluded.per_day_run_limit,
                    minimum_interval_minutes = excluded.minimum_interval_minutes,
                    status = excluded.status,
                    updated_by = excluded.updated_by,
                    updated_at = CURRENT_TIMESTAMP`,
                [
                    tenantId,
                    userId,
                    JSON.stringify(goals),
                    JSON.stringify(kpis),
                    JSON.stringify(constraints),
                    autonomyLevel,
                    perDayRunLimit,
                    minimumIntervalMinutes,
                    status,
                    updatedBy,
                ],
            );
            const plan = await getOperatingPlan(tenantId, userId);
            res.status(201).json({ success: true, plan });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/users/:userId/playbooks', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const playbooks = await dbAll(
                `SELECT *
                 FROM business_os_playbooks
                 WHERE tenant_id = ? AND user_id = ?
                 ORDER BY id DESC
                 LIMIT 100`,
                [tenantId, userId],
            );
            const runs = await dbAll(
                `SELECT *
                 FROM business_os_playbook_runs
                 WHERE tenant_id = ? AND user_id = ?
                 ORDER BY id DESC
                 LIMIT 50`,
                [tenantId, userId],
            );
            const recommendations = await dbAll(
                `SELECT *
                 FROM business_os_optimization_recommendations
                 WHERE tenant_id = ? AND user_id = ?
                 ORDER BY id DESC
                 LIMIT 30`,
                [tenantId, userId],
            );
            const alerts = await dbAll(
                `SELECT *
                 FROM business_os_playbook_alerts
                 WHERE tenant_id = ? AND user_id = ?
                 ORDER BY id DESC
                 LIMIT 30`,
                [tenantId, userId],
            );
            res.json({
                success: true,
                playbooks: playbooks.map(mapPlaybook),
                runs: runs.map(mapPlaybookRun),
                recommendations: recommendations.map(mapOptimizationRecommendation),
                alerts: alerts.map((row) => ({
                    id: row.id,
                    tenantId: row.tenant_id,
                    userId: row.user_id,
                    playbookId: row.playbook_id,
                    runId: row.run_id,
                    severity: row.severity,
                    message: row.message,
                    status: row.status,
                    metadata: parseJsonOrDefault(row.metadata_json, {}),
                    createdAt: row.created_at,
                    acknowledgedAt: row.acknowledged_at,
                })),
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/tenants/:tenantId/users/:userId/playbooks', async (req, res) => {
        if (!isDashboardAuthenticated(req)) {
            return res.status(403).json({ success: false, error: 'Playbook-Änderungen sind nur im Admin-Bereich verfügbar.' });
        }
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const plan = await getOperatingPlan(tenantId, userId);
            const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
            const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
            const intervalMinutesInput = Number(req.body?.intervalMinutes);
            const intervalMinutes = Math.max(
                Number(plan.minimumIntervalMinutes || 60),
                Number.isInteger(intervalMinutesInput) ? intervalMinutesInput : Number(plan.minimumIntervalMinutes || 60),
            );
            if (!name || name.length > 180) return res.status(400).json({ success: false, error: 'name muss 1 bis 180 Zeichen lang sein.' });
            if (description.length > 1200) return res.status(400).json({ success: false, error: 'description darf maximal 1200 Zeichen lang sein.' });
            if (!Number.isInteger(intervalMinutes) || intervalMinutes < 5 || intervalMinutes > 10_080) {
                return res.status(400).json({ success: false, error: 'intervalMinutes muss zwischen 5 und 10080 liegen.' });
            }
            const operations = normalizePlaybookOperations(req.body?.operations);
            const createdBy = (req.dashboardActor || DASHBOARD_USERNAME || 'admin').slice(0, 120);
            const inserted = await dbRun(
                `INSERT INTO business_os_playbooks
                    (tenant_id, user_id, operating_plan_tenant_id, operating_plan_user_id, name, description, status, governed, stop_on_failure, require_evidence, interval_minutes, operations_json, next_run_at, created_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
                [
                    tenantId,
                    userId,
                    tenantId,
                    userId,
                    name,
                    description,
                    req.body?.status === 'paused' ? 'paused' : 'active',
                    req.body?.stopOnFailure === false ? 0 : 1,
                    req.body?.requireEvidence === false ? 0 : 1,
                    intervalMinutes,
                    JSON.stringify(operations),
                    nextSqliteDateMinutes(intervalMinutes),
                    createdBy,
                ],
            );
            const playbook = await dbGet('SELECT * FROM business_os_playbooks WHERE id = ?', [inserted.lastID]);
            res.status(201).json({ success: true, playbook: mapPlaybook(playbook) });
        } catch (error) {
            if (String(error.message || '').includes('operations muss')) {
                return res.status(400).json({ success: false, error: error.message });
            }
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/playbooks/:id/status', async (req, res) => {
        if (!isDashboardAuthenticated(req)) {
            return res.status(403).json({ success: false, error: 'Playbook-Status ist nur im Admin-Bereich änderbar.' });
        }
        try {
            const playbookId = Number(req.params.id);
            if (!Number.isSafeInteger(playbookId) || playbookId < 1) {
                return res.status(400).json({ success: false, error: 'Ungültige Playbook-ID.' });
            }
            const status = typeof req.body?.status === 'string' ? req.body.status.trim() : '';
            if (!['active', 'paused', 'stopped'].includes(status)) {
                return res.status(400).json({ success: false, error: 'status muss active, paused oder stopped sein.' });
            }
            const updated = await dbRun(
                `UPDATE business_os_playbooks
                 SET status = ?,
                     last_error = CASE WHEN ? = 'active' THEN NULL ELSE last_error END,
                     next_run_at = CASE WHEN ? = 'active' THEN ? ELSE next_run_at END,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [status, status, status, nextSqliteDateMinutes(1), playbookId],
            );
            if (updated.changes !== 1) return res.status(404).json({ success: false, error: 'Playbook wurde nicht gefunden.' });
            const playbook = await dbGet('SELECT * FROM business_os_playbooks WHERE id = ?', [playbookId]);
            res.json({ success: true, playbook: mapPlaybook(playbook) });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/playbooks/:id/run', async (req, res) => {
        if (!isDashboardAuthenticated(req)) {
            return res.status(403).json({ success: false, error: 'Manuelle Playbook-Runs sind nur im Admin-Bereich verfügbar.' });
        }
        try {
            const playbookId = Number(req.params.id);
            if (!Number.isSafeInteger(playbookId) || playbookId < 1) {
                return res.status(400).json({ success: false, error: 'Ungültige Playbook-ID.' });
            }
            const playbook = await dbGet('SELECT * FROM business_os_playbooks WHERE id = ?', [playbookId]);
            if (!playbook) return res.status(404).json({ success: false, error: 'Playbook wurde nicht gefunden.' });
            if (playbook.status === 'stopped') {
                return res.status(409).json({ success: false, error: 'Gestoppte Playbooks müssen zuerst reaktiviert werden.' });
            }
            const result = await runBusinessOsPlaybook(playbookId, 'manual');
            const run = result.runId
                ? await dbGet('SELECT * FROM business_os_playbook_runs WHERE id = ?', [result.runId])
                : null;
            res.status(201).json({
                success: true,
                result: {
                    ...result,
                    run: run ? mapPlaybookRun(run) : null,
                },
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/playbook-alerts/:id/ack', async (req, res) => {
        if (!isDashboardAuthenticated(req)) {
            return res.status(403).json({ success: false, error: 'Alert-Acknowledge ist nur im Admin-Bereich verfügbar.' });
        }
        try {
            const alertId = Number(req.params.id);
            if (!Number.isSafeInteger(alertId) || alertId < 1) {
                return res.status(400).json({ success: false, error: 'Ungültige Alert-ID.' });
            }
            const updated = await dbRun(
                `UPDATE business_os_playbook_alerts
                 SET status = 'acknowledged',
                     acknowledged_at = CURRENT_TIMESTAMP
                 WHERE id = ? AND status = 'open'`,
                [alertId],
            );
            if (updated.changes !== 1) return res.status(404).json({ success: false, error: 'Alert wurde nicht gefunden oder ist bereits bestätigt.' });
            res.json({ success: true, alertId, status: 'acknowledged' });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/users/:userId/playbooks/analytics', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const runSummary = await dbGet(
                `SELECT COUNT(*) AS total_runs,
                        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_runs,
                        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_runs,
                        SUM(CASE WHEN status = 'stopped' THEN 1 ELSE 0 END) AS stopped_runs,
                        SUM(CASE WHEN evidence_satisfied = 1 THEN 1 ELSE 0 END) AS evidence_runs
                 FROM business_os_playbook_runs
                 WHERE tenant_id = ? AND user_id = ?`,
                [tenantId, userId],
            );
            const topFailures = await dbAll(
                `SELECT error_message, COUNT(*) AS count
                 FROM business_os_playbook_runs
                 WHERE tenant_id = ? AND user_id = ? AND status IN ('failed', 'stopped') AND error_message IS NOT NULL
                 GROUP BY error_message
                 ORDER BY count DESC
                 LIMIT 5`,
                [tenantId, userId],
            );
            const recommendations = await dbAll(
                `SELECT *
                 FROM business_os_optimization_recommendations
                 WHERE tenant_id = ? AND user_id = ? AND status = 'open'
                 ORDER BY id DESC
                 LIMIT 10`,
                [tenantId, userId],
            );
            res.json({
                success: true,
                schemaMigrationVersion: BUSINESS_OS_SCHEMA_VERSION,
                summary: {
                    totalRuns: Number(runSummary?.total_runs || 0),
                    completedRuns: Number(runSummary?.completed_runs || 0),
                    failedRuns: Number(runSummary?.failed_runs || 0),
                    stoppedRuns: Number(runSummary?.stopped_runs || 0),
                    evidenceCoverage: Number(runSummary?.total_runs || 0) > 0
                        ? Number(((Number(runSummary?.evidence_runs || 0) / Number(runSummary.total_runs)) * 100).toFixed(2))
                        : 0,
                },
                topFailures: topFailures.map((item) => ({
                    errorMessage: item.error_message,
                    count: Number(item.count || 0),
                })),
                recommendations: recommendations.map(mapOptimizationRecommendation),
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/users/:userId/integrations/connections', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const rows = await dbAll(
                `SELECT *
                 FROM integration_connections
                 WHERE tenant_id = ? AND user_id = ?
                 ORDER BY provider ASC`,
                [tenantId, userId],
            );
            res.json({
                success: true,
                migrationVersion: BUSINESS_OS_SCHEMA_VERSION,
                schemaMigrationVersion: BUSINESS_OS_SCHEMA_VERSION,
                connections: rows.map(mapIntegrationConnection),
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/tenants/:tenantId/users/:userId/integrations/connections', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const provider = normalizeIntegrationProvider(req.body?.provider);
            if (!provider) return res.status(400).json({ success: false, error: `provider muss einer der Werte ${INTEGRATION_PROVIDERS.join(', ')} sein.` });
            const status = ['inactive', 'active', 'error', 'disabled'].includes(req.body?.status) ? req.body.status : 'inactive';
            const config = normalizeIntegrationConfig(req.body?.config || {});
            if (typeof config.webhookKey === 'string' && config.webhookKey.trim()) {
                config.webhookKeyHash = hashValue(config.webhookKey.trim());
                delete config.webhookKey;
            }
            const secretInput = normalizeIntegrationSecretInput(req.body?.secret);
            const encrypted = secretInput ? encryptIntegrationSecret(secretInput) : null;
            const createdBy = (req.dashboardActor || req.body?.createdBy || 'system').toString().slice(0, 120);
            await dbRun(
                `INSERT INTO integration_connections
                    (tenant_id, user_id, provider, status, config_json, secret_ciphertext, secret_nonce, created_by, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT(tenant_id, user_id, provider)
                 DO UPDATE SET
                    status = excluded.status,
                    config_json = excluded.config_json,
                    secret_ciphertext = COALESCE(excluded.secret_ciphertext, integration_connections.secret_ciphertext),
                    secret_nonce = COALESCE(excluded.secret_nonce, integration_connections.secret_nonce),
                    created_by = excluded.created_by,
                    updated_at = CURRENT_TIMESTAMP`,
                [
                    tenantId,
                    userId,
                    provider,
                    status,
                    JSON.stringify(config),
                    encrypted?.ciphertext || null,
                    encrypted?.nonce || null,
                    createdBy,
                ],
            );
            const row = await dbGet(
                `SELECT *
                 FROM integration_connections
                 WHERE tenant_id = ? AND user_id = ? AND provider = ?`,
                [tenantId, userId, provider],
            );
            res.status(201).json({ success: true, connection: mapIntegrationConnection(row) });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/tenants/:tenantId/users/:userId/integrations/events', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const provider = normalizeIntegrationProvider(req.body?.provider);
            if (!provider) return res.status(400).json({ success: false, error: 'provider ist ungültig.' });
            const connection = await dbGet(
                `SELECT *
                 FROM integration_connections
                 WHERE tenant_id = ? AND user_id = ? AND provider = ?`,
                [tenantId, userId, provider],
            );
            if (!connection) return res.status(404).json({ success: false, error: 'Integration-Connection wurde nicht gefunden.' });
            if (connection.status === 'disabled') return res.status(409).json({ success: false, error: 'Integration ist deaktiviert.' });
            const payload = req.body?.payload && typeof req.body.payload === 'object' && !Array.isArray(req.body.payload)
                ? req.body.payload
                : {};
            const normalized = integrationEventFromPayload(provider, payload);
            const created = await createIntegrationEvent({
                connection,
                tenantId,
                userId,
                provider,
                sourceEventId: normalized.sourceEventId,
                eventType: normalized.eventType,
                payload,
            });
            if (created.duplicate) {
                return res.status(202).json({
                    success: true,
                    duplicate: true,
                    eventId: created.id,
                    status: 'duplicate',
                    message: 'Event wurde bereits verarbeitet.',
                });
            }
            const processed = await processIntegrationEventRecord(created.id);
            res.status(201).json({ success: true, duplicate: false, eventId: created.id, ...processed });
        } catch (error) {
            if (Number(error?.statusCode) >= 400) {
                return res.status(Number(error.statusCode)).json({ success: false, error: error.message });
            }
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/integrations/webhooks/:provider/:tenantId/:userId', async (req, res) => {
        try {
            const provider = normalizeIntegrationProvider(req.params.provider);
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!provider || !tenantId || !userId) return res.status(400).json({ success: false, error: 'provider, tenantId oder userId ist ungültig.' });
            const connection = await dbGet(
                `SELECT *
                 FROM integration_connections
                 WHERE tenant_id = ? AND user_id = ? AND provider = ?`,
                [tenantId, userId, provider],
            );
            if (!connection) return res.status(404).json({ success: false, error: 'Webhook-Connection wurde nicht gefunden.' });
            if (connection.status !== 'active') return res.status(409).json({ success: false, error: 'Webhook-Connection ist nicht aktiv.' });
            const config = parseJsonObjectOrEmpty(connection.config_json);
            const suppliedWebhookKey = String(req.get('x-business-os-webhook-key') || '').trim();
            if (config.webhookKeyHash && hashValue(suppliedWebhookKey) !== String(config.webhookKeyHash)) {
                return res.status(403).json({ success: false, error: 'Webhook-Key ist ungültig.' });
            }
            const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const normalized = integrationEventFromPayload(provider, payload);
            const created = await createIntegrationEvent({
                connection,
                tenantId,
                userId,
                provider,
                sourceEventId: normalized.sourceEventId,
                eventType: normalized.eventType,
                payload,
            });
            if (created.duplicate) {
                return res.status(202).json({ success: true, duplicate: true, eventId: created.id, status: 'duplicate' });
            }
            const processed = await processIntegrationEventRecord(created.id);
            res.status(201).json({ success: true, duplicate: false, eventId: created.id, ...processed });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/business-os/tenants/:tenantId/integrations/health', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            if (!tenantId) return res.status(400).json({ success: false, error: 'tenantId ist ungültig.' });
            const connectionRows = await dbAll(
                `SELECT provider, status, COUNT(*) AS count
                 FROM integration_connections
                 WHERE tenant_id = ?
                 GROUP BY provider, status`,
                [tenantId],
            );
            const eventRows = await dbAll(
                `SELECT status, direction, COUNT(*) AS count
                 FROM integration_events
                 WHERE tenant_id = ?
                   AND received_at >= datetime('now', '-7 day')
                 GROUP BY status, direction`,
                [tenantId],
            );
            const revenue = await dbGet(
                `SELECT COALESCE(SUM(amount_cents), 0) AS revenue_cents,
                        COUNT(*) AS attribution_count
                 FROM business_revenue_attributions
                 WHERE tenant_id = ?`,
                [tenantId],
            );
            const outcomes = await dbGet(
                `SELECT COUNT(*) AS outcome_count
                 FROM business_experiment_outcomes
                 WHERE tenant_id = ?`,
                [tenantId],
            );
            const evidence = await dbGet(
                `SELECT COUNT(*) AS evidence_count
                 FROM mission_evidence_records
                 WHERE tenant_id = ? AND evidence_type LIKE 'external-%'`,
                [tenantId],
            );
            const policyDefaults = await dbGet(
                `SELECT COUNT(*) AS customized_count
                 FROM business_os_user_policies
                 WHERE tenant_id = ?`,
                [tenantId],
            );
            res.json({
                success: true,
                tenantId,
                schemaMigrationVersion: BUSINESS_OS_SCHEMA_VERSION,
                adapters: {
                    generic_webhook: { supported: true, configured: true },
                    stripe: { supported: true, configured: Boolean(stripe) && /^whsec_[A-Za-z0-9]+$/.test(process.env.STRIPE_WEBHOOK_SECRET || '') },
                    crm: { supported: true, configured: Boolean(process.env.CRM_WEBHOOK_SHARED_SECRET || process.env.CRM_API_KEY) },
                    outbound_email: {
                        supported: true,
                        configured: Boolean(process.env.BREVO_API_KEY && process.env.SENDER_EMAIL && process.env.SENDER_NAME),
                    },
                },
                connections: connectionRows,
                events7d: eventRows,
                conversions: {
                    externalEvidenceCount: Number(evidence?.evidence_count || 0),
                    experimentOutcomeCount: Number(outcomes?.outcome_count || 0),
                    revenueAttributionCount: Number(revenue?.attribution_count || 0),
                    revenueCents: Number(revenue?.revenue_cents || 0),
                },
                policyDefaults: {
                    requireExplicitConsent: true,
                    requireSensitiveApproval: true,
                    customizedUserPolicies: Number(policyDefaults?.customized_count || 0),
                },
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.post('/api/business-os/tenants/:tenantId/users/:userId/integrations/outbound-actions', async (req, res) => {
        try {
            const tenantId = normalizeTenantId(req.params.tenantId);
            const userId = normalizeBusinessOsUserId(req.params.userId);
            if (!tenantId || !userId) return res.status(400).json({ success: false, error: 'tenantId oder userId ist ungültig.' });
            const provider = normalizeIntegrationProvider(req.body?.provider);
            const actionType = typeof req.body?.actionType === 'string' ? req.body.actionType.trim().toLowerCase() : '';
            if (!provider) return res.status(400).json({ success: false, error: 'provider ist ungültig.' });
            if (!actionType) return res.status(400).json({ success: false, error: 'actionType ist erforderlich.' });
            if (FORBIDDEN_DIRECT_ACTION_TYPES.has(actionType) || actionType.includes('shell') || actionType.includes('browser')) {
                return res.status(400).json({ success: false, error: 'Direkte Shell- oder Browser-Aktionen sind nicht zulässig.' });
            }
            if (!OUTBOUND_ACTION_ALLOWLIST.has(actionType)) {
                return res.status(400).json({ success: false, error: `actionType muss in der Allowlist sein: ${Array.from(OUTBOUND_ACTION_ALLOWLIST).join(', ')}` });
            }
            if (await isBusinessOsEmergencyStopActive(tenantId)) {
                return res.status(409).json({ success: false, error: 'Emergency Stop ist aktiv; Outbound-Aktionen sind blockiert.' });
            }
            const policy = await getBusinessOsUserPolicy(tenantId, userId);
            if (policy.requireExplicitConsent && req.body?.consentGranted !== true) {
                return res.status(409).json({ success: false, error: 'Explizite Zustimmung ist erforderlich.' });
            }
            const sensitiveAction = SENSITIVE_OUTBOUND_ACTIONS.has(actionType);
            if (provider === 'outbound_email' && !policy.allowOutboundEmail) {
                return res.status(409).json({ success: false, error: 'Outbound-E-Mail ist für diesen Benutzer standardmäßig deaktiviert.' });
            }
            if (actionType === 'contract' && !policy.allowContractActions) {
                return res.status(409).json({ success: false, error: 'Vertragsaktionen sind ohne explizite Policy-Freigabe blockiert.' });
            }
            if (actionType === 'payment' && !policy.allowPaymentActions) {
                return res.status(409).json({ success: false, error: 'Zahlungsaktionen sind ohne explizite Policy-Freigabe blockiert.' });
            }
            if (actionType === 'publishing' && !policy.allowPublishingActions) {
                return res.status(409).json({ success: false, error: 'Publishing-Aktionen sind ohne explizite Policy-Freigabe blockiert.' });
            }
            if (sensitiveAction && policy.requireSensitiveApproval && !isDashboardAuthenticated(req)) {
                return res.status(403).json({ success: false, error: 'Sensitive Aktionen erfordern eine authentifizierte Admin-Freigabe.' });
            }
            const connection = await dbGet(
                `SELECT *
                 FROM integration_connections
                 WHERE tenant_id = ? AND user_id = ? AND provider = ?`,
                [tenantId, userId, provider],
            );
            if (!connection) return res.status(404).json({ success: false, error: 'Integration-Connection wurde nicht gefunden.' });

            const outboundPayload = {
                actionType,
                consentGranted: req.body?.consentGranted === true,
                approvedBy: req.dashboardActor || req.body?.approvedBy || null,
                payload: sanitizeMetadata(req.body?.payload || {}),
            };
            const created = await createIntegrationEvent({
                connection,
                tenantId,
                userId,
                provider,
                sourceEventId: `outbound-${randomUUID()}`,
                eventType: `outbound.${actionType}`,
                direction: 'outbound',
                payload: outboundPayload,
            });
            await dbRun(
                `UPDATE integration_events
                 SET status = 'blocked',
                     processing_note = ?,
                     processed_at = CURRENT_TIMESTAMP,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                ['Automatische Ausführung ist deaktiviert; Aktion erfordert manuelle, explizite Durchführung.', created.id],
            );
            return res.status(202).json({
                success: true,
                eventId: created.id,
                status: 'blocked',
                message: 'Aktion wurde protokolliert, aber nicht automatisch ausgeführt.',
            });
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });

app.get('/api/missions', async (req, res) => {
    try {
        const missions = await new Promise((resolve, reject) => {
            db.all(
                `SELECT id, mission, status, runner_task_id, execution_result, execution_error, dispatch_retry_after, dispatch_attempts, created_at
                 FROM pending_missions ORDER BY id DESC LIMIT 20`,
                [],
                (error, rows) => error ? reject(error) : resolve(rows)
            );
        });
        let runnerError = null;
        let runnerTasks = [];
        let runnerControl = null;
        let runnerExecutionMode = null;
        let runnerAvailable = false;

        for (const mission of missions.filter(item => item.status === 'pending'
            && (!item.dispatch_retry_after || Date.parse(item.dispatch_retry_after) <= Date.now()))) {
            try {
                await dispatchMissionToRunner(mission);
                mission.execution_error = null;
            } catch (error) {
                runnerError = error instanceof Error ? error.message : String(error);
                mission.execution_error = runnerError;
                await recordMissionDispatchFailure(mission, error);
                mission.dispatch_attempts = Number(mission.dispatch_attempts || 0) + 1;
            }
        }

        try {
            const runnerStatus = await getRunnerTasks();
            runnerTasks = runnerStatus.tasks;
            runnerControl = runnerStatus.control || null;
            runnerExecutionMode = runnerStatus.executionMode || null;
            runnerAvailable = true;
        } catch (error) {
            runnerError = error instanceof Error ? error.message : String(error);
        }

        const runnerTasksById = new Map(runnerTasks.map(task => [task.id, task]));
        for (const mission of missions) {
            const task = runnerTasksById.get(mission.runner_task_id)
                || runnerTasks.find(item => item.idempotencyKey === `chat:dashboard-mission-${mission.id}`);
            if (!task) continue;
            await syncMissionWithRunner(mission, task);
            mission.runner_task_id = task.id;
            mission.status = missionStatusFromTask(task);
            mission.execution_result = task.result == null ? null : JSON.stringify(task.result);
            mission.execution_error = typeof task.error === 'string' ? task.error : null;
        }

        res.json({
            success: true,
            runnerAvailable,
            runnerError,
            runnerControl,
            runnerControlAvailable: isDashboardAuthenticated(req),
            runnerExecutionMode,
            missions: missions.map(({ id, mission, status, runner_task_id, execution_result, execution_error, created_at }) => ({
                id,
                mission,
                status,
                runnerTaskId: runner_task_id,
                result: execution_result,
                error: execution_error,
                createdAt: created_at
            }))
        });
    } catch (error) {
        console.error('[MISSIONS] Status konnte nicht geladen werden:', error.message);
        res.status(500).json({ success: false, error: 'Missionen konnten nicht geladen werden.' });
    }
});

app.post('/api/runner/control', async (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Runner-Steuerung ist nur im authentifizierten Admin-Bereich verfügbar.' });
    }
    const action = req.body?.action;
    if (action !== 'pause' && action !== 'resume') {
        return res.status(400).json({ success: false, error: 'Aktion muss pause oder resume sein.' });
    }
    const auditId = randomUUID();
    const actor = req.dashboardActor || DASHBOARD_USERNAME || 'admin';
    try {
        await createRunnerControlAudit(auditId, actor, action);
        const response = await fetch(`${TASK_API_URL}/control`, {
            method: 'POST',
            headers: getTaskApiHeaders(),
            body: JSON.stringify({ action }),
            signal: AbortSignal.timeout(5000)
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const message = data.error || `Runner-Steuerung fehlgeschlagen (HTTP ${response.status}).`;
            await writeRunnerControlAudit(auditId, 'failed', message.slice(0, 1000));
            return res.status(response.status === 400 || response.status === 409 ? response.status : 502)
                .json({ success: false, error: message });
        }
        await writeRunnerControlAudit(auditId, 'succeeded', JSON.stringify(data.control || {}));
        kernel.logAudit('RUNNER_CONTROL_CHANGED', `Runner wurde über den Admin-Bereich ${action === 'pause' ? 'pausiert' : 'fortgesetzt'}.`);
        return res.json({ success: true, control: data.control });
    } catch (error) {
        console.error('[RUNNER CONTROL] Steuerung fehlgeschlagen:', error.message);
        try {
            await writeRunnerControlAudit(auditId, 'failed', (error instanceof Error ? error.message : String(error)).slice(0, 1000));
        } catch (auditError) {
            console.error('[RUNNER CONTROL] Audit-Eintrag konnte nicht abgeschlossen werden:', auditError.message);
        }
        return res.status(503).json({ success: false, error: 'Runner-Steuerung ist derzeit nicht erreichbar.' });
    }
});

app.get('/api/audit-log', (req, res) => {
    if (!isDashboardAuthenticated(req)) {
        return res.status(403).json({ success: false, error: 'Audit-Protokoll ist nur im authentifizierten Admin-Bereich verfügbar.' });
    }
    db.all(`SELECT id, action, details, timestamp FROM (
                SELECT CAST(id AS TEXT) AS id, action, details, timestamp FROM audit_log
                UNION ALL
                SELECT id, 'RUNNER_CONTROL_' || result AS action,
                       'actor=' || actor || '; action=' || action || '; ' || details AS details,
                       created_at AS timestamp
                FROM runner_control_audit
            )
            ORDER BY timestamp DESC, id DESC LIMIT 100`,
    [], (err, rows) => {
        if (err) return res.status(500).json({ success: false, error: err.message });
        res.json({ success: true, entries: rows });
    });
});

app.post('/api/kernel', (req, res) => {
    const { action } = req.body || {};
    try {
        if (action === 'generate_marketing') {
            const input = req.body || {};
            const allowedPlatforms = ['Instagram', 'TikTok', 'LinkedIn', 'X'];
            const platform = typeof input.platform === 'string' ? input.platform : 'LinkedIn';
            const industry = typeof input.industry === 'string' ? input.industry.trim() : '';
            const offer = typeof input.offer === 'string' ? input.offer.trim() : '';
            const audience = typeof input.audience === 'string' ? input.audience.trim() : '';
            if (!allowedPlatforms.includes(platform)) {
                return res.status(400).json({ success: false, error: 'Bitte wähle eine unterstützte Plattform.' });
            }
            if ([industry, offer, audience].some((value) => value.length > 120)) {
                return res.status(400).json({ success: false, error: 'Branche, Angebot und Zielgruppe dürfen jeweils höchstens 120 Zeichen lang sein.' });
            }
            kernel.generateMarketingDraft({ platform, industry, offer, audience }, (err, lastId) => {
                if (err) {
                    return res.status(500).json({ success: false, error: err.message });
                }
                res.json({ success: true, message: `Marketing-Entwurf ${lastId} für ${platform} erfolgreich erstellt.` });
            });
        } else if (action === 'submit_mission') {
            const mission = typeof req.body.mission === 'string' ? req.body.mission.trim() : '';
            if (!mission || mission.length > 4000) {
                return res.status(400).json({
                    success: false,
                    error: 'Die Mission muss zwischen 1 und 4.000 Zeichen lang sein.'
                });
            }
            db.run(`INSERT INTO pending_missions (mission) VALUES (?)`, [mission], function (err) {
                if (err) return res.status(500).json({ success: false, error: err.message });
                const submittedMission = { id: this.lastID, mission };
                kernel.logAudit('MISSION_SUBMITTED', `Mission ${submittedMission.id} in die lokale Warteschlange übernommen.`);
                dispatchMissionToRunner(submittedMission).then((task) => {
                    res.status(201).json({
                        success: true,
                        mission: { id: submittedMission.id, status: missionStatusFromTask(task) }
                    });
                }).catch((dispatchError) => {
                    const message = dispatchError instanceof Error ? dispatchError.message : String(dispatchError);
                    recordMissionDispatchFailure(submittedMission, dispatchError).then(() => {
                        res.status(202).json({
                            success: true,
                            dispatchError: message,
                            mission: { id: submittedMission.id, status: 'pending' }
                        });
                    }).catch((updateError) => {
                        console.error('[MISSIONS] Übergabefehler konnte nicht gespeichert werden:', updateError.message);
                        res.status(202).json({
                            success: true,
                            warning: 'Mission lokal gespeichert; Übergabefehler konnte nicht protokolliert werden.',
                            mission: { id: submittedMission.id, status: 'pending' }
                        });
                    });
                });
            });
        } else {
            res.status(400).json({ success: false, error: 'Unbekannte Kernel-Aktion.' });
        }
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/admin-dev/readiness', requireAdminDev, (_req, res) => {
    res.json(systemReadiness(process.env));
});

function firewallCommand(command, input) {
    return new Promise((resolve, reject) => {
        const root = path.resolve(__dirname, '..');
        const child = spawn(process.env.FIREWALL_PYTHON || 'python3', [path.join(root, 'firewall', 'policy_engine.py'), command], {
            cwd: root, env: process.env, stdio: ['pipe', 'pipe', 'pipe'],
        });
        let output = '';
        let errors = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), 15_000);
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', chunk => { output += chunk; });
        child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-2000); });
        child.once('error', error => {
            clearTimeout(timer);
            reject(error);
        });
        child.stdin.once('error', error => reject(error));
        child.once('close', code => {
            clearTimeout(timer);
            let result;
            try { result = JSON.parse(output); } catch {
                reject(new Error(`Firewall-Prozess fehlgeschlagen: ${errors || `Exit ${code}`}`));
                return;
            }
            if (code !== 0) {
                const error = new Error(typeof result.error === 'string' ? result.error : 'Firewall-Prozess fehlgeschlagen.');
                error.statusCode = code === 2 && /not found|no longer pending/.test(error.message) ? 409 : 500;
                reject(error);
                return;
            }
            resolve(result);
        });
        child.stdin.end(JSON.stringify(input));
    });
}

app.get('/api/admin-dev/firewall/approvals', requireAdminDev, async (_req, res) => {
    try {
        res.json(await firewallCommand('list', {}));
    } catch (error) {
        console.error('[FIREWALL] Freigaben konnten nicht geladen werden:', error.message);
        res.status(500).json({ error: 'Firewall-Freigaben konnten nicht geladen werden.' });
    }
});

app.post('/api/admin-dev/firewall/approvals/:id/:decision', requireAdminDev, async (req, res) => {
    const { id, decision } = req.params;
    if (!/^[a-f0-9]{64}$/.test(id) || !['approve', 'reject'].includes(decision)) {
        return res.status(400).json({ error: 'Ungültige Freigabe oder Entscheidung.' });
    }
    try {
        const result = await firewallCommand('decide', {
            action_id: id, decision: decision === 'approve' ? 'APPROVED' : 'REJECTED', actor: 'admin',
        });
        res.json(result);
    } catch (error) {
        console.error('[FIREWALL] Freigabeentscheidung fehlgeschlagen:', error.message);
        res.status(error.statusCode || 500).json({
            error: error.statusCode === 409 ? 'Freigabe nicht vorhanden oder bereits entschieden.' : 'Firewall-Entscheidung konnte nicht gespeichert werden.',
        });
    }
});

app.get('/api/admin-dev/copilot/status', requireAdminDev, async (_req, res) => {
    const baseUrl = (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/$/, '');
    const configuredModel = process.env.OLLAMA_CODER_MODEL || 'qwen2.5-coder:0.5b';
    const provider = process.env.LOCAL_CODER_PROVIDER || 'ollama';
    let localModel = { ready: false, reason: 'Lokaler Modellserver wurde nicht erreicht.' };
    try {
        const endpoint = provider === 'llama-cpp' ? '/health' : '/api/tags';
        const response = await fetch(`${baseUrl}${endpoint}`, { signal: AbortSignal.timeout(4000) });
        const body = await response.json().catch(() => ({}));
        if (response.ok && provider === 'llama-cpp') {
            const ready = body.status === 'ok' || body.status === 'ready';
            localModel = { ready, reason: ready ? `${configuredModel} ist verfügbar.` : 'Lokales Modell wird noch geladen.' };
        } else if (response.ok) {
            const models = Array.isArray(body.models) ? body.models.map(model => model.name).filter(Boolean) : [];
            const configuredAvailable = models.includes(configuredModel);
            localModel = { ready: configuredAvailable, reason: configuredAvailable ? `${configuredModel} ist verfügbar.` : models.length ? `${configuredModel} ist nicht installiert; verfügbar: ${models.join(', ').slice(0, 240)}.` : 'Kein lokales Modell installiert.', models };
        } else localModel = { ready: false, reason: `Lokaler Modellserver antwortete mit HTTP ${response.status}.` };
    } catch (error) { localModel = { ready: false, reason: `Lokaler Modellserver nicht erreichbar: ${error.message.slice(0, 180)}` }; }
    res.json({
        title: 'NV Owner Copilot',
        localModel: { ...localModel, configuredModel },
        externalModelCalls: 0,
        costCents: 0,
        writeEnabled: ADMIN_DEV_WRITE_ENABLED,
        githubPromotionEnabled: process.env.GITHUB_PROMOTION_ENABLED === 'true',
        branchProtectionVerified: process.env.GITHUB_BRANCH_PROTECTION_VERIFIED === 'true',
        sandboxEngine: process.env.CODING_SANDBOX_ENGINE || 'docker',
    });
});

app.get('/api/admin-dev/copilot/messages', requireAdminDev, (req, res) => {
    db.all(
        `SELECT id, role, message, run_id AS runId, created_at AS createdAt
         FROM admin_copilot_messages WHERE actor = ? ORDER BY rowid DESC LIMIT 40`,
        [req.adminDevActor || ADMIN_DEV_USERNAME],
        (error, rows) => error
            ? res.status(500).json({ success: false, error: error.message })
            : res.json({ messages: rows.reverse() }),
    );
});

app.post('/api/admin-dev/copilot', requireAdminDev, async (req, res) => {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (message.length < 10 || message.length > 12_000) return res.status(400).json({ success: false, error: 'Auftrag muss 10 bis 12000 Zeichen lang sein.' });
    const actor = req.adminDevActor || ADMIN_DEV_USERNAME;
    const title = String(message.split(/[\n.!?]/, 1)[0] || 'Owner-Auftrag').trim().slice(0, 120);
    const userMessageId = randomUUID();
    try {
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_copilot_messages(id, actor, role, message) VALUES (?, ?, 'user', ?)`,
            [userMessageId, actor, message],
            error => error ? reject(error) : resolve(),
        ));
        const run = await executeCodingTask({ title: title.length >= 3 ? title : 'Owner-Auftrag', prompt: message, mode: 'local' });
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_coding_runs(id, actor, title, prompt, mode, model, cost_cents, status, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [run.id, actor, run.title, run.prompt, run.mode, run.model, run.costCents, run.status, JSON.stringify(run)],
            error => error ? reject(error) : resolve(),
        ));
        const assistantMessage = run.proposedPatch === 'NO_CHANGES'
            ? 'Ich habe den Auftrag geprüft, aber keine sichere Code-Änderung gefunden. Bitte nenne gewünschte Dateien oder ein konkretes beobachtbares Ergebnis.'
            : `Ich habe ${run.sourceRevisions.length} relevante Datei${run.sourceRevisions.length === 1 ? '' : 'en'} geladen und einen isoliert prüfbaren Patch vorbereitet. Kosten: 0 Cent. Starte die Freigabeprüfung, um Build und Tests in einem separaten Worktree auszuführen.`;
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_copilot_messages(id, actor, role, message, run_id) VALUES (?, ?, 'assistant', ?, ?)`,
            [randomUUID(), actor, assistantMessage, run.id],
            error => error ? reject(error) : resolve(),
        ));
        kernel.logAudit('ADMIN_OWNER_COPILOT_TASK', `${actor} stellte einen Owner-Copilot-Auftrag: ${run.title}.`);
        res.status(201).json({ message: assistantMessage, run, costCents: 0, externalModelCalls: 1 });
    } catch (error) {
        const assistantMessage = `Der Auftrag konnte nicht ausgeführt werden: ${error.message}`;
        await new Promise(resolve => db.run(
            `INSERT INTO admin_copilot_messages(id, actor, role, message) VALUES (?, ?, 'assistant', ?)`,
            [randomUUID(), actor, assistantMessage],
            () => resolve(),
        ));
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message, message: assistantMessage });
    }
});

app.get('/api/admin-dev/session', (req, res) => {
    res.json({
        authenticated: adminDevAuthenticated(req),
        actor: req.adminDevActor || null,
        configured: Boolean(ADMIN_DEV_USERNAME && ADMIN_DEV_PASSWORD),
        writeEnabled: ADMIN_DEV_WRITE_ENABLED,
    });
});

app.post('/api/admin-dev/login', async (req, res) => {
    if (!ADMIN_DEV_USERNAME || !ADMIN_DEV_PASSWORD) {
        return res.status(503).json({ success: false, error: 'Admin-Entwicklungszugang ist nicht konfiguriert.' });
    }
    if (req.get('sec-fetch-site') === 'cross-site') {
        return res.status(403).json({ success: false, error: 'Cross-Site-Anfragen sind nicht zulässig.' });
    }
    const key = `${req.ip}:${String(req.body?.username || '').slice(0, 100)}`;
    const attempt = adminDevAttempts.get(key);
    if (attempt && attempt.until > Date.now()) {
        res.set('Retry-After', String(Math.ceil((attempt.until - Date.now()) / 1000)));
        return res.status(429).json({ success: false, error: 'Zu viele fehlgeschlagene Anmeldeversuche.' });
    }
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!secureEqual(username, ADMIN_DEV_USERNAME) || !secureEqual(password, ADMIN_DEV_PASSWORD)) {
        const count = attempt && Date.now() - attempt.until < 15 * 60_000 ? (attempt.count || 0) + 1 : 1;
        adminDevAttempts.set(key, { count, until: Date.now() + (count >= 5 ? 15 * 60_000 : 0) });
        kernel.logAudit('ADMIN_DEV_LOGIN_FAILED', `Fehlgeschlagener Admin-Dev-Login für ${username || 'unbekannt'}; Versuch ${count}.`);
        return res.status(401).json({ success: false, error: 'Benutzername oder Passwort ist ungültig.' });
    }
    adminDevAttempts.delete(key);
    const token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, '');
    const now = Date.now();
    adminDevSessions.set(token, { actor: ADMIN_DEV_USERNAME, createdAt: now, expiresAt: now + 2 * 60 * 60_000 });
    for (const [knownToken, session] of adminDevSessions) {
        if (session.expiresAt <= now) adminDevSessions.delete(knownToken);
    }
    const active = [...adminDevSessions.entries()].filter(([, session]) => session.actor === ADMIN_DEV_USERNAME)
        .sort((left, right) => left[1].createdAt - right[1].createdAt);
    for (const [oldToken] of active.slice(0, Math.max(0, active.length - 5))) adminDevSessions.delete(oldToken);
    res.cookie('nv_admin_dev', token, {
        httpOnly: true,
        sameSite: 'strict',
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge: 2 * 60 * 60_000,
    });
    kernel.logAudit('ADMIN_DEV_LOGIN', `Admin-Entwicklungsbereich von ${ADMIN_DEV_USERNAME} geöffnet.`);
    res.json({ success: true, authenticated: true, actor: ADMIN_DEV_USERNAME, writeEnabled: ADMIN_DEV_WRITE_ENABLED });
});

app.post('/api/admin-dev/logout', requireAdminDev, (req, res) => {
    adminDevSessions.delete(cookieValue(req, 'nv_admin_dev'));
    res.clearCookie('nv_admin_dev', { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/' });
    res.status(204).end();
});

app.get('/api/admin-dev/files', requireAdminDev, async (req, res) => {
    try {
        res.json({ entries: await listWorkspace(typeof req.query.path === 'string' ? req.query.path : '') });
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.get('/api/admin-dev/file', requireAdminDev, async (req, res) => {
    try {
        res.json(await readWorkspaceFile(typeof req.query.path === 'string' ? req.query.path : ''));
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.put('/api/admin-dev/file', requireAdminDev, async (req, res) => {
    if (!ADMIN_DEV_WRITE_ENABLED) {
        return res.status(403).json({ success: false, error: 'Schreiben ist deaktiviert. Aktiviere ADMIN_DEV_WRITE_ENABLED nur für eine geschützte Entwicklungsinstanz.' });
    }
    try {
        const beforeContent = await readWorkspaceFileBefore(req.body?.path);
        const result = await writeWorkspaceFile(req.body?.path, req.body?.content, req.body?.expectedRevision);
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_dev_changes(actor, action, file_path, before_content, after_content)
             VALUES (?, 'saved', ?, ?, ?)`,
            [req.adminDevActor || ADMIN_DEV_USERNAME, result.path, beforeContent, req.body.content],
            error => error ? reject(error) : resolve(),
        ));
        await new Promise((resolve, reject) => db.run(
            'INSERT INTO audit_log (action, details) VALUES (?, ?)',
            ['ADMIN_DEV_FILE_SAVED', `${req.adminDevActor || ADMIN_DEV_USERNAME} schrieb ${result.path} (${result.bytes} Bytes).`],
            error => error ? reject(error) : resolve(),
        ));
        res.json({ success: true, ...result });
    } catch (error) {
        const status = Number.isSafeInteger(error.statusCode) ? error.statusCode : 500;
        res.status(status).json({ success: false, error: error.message });
    }
});

app.get('/api/admin-dev/search', requireAdminDev, async (req, res) => {
    try {
        res.json(await searchWorkspace(
            typeof req.query.query === 'string' ? req.query.query : '',
            typeof req.query.path === 'string' ? req.query.path : '',
        ));
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.post('/api/admin-dev/directory', requireAdminDev, async (req, res) => {
    if (!ADMIN_DEV_WRITE_ENABLED) return res.status(403).json({ success: false, error: 'Schreiben ist deaktiviert.' });
    try {
        const result = await createWorkspaceDirectory(req.body?.path);
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_dev_changes(actor, action, file_path, before_content, after_content)
             VALUES (?, 'directory', ?, '', '')`,
            [req.adminDevActor || ADMIN_DEV_USERNAME, result.path],
            error => error ? reject(error) : resolve(),
        ));
        res.status(201).json({ success: true, ...result });
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.delete('/api/admin-dev/file', requireAdminDev, async (req, res) => {
    if (!ADMIN_DEV_WRITE_ENABLED) return res.status(403).json({ success: false, error: 'Schreiben ist deaktiviert.' });
    try {
        const beforeContent = await readWorkspaceFile(req.body?.path);
        const result = await deleteWorkspaceFile(req.body?.path);
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_dev_changes(actor, action, file_path, before_content, after_content)
             VALUES (?, 'deleted', ?, ?, '')`,
            [req.adminDevActor || ADMIN_DEV_USERNAME, result.path, beforeContent.content],
            error => error ? reject(error) : resolve(),
        ));
        res.status(204).end();
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.get('/api/admin-dev/history', requireAdminDev, async (req, res) => {
    const filePath = typeof req.query.path === 'string' ? req.query.path : '';
    db.all(
        `SELECT id, actor, action, file_path AS path, length(before_content) AS beforeBytes,
                length(after_content) AS afterBytes, created_at AS createdAt
         FROM admin_dev_changes ${filePath ? 'WHERE file_path = ? ' : ''}ORDER BY id DESC LIMIT 50`,
        filePath ? [filePath] : [],
        (error, rows) => error
            ? res.status(500).json({ success: false, error: error.message })
            : res.json({ changes: rows }),
    );
});

app.post('/api/admin-dev/history/:id/restore', requireAdminDev, async (req, res) => {
    if (!ADMIN_DEV_WRITE_ENABLED) return res.status(403).json({ success: false, error: 'Schreiben ist deaktiviert.' });
    const changeId = Number(req.params.id);
    if (!Number.isSafeInteger(changeId) || changeId < 1) return res.status(400).json({ success: false, error: 'Ungültige Änderungs-ID.' });
    try {
        const change = await new Promise((resolve, reject) => db.get(
            'SELECT file_path, before_content, action FROM admin_dev_changes WHERE id = ?', [changeId],
            (error, row) => error ? reject(error) : resolve(row),
        ));
        if (!change || change.action === 'directory') return res.status(404).json({ success: false, error: 'Wiederherstellbare Änderung nicht gefunden.' });
        const current = await readWorkspaceFileBefore(change.file_path);
        const result = await writeWorkspaceFile(change.file_path, change.before_content);
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_dev_changes(actor, action, file_path, before_content, after_content)
             VALUES (?, 'saved', ?, ?, ?)`,
            [req.adminDevActor || ADMIN_DEV_USERNAME, change.file_path, current, change.before_content],
            error => error ? reject(error) : resolve(),
        ));
        res.json({ success: true, ...result });
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.post('/api/admin-dev/coding-task', requireAdminDev, async (req, res) => {
    try {
        const run = await executeCodingTask(req.body);
        await new Promise((resolve, reject) => db.run(
            `INSERT INTO admin_coding_runs(id, actor, title, prompt, mode, model, cost_cents, status, payload_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [run.id, req.adminDevActor || ADMIN_DEV_USERNAME, run.title, run.prompt, run.mode,
                run.model, run.costCents, run.status, JSON.stringify(run)],
            error => error ? reject(error) : resolve(),
        ));
        kernel.logAudit('ADMIN_CODING_TASK_CREATED', `${req.adminDevActor || ADMIN_DEV_USERNAME} erstellte Lauf ${run.id} (${run.mode}/${run.model}).`);
        if (req.body?.autonomous === true) {
            const completed = await executeAutonomously(workspaceRoot, run);
            await new Promise((resolve, reject) => db.run(
                'UPDATE admin_coding_runs SET status = ?, payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
                [completed.status, JSON.stringify(completed), completed.id],
                error => error ? reject(error) : resolve(),
            ));
            res.status(200).json({ success: completed.status === 'ready_for_review', run: completed });
            return;
        }
        res.status(201).json({ success: true, run });
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.get('/api/admin-dev/coding-task', requireAdminDev, (_req, res) => {
    db.all(
        'SELECT id, actor, title, mode, model, cost_cents AS costCents, status, json_extract(payload_json, "$.promotion.url") AS promotionUrl, created_at AS createdAt, updated_at AS updatedAt FROM admin_coding_runs ORDER BY created_at DESC LIMIT 50',
        [],
        (error, runs) => error ? res.status(500).json({ success: false, error: error.message }) : res.json({ runs }),
    );
});

app.get('/api/admin-dev/coding-task/:id', requireAdminDev, (req, res) => {
    db.get('SELECT payload_json FROM admin_coding_runs WHERE id = ?', [req.params.id], (error, row) => {
        if (error) return res.status(500).json({ success: false, error: error.message });
        if (!row) return res.status(404).json({ success: false, error: 'Coding-Lauf wurde nicht gefunden.' });
        res.json({ run: JSON.parse(row.payload_json) });
    });
});

app.post('/api/admin-dev/coding-task/:id/approve', requireAdminDev, async (req, res) => {
    try {
        const row = await new Promise((resolve, reject) => db.get(
            'SELECT payload_json FROM admin_coding_runs WHERE id = ?', [req.params.id],
            (error, item) => error ? reject(error) : resolve(item),
        ));
        if (!row) return res.status(404).json({ success: false, error: 'Coding-Lauf wurde nicht gefunden.' });
        const run = await executeAutonomously(workspaceRoot, JSON.parse(row.payload_json));
        await new Promise((resolve, reject) => db.run(
            'UPDATE admin_coding_runs SET status = ?, payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            [run.status, JSON.stringify(run), run.id], error => error ? reject(error) : resolve(),
        ));
        kernel.logAudit('ADMIN_CODING_TASK_APPROVED', `${req.adminDevActor || ADMIN_DEV_USERNAME} prüfte Lauf ${run.id}.`);
        res.json({ success: true, run });
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.post('/api/admin-dev/coding-task/:id/rollback', requireAdminDev, async (req, res) => {
    try {
        const row = await new Promise((resolve, reject) => db.get(
            'SELECT payload_json FROM admin_coding_runs WHERE id = ?', [req.params.id],
            (error, item) => error ? reject(error) : resolve(item),
        ));
        if (!row) return res.status(404).json({ success: false, error: 'Coding-Lauf wurde nicht gefunden.' });
        const run = JSON.parse(row.payload_json);
        const rollback = await rollbackPromotion(run);
        if (!rollback.enabled) return res.status(409).json({ success: false, error: rollback.reason || 'Kein Rollback möglich.', run });
        run.status = 'rolled_back';
        run.rollback = rollback;
        await new Promise((resolve, reject) => db.run(
            'UPDATE admin_coding_runs SET status = ?, payload_json = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
            ['rolled_back', JSON.stringify(run), run.id], error => error ? reject(error) : resolve(),
        ));
        res.json({ success: true, run });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/admin-dev/validate/:command', requireAdminDev, async (req, res) => {
    try {
        const result = await runValidation(req.params.command);
        kernel.logAudit('ADMIN_DEV_VALIDATION', `${req.adminDevActor || ADMIN_DEV_USERNAME}: ${req.params.command}, Exit ${result.exitCode}.`);
        res.status(result.exitCode === 0 ? 200 : 422).json({ success: result.exitCode === 0, ...result });
    } catch (error) {
        res.status(Number.isSafeInteger(error.statusCode) ? error.statusCode : 500).json({ success: false, error: error.message });
    }
});

app.post('/api/developer/task', async (req, res) => {
    if (process.env.AGENT_EXECUTION_MODE !== 'local') {
        return res.status(503).json({
            success: false,
            error: 'Lokale Developer-Tasks sind nur im deterministischen lokalen Ausführungsmodus verfügbar.',
        });
    }

    try {
        const task = await submitDeveloperTask(req.body || {}, async (command) => {
            const response = await fetch(`${TASK_API_URL}/tasks`, {
                method: 'POST',
                headers: getTaskApiHeaders(),
                body: JSON.stringify({
                    message: command,
                    targetAgent: 'master-orchestrator',
                    clientRequestId: `developer-${randomUUID()}`,
                }),
                signal: AbortSignal.timeout(5000),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.task || typeof data.task.id !== 'string') {
                const error = new Error(data.error || `Übergabe an die lokale Task-Queue fehlgeschlagen (HTTP ${response.status}).`);
                error.statusCode = response.status === 400 ? 400 : 503;
                throw error;
            }
            return data.task;
        });
        res.status(202).json({
            success: true,
            task,
            mode: 'local-deterministic',
            externalModelCalls: false,
        });
    } catch (error) {
        const status = Number.isSafeInteger(error.statusCode) ? error.statusCode : 500;
        if (status >= 500) {
            console.error('[DEVELOPER AGENT] Lokale Task-Übergabe fehlgeschlagen:', error.message);
        }
        res.status(status).json({
            success: false,
            error: error instanceof Error ? error.message : 'Lokale Task konnte nicht übergeben werden.',
        });
    }
});

function startRunnerProcess() {
    if (process.env.RUN_AGENT_WORKER !== 'true' || shuttingDown || runnerProcess) return;
    const compiledRunnerEntry = path.resolve(__dirname, '../dist/runAgentLoop.mjs');
    const runnerEntry = fs.existsSync(compiledRunnerEntry)
        ? compiledRunnerEntry
        : path.join(__dirname, 'runAgentLoop.ts');
    const runnerArgs = runnerEntry.endsWith('.mjs')
        ? [runnerEntry]
        : ['--import', 'tsx', runnerEntry];
    runnerProcess = spawn(process.execPath, runnerArgs, {
        cwd: path.resolve(__dirname, '..'),
        env: process.env,
        stdio: 'inherit'
    });
    console.log(`[RUNNER] Starte internen Worker (PID ${runnerProcess.pid ?? 'wird zugewiesen'}).`);
    runnerProcess.once('error', (error) => {
        console.error('[RUNNER] Prozess konnte nicht gestartet werden:', error.message);
    });
    runnerProcess.once('close', (code, signal) => {
        runnerProcess = null;
        if (shuttingDown) return;
        runnerRestartCount += 1;
        const delay = Math.min(60_000, 5_000 * (2 ** Math.min(runnerRestartCount - 1, 4)));
        console.error(`[RUNNER] Prozess beendet (Code ${code ?? 'n/a'}, Signal ${signal ?? 'n/a'}); Neustart in ${delay} ms.`);
        runnerRestartTimer = setTimeout(startRunnerProcess, delay);
    });
}

function runHostCommand(command, args, timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
        child.stdout.on('data', chunk => { stdout += chunk; });
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.once('error', error => { clearTimeout(timer); reject(error); });
        child.once('close', code => { clearTimeout(timer); code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr || `Befehl endete mit ${code}`)); });
    });
}

async function reloadCaddyGateway() {
    if (process.env.NODE_ENV !== 'production' || !fs.existsSync('/var/run/docker.sock')) return;
    try {
        const found = await runHostCommand('docker', ['ps', '-q', '--filter', 'label=com.docker.compose.service=caddy']);
        const containerId = found.stdout.trim().split(/\s+/).find(Boolean);
        if (!containerId) return;
        await runHostCommand('docker', ['exec', containerId, 'caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile']);
        kernel.logAudit('GATEWAY_CONFIG_RELOADED', 'Caddy-Konfiguration nach App-Deployment erneut geladen.');
    } catch (error) {
        console.warn('[GATEWAY] Caddy-Konfiguration konnte nicht automatisch neu geladen werden:', error.message.slice(0, 300));
    }
}

const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[SERVER] Enterprise Agent OS läuft auf http://localhost:${PORT}`);
    void retryPendingMissions();
    void reloadCaddyGateway();
    startRunnerProcess();
});

const OWNER_MARKETING_DISPATCH_MAX_ATTEMPTS = Math.max(1, Number(process.env.OWNER_MARKETING_DISPATCH_MAX_ATTEMPTS || 4));
const OWNER_MARKETING_RETRY_BASE_MS = Math.max(1_000, Number(process.env.OWNER_MARKETING_RETRY_BASE_MS || 30_000));
const OWNER_MARKETING_RETRY_MAX_MS = Math.max(OWNER_MARKETING_RETRY_BASE_MS, Number(process.env.OWNER_MARKETING_RETRY_MAX_MS || 5 * 60_000));

function ownerDispatchFailureMetadata(error, attempt) {
    const status = Number(error?.status || 0);
    const retryable = error?.retryable === true || status === 408 || status === 425 || status === 429 || status >= 500 || (!status && /fetch|network|socket|timeout|timed out|econn/i.test(error?.message || ''));
    const delayMs = retryable && attempt < OWNER_MARKETING_DISPATCH_MAX_ATTEMPTS
        ? Math.min(OWNER_MARKETING_RETRY_MAX_MS, OWNER_MARKETING_RETRY_BASE_MS * (2 ** Math.max(0, attempt - 1)))
        : null;
    return {
        retryable,
        canRetry: delayMs !== null,
        delayMs,
        errorKind: retryable ? 'transient' : 'permanent',
        errorCode: String(error?.code || (status ? `HTTP_${status}` : retryable ? 'CONNECTOR_NETWORK' : 'CONNECTOR_REQUEST')).slice(0, 100),
        httpStatus: status || null,
    };
}

async function recordOwnerDispatchFailure(item, error) {
    const attempt = Number(item.dispatch_attempts || 0) + 1;
    const failure = ownerDispatchFailureMetadata(error, attempt);
    const retryAfterSeconds = failure.delayMs === null ? 0 : Math.ceil(failure.delayMs / 1000);
    const note = JSON.stringify({ message: String(error?.message || 'Dispatch fehlgeschlagen.').slice(0, 1000), ...failure, attempt, maxAttempts: OWNER_MARKETING_DISPATCH_MAX_ATTEMPTS });
    await new Promise((resolve, reject) => db.run(
        `UPDATE marketing_publication_schedule
         SET publish_status = ?, publish_note = ?, dispatch_attempts = ?, dispatch_retry_after = CASE WHEN ? > 0 THEN datetime('now', ?) ELSE NULL END,
             dispatch_last_error_code = ?, dispatch_last_error_kind = ?, dispatch_last_attempt_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE queue_id = ?`,
        [failure.canRetry ? 'ready_for_dispatch' : 'cancelled', note, attempt, retryAfterSeconds, `+${retryAfterSeconds} seconds`, failure.errorCode, failure.errorKind, item.queue_id],
        error => error ? reject(error) : resolve(),
    ));
    if (!failure.canRetry) {
        await new Promise((resolve, reject) => db.run('UPDATE pending_marketing_queue SET status = ? WHERE id = ?', ['failed', item.queue_id], error => error ? reject(error) : resolve()));
    }
}

async function dispatchAutonomousMarketing() {
    const owner = await new Promise((resolve, reject) => getOwnerAutonomyPolicy((error, row) => error ? reject(error) : resolve(effectivePolicy(row, null))));
    if (!owner || owner.mode !== 'autonomous' || owner.emergencyStop || !owner.allowExternalContact) return;
    const campaign = owner.metadataJson?.campaign;
    if (campaign?.autoGenerate === true && campaign?.industry && campaign?.offer && campaign?.audience) {
        const recentCount = await new Promise((resolve, reject) => db.get(
            `SELECT COUNT(*) AS count FROM pending_marketing_queue WHERE created_at >= datetime('now', '-18 hours')`,
            [],
            (error, row) => error ? reject(error) : resolve(Number(row?.count || 0)),
        ));
        if (!recentCount) {
            const platforms = Array.isArray(campaign.platforms) && campaign.platforms.length ? campaign.platforms.slice(0, 4) : ['facebook', 'instagram'];
            const response = await fetch('http://127.0.0.1:3000/api/marketing/autonomous-draft', {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ industry: campaign.industry, offer: campaign.offer, audience: campaign.audience, checkoutUrl: campaign.checkoutUrl, tenantId: 'owner', platforms }),
                signal: AbortSignal.timeout(30_000),
            });
            if (!response.ok) throw new Error(`Autonome Entwurfsplanung fehlgeschlagen: HTTP ${response.status}`);
        }
    }
    const rows = await new Promise((resolve, reject) => db.all(
        `SELECT schedule.queue_id, schedule.platform, schedule.scheduled_for, schedule.dispatch_attempts, queue.content
         FROM marketing_publication_schedule AS schedule
         JOIN pending_marketing_queue AS queue ON queue.id = schedule.queue_id
         WHERE schedule.publish_status = 'ready_for_dispatch'
           AND schedule.approval_status = 'approved'
           AND schedule.approved_by = 'owner-standing-policy'
           AND (schedule.scheduled_for IS NULL OR schedule.scheduled_for <= CURRENT_TIMESTAMP)
           AND (schedule.dispatch_retry_after IS NULL OR schedule.dispatch_retry_after <= CURRENT_TIMESTAMP)
           AND schedule.dispatch_attempts < ?
         ORDER BY schedule.id LIMIT 10`,
        [OWNER_MARKETING_DISPATCH_MAX_ATTEMPTS],
        (error, items) => error ? reject(error) : resolve(items),
    ));
    for (const item of rows) {
        try {
            const response = await fetch('http://portal:3200/internal/social/owner-publish', {
                method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-agent-token': process.env.INTERNAL_AGENT_API_TOKEN || '' },
                body: JSON.stringify({ platform: item.platform, content: item.content, scheduledAt: item.scheduled_for, idempotencyKey: `owner-marketing:${item.queue_id}` }),
                signal: AbortSignal.timeout(30_000),
            });
            const result = await response.json().catch(() => ({}));
            if (!response.ok) {
                const dispatchError = new Error(result.error || `HTTP ${response.status}`);
                dispatchError.status = response.status;
                dispatchError.code = result.errorCode || `HTTP_${response.status}`;
                dispatchError.retryable = [408, 425, 429].includes(response.status) || response.status >= 500;
                throw dispatchError;
            }
            const attempt = Number(item.dispatch_attempts || 0) + 1;
            const note = JSON.stringify({ message: `Automatisch über Betreiber-Policy an Portal-Post ${result.postId || ''} übergeben.`, idempotentReplay: result.idempotentReplay === true, portalStatus: result.status, portalErrorCode: result.errorCode || null, attempt });
            await new Promise((resolve, reject) => db.run(
                `UPDATE marketing_publication_schedule
                 SET publish_status = 'dispatched', publish_note = ?, dispatch_attempts = ?, dispatch_retry_after = NULL,
                     dispatch_last_error_code = NULL, dispatch_last_error_kind = NULL, dispatch_last_attempt_at = CURRENT_TIMESTAMP,
                     portal_post_id = ?, updated_at = CURRENT_TIMESTAMP
                 WHERE queue_id = ?`,
                [note, attempt, Number(result.postId) || null, item.queue_id],
                error => error ? reject(error) : resolve(),
            ));
            await new Promise((resolve, reject) => db.run('UPDATE pending_marketing_queue SET status = ? WHERE id = ?', ['dispatched', item.queue_id], error => error ? reject(error) : resolve()));
        } catch (error) {
            await recordOwnerDispatchFailure(item, error);
        }
    }
}

const dispatchRetryTimer = setInterval(() => { void retryPendingMissions(); void dispatchAutonomousMarketing().catch(error => console.error('[OWNER MARKETING]', error.message)); }, DISPATCH_RETRY_INTERVAL_MS);
dispatchRetryTimer.unref();
const playbookSchedulerTimer = setInterval(() => {
    void runDueBusinessOsPlaybooks().catch((error) => {
        console.error('[BUSINESS OS PLAYBOOK]', error instanceof Error ? error.message : String(error));
    });
}, PLAYBOOK_SCHEDULER_INTERVAL_MS);
playbookSchedulerTimer.unref();

function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(dispatchRetryTimer);
    clearInterval(playbookSchedulerTimer);
    clearTimeout(runnerRestartTimer);
    const closeServer = () => server.close(() => db.close());
    if (!runnerProcess) {
        closeServer();
        return;
    }

    const activeRunner = runnerProcess;
    const forceStopTimer = setTimeout(() => activeRunner.kill('SIGKILL'), 5_000);
    activeRunner.once('close', () => {
        clearTimeout(forceStopTimer);
        closeServer();
    });
    activeRunner.kill('SIGTERM');
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
