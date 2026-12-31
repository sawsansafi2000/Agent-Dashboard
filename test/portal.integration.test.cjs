const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHmac } = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const sqlite3 = require('sqlite3');
const test = require('node:test');

async function unusedPort() {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

function getDatabaseRow(databasePath, sql, params = []) {
    const database = new sqlite3.Database(databasePath, sqlite3.OPEN_READONLY);
    return new Promise((resolve, reject) => {
        database.get(sql, params, (error, row) => {
            database.close(closeError => {
                if (error) reject(error);
                else if (closeError) reject(closeError);
                else resolve(row);
            });
        });
    });
}

function runDatabase(databasePath, sql, params = []) {
    const database = new sqlite3.Database(databasePath);
    return new Promise((resolve, reject) => {
        database.run(sql, params, function onRun(error) {
            database.close(closeError => {
                if (error) reject(error);
                else if (closeError) reject(closeError);
                else resolve({ changes: this.changes, lastID: this.lastID });
            });
        });
    });
}

test('public portal generates local templates and fulfills paid workflow access per account', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'nv-portal-test-'));
    const databasePath = path.join(directory, 'portal.sqlite');
    const port = await unusedPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const businessAssumptions = {
        marketCountry: 'Deutschland',
        currency: 'EUR',
        industry: 'gastronomy',
        unitPrice: 49,
        expectedMonthlySales: 10,
        variableCostPerSale: 10,
        monthlyFixedCosts: 100,
    };
    const llmPort = await unusedPort();
    const mailPort = await unusedPort();
    const marketPort = await unusedPort();
    const sentEmails = [];
    const marketRequests = [];
    let marketPayloadIndustry = 'gastronomy';
    let llmRequests = 0;
    const llmServer = http.createServer((request, response) => {
        llmRequests += 1;
        let body = '';
        request.setEncoding('utf8');
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
            const input = JSON.parse(body);
            const prompt = JSON.parse(input.messages.find(message => message.role === 'user').content);
            const schemaName = input.response_format.json_schema.name;
            const content = schemaName === 'portal_business_idea'
                ? {
                    title: `KI-Idee: ${prompt.topic}`,
                    summary: `Dynamischer Modellvorschlag für ${prompt.audience}.`,
                    businessModel: 'Manueller Pilot mit Nachfrageprüfung.',
                    customerProfile: 'Kleine Zielgruppe mit akutem Bedarf.',
                    valueProposition: 'Ein messbares Problem in einem kleinen Pilot lösen.',
                    validationMetric: 'Bezahlte Pilotbuchungen aus qualifizierten Gesprächen.',
                    offerTitle: 'Bezahlter Pilot',
                    offerDescription: 'Ein klar begrenzter Test mit vereinbartem Ergebnis.',
                    offerDeliverables: ['Pilotgespräch', 'Ergebnisnotiz'],
                    firstSteps: ['Interviews führen', 'Pilot anbieten', 'Ergebnis messen'],
                }
                : schemaName === 'portal_social_drafts'
                    ? {
                        drafts: prompt.platforms.map(platform => ({
                            platform: platform.id,
                            post: `Ein konkreter Test für ${platform.label}.`,
                            adHeadline: 'Ein klarer Pilot',
                            adCopy: 'Prüfe den Bedarf mit einem begrenzten, nachvollziehbaren Angebot.',
                            callToAction: 'Details anfragen',
                        })),
                    }
                    : {
                    title: `KI-Workflow: ${prompt.goal}`,
                    summary: `Dynamischer Ablauf für ${prompt.audience}.`,
                    steps: ['Anfrage erfassen', 'Manuell priorisieren', 'Ergebnis dokumentieren'],
                    successMetric: 'Anteil fristgerecht bearbeiteter Anfragen',
                    approvalBoundary: 'Vor jeder Kontaktaufnahme ist eine menschliche Freigabe erforderlich.',
                };
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({
                id: 'chatcmpl_test',
                object: 'chat.completion',
                created: Math.floor(Date.now() / 1000),
                model: input.model,
                choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(content) }, finish_reason: 'stop' }],
                usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
            }));
        });
    });
    llmServer.listen(llmPort, '127.0.0.1');
    await once(llmServer, 'listening');
    const mailServer = http.createServer((request, response) => {
        let body = '';
        request.setEncoding('utf8');
        request.on('data', chunk => { body += chunk; });
        request.on('end', () => {
            sentEmails.push(JSON.parse(body));
            response.writeHead(201, { 'content-type': 'application/json' });
            response.end('{}');
        });
    });
    mailServer.listen(mailPort, '127.0.0.1');
    await once(mailServer, 'listening');
    const marketServer = http.createServer((request, response) => {
        marketRequests.push({
            url: new URL(request.url, `http://127.0.0.1:${marketPort}`),
            authorization: request.headers.authorization,
        });
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
            country: 'Deutschland',
            industry: marketPayloadIndustry,
            source: 'Testanbieter',
            sourceUrl: 'https://benchmarks.example.test/methodology',
            asOf: new Date().toISOString(),
            metrics: [{ name: 'Medianer Auftragswert', value: 125, unit: 'EUR', sampleSize: 42 }],
        }));
    });
    marketServer.listen(marketPort, '127.0.0.1');
    await once(marketServer, 'listening');
    const child = spawn(process.execPath, [path.join(__dirname, '../portal/server.cjs')], {
        env: {
            ...process.env,
            NODE_ENV: 'test',
            PORT: String(port),
            PORTAL_DATABASE_PATH: databasePath,
            BUSINESS_OS_SECRET_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
            PORTAL_MARKET_DATA_URL: `http://127.0.0.1:${marketPort}/benchmarks`,
            PORTAL_MARKET_DATA_TOKEN: 'market-provider-test-token',
            PORTAL_TAX_PROFILES_JSON: JSON.stringify([{
                country: 'Deutschland',
                vatRatePercent: 19,
                verifiedAt: '2026-01-15T00:00:00.000Z',
                verifiedBy: 'Test-Steuerberatung',
                sourceUrl: 'https://tax.example.test/germany',
            }]),
            PORTAL_ERROR_TOKEN: 'portal-internal-test-token-12345678901234567890',
            BUSINESS_OS_SECRET_KEY: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
            INTERNAL_AGENT_API_TOKEN: 'agent-internal-test-token-12345678901234567890',
            SOCIAL_PUBLISHING_ENABLED: 'true',
            PORTAL_STRIPE_CONNECT_ENABLED: 'false',
            PORTAL_STRIPE_CONNECT_MODE: 'disabled',
            CONNECT_SETTLEMENT_ADMIN_APPROVAL: 'test-second-approval',
            PORTAL_MONTHLY_TOKEN_LIMIT: '1300',
            PORTAL_PREMIUM_MONTHLY_TOKEN_LIMIT: '5000',
            OPENAI_API_KEY: 'test-key',
            OPENAI_BASE_URL: `http://127.0.0.1:${llmPort}/v1`,
            OPENAI_MODEL: 'test-model',
            STRIPE_SECRET_KEY: 'sk_test_portaltest',
            STRIPE_WEBHOOK_SECRET: 'whsec_portaltestsecret',
            STRIPE_PORTAL_WEBHOOK_SECRET: 'whsec_portaltestsecret',
            STRIPE_PRODUCT_CATALOG: JSON.stringify([{
                id: 'premium',
                name: 'Premium-Zugang',
                description: 'KI-Workflow-Generator',
                unitAmountCents: 9900,
            }, {
                id: 'premium_monthly',
                name: 'Premium-Abo',
                description: 'Monatlicher Workflow-Zugang',
                unitAmountCents: 9900,
                recurringInterval: 'month',
            }, {
                id: 'agent_firewall_monthly',
                name: 'Agent-Firewall',
                unitAmountCents: 2900,
                recurringInterval: 'month',
                productDomain: 'agent_firewall',
                stripeProductId: 'prod_firewall',
                stripePriceId: 'price_firewall',
            }, {
                id: 'evidence_layer_monthly',
                name: 'Evidence Layer',
                unitAmountCents: 4900,
                recurringInterval: 'month',
                productDomain: 'evidence_layer',
                stripeProductId: 'prod_evidence',
                stripePriceId: 'price_evidence',
            }]),
            BREVO_API_KEY: 'test-brevo-key',
            SENDER_EMAIL: 'test@example.com',
            BREVO_API_URL: `http://127.0.0.1:${mailPort}/v3/smtp/email`,
            PUBLIC_BASE_URL: baseUrl,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk.toString(); });
    child.stderr.on('data', chunk => { output += chunk.toString(); });

    async function waitForHealth() {
        for (let attempt = 0; attempt < 300; attempt += 1) {
            if (child.exitCode !== null) throw new Error(`Portal exited early:\n${output}`);
            try {
                const response = await fetch(`${baseUrl}/health`);
                if (response.ok) return;
            } catch {}
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error(`Portal did not become ready:\n${output}`);
    }

    try {
        await waitForHealth();
        const migration = await getDatabaseRow(databasePath, 'SELECT MAX(version) AS version FROM portal_schema_migrations');
        assert.equal(migration.version, 36);
        const home = await fetch(baseUrl);
        assert.equal(home.status, 200);
        const homeText = await home.text();
        assert.match(homeText, /Vom Problem zur geprüften Geschäftsidee/);
        assert.match(homeText, /4,99 € pro Monat/);
        assert.match(homeText, /70 %/);
        assert.equal(home.headers.get('x-frame-options'), 'DENY');
        assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
        assert.match(home.headers.get('set-cookie'), /nv_portal_csrf=/);
        const ownerPublishUnauthorized = await fetch(`${baseUrl}/internal/social/owner-publish`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ platform: 'x', content: 'Nicht autorisiert' }) });
        assert.equal(ownerPublishUnauthorized.status, 403);
        const legal = await fetch(`${baseUrl}/privacy`);
        assert.equal(legal.status, 200);
        const privacyText = await legal.text();
        assert.match(privacyText, /Datenschutzerklärung/);
        assert.match(privacyText, /h1\{overflow-wrap:anywhere\}/);
        assert.match(privacyText, /Social-Media- und TikTok-Verknüpfung/);
        assert.match(privacyText, /Art\. 6 Abs\. 1 lit\. b DSGVO/);
        const opportunitiesAccessibilityPage = await fetch(`${baseUrl}/opportunities`);
        assert.equal(opportunitiesAccessibilityPage.status, 200);
        assert.match(await opportunitiesAccessibilityPage.text(), /name="website" aria-label="Website – leer lassen" aria-hidden="true"/);
        for (const route of ['/datenschutz', '/legal/privacy', '/privacy-policy', '/impressum', '/legal/imprint', '/agb', '/nutzungsbedingungen', '/legal/terms', '/terms-of-service']) {
            assert.equal((await fetch(`${baseUrl}${route}`)).status, 200, route);
        }
        const imprint = await fetch(`${baseUrl}/imprint`);
        assert.match(await imprint.text(), /Verbraucherstreitbeilegung/);
        const terms = await fetch(`${baseUrl}/terms`);
        const termsText = await terms.text();
        assert.match(termsText, /TikTok-Integration/);
        assert.match(termsText, /Opportunity-Reservierung von 1 EUR/);
        const publicStatus = await fetch(`${baseUrl}/api/public-status`);
        assert.equal(publicStatus.status, 200);
        const publicStatusData = await publicStatus.json();
        assert.equal(publicStatusData.status, 'operational');
        assert.equal(publicStatusData.schemaVersion, 36);
        assert.equal(publicStatusData.capabilities.portal, true);
        const support = await fetch(`${baseUrl}/api/support`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ category: 'technical', email: 'support@example.com', message: 'Ein reproduzierbares technisches Problem.' }),
        });
        assert.equal(support.status, 201);
        assert.equal((await support.json()).status, 'open');
        const supportPage = await fetch(`${baseUrl}/support`);
        assert.match(await supportPage.text(), /support-form/);
        const publicDemand = await fetch(`${baseUrl}/api/public/demand/signals`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ title: 'Rechnungsabgleich kostet kleine Teams täglich Zeit', description: 'Kleine Teams müssen Belege und Rechnungen manuell abgleichen und benötigen eine sichere einfache Lösung.', category: 'finance', targetMarket: 'Deutschland', willingnessToPayMinor: 4900, urgency: 5, consent: true }),
        });
        assert.equal(publicDemand.status, 201);
        const publicOpportunities = await fetch(`${baseUrl}/api/public/demand/opportunities`);
        assert.equal(publicOpportunities.status, 200);
        const publicOpportunityData = await publicOpportunities.json();
        assert.ok(publicOpportunityData.opportunities.length >= 1);
        assert.ok(publicOpportunityData.opportunities[0].clusterKey);
        const opportunitiesPage = await fetch(`${baseUrl}/opportunities`);
        assert.equal(opportunitiesPage.status, 200);
        assert.match(await opportunitiesPage.text(), /Demand Compiler|DEMAND COMPILER/);
        const statusPage = await fetch(`${baseUrl}/status`);
        assert.match(await statusPage.text(), /Systemstatus/);
        const robots = await fetch(`${baseUrl}/robots.txt`);
        assert.equal(robots.status, 200);
        assert.match(await robots.text(), /Sitemap: http:\/\/127\.0\.0\.1:\d+\/sitemap\.xml/);
        const sitemap = await fetch(`${baseUrl}/sitemap.xml`);
        assert.equal(sitemap.status, 200);
        assert.match(await sitemap.text(), /<loc>http:\/\/127\.0\.0\.1:\d+\/<\/loc>/);
        const firewallProductPage = await fetch(`${baseUrl}/products/agent-firewall`);
        const evidenceProductPage = await fetch(`${baseUrl}/products/evidence-layer`);
        assert.equal(firewallProductPage.status, 200);
        assert.match(await firewallProductPage.text(), /eigenständig abonnierbar/);
        assert.equal(evidenceProductPage.status, 200);
        assert.match(await evidenceProductPage.text(), /Evidence & Dispute Layer/);
        assert.match(await (await fetch(`${baseUrl}/docs/agent-firewall`)).text(), /firewall:decide/);
        assert.match(await (await fetch(`${baseUrl}/docs/evidence-layer`)).text(), /evidence:record.write/);
        const contracts = await (await fetch(`${baseUrl}/api/product-contracts`)).json();
        assert.ok(!contracts.contracts.agent_firewall.scopes.includes('evidence:export'));
        assert.ok(!contracts.contracts.evidence_layer.scopes.includes('firewall:decide'));
        const starterClick = await fetch(`${baseUrl}/go/starter?source=test&medium=organic&campaign=launch&variant=outcome`, { redirect: 'manual' });
        assert.equal(starterClick.status, 302);
        assert.ok(starterClick.headers.get('location').startsWith(`${baseUrl}/starter`));
        assert.match(starterClick.headers.get('location'), /source=test/);
        const starterPage = await fetch(starterClick.headers.get('location'));
        assert.equal(starterPage.status, 200);
        const starterHtml = await starterPage.text();
        assert.match(starterHtml, /14-Tage-Validierung/);
        assert.match(starterHtml, /belegbaren nächsten Schritten/);
        assert.match(starterHtml, /\/go\/starter\/cta/);
        const starterCta = await fetch(`${baseUrl}/go/starter/cta?source=test&medium=organic&campaign=launch&variant=outcome`, { redirect: 'manual' });
        assert.equal(starterCta.status, 302);
        assert.match(starterCta.headers.get('location'), /\/register\?/);
        const landingEvent = await getDatabaseRow(databasePath, `SELECT COUNT(*) AS count FROM portal_funnel_events WHERE event_type = 'landing_view' AND variant = 'outcome' AND is_bot = 0`);
        const ctaEvent = await getDatabaseRow(databasePath, `SELECT COUNT(*) AS count FROM portal_funnel_events WHERE event_type = 'cta_click' AND variant = 'outcome' AND is_bot = 0`);
        assert.ok(landingEvent.count >= 1);
        assert.ok(ctaEvent.count >= 1);

        const unauthenticatedIdeas = await fetch(`${baseUrl}/api/ideas`);
        assert.equal(unauthenticatedIdeas.status, 401);

        const crossOrigin = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'https://attacker.example' },
            body: JSON.stringify({ email: 'first@example.com', password: 'correct horse battery staple' }),
        });
        assert.equal(crossOrigin.status, 403);

        const invalid = await fetch(`${baseUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'invalid@example.com', password: 'short' }),
        });
        assert.equal(invalid.status, 400);

        const invalidCheckoutClaim = await fetch(`${baseUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({
                email: 'checkout@example.com',
                password: 'correct horse battery staple',
                checkoutSessionId: 'not-a-stripe-session',
            }),
        });
        assert.equal(invalidCheckoutClaim.status, 400);

        const register = await fetch(`${baseUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'First@Example.com', password: 'correct horse battery staple' }),
        });
        assert.equal(register.status, 201);
        assert.equal((await register.json()).verificationRequired, true);
        const unverifiedLogin = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'first@example.com', password: 'correct horse battery staple' }),
        });
        assert.equal(unverifiedLogin.status, 403);
        const verificationLink = new URL(sentEmails.at(-1).textContent.split('\n')[0].replace(/^.*: /, ''));
        const verification = await fetch(`${baseUrl}/api/auth/verify-email`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ token: verificationLink.searchParams.get('token') }),
        });
        assert.equal(verification.status, 200);
        const firstCookie = verification.headers.get('set-cookie').split(';', 1)[0];
        assert.match(verification.headers.get('set-cookie'), /HttpOnly/);
        assert.match(verification.headers.get('set-cookie'), /SameSite=Lax/);
        const campaignSummary = await fetch(`${baseUrl}/api/marketing/campaign-summary`, { headers: { cookie: firstCookie } });
        assert.equal(campaignSummary.status, 200);
        const campaignData = await campaignSummary.json();
        assert.equal(campaignData.last7d, 1);
        assert.equal(campaignData.sources[0].source, 'test');
        const invalidVideoSeries = await fetch(`${baseUrl}/api/social/series`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ topic: 'x', count: 1 }),
        });
        assert.equal(invalidVideoSeries.status, 400);
        assert.match((await invalidVideoSeries.json()).error, /mindestens 3/);
        const invalidVideoQuality = await fetch(`${baseUrl}/api/social/series`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ topic: 'Kindgerechte Sternenfreunde', count: 1, qualityPreset: 'unbounded-8k' }),
        });
        assert.equal(invalidVideoQuality.status, 400);
        assert.match((await invalidVideoQuality.json()).error, /Videoqualität/);
        const firstIncome = await fetch(`${baseUrl}/api/first-income/blueprint`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ experience: 'Organisation und Handwerk', interests: 'lokale Firmen effizient unterstützen', availableHoursPerWeek: 6, startingBudget: 0, marketCountry: 'Deutschland' }),
        });
        assert.equal(firstIncome.status, 201);
        const firstIncomeData = await firstIncome.json();
        assert.equal(firstIncomeData.blueprint.pathways.length, 3);
        assert.equal(firstIncomeData.blueprint.revenueShare.platformPercent, 30);
        assert.equal(firstIncomeData.blueprint.revenueShare.ownerPercent, 70);
        assert.match(firstIncomeData.blueprint.disclaimers.join(' '), /Keine Einkommensgarantie/);
        const sessionsResponse = await fetch(`${baseUrl}/api/account/sessions`, { headers: { cookie: firstCookie } });
        assert.equal(sessionsResponse.status, 200);
        const sessions = (await sessionsResponse.json()).sessions;
        assert.equal(sessions.length, 1);
        assert.equal(sessions[0].current, true);
        assert.match(sessions[0].id, /^[a-f0-9]{16}$/);
        const currentSessionRevoke = await fetch(`${baseUrl}/api/account/sessions/${sessions[0].id}`, { method: 'DELETE', headers: { cookie: firstCookie, origin: baseUrl } });
        assert.equal(currentSessionRevoke.status, 409);
        const auditResponse = await fetch(`${baseUrl}/api/account/audit`, { headers: { cookie: firstCookie } });
        assert.equal(auditResponse.status, 200);
        assert.equal((await auditResponse.json()).events[0].eventType, 'session.created');

        const dashboard = await fetch(`${baseUrl}/dashboard`, { headers: { cookie: firstCookie } });
        assert.equal(dashboard.status, 200);
        const dashboardHtml = await dashboard.text();
        assert.match(dashboardHtml, /Dein Arbeitsbereich/);
        assert.match(dashboardHtml, /Hallo, was ist dein nächster Schritt/);
        assert.match(dashboardHtml, /data-panel="start"/);
        assert.match(dashboardHtml, /data-panel="ideas"/);
        assert.match(dashboardHtml, /data-panel="evidence"/);
        assert.match(dashboardHtml, /data-panel="products"/);
        assert.match(dashboardHtml, /data-panel="account"/);
        assert.match(dashboardHtml, /Meinen einfachen Plan erstellen/);
        assert.match(dashboardHtml, /Meine Daten herunterladen/);
        assert.doesNotMatch(dashboardHtml, /Komplette Belegschaft anlegen/);
        assert.doesNotMatch(dashboardHtml, /Offline-Render-Hub/);
        assert.doesNotMatch(dashboardHtml, /universal-agent-form/);
        assert.doesNotMatch(dashboardHtml, /autonomy-emergency-stop-form/);
        assert.doesNotMatch(dashboardHtml, /localRenderCapabilities/);
        assert.doesNotMatch(dashboardHtml, /MediaRecorder/);
        const socialUploadWithoutRights = await fetch(`${baseUrl}/api/social/media/upload`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl, 'content-type': 'video/mp4' }, body: Buffer.alloc(2048) });
        assert.equal(socialUploadWithoutRights.status, 403);
        const socialUpload = await fetch(`${baseUrl}/api/social/media/upload`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl, 'content-type': 'video/mp4', 'x-media-rights-confirmed': 'true', 'x-media-filename': 'owned-video.mp4' }, body: Buffer.alloc(2048) });
        assert.equal(socialUpload.status, 201);
        const socialMedia = (await socialUpload.json()).media;
        const clipPlan = await fetch(`${baseUrl}/api/social/clips/plan`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl, 'content-type': 'application/json' }, body: JSON.stringify({ mediaId: socialMedia.id, format: '9:16', segments: '00:00 - 00:10\n00:20 - 00:30' }) });
        assert.equal(clipPlan.status, 202);
        assert.equal((await clipPlan.json()).queued, 2);
        const workspaceCreate = await fetch(`${baseUrl}/api/workspace/projects`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Website Pilot', language: 'javascript', description: 'Sicherer Nutzerarbeitsbereich' }) });
        assert.equal(workspaceCreate.status, 201);
        const workspaceProject = (await workspaceCreate.json()).project;
        const fileWrite = await fetch(`${baseUrl}/api/workspace/projects/${workspaceProject.id}/file`, { method: 'PUT', headers: { cookie: firstCookie, origin: baseUrl, 'content-type': 'application/json' }, body: JSON.stringify({ path: 'src/index.js', content: 'export const ready = true;\n' }) });
        assert.equal(fileWrite.status, 200);
        const fileRead = await fetch(`${baseUrl}/api/workspace/projects/${workspaceProject.id}/file?path=src%2Findex.js`, { headers: { cookie: firstCookie } });
        assert.equal(fileRead.status, 200);
        assert.match((await fileRead.json()).file.content, /ready = true/);
        const traversal = await fetch(`${baseUrl}/api/workspace/projects/${workspaceProject.id}/file?path=..%2Fsecret.txt`, { headers: { cookie: firstCookie } });
        assert.equal(traversal.status, 403);
        const workspaceValidation = await fetch(`${baseUrl}/api/workspace/projects/${workspaceProject.id}/validate`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl } });
        assert.equal((await workspaceValidation.json()).files >= 1, true);
        const companionDownload = await fetch(`${baseUrl}/assets/naturvitale-browser-companion.zip`);
        assert.equal(companionDownload.status, 200);
        assert.equal((await companionDownload.arrayBuffer()).byteLength > 1000, true);
        const browserTask = await fetch(`${baseUrl}/api/workspace/browser/tasks`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl, 'content-type': 'application/json' }, body: JSON.stringify({ platform: 'youtube', goal: 'YouTube-Konto sicher verbinden' }) });
        assert.equal(browserTask.status, 201);
        const createdBrowserTask = (await browserTask.json()).task;
        assert.equal(createdBrowserTask.currentStep, 'login');
        const outOfOrderStep = await fetch(`${baseUrl}/api/workspace/browser/tasks/${createdBrowserTask.id}/advance`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl, 'content-type': 'application/json' }, body: JSON.stringify({ step: 'consent' }) });
        assert.equal(outOfOrderStep.status, 409);

        const socialOverview = await fetch(`${baseUrl}/api/social/overview`, { headers: { cookie: firstCookie } });
        assert.equal(socialOverview.status, 200);
        const socialData = await socialOverview.json();
        assert.equal(socialData.clips.length, 2);
        assert.ok(socialData.clips[0].progress >= 0 && socialData.clips[0].progress <= 100);
        assert.equal(socialData.providers.length, 5);
        assert.deepEqual(socialData.accountHealth, []);
        const accountConstraint = await getDatabaseRow(databasePath, `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'portal_social_accounts'`);
        assert.match(accountConstraint.sql, /provider_account_id/);
        const deleteQueuedClip = await fetch(`${baseUrl}/api/social/clips/${socialData.clips[0].id}`, { method: 'DELETE', headers: { cookie: firstCookie, origin: baseUrl } });
        assert.equal(deleteQueuedClip.status, 204);
        const unauthenticatedDashboard = await fetch(`${baseUrl}/dashboard`, { redirect: 'manual' });
        assert.equal(unauthenticatedDashboard.status, 302);
        assert.equal(unauthenticatedDashboard.headers.get('location'), '/login');
        const ownerEntryPage = await fetch(`${baseUrl}/owner`);
        assert.equal(ownerEntryPage.status, 200);
        const ownerEntryHtml = await ownerEntryPage.text();
        assert.match(ownerEntryHtml, /NV Owner Workspace/);
        assert.match(ownerEntryHtml, /selector\.startsWith\('#'\)/);
        assert.match(ownerEntryHtml, /selector\.slice\(1\)/);
        assert.match(ownerEntryHtml, /\$\('#owner-login'\)\.onsubmit/);
        const loginPage = await fetch(`${baseUrl}/login`);
        const loginHtml = await loginPage.text();
        assert.match(loginHtml, /function renderAuth/);
        assert.match(loginHtml, /\$\('#auth-password-label'\)\.hidden = isVerify/);
        assert.match(loginHtml, /\$\('#auth-password'\)\.required = !isVerify/);

        const guideQuestion = await fetch(`${baseUrl}/api/studio/guide`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ question: 'Wie starte ich sicher mit meinem ersten Agenten-Team?' }),
        });
        assert.equal(guideQuestion.status, 201);
        const guideData = await guideQuestion.json();
        assert.equal(guideData.disclosure, 'synthetic_ai_guide');
        assert.equal(guideData.chapter, 1);
        assert.equal(guideData.history.length, 2);
        const englishGuide = await fetch(`${baseUrl}/api/studio/guide`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ question: 'How do I safely start my first agent team?', language: 'en' }),
        });
        assert.equal(englishGuide.status, 201);
        assert.match((await englishGuide.json()).answer, /safely|revenue|agent/i);
        const studioAgentCreate = await fetch(`${baseUrl}/api/studio/agents`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ name: 'Mara Sales', role: 'Qualifizierte Vertriebsanfragen', autonomyLevel: 'approved', objective: 'Qualifizierte Anfragen strukturieren und an den Nutzer zur Freigabe übergeben.' }),
        });
        assert.equal(studioAgentCreate.status, 201);
        const agentRunCreate = await fetch(`${baseUrl}/api/studio/agents/${(await studioAgentCreate.clone().json()).agent.id}/run`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ mission: 'Strukturiere einen sicheren Pilot für einen neuen SaaS-Vertrieb.' }),
        });
        assert.equal(agentRunCreate.status, 201);
        assert.equal((await agentRunCreate.json()).run.status, 'completed');
        const studioProductionCreate = await fetch(`${baseUrl}/api/studio/productions`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ kind: 'custom_app', title: 'Kundenportal', brief: 'Ein sicheres Kundenportal mit Anmeldung, Projekten und Freigaben erstellen.' }),
        });
        assert.equal(studioProductionCreate.status, 201);
        const studioOverview = await (await fetch(`${baseUrl}/api/studio`, { headers: { cookie: firstCookie } })).json();
        assert.equal(studioOverview.agents[0].name, 'Mara Sales');
        assert.equal(studioOverview.productions[0].status, 'briefed');
        assert.equal(studioOverview.policy.minimumAge, 18);
        assert.equal(studioOverview.policy.maxParallelAgents, 'auto');
        assert.equal(studioOverview.policy.externalContact, 'consent_required');
        assert.equal(studioOverview.policy.autonomousMultiplication, 'adaptive_workforce');
        assert.ok(studioOverview.roleCatalog.some(role => role.name === 'Innovation Agent'));
        assert.ok(studioOverview.roleCatalog.some(role => role.name === 'Revenue Agent'));
        assert.ok(studioOverview.roleCatalog.some(role => role.name === 'Master-Orchestrator'));
        assert.ok(studioOverview.roleCatalog.some(role => role.name === 'Smart-Resume-Agent'));
        assert.ok(studioOverview.roleCatalog.some(role => role.name === 'Conversion- & Funnel-Agent'));
        const universalTaskCreate = await fetch(`${baseUrl}/api/universal-agent/tasks`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ prompt: 'Entwickle eine Kinderserie, lege das Projekt an und richte YouTube sicher ein.' }),
        });
        assert.equal(universalTaskCreate.status, 201);
        const universalTask = (await universalTaskCreate.json()).task;
        assert.deepEqual(universalTask.output.actions.map(action => action.type), ['series', 'workspace', 'browser']);
        const universalTaskList = await fetch(`${baseUrl}/api/universal-agent/tasks`, { headers: { cookie: firstCookie } });
        assert.equal(universalTaskList.status, 200);
        assert.equal((await universalTaskList.json()).tasks[0].id, universalTask.id);
        const executeUniversalWorkspace = await fetch(`${baseUrl}/api/universal-agent/tasks/${universalTask.id}/execute`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ actionId: 'create-workspace' }),
        });
        assert.equal(executeUniversalWorkspace.status, 200);
        assert.ok((await executeUniversalWorkspace.json()).result.projectId);
        const executeUniversalBrowser = await fetch(`${baseUrl}/api/universal-agent/tasks/${universalTask.id}/execute`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ actionId: 'guide-browser' }),
        });
        assert.equal(executeUniversalBrowser.status, 200);
        const universalBrowserTask = (await executeUniversalBrowser.json()).result;
        assert.equal(universalBrowserTask.platform, 'youtube');
        const observeUniversalBrowser = await fetch(`${baseUrl}/api/workspace/browser/tasks/${universalBrowserTask.browserTaskId}/observe`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ hostname: 'studio.youtube.com', visible: true }),
        });
        assert.equal(observeUniversalBrowser.status, 200);
        const rejectUniversalObservation = await fetch(`${baseUrl}/api/workspace/browser/tasks/${universalBrowserTask.browserTaskId}/observe`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ hostname: 'example.test', visible: true }),
        });
        assert.equal(rejectUniversalObservation.status, 403);
        const webAgentTaskResponse = await fetch(`${baseUrl}/api/universal-agent/tasks`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ prompt: 'Bitte prüfe https://example.com/angebot?token=private#konto' }),
        });
        assert.equal(webAgentTaskResponse.status, 201);
        const webAgentTask = (await webAgentTaskResponse.json()).task;
        const webAction = webAgentTask.output.actions.find(action => action.type === 'browser');
        assert.equal(webAction.platform, 'web');
        assert.equal(webAction.url, 'https://example.com/angebot');
        assert.doesNotMatch(JSON.stringify(webAgentTask), /private|token=/);
        const executeWebAgentTask = await fetch(`${baseUrl}/api/universal-agent/tasks/${webAgentTask.id}/execute`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ actionId: webAction.id }),
        });
        assert.equal(executeWebAgentTask.status, 200);
        const webBrowserTask = (await executeWebAgentTask.json()).result;
        assert.equal(webBrowserTask.url, 'https://example.com/angebot');
        const observeRequestedDomain = await fetch(`${baseUrl}/api/workspace/browser/tasks/${webBrowserTask.browserTaskId}/observe`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ hostname: 'example.com', visible: true }),
        });
        assert.equal(observeRequestedDomain.status, 200);
        const rejectOtherDomain = await fetch(`${baseUrl}/api/workspace/browser/tasks/${webBrowserTask.browserTaskId}/observe`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ hostname: 'other.example.com', visible: true }),
        });
        assert.equal(rejectOtherDomain.status, 403);
        const bootstrapAgents = await fetch(`${baseUrl}/api/studio/agents/bootstrap`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl } });
        assert.equal(bootstrapAgents.status, 201);
        const bootstrapData = await bootstrapAgents.json();
        assert.ok(bootstrapData.total >= 50);
        const ventureCreate = await fetch(`${baseUrl}/api/ventures`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ name: 'Local Growth Pilot', niche: 'Dienstleistungsakquise', targetMarket: 'Deutschland', offer: 'Qualifizierte Termin- und Angebotsautomatisierung', monthlyGoalCents: 100000 }),
        });
        assert.equal(ventureCreate.status, 201);
        const venture = (await ventureCreate.json()).venture;
        const revenueCreate = await fetch(`${baseUrl}/api/ventures/${venture.id}/revenue`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ amountCents: 10000, source: 'stripe', externalReference: 'pi_test_venture_1' }),
        });
        assert.equal(revenueCreate.status, 201);
        const revenue = await revenueCreate.json();
        assert.equal(revenue.revenue.platformShareCents, 3000);
        assert.equal(revenue.revenue.ownerShareCents, 7000);
        const pendingPortfolio = await (await fetch(`${baseUrl}/api/ventures`, { headers: { cookie: firstCookie } })).json();
        assert.equal(pendingPortfolio.totals.revenueCents, 0);
        assert.equal(pendingPortfolio.revenues[0].status, 'pending');
        const capability = await fetch(`${baseUrl}/api/economic-exchange/listings`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ ventureId: venture.id, side: 'capability', title: 'Lokale Webentwicklung und Automation', category: 'software', targetMarket: 'Deutschland', priceModel: 'fixed', tags: ['web', 'automation'], description: 'Sichere Webentwicklung und Prozessautomation für kleine Dienstleister.' }),
        });
        assert.equal(capability.status, 201);
        const demandVentureResponse = await fetch(`${baseUrl}/api/ventures`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ name: 'Automation Demand Pilot', niche: 'Lokale Dienstleister', targetMarket: 'Deutschland', offer: 'Sichere Web- und Automationskoordination für Betriebe', monthlyGoalCents: 200000 }),
        });
        const demandVenture = (await demandVentureResponse.json()).venture;
        const demand = await fetch(`${baseUrl}/api/economic-exchange/listings`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ ventureId: demandVenture.id, side: 'demand', title: 'Web Automation für lokale Betriebe', category: 'software', targetMarket: 'Deutschland', priceModel: 'fixed', tags: ['web', 'automation'], description: 'Wir suchen Webentwicklung und Automation für lokale Betriebe.' }),
        });
        assert.equal(demand.status, 201);
        const matchRun = await fetch(`${baseUrl}/api/economic-exchange/match`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl } });
        assert.equal(matchRun.status, 200);
        assert.ok((await matchRun.json()).created >= 1);
        const exchange = await (await fetch(`${baseUrl}/api/economic-exchange`, { headers: { cookie: firstCookie } })).json();
        assert.equal(exchange.listings.length, 2);
        assert.ok(exchange.matches.some(match => match.score >= 35 && match.status === 'proposed'));
        const demandSignal = await fetch(`${baseUrl}/api/demand-compiler/signals`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ title: 'Buchhaltung kostet kleine Teams täglich Zeit', description: 'Rechnungen und Belege müssen von kleinen Teams manuell abgeglichen werden und verursachen wiederkehrende Verzögerungen.', category: 'finance', targetMarket: 'Deutschland', willingnessToPayMinor: 4900, reservationMinor: 0, urgency: 5, verificationStatus: 'interviewed' }),
        });
        assert.equal(demandSignal.status, 201);
        const compileDemand = await fetch(`${baseUrl}/api/demand-compiler/compile`, { method: 'POST', headers: { cookie: firstCookie, origin: baseUrl } });
        assert.equal(compileDemand.status, 200);
        const demandData = await compileDemand.json();
        assert.equal(demandData.clusters.length, 1);
        assert.equal(demandData.clusters[0].signalCount, 1);
        const codeTaskResponse = await fetch(`${baseUrl}/api/code-agent/tasks`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                title: 'Eingaben absichern',
                taskType: 'review',
                language: 'typescript',
                instructions: 'Prüfe eine API-Validierung auf Fehlerfälle und Tenant-Isolation.',
                source: 'export function parse(input: unknown) { return input; }',
            }),
        });
        assert.equal(codeTaskResponse.status, 201);
        const codeTask = (await codeTaskResponse.json()).task;
        assert.equal(codeTask.costCents, 0);
        assert.equal(codeTask.externalModelCalls, 0);
        assert.match(codeTask.result, /Tenant-Isolation|Eingaben/);
        const codeTasks = await fetch(`${baseUrl}/api/code-agent/tasks`, { headers: { cookie: firstCookie } });
        const codeTaskList = await codeTasks.json();
        assert.equal(codeTaskList.monthlyUsed, 1);
        assert.equal(codeTaskList.monthlyLimit, 20);
        assert.equal(codeTaskList.tasks[0].id, codeTask.id);

        const ideaResponse = await fetch(`${baseUrl}/api/ideas/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                topic: 'Gesunde Mahlzeiten',
                audience: 'Schichtarbeitende',
                ...businessAssumptions,
            }),
        });
        assert.equal(ideaResponse.status, 201);
        const generatedIdea = await ideaResponse.json();
        assert.equal(generatedIdea.idea.idea.title, 'Pilot: Gesunde Mahlzeiten');
        assert.equal(generatedIdea.idea.idea.generationMethod, 'local_template');
        assert.match(generatedIdea.idea.idea.executionPolicy, /keine externe Aktion/i);
        assert.equal(generatedIdea.idea.idea.commercialCase.monthlyProjection.revenue, 490);
        assert.equal(generatedIdea.idea.idea.commercialCase.monthlyProjection.operatingResultBeforeTax, 290);
        assert.equal(generatedIdea.idea.idea.commercialCase.monthlyProjection.breakEvenMonthlySales, 3);
        assert.equal(generatedIdea.idea.idea.commercialCase.taxStatus, 'not_calculated');
        assert.deepEqual(generatedIdea.idea.idea.commercialCase.taxProfile, {
            status: 'reference_only',
            vatRatePercent: 19,
            verifiedAt: '2026-01-15T00:00:00.000Z',
            verifiedBy: 'Test-Steuerberatung',
            sourceUrl: 'https://tax.example.test/germany',
        });
        assert.equal(generatedIdea.idea.idea.commercialCase.industryLabel, 'Gastronomie');
        assert.equal(generatedIdea.idea.idea.industryValidationSteps.length, 3);
        assert.equal(generatedIdea.idea.validationActions.length, 3);
        const autonomyInitial = await fetch(`${baseUrl}/api/autonomy/state`, { headers: { cookie: firstCookie } });
        assert.equal(autonomyInitial.status, 200);
        const autonomyInitialData = await autonomyInitial.json();
        assert.equal(autonomyInitialData.profile.autonomyLevel, 'assist');
        const autonomyProfileUpdate = await fetch(`${baseUrl}/api/autonomy/profile`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                autonomyLevel: 'autonomous',
                profile: {
                    preferredAudience: 'Lokale Dienstleister',
                    preferredMarket: 'Deutschland',
                    focusTopic: 'Angebotsautomatisierung',
                    focusGoal: 'Pilot in 14 Tagen testen',
                    ventureNiche: 'Service-Operations',
                },
            }),
        });
        assert.equal(autonomyProfileUpdate.status, 200);
        const paymentPolicyWithoutPersistedSetup = await fetch(`${baseUrl}/api/autonomy/policies/payment`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                enabled: true,
                scope: 'Nur freigegebene Rechnungszahlungen.',
                paymentPerActionCapCents: 1000,
                paymentDailyCapCents: 1500,
                requireHighConfidence: true,
                requireChecksPassed: true,
            }),
        });
        assert.equal(paymentPolicyWithoutPersistedSetup.status, 409);
        const persistedPaymentPolicy = await fetch(`${baseUrl}/api/autonomy/policies/payment`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                enabled: false,
                scope: 'Nur freigegebene Rechnungszahlungen.',
                paymentPerActionCapCents: 1000,
                paymentDailyCapCents: 1500,
                requireHighConfidence: true,
                requireChecksPassed: true,
            }),
        });
        assert.equal(persistedPaymentPolicy.status, 200);
        const controlCheck = await fetch(`${baseUrl}/api/autonomy/control-checks/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(controlCheck.status, 200);
        assert.equal((await controlCheck.json()).passed, true);
        const enablePaymentPolicy = await fetch(`${baseUrl}/api/autonomy/policies/payment`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                enabled: true,
                scope: 'Nur freigegebene Rechnungszahlungen.',
                paymentPerActionCapCents: 1000,
                paymentDailyCapCents: 1500,
                requireHighConfidence: true,
                requireChecksPassed: true,
            }),
        });
        assert.equal(enablePaymentPolicy.status, 200);
        const shortPublishingPolicy = await fetch(`${baseUrl}/api/autonomy/policies/publishing`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                enabled: true,
                scope: 'Nur interne Entwürfe mit Freigabegrenze.',
                expiresAt: new Date(Date.now() + 50).toISOString(),
                requireHighConfidence: true,
                requireChecksPassed: true,
            }),
        });
        assert.equal(shortPublishingPolicy.status, 200);
        await new Promise(resolve => setTimeout(resolve, 75));
        const ideaSuggestions = await fetch(`${baseUrl}/api/autonomy/suggestions/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ contextType: 'idea-form', formData: { topic: '', marketCountry: 'Deutschland' } }),
        });
        assert.equal(ideaSuggestions.status, 201);
        const suggestionsPayload = await ideaSuggestions.json();
        assert.ok(suggestionsPayload.suggestions.length >= 5);
        assert.equal(suggestionsPayload.suggestions[0].contextType, 'idea-form');
        const firstSuggestionId = suggestionsPayload.suggestions[0].id;
        const applySuggestion = await fetch(`${baseUrl}/api/autonomy/suggestions/${firstSuggestionId}/apply`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(applySuggestion.status, 200);
        const acceptSuggestion = await fetch(`${baseUrl}/api/autonomy/suggestions/${firstSuggestionId}/accept`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(acceptSuggestion.status, 200);
        const runMissions = await fetch(`${baseUrl}/api/autonomy/missions/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(runMissions.status, 201);
        const missionPayload = await runMissions.json();
        const pendingApproval = missionPayload.approvals.find(item => item.status === 'pending');
        assert.ok(pendingApproval);
        const approveExternal = await fetch(`${baseUrl}/api/autonomy/approvals/${pendingApproval.id}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ decision: 'approve' }),
        });
        assert.equal(approveExternal.status, 200);
        const emergencyStopOn = await fetch(`${baseUrl}/api/autonomy/emergency-stop`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ enabled: true, reason: 'Nachttest' }),
        });
        assert.equal(emergencyStopOn.status, 200);
        const emergencyRun = await fetch(`${baseUrl}/api/autonomy/missions/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(emergencyRun.status, 201);
        const emergencyRunPayload = await emergencyRun.json();
        assert.ok(emergencyRunPayload.missions.every(item => item.status === 'pending'));
        const emergencyStopOff = await fetch(`${baseUrl}/api/autonomy/emergency-stop`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ enabled: false, reason: 'Freigabe erteilt' }),
        });
        assert.equal(emergencyStopOff.status, 200);
        const policyEnforcedRun = await fetch(`${baseUrl}/api/autonomy/missions/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(policyEnforcedRun.status, 201);
        const policyEnforcedPayload = await policyEnforcedRun.json();
        const paymentPending = policyEnforcedPayload.approvals.find(item => item.actionType === 'payment');
        assert.ok(paymentPending);
        assert.equal(paymentPending.payload.reason, 'payment-per-action-cap-exceeded');
        const publishingPending = policyEnforcedPayload.approvals.find(item => item.actionType === 'publishing');
        assert.ok(publishingPending);
        assert.equal(publishingPending.payload.reason, 'policy-missing-or-expired');
        const autonomyAfterPolicies = await fetch(`${baseUrl}/api/autonomy/state`, { headers: { cookie: firstCookie } });
        assert.equal(autonomyAfterPolicies.status, 200);
        const autonomyAfterPoliciesData = await autonomyAfterPolicies.json();
        assert.equal(autonomyAfterPoliciesData.executionStatus.emergencyStopEnabled, false);
        assert.ok(autonomyAfterPoliciesData.overnightDigest.totalEvents >= 1);
        assert.ok(Array.isArray(autonomyAfterPoliciesData.auditLog));
        const businessTenantId = 'tenant-first-company';
        const createdDnaVersion = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/business-dna/versions`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    label: 'Phase-2-Baseline',
                    dna: {
                        companyProfile: 'B2B Services mit wiederholbarer Lead-Validierung.',
                        goals: ['Pilot in 14 Tagen validieren', 'Messbare Angebotsroutine aufsetzen'],
                    },
                }),
            },
        );
        assert.equal(createdDnaVersion.status, 201);
        const dnaVersionPayload = await createdDnaVersion.json();
        const dnaVersionId = dnaVersionPayload.businessDnaVersion.id;
        const listedDnaVersions = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/business-dna/versions`,
            { headers: { cookie: firstCookie } },
        );
        assert.equal(listedDnaVersions.status, 200);
        assert.equal((await listedDnaVersions.json()).versions.length, 1);
        const writeCommandMission = await fetch(`${baseUrl}/api/autonomy/business-os/missions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                tenantId: businessTenantId,
                businessDnaVersionId: dnaVersionId,
                title: 'Unsichere Mission',
                objective: 'Versucht nicht erlaubte Dateiänderung.',
                safeTaskCommand: '/local write agent-output/blocked.txt -- should fail',
            }),
        });
        assert.equal(writeCommandMission.status, 400);
        const createdBusinessMission = await fetch(`${baseUrl}/api/autonomy/business-os/missions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                tenantId: businessTenantId,
                businessDnaVersionId: dnaVersionId,
                title: 'Deterministische Validierung',
                objective: 'Führe eine deterministische lokale Statusprüfung ohne externe APIs aus.',
                safeTaskCommand: '/local status',
            }),
        });
        assert.equal(createdBusinessMission.status, 201);
        const businessMission = (await createdBusinessMission.json()).mission;
        const businessMissionId = businessMission.id;
        const executeBeforeApproval = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/execute-safe-task`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(executeBeforeApproval.status, 409);
        const approveExecution = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/approvals`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ decision: 'approve', note: 'Execution approved in portal test' }),
        });
        assert.equal(approveExecution.status, 200);
        const executeBusinessMission = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/execute-safe-task`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(executeBusinessMission.status, 200);
        const executeBusinessPayload = await executeBusinessMission.json();
        assert.equal(executeBusinessPayload.status, 'awaiting_evidence');
        assert.equal(executeBusinessPayload.result.externalModelCalls, false);
        const completeWithoutEvidence = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/approvals`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ decision: 'approve' }),
        });
        assert.equal(completeWithoutEvidence.status, 409);
        const addEvidence = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/evidence`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                evidenceType: 'proof-note',
                summary: 'Der lokale Statuslauf wurde erfolgreich und nachvollziehbar ausgeführt.',
                payload: { source: 'portal-integration-test', deterministic: true },
            }),
        });
        assert.equal(addEvidence.status, 201);
        const evidenceId = (await addEvidence.json()).evidenceId;
        const listEvidence = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/evidence`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(listEvidence.status, 200);
        assert.equal((await listEvidence.json()).evidence.length, 1);
        const completeMission = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/approvals`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ decision: 'approve', note: 'Completion approved in portal test' }),
        });
        assert.equal(completeMission.status, 200);
        assert.equal((await completeMission.json()).status, 'completed');
        const missionFlow = await fetch(`${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/missions`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(missionFlow.status, 200);
        const missionFlowPayload = await missionFlow.json();
        assert.ok(missionFlowPayload.missions.some(item => item.id === businessMissionId && item.status === 'completed' && item.evidenceCount >= 1));
        const approvalHistory = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/approvals`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(approvalHistory.status, 200);
        assert.equal((await approvalHistory.json()).approvals.length, 2);
        const businessTemplates = await fetch(`${baseUrl}/api/autonomy/business-os/templates?industry=ecommerce`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(businessTemplates.status, 200);
        const businessTemplatesPayload = await businessTemplates.json();
        assert.equal(businessTemplatesPayload.templates.length, 1);
        assert.equal(Array.isArray(businessTemplatesPayload.templates[0].roles), true);
        const createdExperiment = await fetch(`${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/experiments`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                businessDnaVersionId: dnaVersionId,
                missionId: businessMissionId,
                hypothesis: 'Ein konkretes Angebot im E-Mail-Kanal erzeugt in 14 Tagen 5 qualifizierte Antworten.',
                target: '5 qualifizierte Antworten',
                budgetMinor: 15000,
                currency: 'EUR',
                channel: 'email',
            }),
        });
        assert.equal(createdExperiment.status, 201);
        const createdExperimentPayload = await createdExperiment.json();
        const experimentId = createdExperimentPayload.experiment.id;
        const updatedExperiment = await fetch(`${baseUrl}/api/autonomy/business-os/experiments/${experimentId}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                status: 'validated',
                outcome: 'Antwortquote über Zielwert; Nachfrage signalisiert.',
                evidenceMissionId: businessMissionId,
                evidenceRecordId: evidenceId,
                evidenceLink: 'https://crm.example.test/deals/123',
            }),
        });
        assert.equal(updatedExperiment.status, 200);
        assert.equal((await updatedExperiment.json()).experiment.status, 'validated');
        const listedExperiments = await fetch(`${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/experiments`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(listedExperiments.status, 200);
        assert.equal((await listedExperiments.json()).experiments.length >= 1, true);
        const createdWebhookKey = await fetch(`${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/webhook-keys`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ label: 'CRM Test Key' }),
        });
        assert.equal(createdWebhookKey.status, 201);
        const createdWebhookKeyPayload = await createdWebhookKey.json();
        assert.match(createdWebhookKeyPayload.bearerToken, /^nvbos_/);
        const defaultIntegrationPolicy = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/integrations/policies`,
            { headers: { cookie: firstCookie } },
        );
        assert.equal(defaultIntegrationPolicy.status, 200);
        const defaultIntegrationPolicyPayload = await defaultIntegrationPolicy.json();
        assert.equal(defaultIntegrationPolicyPayload.policy.requireExplicitConsent, true);
        assert.equal(defaultIntegrationPolicyPayload.policy.allowOutboundEmail, false);
        const createConnection = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/integrations/connections`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    businessUserId: 'owner',
                    provider: 'crm',
                    status: 'active',
                    config: { endpoint: 'https://crm.example.test/webhook', apiKey: 'sensitive-config-token' },
                    secret: { apiKey: 'top-secret-crm-key' },
                }),
            },
        );
        assert.equal(createConnection.status, 201);
        assert.equal((await createConnection.json()).connection.secretConfigured, true);
        const listedConnections = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/integrations/connections`,
            { headers: { cookie: firstCookie } },
        );
        assert.equal(listedConnections.status, 200);
        const listedConnectionsPayload = await listedConnections.json();
        const crmConnection = listedConnectionsPayload.connections.find(item => item.provider === 'crm' && item.businessUserId === 'owner');
        assert.equal(Boolean(crmConnection), true);
        assert.equal(crmConnection.secretMasked, '***');
        assert.equal(crmConnection.config.apiKey, '***');
        const integrationEventPayload = {
            provider: 'crm',
            payload: {
                sourceSystem: 'hubspot',
                sourceEventId: 'hubspot-deal-123',
                idempotencyKey: 'hubspot-deal-123-v1',
                eventType: 'crm.deal.won',
                summary: 'Deal won and externally verified.',
                status: 'verified',
                outcomeType: 'revenue',
                amountMinor: 420000,
                currency: 'EUR',
                businessDnaVersionId: dnaVersionId,
                missionId: businessMissionId,
                evidenceRecordId: evidenceId,
                occurredAt: '2026-12-01T10:00:00.000Z',
                payload: { dealId: '123', stage: 'closed_won' },
            },
        };
        const ingestIntegrationEvent = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/integrations/events`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify(integrationEventPayload),
            },
        );
        assert.equal(ingestIntegrationEvent.status, 201);
        const ingestIntegrationEventDuplicate = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/integrations/events`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify(integrationEventPayload),
            },
        );
        assert.equal(ingestIntegrationEventDuplicate.status, 202);
        assert.equal((await ingestIntegrationEventDuplicate.json()).duplicate, true);
        const integrationHealth = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/integrations/health`,
            { headers: { cookie: firstCookie } },
        );
        assert.equal(integrationHealth.status, 200);
        const integrationHealthPayload = await integrationHealth.json();
        assert.equal(integrationHealthPayload.schemaMigrationVersion, 36);
        assert.equal(integrationHealthPayload.conversions.verifiedOutcomeCount >= 1, true);
        assert.equal(integrationHealthPayload.events7d.some(item => item.status === 'duplicate'), true);
        const outboundWithoutConsent = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/integrations/outbound-actions`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    provider: 'crm',
                    actionType: 'email_send',
                    payload: { to: 'lead@example.test' },
                }),
            },
        );
        assert.equal(outboundWithoutConsent.status, 409);
        const enableIntegrationPolicy = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/integrations/policies`,
            {
                method: 'PUT',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    requireExplicitConsent: true,
                    requireSensitiveApproval: true,
                    allowOutboundEmail: true,
                    allowPaymentActions: true,
                }),
            },
        );
        assert.equal(enableIntegrationPolicy.status, 201);
        const outboundSensitiveBlocked = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/integrations/outbound-actions`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    provider: 'crm',
                    actionType: 'payment',
                    consentGranted: true,
                    payload: { amountMinor: 1500 },
                }),
            },
        );
        assert.equal(outboundSensitiveBlocked.status, 403);
        const operatingPlanResponse = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/operating-plan`,
            { headers: { cookie: firstCookie } },
        );
        assert.equal(operatingPlanResponse.status, 200);
        const operatingPlanPayload = await operatingPlanResponse.json();
        assert.equal(operatingPlanPayload.plan.status, 'active');
        const updatedOperatingPlan = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/operating-plan`,
            {
                method: 'PUT',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    goals: ['Evidence Coverage >= 90%'],
                    kpis: ['completed_runs >= 1'],
                    constraints: ['No payment actions', 'No contract actions', 'No publish actions'],
                    autonomyLevel: 'autonomous',
                    status: 'active',
                    perDayRunLimit: 12,
                    minimumIntervalMinutes: 5,
                    emergencyStopEnabled: false,
                    emergencyStopReason: '',
                }),
            },
        );
        assert.equal(updatedOperatingPlan.status, 201);
        const createdPlaybook = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/playbooks`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    name: 'Deterministic Validation Loop',
                    description: 'Erstellt, freigibt, führt aus, dokumentiert und schließt Missionen ab.',
                    intervalMinutes: 5,
                    stopOnFailure: true,
                    requireEvidence: true,
                    operations: [
                        {
                            operationType: 'create_mission',
                            payload: {
                                title: 'Playbook Mission',
                                objective: 'Deterministische Mission mit Evidence und Abschlussfreigabe.',
                                safeTaskCommand: '/local status',
                                businessDnaVersionId: dnaVersionId,
                            },
                        },
                        { operationType: 'approve_mission_execution', payload: {} },
                        { operationType: 'execute_mission_safe_task', payload: {} },
                        { operationType: 'record_mission_evidence', payload: { evidenceType: 'proof-note', summary: 'Playbook-eigene Evidence.', payload: { source: 'playbook-test' } } },
                        { operationType: 'approve_mission_completion', payload: {} },
                    ],
                }),
            },
        );
        assert.equal(createdPlaybook.status, 201);
        const createdPlaybookPayload = await createdPlaybook.json();
        const playbookId = createdPlaybookPayload.playbook.id;
        const runPlaybook = await fetch(`${baseUrl}/api/autonomy/business-os/playbooks/${playbookId}/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(runPlaybook.status, 201);
        const runPlaybookPayload = await runPlaybook.json();
        assert.equal(runPlaybookPayload.result.status, 'completed');
        assert.equal(runPlaybookPayload.result.run.evidenceSatisfied, true);
        const playbookBundle = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/playbooks`,
            { headers: { cookie: firstCookie } },
        );
        assert.equal(playbookBundle.status, 200);
        const playbookBundlePayload = await playbookBundle.json();
        assert.ok(playbookBundlePayload.playbooks.some(item => item.id === playbookId));
        assert.ok(playbookBundlePayload.runs.some(item => item.playbookId === playbookId && item.status === 'completed'));
        const forbiddenPlaybook = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/playbooks`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    name: 'Blocked Payment Action',
                    description: 'Soll wegen verbotenem actionType fehlschlagen.',
                    intervalMinutes: 5,
                    stopOnFailure: true,
                    requireEvidence: false,
                    operations: [
                        {
                            operationType: 'request_integration_outbound_action',
                            payload: {
                                provider: 'crm',
                                actionType: 'payment',
                                consentGranted: true,
                                payload: { amountMinor: 1200 },
                            },
                        },
                    ],
                }),
            },
        );
        assert.equal(forbiddenPlaybook.status, 201);
        const forbiddenPlaybookId = (await forbiddenPlaybook.json()).playbook.id;
        const forbiddenRun = await fetch(`${baseUrl}/api/autonomy/business-os/playbooks/${forbiddenPlaybookId}/run`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(forbiddenRun.status, 500);
        const playbookAnalytics = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/users/owner/playbooks/analytics`,
            { headers: { cookie: firstCookie } },
        );
        assert.equal(playbookAnalytics.status, 200);
        const playbookAnalyticsPayload = await playbookAnalytics.json();
        assert.equal(playbookAnalyticsPayload.schemaMigrationVersion, 36);
        assert.equal(playbookAnalyticsPayload.summary.totalRuns >= 2, true);
        const inboundOutcomePayload = {
            tenantId: businessTenantId,
            sourceSystem: 'hubspot',
            externalEventId: 'deal-won-123',
            idempotencyKey: 'hubspot-deal-123-v1',
            outcomeType: 'revenue',
            status: 'verified',
            businessDnaVersionId: dnaVersionId,
            missionId: businessMissionId,
            evidenceRecordId: evidenceId,
            amountMinor: 420000,
            currency: 'EUR',
            occurredAt: '2026-12-01T10:00:00.000Z',
            payload: { dealId: '123', stage: 'closed_won' },
        };
        const ingestOutcome = await fetch(`${baseUrl}/api/integrations/business-os/outcomes`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${createdWebhookKeyPayload.bearerToken}` },
            body: JSON.stringify(inboundOutcomePayload),
        });
        assert.equal(ingestOutcome.status, 201);
        const duplicateOutcome = await fetch(`${baseUrl}/api/integrations/business-os/outcomes`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${createdWebhookKeyPayload.bearerToken}` },
            body: JSON.stringify(inboundOutcomePayload),
        });
        assert.equal(duplicateOutcome.status, 200);
        assert.equal((await duplicateOutcome.json()).duplicate, true);
        const analyticsResponse = await fetch(`${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/analytics`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(analyticsResponse.status, 200);
        const analyticsPayload = await analyticsResponse.json();
        assert.equal(analyticsPayload.analytics.verifiedRevenueAttributableMinor >= 420000, true);
        const webhookEvents = await fetch(`${baseUrl}/api/autonomy/business-os/tenants/${businessTenantId}/webhook-events`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(webhookEvents.status, 200);
        assert.equal((await webhookEvents.json()).events.some(event => event.eventType === 'business_os.outcome.ingested'), true);
        assert.deepEqual(
            generatedIdea.idea.validationActions.map(action => action.actionText),
            generatedIdea.idea.idea.industryValidationSteps,
        );
        const firstValidationAction = generatedIdea.idea.validationActions[0];
        const savedValidationAction = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/actions/${firstValidationAction.id}`,
            {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({
                    status: 'done',
                    dueDate: '2026-12-01',
                    resultNote: 'Drei passende Zielkunden interviewt.',
                }),
            },
        );
        assert.equal(savedValidationAction.status, 200);
        assert.deepEqual((await savedValidationAction.json()).action, {
            ...firstValidationAction,
            status: 'done',
            dueDate: '2026-12-01',
            resultNote: 'Drei passende Zielkunden interviewt.',
            updatedAt: (await getDatabaseRow(
                databasePath,
                `SELECT updated_at AS updatedAt FROM portal_idea_actions WHERE id = ${firstValidationAction.id}`,
            )).updatedAt,
        });
        const invalidValidationStatus = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/actions/${firstValidationAction.id}`,
            {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({ status: 'skipped', dueDate: null, resultNote: '' }),
            },
        );
        assert.equal(invalidValidationStatus.status, 400);
        const invalidValidationDate = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/actions/${firstValidationAction.id}`,
            {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({ status: 'done', dueDate: '2026-02-30', resultNote: '' }),
            },
        );
        assert.equal(invalidValidationDate.status, 400);
        const missingMarketConsent = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/market-benchmarks`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ shareMarketContext: false }),
        });
        assert.equal(missingMarketConsent.status, 400);
        assert.equal(marketRequests.length, 0);
        const marketBenchmarkResponse = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/market-benchmarks`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ shareMarketContext: true }),
        });
        assert.equal(marketBenchmarkResponse.status, 201);
        const marketBenchmark = await marketBenchmarkResponse.json();
        assert.equal(marketBenchmark.benchmark.provenance, 'external_provider');
        assert.equal(marketBenchmark.benchmark.metrics[0].sampleSize, 42);
        assert.equal(marketRequests.length, 1);
        assert.equal(marketRequests[0].url.searchParams.get('country'), 'Deutschland');
        assert.equal(marketRequests[0].url.searchParams.get('industry'), 'gastronomy');
        assert.deepEqual([...marketRequests[0].url.searchParams.keys()].sort(), ['country', 'industry']);
        assert.equal(marketRequests[0].authorization, 'Bearer market-provider-test-token');
        marketPayloadIndustry = 'software';
        const mismatchedMarketBenchmark = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/market-benchmarks`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ shareMarketContext: true }),
        });
        marketPayloadIndustry = 'gastronomy';
        assert.equal(mismatchedMarketBenchmark.status, 502);
        assert.equal(marketRequests.length, 2);
        const connectStatus = await fetch(`${baseUrl}/api/billing/connect-status`, {
            headers: { cookie: firstCookie },
        });
        assert.equal(connectStatus.status, 200);
        assert.equal((await connectStatus.json()).enabled, false);
        const invalidCurrency = await fetch(`${baseUrl}/api/ideas/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ topic: 'Ungültige Währung', ...businessAssumptions, currency: 'XYZ' }),
        });
        assert.equal(invalidCurrency.status, 400);
        const updatedIdeaResponse = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                title: 'Eigener Ideenname',
                summary: 'Eigene Zusammenfassung.',
                businessModel: 'Manueller Testpilot.',
                firstSteps: ['Schritt eins', 'Schritt zwei', 'Schritt drei'],
            }),
        });
        assert.equal(updatedIdeaResponse.status, 200);
        assert.equal((await updatedIdeaResponse.json()).idea.idea.title, 'Eigener Ideenname');
        const recordedSale = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/sales`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ amount: 79.9 }),
        });
        assert.equal(recordedSale.status, 201);
        const recordedSaleData = await recordedSale.json();
        assert.deepEqual(recordedSaleData.salesSummary, { count: 1, revenue: 79.9, currency: 'EUR' });
        const subCentSale = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/sales`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ amount: 0.001 }),
        });
        assert.equal(subCentSale.status, 400);
        const salesList = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/sales`, {
            headers: { cookie: firstCookie },
        });
        assert.equal((await salesList.json()).sales[0].amount, 79.9);
        const businessExport = await fetch(`${baseUrl}/api/account/export`, {
            headers: { cookie: firstCookie },
        });
        const businessExportData = await businessExport.json();
        assert.equal(businessExportData.businessSales[0].amount, 79.9);
        assert.equal(businessExportData.validationActions.length, 3);
        assert.equal(businessExportData.validationActions[0].resultNote, 'Drei passende Zielkunden interviewt.');
        assert.equal(businessExportData.codeTasks[0].title, 'Eingaben absichern');
        assert.equal(businessExportData.ventures[0].name, 'Local Growth Pilot');
        assert.equal(businessExportData.ventureRevenue[0].status, 'pending');
        assert.equal(businessExportData.studioAgents[0].name, 'Mara Sales');
        assert.equal(businessExportData.studioProductions[0].kind, 'custom_app');
        const unavailableProduct = await fetch(`${baseUrl}/api/create-checkout-session`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ productId: 'unknown' }),
        });
        assert.equal(unavailableProduct.status, 400);
        const lockedWorkflow = await fetch(`${baseUrl}/api/workflows/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ goal: 'Interessenten nachfassen' }),
        });
        assert.equal(lockedWorkflow.status, 403);

        const connectDisabled = await fetch(`${baseUrl}/api/billing/connect-status`, { headers: { cookie: firstCookie } });
        assert.equal(connectDisabled.status, 200);
        const connectDisabledData = await connectDisabled.json();
        assert.equal(connectDisabledData.enabled, false);
        assert.equal(connectDisabledData.mode, 'disabled');
        const connectStartDisabled = await fetch(`${baseUrl}/api/billing/connect/start`, {
            method: 'POST', headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl }, body: JSON.stringify({ country: 'DE' }),
        });
        assert.equal(connectStartDisabled.status, 409);
        const catalog = await fetch(`${baseUrl}/api/products`);
        assert.equal(catalog.status, 200);
        const catalogData = await catalog.json();
        assert.equal(catalogData.checkoutReady, true);
        assert.equal(catalogData.products.some(product => product.id === 'premium_monthly'), true);

        const eventPayload = JSON.stringify({
            id: 'evt_portal_paid_1',
            type: 'checkout.session.completed',
            data: {
                object: {
                    id: 'cs_test_portal_paid_1',
                    mode: 'payment',
                    payment_status: 'paid',
                    currency: 'eur',
                    amount_total: 9900,
                    client_reference_id: '1',
                    payment_intent: 'pi_portal_paid_1',
                    customer: 'cus_portal_first',
                    metadata: { productId: 'premium', portalUserId: '1' },
                },
            },
        });
        const timestamp = Math.floor(Date.now() / 1000);
        const signature = `t=${timestamp},v1=${createHmac('sha256', 'whsec_portaltestsecret')
            .update(`${timestamp}.${eventPayload}`).digest('hex')}`;
        const webhookUrl = `${baseUrl}/api/portal/stripe-webhook`;
        const sendWebhook = (stripeSignature = signature) => fetch(webhookUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'stripe-signature': stripeSignature },
            body: eventPayload,
        });
        assert.equal((await sendWebhook('invalid')).status, 400);
        const fulfillment = await sendWebhook();
        assert.equal(fulfillment.status, 200);
        assert.equal((await fulfillment.json()).fulfillmentStatus, 'fulfilled');
        const duplicateFulfillment = await sendWebhook();
        assert.equal((await duplicateFulfillment.json()).duplicate, true);

        const firewallLocked = await fetch(`${baseUrl}/api/v1/firewall/decisions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                actionType: 'agent.test',
                targetUrl: 'https://example.com/action',
                estimatedCostEur: 0.2,
                risk: 'medium',
            }),
        });
        assert.equal(firewallLocked.status, 403);
        const evidenceLocked = await fetch(`${baseUrl}/api/v1/evidence/records`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ recordType: 'mandate.approved', summary: 'Freigabe', payload: { id: 1 } }),
        });
        assert.equal(evidenceLocked.status, 403);

        await runDatabase(databasePath, `INSERT INTO portal_access_grants(
            user_id, product_id, source_type, source_id, activated_at, revoked_at
        ) VALUES (1, 'agent_firewall_monthly', 'test', 'firewall-test-grant', ?, NULL)`, [Date.now()]);

        const firewallDecision = await fetch(`${baseUrl}/api/v1/firewall/decisions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                actionType: 'agent.test',
                targetUrl: 'https://example.com/action',
                estimatedCostEur: 0.2,
                risk: 'medium',
            }),
        });
        assert.equal(firewallDecision.status, 201);
        assert.equal((await firewallDecision.json()).decision.externalActionExecuted, false);
        assert.equal((await fetch(`${baseUrl}/api/v1/evidence/records`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ recordType: 'mandate.approved', summary: 'Freigabe', payload: { id: 1 } }),
        })).status, 403);

        await runDatabase(databasePath, `INSERT INTO portal_access_grants(
            user_id, product_id, source_type, source_id, activated_at, revoked_at
        ) VALUES (1, 'evidence_layer_monthly', 'test', 'evidence-test-grant', ?, NULL)`, [Date.now()]);
        const evidenceRecord = await fetch(`${baseUrl}/api/v1/evidence/records`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ recordType: 'mandate.approved', summary: 'Freigabe', payload: { mandateId: 7 } }),
        });
        assert.equal(evidenceRecord.status, 201);
        const evidenceExport = await fetch(`${baseUrl}/api/v1/evidence/export?format=json`, { headers: { cookie: firstCookie } });
        assert.equal(evidenceExport.status, 200);
        assert.equal((await evidenceExport.json()).chainValid, true);
        const separateUsage = await (await fetch(`${baseUrl}/api/billing/product-usage`, { headers: { cookie: firstCookie } })).json();
        assert.equal(separateUsage.usage.find(item => item.meterKey === 'firewall.decisions')?.productDomain, 'agent_firewall');
        assert.equal(separateUsage.usage.find(item => item.meterKey === 'evidence.records')?.productDomain, 'evidence_layer');
        assert.equal(separateUsage.usage.some(item => item.productDomain === 'agent_firewall' && item.meterKey.startsWith('evidence.')), false);
        const csvExport = await fetch(`${baseUrl}/api/v1/evidence/export?format=csv`, { headers: { cookie: firstCookie } });
        assert.equal(csvExport.status, 200);
        assert.match(csvExport.headers.get('content-type'), /text\/csv/);
        await runDatabase(databasePath, `UPDATE portal_evidence_records SET summary = 'manipuliert' WHERE user_id = 1`);
        assert.equal((await fetch(`${baseUrl}/api/v1/evidence/export?format=json`, { headers: { cookie: firstCookie } })).status, 409);

        const reservationSessionId = 'cs_test_demand_reservation_1';
        const reservationToken = 'reservation_test_token_1';
        await runDatabase(databasePath, `INSERT INTO portal_global_demand_reservations
            (cluster_key, cluster_title, currency, amount_minor, email_hash, checkout_session_id, stripe_payment_intent_id,
             reservation_token, status, refund_due_at, created_at, updated_at)
            VALUES (?, ?, 'EUR', 100, ?, ?, NULL, ?, 'pending', ?, ?, ?)`,
            [publicOpportunityData.opportunities[0].clusterKey, publicOpportunityData.opportunities[0].title,
                'hashed-email', reservationSessionId, reservationToken, Date.now() + 90 * 86400000, Date.now(), Date.now()]);
        const reservationPayload = JSON.stringify({
            id: 'evt_demand_reservation_1',
            type: 'checkout.session.completed',
            data: { object: {
                id: reservationSessionId,
                mode: 'payment',
                payment_status: 'paid',
                currency: 'eur',
                amount_total: 100,
                payment_intent: 'pi_demand_reservation_1',
                metadata: { kind: 'global_demand_reservation', clusterKey: publicOpportunityData.opportunities[0].clusterKey },
            } },
        });
        const reservationTimestamp = Math.floor(Date.now() / 1000);
        const reservationSignature = `t=${reservationTimestamp},v1=${createHmac('sha256', 'whsec_portaltestsecret')
            .update(`${reservationTimestamp}.${reservationPayload}`).digest('hex')}`;
        const reservationWebhook = await fetch(webhookUrl, {
            method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': reservationSignature }, body: reservationPayload,
        });
        assert.equal(reservationWebhook.status, 200);
        assert.equal((await reservationWebhook.json()).fulfillmentStatus, 'demand_reserved');
        const storedReservation = await getDatabaseRow(databasePath,
            'SELECT status, stripe_payment_intent_id AS paymentIntentId FROM portal_global_demand_reservations WHERE checkout_session_id = ?',
            [reservationSessionId]);
        assert.equal(storedReservation.status, 'paid');
        assert.equal(storedReservation.paymentIntentId, 'pi_demand_reservation_1');
        await runDatabase(databasePath, `INSERT INTO portal_global_demand_reservations
            (cluster_key, cluster_title, currency, amount_minor, email_hash, checkout_session_id, reservation_token,
             status, refund_due_at, created_at, updated_at)
            VALUES (?, ?, 'EUR', 100, 'expired-email', 'cs_test_demand_reservation_expired', 'reservation_expired_token', 'pending', ?, ?, ?)`,
            [publicOpportunityData.opportunities[0].clusterKey, publicOpportunityData.opportunities[0].title, Date.now() + 3600000, Date.now(), Date.now()]);
        const expiredPayload = JSON.stringify({ id: 'evt_demand_reservation_expired_1', type: 'checkout.session.expired', data: { object: { id: 'cs_test_demand_reservation_expired' } } });
        const expiredTimestamp = Math.floor(Date.now() / 1000);
        const expiredSignature = `t=${expiredTimestamp},v1=${createHmac('sha256', 'whsec_portaltestsecret').update(`${expiredTimestamp}.${expiredPayload}`).digest('hex')}`;
        const expiredWebhook = await fetch(webhookUrl, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': expiredSignature }, body: expiredPayload });
        assert.equal(expiredWebhook.status, 200);
        assert.equal((await getDatabaseRow(databasePath, `SELECT status FROM portal_global_demand_reservations WHERE checkout_session_id = 'cs_test_demand_reservation_expired'`)).status, 'expired');

        const publicCheckoutPayload = JSON.stringify({
            id: 'evt_public_checkout_pending',
            type: 'checkout.session.completed',
            data: {
                object: {
                    id: 'cs_test_public_checkout_pending',
                    mode: 'subscription',
                    payment_status: 'paid',
                    currency: 'eur',
                    amount_total: 9900,
                    subscription: 'sub_public_checkout_pending',
                    metadata: { productId: 'premium_monthly', campaign: 'naturvitale-organic-sales' },
                },
            },
        });
        const publicTimestamp = Math.floor(Date.now() / 1000);
        const publicSignature = `t=${publicTimestamp},v1=${createHmac('sha256', 'whsec_portaltestsecret')
            .update(`${publicTimestamp}.${publicCheckoutPayload}`).digest('hex')}`;
        const publicCheckout = await fetch(webhookUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'stripe-signature': publicSignature },
            body: publicCheckoutPayload,
        });
        assert.equal(publicCheckout.status, 200);
        assert.equal((await publicCheckout.json()).fulfillmentStatus, 'pending_account_claim');

        const socialResponse = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ platforms: ['instagram', 'linkedin'] }),
        });
        const generatedSocial = await socialResponse.json();
        assert.equal(socialResponse.status, 201, JSON.stringify(generatedSocial));
        assert.equal(generatedSocial.drafts.length, 2);
        assert.ok(generatedSocial.drafts.every(draft => draft.status === 'draft' && draft.approvalRequired));
        assert.deepEqual(generatedSocial.drafts.map(draft => draft.platform), ['instagram', 'linkedin']);
        const socialDraftList = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts`, {
            headers: { cookie: firstCookie },
        });
        assert.equal((await socialDraftList.json()).drafts.length, 2);
        const tooSoonSchedule = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts/${generatedSocial.drafts[0].id}/approve`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({ scheduledAt: new Date(Date.now() + 30_000).toISOString() }),
            },
        );
        assert.equal(tooSoonSchedule.status, 400);
        const scheduledAt = new Date(Date.now() + 5 * 60_000).toISOString();
        const approvedSocialDraft = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts/${generatedSocial.drafts[0].id}/approve`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({ scheduledAt }),
            },
        );
        assert.equal(approvedSocialDraft.status, 200);
        const approvedDraft = (await approvedSocialDraft.json()).draft;
        assert.equal(approvedDraft.publicationState, 'awaiting_oauth_integration');
        assert.equal(approvedDraft.scheduledAt, scheduledAt);
        assert.equal(approvedDraft.approvalRequired, false);
        const duplicateApproval = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts/${generatedSocial.drafts[0].id}/approve`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({ scheduledAt }),
            },
        );
        assert.equal(duplicateApproval.status, 409);
        const socialExport = await fetch(`${baseUrl}/api/account/export`, { headers: { cookie: firstCookie } });
        assert.equal((await socialExport.json()).socialDrafts.length, 2);
        const benchmarkExport = await fetch(`${baseUrl}/api/account/export`, { headers: { cookie: firstCookie } });
        assert.equal((await benchmarkExport.json()).marketBenchmarks.length, 1);
        const invalidSocialPlatforms = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ platforms: ['instagram', 'linkedin', 'x', 'facebook'] }),
        });
        assert.equal(invalidSocialPlatforms.status, 400);

        const workflowResponse = await fetch(`${baseUrl}/api/workflows/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ goal: 'Interessenten nachfassen', audience: 'Kleine Unternehmen' }),
        });
        assert.equal(workflowResponse.status, 201);
        const generatedWorkflow = await workflowResponse.json();
        assert.equal(generatedWorkflow.workflow.workflow.title, 'Ablauf: Interessenten nachfassen');
        assert.equal(generatedWorkflow.workflow.workflow.generationMethod, 'local_template');
        const updatedWorkflowResponse = await fetch(`${baseUrl}/api/workflows/${generatedWorkflow.workflow.id}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({
                title: 'Eigener Workflowname',
                summary: 'Eigene Workflow-Zusammenfassung.',
                steps: ['Erster Schritt', 'Zweiter Schritt', 'Dritter Schritt'],
                successMetric: 'Messbare Erfolgsquote',
                approvalBoundary: 'Vor Aktionen manuell prüfen.',
            }),
        });
        assert.equal(updatedWorkflowResponse.status, 200);
        const rateLimitIdeaIds = [];
        for (let index = 0; index < 5; index += 1) {
            const assumptions = index === 0
                ? {
                    marketCountry: 'Kuwait',
                    currency: 'KWD',
                    industry: 'ecommerce',
                    unitPrice: 1.234,
                    expectedMonthlySales: 10,
                    variableCostPerSale: 0.123,
                    monthlyFixedCosts: 1.111,
                }
                : businessAssumptions;
            const withinRateLimit = await fetch(`${baseUrl}/api/ideas/generate`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
                body: JSON.stringify({ topic: `Weitere Idee ${index}`, ...assumptions }),
            });
            assert.equal(withinRateLimit.status, 201);
            const generated = (await withinRateLimit.json()).idea;
            rateLimitIdeaIds.push(generated.id);
            if (index === 0) {
                assert.equal(generated.idea.commercialCase.monthlyProjection.revenue, 12.34);
                assert.equal(generated.idea.commercialCase.monthlyProjection.operatingResultBeforeTax, 9.999);
            }
        }
        const usage = await fetch(`${baseUrl}/api/billing/usage`, { headers: { cookie: firstCookie } });
        const premiumUsage = await usage.json();
        assert.equal(premiumUsage.usedTokens, 0);
        assert.equal(premiumUsage.monthlyLimit, 5000);
        const rateLimited = await fetch(`${baseUrl}/api/ideas/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ topic: 'Noch eine dynamische Idee', ...businessAssumptions }),
        });
        assert.equal(rateLimited.status, 429);
        for (const ideaId of rateLimitIdeaIds) {
            const deletedIdea = await fetch(`${baseUrl}/api/ideas/${ideaId}`, {
                method: 'DELETE',
                headers: { cookie: firstCookie, origin: baseUrl },
            });
            assert.equal(deletedIdea.status, 204);
        }

        async function sendEvent(type, id, object, eventCreated = Math.floor(Date.now() / 1000)) {
            const payload = JSON.stringify({
                id,
                type,
                created: eventCreated,
                data: { object },
            });
            const eventTimestamp = Math.floor(Date.now() / 1000);
            const eventSignature = `t=${eventTimestamp},v1=${createHmac('sha256', 'whsec_portaltestsecret')
                .update(`${eventTimestamp}.${payload}`).digest('hex')}`;
            return fetch(webhookUrl, {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'stripe-signature': eventSignature },
                body: payload,
            });
        }
        const venturePayment = await sendEvent('payment_intent.succeeded', 'evt_portal_venture_payment_1', {
            id: 'pi_test_venture_1', amount_received: 10000, currency: 'eur',
        });
        assert.equal(venturePayment.status, 200);
        const verifiedPortfolio = await (await fetch(`${baseUrl}/api/ventures`, { headers: { cookie: firstCookie } })).json();
        assert.equal(verifiedPortfolio.totals.revenueCents, 10000);
        assert.equal(verifiedPortfolio.revenues[0].status, 'verified');
        const refund = await sendEvent('charge.refunded', 'evt_portal_refund_1', {
            payment_intent: 'pi_portal_paid_1',
            invoice: null,
        });
        assert.equal(refund.status, 200);
        assert.equal((await (await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: firstCookie } })).json()).premiumEnabled, false);
        const refundedWorkflow = await fetch(`${baseUrl}/api/workflows/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: firstCookie, origin: baseUrl },
            body: JSON.stringify({ goal: 'Interessenten nachfassen' }),
        });
        assert.equal(refundedWorkflow.status, 403);

        const subscription = await sendEvent('customer.subscription.created', 'evt_subscription_created', {
            id: 'sub_portal_1',
            customer: 'cus_portal_first',
            status: 'active',
            current_period_end: Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60,
            metadata: { productId: 'premium_monthly', portalUserId: '1' },
        });
        assert.equal(subscription.status, 200);
        assert.equal((await (await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: firstCookie } })).json()).premiumEnabled, true);
        const failedInvoice = await sendEvent('invoice.payment_failed', 'evt_invoice_failed', {
            id: 'in_portal_1',
            subscription: 'sub_portal_1',
            payment_intent: 'pi_invoice_1',
            number: 'INV-1',
            status: 'open',
            amount_due: 9900,
            amount_paid: 0,
            currency: 'eur',
            created: Math.floor(Date.now() / 1000),
        });
        assert.equal(failedInvoice.status, 200);
        assert.equal((await (await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: firstCookie } })).json()).premiumEnabled, false);
        const paidInvoice = await sendEvent('invoice.paid', 'evt_invoice_paid', {
            id: 'in_portal_1',
            subscription: 'sub_portal_1',
            payment_intent: 'pi_invoice_1',
            number: 'INV-1',
            status: 'paid',
            amount_due: 9900,
            amount_paid: 9900,
            currency: 'eur',
            hosted_invoice_url: 'https://invoice.stripe.com/i/test',
            invoice_pdf: 'https://invoice.stripe.com/i/test/pdf',
            created: Math.floor(Date.now() / 1000),
        });
        assert.equal(paidInvoice.status, 200);
        assert.equal((await (await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: firstCookie } })).json()).premiumEnabled, true);
        const invoices = await fetch(`${baseUrl}/api/billing/invoices`, { headers: { cookie: firstCookie } });
        assert.equal((await invoices.json()).invoices[0].status, 'paid');
        const refundBeforeInvoice = Math.floor(Date.now() / 1000) + 1;
        const earlyRefund = await sendEvent('charge.refunded', 'evt_invoice_refunded_early', {
            payment_intent: 'pi_invoice_refunded',
            invoice: 'in_refunded',
        }, refundBeforeInvoice);
        assert.equal(earlyRefund.status, 200);
        const refundedInvoice = await sendEvent('invoice.paid', 'evt_invoice_paid_after_refund', {
            id: 'in_refunded',
            subscription: 'sub_portal_1',
            payment_intent: 'pi_invoice_refunded',
            number: 'INV-REFUNDED',
            status: 'paid',
            amount_due: 9900,
            amount_paid: 9900,
            currency: 'eur',
            created: refundBeforeInvoice - 1,
        }, refundBeforeInvoice - 1);
        assert.equal(refundedInvoice.status, 200);
        assert.equal((await (await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: firstCookie } })).json()).premiumEnabled, false);
        const invoiceList = await fetch(`${baseUrl}/api/billing/invoices`, { headers: { cookie: firstCookie } });
        assert.equal((await invoiceList.json()).invoices.find(invoice => invoice.id === 'in_refunded').status, 'refunded');
        const laterInvoice = await sendEvent('invoice.paid', 'evt_invoice_next_period_paid', {
            id: 'in_next',
            subscription: 'sub_portal_1',
            payment_intent: 'pi_invoice_next',
            number: 'INV-NEXT',
            status: 'paid',
            amount_due: 9900,
            amount_paid: 9900,
            currency: 'eur',
            created: refundBeforeInvoice + 1,
        }, refundBeforeInvoice + 1);
        assert.equal(laterInvoice.status, 200);
        assert.equal((await (await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: firstCookie } })).json()).premiumEnabled, true);
        const canceledSubscription = await sendEvent('customer.subscription.deleted', 'evt_subscription_deleted', {
            id: 'sub_portal_1',
            customer: 'cus_portal_first',
            status: 'canceled',
            current_period_end: Math.floor(Date.now() / 1000),
            metadata: { productId: 'premium_monthly', portalUserId: '1' },
        }, refundBeforeInvoice + 2);
        assert.equal(canceledSubscription.status, 200);
        assert.equal((await (await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: firstCookie } })).json()).premiumEnabled, false);
        const internalErrorsUnauthorized = await fetch(`${baseUrl}/internal/errors`);
        assert.equal(internalErrorsUnauthorized.status, 401);
        const internalErrorsAuthorized = await fetch(`${baseUrl}/internal/errors`, {
            headers: { 'x-portal-error-token': 'portal-internal-test-token-12345678901234567890' },
        });
        assert.equal(internalErrorsAuthorized.status, 200);

        const duplicate = await fetch(`${baseUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'first@example.com', password: 'correct horse battery staple' }),
        });
        assert.equal(duplicate.status, 409);

        const secondRegister = await fetch(`${baseUrl}/api/auth/register`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'second@example.com', password: 'another strong password' }),
        });
        assert.equal(secondRegister.status, 201);
        const secondVerificationLink = new URL(sentEmails.at(-1).textContent.split('\n')[0].replace(/^.*: /, ''));
        const secondVerification = await fetch(`${baseUrl}/api/auth/verify-email`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ token: secondVerificationLink.searchParams.get('token') }),
        });
        assert.equal(secondVerification.status, 200);
        const secondCookie = secondVerification.headers.get('set-cookie').split(';', 1)[0];
        const secondStudio = await (await fetch(`${baseUrl}/api/studio`, { headers: { cookie: secondCookie } })).json();
        assert.equal(secondStudio.agents.length, 0);
        assert.equal(secondStudio.productions.length, 0);
        const secondVentures = await (await fetch(`${baseUrl}/api/ventures`, { headers: { cookie: secondCookie } })).json();
        assert.equal(secondVentures.ventures.length, 0);
        const secondCodeTasks = await fetch(`${baseUrl}/api/code-agent/tasks`, { headers: { cookie: secondCookie } });
        assert.deepEqual((await secondCodeTasks.json()).tasks, []);
        const deleteForeignCodeTask = await fetch(`${baseUrl}/api/code-agent/tasks/${codeTask.id}`, {
            method: 'DELETE', headers: { cookie: secondCookie, origin: baseUrl },
        });
        assert.equal(deleteForeignCodeTask.status, 404);
        const crossAccountMarketFetch = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/market-benchmarks`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ shareMarketContext: true }),
        });
        assert.equal(crossAccountMarketFetch.status, 404);
        const crossAccountActionUpdate = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/actions/${firstValidationAction.id}`,
            {
                method: 'PATCH',
                headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
                body: JSON.stringify({ status: 'todo', dueDate: null, resultNote: '' }),
            },
        );
        assert.equal(crossAccountActionUpdate.status, 404);
        const crossAccountSuggestionApply = await fetch(`${baseUrl}/api/autonomy/suggestions/${firstSuggestionId}/apply`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({}),
        });
        assert.equal(crossAccountSuggestionApply.status, 404);
        const crossAccountApprovalDecision = await fetch(`${baseUrl}/api/autonomy/approvals/${pendingApproval.id}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ decision: 'reject' }),
        });
        assert.equal(crossAccountApprovalDecision.status, 404);
        const crossAccountBusinessDnaRead = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/tenant-first-company/business-dna/versions`,
            { headers: { cookie: secondCookie } },
        );
        assert.equal(crossAccountBusinessDnaRead.status, 200);
        assert.deepEqual((await crossAccountBusinessDnaRead.json()).versions, []);
        const crossAccountBusinessMissionRead = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/tenant-first-company/missions`,
            { headers: { cookie: secondCookie } },
        );
        assert.equal(crossAccountBusinessMissionRead.status, 200);
        assert.deepEqual((await crossAccountBusinessMissionRead.json()).missions, []);
        const crossAccountExperimentsRead = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/tenant-first-company/experiments`,
            { headers: { cookie: secondCookie } },
        );
        assert.equal(crossAccountExperimentsRead.status, 200);
        assert.deepEqual((await crossAccountExperimentsRead.json()).experiments, []);
        const crossAccountAnalyticsRead = await fetch(
            `${baseUrl}/api/autonomy/business-os/tenants/tenant-first-company/analytics`,
            { headers: { cookie: secondCookie } },
        );
        assert.equal(crossAccountAnalyticsRead.status, 200);
        assert.equal((await crossAccountAnalyticsRead.json()).analytics.verifiedRevenueAttributableMinor, 0);
        const crossAccountBusinessEvidence = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/evidence`, {
            headers: { cookie: secondCookie },
        });
        assert.equal(crossAccountBusinessEvidence.status, 404);
        const crossAccountBusinessApproval = await fetch(`${baseUrl}/api/autonomy/business-os/missions/${businessMissionId}/approvals`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ decision: 'reject' }),
        });
        assert.equal(crossAccountBusinessApproval.status, 404);
        assert.equal(marketRequests.length, 2);
        const crossAccountSocialApproval = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts/${generatedSocial.drafts[1].id}/approve`,
            {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
                body: JSON.stringify({ scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() }),
            },
        );
        assert.equal(crossAccountSocialApproval.status, 404);
        const crossAccountSocialDrafts = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts`, {
            headers: { cookie: secondCookie },
        });
        assert.equal(crossAccountSocialDrafts.status, 404);
        const crossAccountSocialDelete = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts/${generatedSocial.drafts[0].id}`,
            { method: 'DELETE', headers: { cookie: secondCookie, origin: baseUrl } },
        );
        assert.equal(crossAccountSocialDelete.status, 404);
        const ownSocialDelete = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/social-drafts/${generatedSocial.drafts[0].id}`,
            { method: 'DELETE', headers: { cookie: firstCookie, origin: baseUrl } },
        );
        assert.equal(ownSocialDelete.status, 204);
        const crossAccountEdit = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({
                title: 'Fremder Entwurf',
                summary: 'Nicht zugänglich.',
                businessModel: 'Nicht zugänglich.',
                firstSteps: ['Schritt eins', 'Schritt zwei', 'Schritt drei'],
            }),
        });
        assert.equal(crossAccountEdit.status, 404);
        const crossAccountSales = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/sales`, {
            headers: { cookie: secondCookie },
        });
        assert.equal(crossAccountSales.status, 404);
        const crossAccountSaleDelete = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/sales/${recordedSaleData.sale.id}`,
            { method: 'DELETE', headers: { cookie: secondCookie, origin: baseUrl } },
        );
        assert.equal(crossAccountSaleDelete.status, 404);
        const removedSale = await fetch(
            `${baseUrl}/api/ideas/${generatedIdea.idea.id}/sales/${recordedSaleData.sale.id}`,
            { method: 'DELETE', headers: { cookie: firstCookie, origin: baseUrl } },
        );
        assert.equal(removedSale.status, 204);
        const emptySales = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}/sales`, {
            headers: { cookie: firstCookie },
        });
        assert.equal((await emptySales.json()).salesSummary.revenue, 0);
        const crossAccountDelete = await fetch(`${baseUrl}/api/workflows/${generatedWorkflow.workflow.id}`, {
            method: 'DELETE',
            headers: { cookie: secondCookie, origin: baseUrl },
        });
        assert.equal(crossAccountDelete.status, 404);
        const secondUserIdeas = await fetch(`${baseUrl}/api/ideas`, { headers: { cookie: secondCookie } });
        assert.deepEqual((await secondUserIdeas.json()).ideas, []);
        const freeIdea = await fetch(`${baseUrl}/api/ideas/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ topic: 'Kostenlimit prüfen', ...businessAssumptions }),
        });
        assert.equal(freeIdea.status, 201);
        const exhaustedFreeBudget = await fetch(`${baseUrl}/api/ideas/generate`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ topic: 'Weiteres Budget testen', ...businessAssumptions }),
        });
        assert.equal(exhaustedFreeBudget.status, 201);
        const agentIdeaTaskResponse = await fetch(`${baseUrl}/api/universal-agent/tasks`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ prompt: 'Entwickle eine Geschäftsidee für Nachbarschaftshilfe im Alltag.' }),
        });
        assert.equal(agentIdeaTaskResponse.status, 201);
        const agentIdeaTask = (await agentIdeaTaskResponse.json()).task;
        const agentIdeaAction = agentIdeaTask.output.actions.find(action => action.type === 'idea');
        const agentIdeaExecution = await fetch(`${baseUrl}/api/universal-agent/tasks/${agentIdeaTask.id}/execute`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ actionId: agentIdeaAction.id }),
        });
        assert.equal(agentIdeaExecution.status, 200);
        assert.ok((await agentIdeaExecution.json()).result.id);
        const freeUsage = await fetch(`${baseUrl}/api/billing/usage`, { headers: { cookie: secondCookie } });
        assert.equal((await freeUsage.json()).monthlyLimit, 1300);
        assert.equal(llmRequests, 0, 'Portal generation must not contact the configured model endpoint');
        const secondUserEntitlements = await fetch(`${baseUrl}/api/billing/entitlements`, { headers: { cookie: secondCookie } });
        assert.equal((await secondUserEntitlements.json()).premiumEnabled, false);
        const secondExport = await fetch(`${baseUrl}/api/account/export`, { headers: { cookie: secondCookie } });
        assert.equal(secondExport.status, 200);
        assert.equal((await secondExport.json()).account.email, 'second@example.com');
        const deleteSecond = await fetch(`${baseUrl}/api/account`, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json', cookie: secondCookie, origin: baseUrl },
            body: JSON.stringify({ password: 'another strong password' }),
        });
        assert.equal(deleteSecond.status, 204);
        assert.equal((await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: secondCookie } })).status, 401);

        const logout = await fetch(`${baseUrl}/api/auth/logout`, {
            method: 'POST',
            headers: { cookie: firstCookie, origin: baseUrl },
        });
        assert.equal(logout.status, 204);
        const revoked = await fetch(`${baseUrl}/api/auth/me`, { headers: { cookie: firstCookie } });
        assert.equal(revoked.status, 401);

        const login = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'first@example.com', password: 'correct horse battery staple' }),
        });
        assert.equal(login.status, 200);
        const loggedIn = await fetch(`${baseUrl}/api/auth/me`, {
            headers: { cookie: login.headers.get('set-cookie').split(';', 1)[0] },
        });
        assert.equal((await loggedIn.json()).user.email, 'first@example.com');

        const resetRequest = await fetch(`${baseUrl}/api/auth/password-reset/request`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'first@example.com' }),
        });
        assert.equal(resetRequest.status, 202);
        const resetLink = new URL(sentEmails.at(-1).textContent.split('\n')[0].replace(/^.*: /, ''));
        const reset = await fetch(`${baseUrl}/api/auth/password-reset/confirm`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ token: resetLink.searchParams.get('token'), password: 'a newly secure password' }),
        });
        assert.equal(reset.status, 200);
        assert.equal((await fetch(`${baseUrl}/api/auth/me`, {
            headers: { cookie: login.headers.get('set-cookie').split(';', 1)[0] },
        })).status, 401);
        const oldPasswordLogin = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'first@example.com', password: 'correct horse battery staple' }),
        });
        assert.equal(oldPasswordLogin.status, 401);
        const newPasswordLogin = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'first@example.com', password: 'a newly secure password' }),
        });
        assert.equal(newPasswordLogin.status, 200);
        const anotherSession = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: baseUrl },
            body: JSON.stringify({ email: 'first@example.com', password: 'a newly secure password' }),
        });
        assert.equal(anotherSession.status, 200);
        const changePassword = await fetch(`${baseUrl}/api/auth/change-password`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                cookie: newPasswordLogin.headers.get('set-cookie').split(';', 1)[0],
                origin: baseUrl,
            },
            body: JSON.stringify({
                currentPassword: 'a newly secure password',
                newPassword: 'a third secure password',
            }),
        });
        assert.equal(changePassword.status, 200);
        assert.equal((await fetch(`${baseUrl}/api/auth/me`, {
            headers: { cookie: anotherSession.headers.get('set-cookie').split(';', 1)[0] },
        })).status, 401);
        const ownIdeaDelete = await fetch(`${baseUrl}/api/ideas/${generatedIdea.idea.id}`, {
            method: 'DELETE',
            headers: { cookie: newPasswordLogin.headers.get('set-cookie').split(';', 1)[0], origin: baseUrl },
        });
        assert.equal(ownIdeaDelete.status, 204);
        const remainingIdeaActions = await getDatabaseRow(
            databasePath,
            `SELECT COUNT(*) AS count FROM portal_idea_actions WHERE idea_id = ${generatedIdea.idea.id}`,
        );
        assert.equal(remainingIdeaActions.count, 0);
        const ownWorkflowDelete = await fetch(`${baseUrl}/api/workflows/${generatedWorkflow.workflow.id}`, {
            method: 'DELETE',
            headers: { cookie: newPasswordLogin.headers.get('set-cookie').split(';', 1)[0], origin: baseUrl },
        });
        assert.equal(ownWorkflowDelete.status, 204);
        assert.deepEqual((await (await fetch(`${baseUrl}/api/ideas`, {
            headers: { cookie: newPasswordLogin.headers.get('set-cookie').split(';', 1)[0] },
        })).json()).ideas, []);
        const accountRateLimit = 'abuse@example.com';
        for (let attempt = 0; attempt < 10; attempt += 1) {
            const failedLogin = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: baseUrl,
                    'x-forwarded-for': `198.51.100.${attempt + 1}`,
                },
                body: JSON.stringify({ email: accountRateLimit, password: 'incorrect password' }),
            });
            assert.equal(failedLogin.status, 401);
        }
        const distributedAttempt = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: baseUrl,
                'x-forwarded-for': '203.0.113.100',
            },
            body: JSON.stringify({ email: accountRateLimit, password: 'incorrect password' }),
        });
        assert.equal(distributedAttempt.status, 429);
        const deleteFirstAccount = await fetch(`${baseUrl}/api/account`, {
            method: 'DELETE',
            headers: {
                'content-type': 'application/json',
                cookie: newPasswordLogin.headers.get('set-cookie').split(';', 1)[0],
                origin: baseUrl,
            },
            body: JSON.stringify({ password: 'a third secure password' }),
        });
        assert.equal(deleteFirstAccount.status, 204);
        assert.equal((await fetch(`${baseUrl}/api/auth/me`, {
            headers: { cookie: newPasswordLogin.headers.get('set-cookie').split(';', 1)[0] },
        })).status, 401);
    } finally {
        if (child.exitCode === null && child.signalCode === null) {
            child.kill();
            await once(child, 'exit');
        }
        llmServer.closeAllConnections();
        await new Promise(resolve => llmServer.close(resolve));
        mailServer.closeAllConnections();
        await new Promise(resolve => mailServer.close(resolve));
        marketServer.closeAllConnections();
        await new Promise(resolve => marketServer.close(resolve));
        await fs.rm(directory, { recursive: true, force: true });
    }
});
