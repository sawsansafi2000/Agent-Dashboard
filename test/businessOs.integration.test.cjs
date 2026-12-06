const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createServer } = require('node:http');
const { mkdtemp, mkdir, rm } = require('node:fs/promises');
const path = require('node:path');
const { tmpdir } = require('node:os');
const test = require('node:test');

async function reservePort() {
    const server = createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
}

async function removeTemporaryRoot(root) {
    const deadline = Date.now() + 5_000;
    while (true) {
        try {
            await rm(root, { recursive: true, force: true });
            return;
        } catch (error) {
            if (!['EBUSY', 'EPERM'].includes(error.code) || Date.now() >= deadline) throw error;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
}

async function waitForServer(url, child, logs) {
    const deadline = Date.now() + 60_000;
    let lastStatus = null;
    let lastBody = '';
    let lastError = '';
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`Dashboard exited early.\n${logs()}`);
        try {
            const response = await fetch(url);
            lastStatus = response.status;
            lastBody = await response.text();
            if (response.status > 0) return;
        } catch (error) {
            lastError = error instanceof Error ? error.message : String(error);
        }
        await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(`Dashboard did not become ready (HTTP ${lastStatus}: ${lastBody}; ${lastError}).\n${logs()}`);
}

test('executes a governed Business-OS mission with required approvals and evidence', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'dashboard-business-os-'));
    await mkdir(path.join(root, 'data', 'agent-input'), { recursive: true });
    await mkdir(path.join(root, 'data', 'agent-output'), { recursive: true });
    await mkdir(path.join(root, 'data', 'reports'), { recursive: true });
    const dashboardPort = await reservePort();
    const child = spawn(process.execPath, ['src/server.cjs'], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            PORT: String(dashboardPort),
            DATABASE_PATH: path.join(root, 'dashboard.sqlite'),
            AGENT_WORKSPACE_ROOT: root,
            APP_BASIC_AUTH: 'false',
            DASHBOARD_USERNAME: 'dashboard-test',
            DASHBOARD_PASSWORD: 'business-os-password',
            RUN_AGENT_WORKER: 'false',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });

    t.after(async () => {
        if (child.exitCode === null) child.kill('SIGTERM');
        await new Promise(resolve => {
            if (child.exitCode !== null) return resolve();
            child.once('exit', resolve);
        });
        await removeTemporaryRoot(root);
    });

    const baseUrl = `http://127.0.0.1:${dashboardPort}`;
    const auth = `Basic ${Buffer.from('dashboard-test:business-os-password').toString('base64')}`;
    await waitForServer(`${baseUrl}/health`, child, () => logs);

    const apiHeaders = { authorization: auth, 'content-type': 'application/json' };

    const bootstrapResponse = await fetch(`${baseUrl}/api/business-os/test-company/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ createdBy: 'integration-test' }),
    });
    assert.equal(bootstrapResponse.status, 201);
    const bootstrap = await bootstrapResponse.json();
    const missionId = bootstrap.mission.id;

    const executeBeforeApproval = await fetch(`${baseUrl}/api/business-os/missions/${missionId}/execute-safe-task`, { method: 'POST' });
    assert.equal(executeBeforeApproval.status, 409);

    const unauthenticatedApproval = await fetch(`${baseUrl}/api/business-os/missions/${missionId}/approvals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(unauthenticatedApproval.status, 403);

    const invalidApproval = await fetch(`${baseUrl}/api/business-os/missions/${missionId}/approvals`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'later' }),
    });
    assert.equal(invalidApproval.status, 400);

    const approveExecution = await fetch(`${baseUrl}/api/business-os/missions/${missionId}/approvals`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', note: 'Execution approved in test' }),
    });
    assert.equal(approveExecution.status, 200);

    const executeResponse = await fetch(`${baseUrl}/api/business-os/missions/${missionId}/execute-safe-task`, { method: 'POST' });
    assert.equal(executeResponse.status, 200);
    const executeData = await executeResponse.json();
    assert.equal(executeData.status, 'awaiting_evidence');
    assert.equal(executeData.result.externalModelCalls, false);

    const evidenceResponse = await fetch(`${baseUrl}/api/business-os/missions/${missionId}/evidence`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            evidenceType: 'proof-note',
            summary: 'Lokaler Task ausgeführt und Ergebnis im Team nachvollzogen.',
            payload: { check: 'ok', source: 'integration-test' },
        }),
    });
    assert.equal(evidenceResponse.status, 201);

    const completeApproval = await fetch(`${baseUrl}/api/business-os/missions/${missionId}/approvals`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', note: 'Completion approved in test' }),
    });
    assert.equal(completeApproval.status, 200);
    const completedData = await completeApproval.json();
    assert.equal(completedData.status, 'completed');

    const missionListResponse = await fetch(`${baseUrl}/api/business-os/tenants/natur-vitale-test-company/missions`);
    assert.equal(missionListResponse.status, 200);
    const missionList = await missionListResponse.json();
    const completedMission = missionList.missions.find(item => item.id === missionId);
    assert.equal(completedMission.status, 'completed');
    assert.equal(completedMission.evidenceCount >= 1, true);

    const invalidMissionResponse = await fetch(`${baseUrl}/api/business-os/missions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
            tenantId: 'natur-vitale-test-company',
            businessDnaVersionId: bootstrap.businessDnaVersion.id,
            title: 'Unsichere Mission',
            objective: 'Versucht einen verbotenen Shell-Befehl.',
            safeTaskCommand: 'rm -rf /',
        }),
    });
    assert.equal(invalidMissionResponse.status, 400);
});

test('enforces tenant-safe integration hub defaults with masked secrets and idempotent event handling', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'dashboard-business-os-phase4-'));
    await mkdir(path.join(root, 'data', 'agent-input'), { recursive: true });
    await mkdir(path.join(root, 'data', 'agent-output'), { recursive: true });
    await mkdir(path.join(root, 'data', 'reports'), { recursive: true });
    const dashboardPort = await reservePort();
    const child = spawn(process.execPath, ['src/server.cjs'], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            PORT: String(dashboardPort),
            DATABASE_PATH: path.join(root, 'dashboard.sqlite'),
            AGENT_WORKSPACE_ROOT: root,
            APP_BASIC_AUTH: 'false',
            DASHBOARD_USERNAME: 'dashboard-test',
            DASHBOARD_PASSWORD: 'business-os-password',
            RUN_AGENT_WORKER: 'false',
            BUSINESS_OS_SECRET_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });

    t.after(async () => {
        if (child.exitCode === null) child.kill('SIGTERM');
        await new Promise(resolve => {
            if (child.exitCode !== null) return resolve();
            child.once('exit', resolve);
        });
        await removeTemporaryRoot(root);
    });

    const baseUrl = `http://127.0.0.1:${dashboardPort}`;
    const auth = `Basic ${Buffer.from('dashboard-test:business-os-password').toString('base64')}`;
    await waitForServer(`${baseUrl}/health`, child, () => logs);

    const createConnection = async (tenantId, userId, provider, payload) => fetch(
        `${baseUrl}/api/business-os/tenants/${tenantId}/users/${userId}/integrations/connections`,
        {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ provider, ...payload }),
        },
    );

    const tenantA = 'tenant-alpha';
    const tenantB = 'tenant-beta';
    const userA = 'alice';
    const userB = 'bob';
    const connectionSecret = 'top-secret-token-value';

    const connectionA = await createConnection(tenantA, userA, 'generic_webhook', {
        status: 'active',
        config: { endpoint: 'https://example.test/hook', webhookKey: 'alpha-webhook-key' },
        secret: connectionSecret,
    });
    assert.equal(connectionA.status, 201);
    const connectionAData = await connectionA.json();
    assert.equal(connectionAData.connection.secretConfigured, true);
    assert.equal(connectionAData.connection.secretMasked, '***');
    assert.equal(JSON.stringify(connectionAData).includes(connectionSecret), false);
    assert.equal(connectionAData.connection.config.webhookKey, undefined);
    assert.equal(connectionAData.connection.config.webhookKeyHash, '***');

    const connectionB = await createConnection(tenantB, userB, 'generic_webhook', {
        status: 'active',
        config: { endpoint: 'https://example.test/b-hook', webhookKey: 'beta-webhook-key' },
        secret: 'other-secret',
    });
    assert.equal(connectionB.status, 201);

    const listA = await fetch(`${baseUrl}/api/business-os/tenants/${tenantA}/users/${userA}/integrations/connections`);
    assert.equal(listA.status, 200);
    const listAData = await listA.json();
    assert.equal(Array.isArray(listAData.connections), true);
    assert.equal(listAData.connections.length, 1);
    assert.equal(listAData.connections[0].tenantId, tenantA);
    assert.equal(listAData.connections[0].userId, userA);
    assert.equal(listAData.schemaMigrationVersion, 25);
    assert.equal(JSON.stringify(listAData).includes(connectionSecret), false);

    const ingestionPayload = {
        provider: 'generic_webhook',
        payload: {
            id: 'evt-tenant-alpha-1',
            eventType: 'crm.deal.won',
            verified: true,
            summary: 'Deal won and externally verified.',
            outcome: { type: 'experiment_win', metricName: 'won_deal', metricValue: 1 },
            revenue: { amountCents: 15900, currency: 'eur', reference: 'deal-159' },
        },
    };
    const firstIngestion = await fetch(
        `${baseUrl}/api/business-os/tenants/${tenantA}/users/${userA}/integrations/events`,
        {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(ingestionPayload),
        },
    );
    assert.equal(firstIngestion.status, 201);
    const firstData = await firstIngestion.json();
    assert.equal(firstData.duplicate, false);
    assert.equal(firstData.status, 'processed');

    const duplicateIngestion = await fetch(
        `${baseUrl}/api/business-os/tenants/${tenantA}/users/${userA}/integrations/events`,
        {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(ingestionPayload),
        },
    );
    assert.equal(duplicateIngestion.status, 202);
    const duplicateData = await duplicateIngestion.json();
    assert.equal(duplicateData.duplicate, true);
    assert.equal(duplicateData.status, 'duplicate');

    const healthA = await fetch(`${baseUrl}/api/business-os/tenants/${tenantA}/integrations/health`);
    assert.equal(healthA.status, 200);
    const healthAData = await healthA.json();
    assert.equal(healthAData.conversions.revenueAttributionCount, 1);
    assert.equal(healthAData.conversions.revenueCents, 15900);
    assert.equal(healthAData.policyDefaults.requireExplicitConsent, true);
    assert.equal(healthAData.policyDefaults.requireSensitiveApproval, true);
    assert.equal(healthAData.events7d.some(item => item.status === 'duplicate'), true);

    const healthB = await fetch(`${baseUrl}/api/business-os/tenants/${tenantB}/integrations/health`);
    assert.equal(healthB.status, 200);
    const healthBData = await healthB.json();
    assert.equal(healthBData.conversions.revenueAttributionCount, 0);
    assert.equal(healthBData.conversions.revenueCents, 0);

    const defaultPolicy = await fetch(`${baseUrl}/api/business-os/tenants/${tenantA}/users/new-user/policies/integrations`);
    assert.equal(defaultPolicy.status, 200);
    const defaultPolicyData = await defaultPolicy.json();
    assert.equal(defaultPolicyData.policy.requireExplicitConsent, true);
    assert.equal(defaultPolicyData.policy.requireSensitiveApproval, true);
    assert.equal(defaultPolicyData.policy.allowOutboundEmail, false);

    const emailConnection = await createConnection(tenantA, 'new-user', 'outbound_email', {
        status: 'active',
        config: { channel: 'brevo' },
        secret: { apiKey: 'brevo-secret' },
    });
    assert.equal(emailConnection.status, 201);

    const outboundWithoutConsent = await fetch(
        `${baseUrl}/api/business-os/tenants/${tenantA}/users/new-user/integrations/outbound-actions`,
        {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                provider: 'outbound_email',
                actionType: 'email_send',
                payload: { to: 'lead@example.com', subject: 'Hi' },
            }),
        },
    );
    assert.equal(outboundWithoutConsent.status, 409);

    const outboundPaymentWithoutAdmin = await fetch(
        `${baseUrl}/api/business-os/tenants/${tenantA}/users/new-user/integrations/outbound-actions`,
        {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                provider: 'outbound_email',
                actionType: 'payment',
                consentGranted: true,
                payload: { amountCents: 1500 },
            }),
        },
    );
    assert.equal(outboundPaymentWithoutAdmin.status, 409);

    const enablePolicy = await fetch(`${baseUrl}/api/business-os/tenants/${tenantA}/users/new-user/policies/integrations`, {
        method: 'PUT',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({
            requireExplicitConsent: true,
            requireSensitiveApproval: true,
            allowOutboundEmail: true,
            allowPaymentActions: true,
        }),
    });
    assert.equal(enablePolicy.status, 201);

    const outboundBlockedByApproval = await fetch(
        `${baseUrl}/api/business-os/tenants/${tenantA}/users/new-user/integrations/outbound-actions`,
        {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                provider: 'outbound_email',
                actionType: 'payment',
                consentGranted: true,
                payload: { amountCents: 1500 },
            }),
        },
    );
    assert.equal(outboundBlockedByApproval.status, 403);

    const outboundAdminApproved = await fetch(
        `${baseUrl}/api/business-os/tenants/${tenantA}/users/new-user/integrations/outbound-actions`,
        {
            method: 'POST',
            headers: { authorization: auth, 'content-type': 'application/json' },
            body: JSON.stringify({
                provider: 'outbound_email',
                actionType: 'payment',
                consentGranted: true,
                payload: { amountCents: 1500 },
            }),
        },
    );
    assert.equal(outboundAdminApproved.status, 202);
    const outboundAdminData = await outboundAdminApproved.json();
    assert.equal(outboundAdminData.status, 'blocked');
});

