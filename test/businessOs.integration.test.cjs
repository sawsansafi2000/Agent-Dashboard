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