test('runs phase-5 governed playbook loop with evidence linkage and closed-loop analytics', async t => {
    const root = await mkdtemp(path.join(tmpdir(), 'dashboard-business-os-phase5-'));
    await mkdir(path.join(root, 'data', 'agent-input'), { recursive: true });
    await mkdir(path.join(root, 'data', 'agent-output'), { recursive: true });
    await mkdir(path.join(root, 'data', 'reports'), { recursive: true });
    const dashboardPort = await reservePort();
    const child = spawn(process.execPath, ['src/server.cjs'], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            PORT: String(dashboardPort),
            DATABASE_PATH: path.join(root, 'dashboard.sqlite'),
            AGENT_WORKSPACE_ROOT: root,
            APP_BASIC_AUTH: 'false',
            DASHBOARD_USERNAME: 'dashboard-test',
            DASHBOARD_PASSWORD: 'business-os-password',
            RUN_AGENT_WORKER: 'false',
            BUSINESS_OS_SECRET_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let logs = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { logs += chunk; });
    child.stderr.on('data', chunk => { logs += chunk; });

    t.after(async () => {
        if (child.exitCode === null) child.kill('SIGTERM');
        await new Promise(resolve => {
            if (child.exitCode !== null) return resolve();
            child.once('exit', resolve);
        });
        await removeTemporaryRoot(root);
    });

    const baseUrl = `http://127.0.0.1:${dashboardPort}`;
    const auth = `Basic ${Buffer.from('dashboard-test:business-os-password').toString('base64')}`;
    await waitForServer(`${baseUrl}/health`, child, () => logs);

    const tenantId = 'natur-vitale-test-company';
    const userId = 'phase5-user';

    const bootstrapResponse = await fetch(`${baseUrl}/api/business-os/test-company/bootstrap`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ createdBy: 'phase5-test' }),
    });
    assert.equal(bootstrapResponse.status, 201);

    const planResponse = await fetch(`${baseUrl}/api/business-os/tenants/${tenantId}/users/${userId}/operating-plan`, {
        method: 'PUT',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({
            goals: ['Demand Validation in geschlossenen Loops'],
            kpis: ['Evidence Coverage >= 95%'],
            constraints: ['No shell', 'No browser automation', 'No payment/contract/publish without policy'],
            autonomyLevel: 'autonomous',
            perDayRunLimit: 12,
            minimumIntervalMinutes: 5,
            status: 'active',
        }),
    });
    assert.equal(planResponse.status, 201);

    const playbookResponse = await fetch(`${baseUrl}/api/business-os/tenants/${tenantId}/users/${userId}/playbooks`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: JSON.stringify({
            name: 'Demand Validation Closed Loop',
            description: 'Erstellt Mission, führt sicher aus und schließt mit Evidence.',
            intervalMinutes: 5,
            requireEvidence: true,
            stopOnFailure: true,
            operations: [
                {
                    operationType: 'create_mission',
                    payload: {
                        title: 'Phase5 Demand Validation',
                        objective: 'Erzeuge einen reproduzierbaren lokalen Entwurf und schließe ihn evidenzbasiert.',
                        safeTaskCommand: '/local draft development -- Phase5 Demand Validation',
                    },
                },
                { operationType: 'approve_mission_execution', payload: {} },
                { operationType: 'execute_mission_safe_task', payload: {} },
                {
                    operationType: 'record_mission_evidence',
                    payload: {
                        evidenceType: 'proof-note',
                        summary: 'Playbook-run evidence.',
                        payload: { source: 'phase5-test' },
                    },
                },
                { operationType: 'approve_mission_completion', payload: {} },
            ],
        }),
    });
    assert.equal(playbookResponse.status, 201);
    const playbookData = await playbookResponse.json();
    const playbookId = playbookData.playbook.id;

    const runResponse = await fetch(`${baseUrl}/api/business-os/playbooks/${playbookId}/run`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
    });
    assert.equal(runResponse.status, 201);
    const runData = await runResponse.json();
    assert.equal(runData.result.run.status, 'completed');
    assert.equal(runData.result.run.evidenceSatisfied, true);
    assert.equal(Number.isSafeInteger(runData.result.run.evidenceRecordId), true);

    const analyticsResponse = await fetch(`${baseUrl}/api/business-os/tenants/${tenantId}/users/${userId}/playbooks/analytics`);
    assert.equal(analyticsResponse.status, 200);
    const analyticsData = await analyticsResponse.json();
    assert.equal(analyticsData.summary.completedRuns >= 1, true);
    assert.equal(analyticsData.summary.evidenceCoverage > 0, true);
    assert.equal(analyticsData.schemaMigrationVersion, 25);

    const forbiddenAction = await fetch(
        `${baseUrl}/api/business-os/tenants/${tenantId}/users/${userId}/integrations/outbound-actions`,
        {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                provider: 'generic_webhook',
                actionType: 'shell',
                consentGranted: true,
            }),
        },
    );
    assert.equal(forbiddenAction.status, 400);
});
