'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const http = require('node:http');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

async function unusedPort() {
    const server = net.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return port;
}

test('admin development APIs require a separate authenticated session', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nv-admin-dev-http-'));
    const workspace = path.join(root, 'workspace');
    await fs.mkdir(path.join(workspace, 'src'), { recursive: true });
    await fs.writeFile(path.join(workspace, 'src', 'sample.ts'), 'export const value = 1;\n');
    await fs.writeFile(path.join(workspace, '.env'), 'SHOULD_NOT_BE_READ=true');
    const port = await unusedPort();
    const modelPort = await unusedPort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const modelServer = http.createServer((request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/api/tags') return response.end(JSON.stringify({ models: [{ name: 'qwen2.5-coder:0.5b' }] }));
        let body = ''; request.setEncoding('utf8'); request.on('data', chunk => { body += chunk; });
        request.on('end', () => response.end(JSON.stringify({ response: 'diff --git a/src/sample.ts b/src/sample.ts\n--- a/src/sample.ts\n+++ b/src/sample.ts\n@@ -1 +1 @@\n-export const value = 1;\n+export const value = 3;\n' })));
    });
    modelServer.listen(modelPort, '127.0.0.1');
    await once(modelServer, 'listening');
    const child = spawn(process.execPath, [path.join(__dirname, '../src/server.cjs')], {
        env: {
            ...process.env,
            PORT: String(port),
            DATABASE_PATH: path.join(root, 'dashboard.sqlite'),
            RUN_AGENT_WORKER: 'false',
            INTERNAL_AGENT_API_TOKEN: 'admin-dev-test-token',
            ADMIN_DEV_WORKSPACE_ROOT: workspace,
            ADMIN_DEV_USERNAME: 'admin-dev-test',
            ADMIN_DEV_PASSWORD: 'a-strong-separate-password',
            ADMIN_DEV_WRITE_ENABLED: 'true',
            OLLAMA_BASE_URL: `http://127.0.0.1:${modelPort}`,
            OLLAMA_CODER_MODEL: 'qwen2.5-coder:0.5b',
            NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    t: {
        try {
            for (let attempt = 0; attempt < 80; attempt += 1) {
                if (child.exitCode !== null) throw new Error(`Server exited: ${output}`);
                const response = await fetch(`${baseUrl}/api/admin-dev/session`).catch(() => null);
                if (response?.ok) break;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            const unauthenticated = await fetch(`${baseUrl}/api/admin-dev/files`);
            assert.equal(unauthenticated.status, 401);
            const wrong = await fetch(`${baseUrl}/api/admin-dev/login`, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ username: 'admin-dev-test', password: 'wrong' }),
            });
            assert.equal(wrong.status, 401);
            const login = await fetch(`${baseUrl}/api/admin-dev/login`, {
                method: 'POST', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ username: 'admin-dev-test', password: 'a-strong-separate-password' }),
            });
            assert.equal(login.status, 200);
            assert.match(login.headers.get('set-cookie'), /HttpOnly/);
            const cookie = login.headers.get('set-cookie').split(';', 1)[0];
            const search = await fetch(`${baseUrl}/api/admin-dev/search?query=value`, { headers: { cookie } });
            assert.equal(search.status, 200);
            assert.equal((await search.json()).matches[0].path, 'src/sample.ts');
            const adminPage = await fetch(`${baseUrl}/admin-dev`);
            assert.equal(adminPage.status, 200);
            assert.match(await adminPage.text(), /__NV_GATEWAY_AUTH__/);
            const readiness = await fetch(`${baseUrl}/api/admin-dev/readiness`, { headers: { cookie } });
            assert.equal(readiness.status, 200);
            assert.ok((await readiness.json()).checks.some(check => check.id === 'admin-dev'));
            const copilotStatus = await fetch(`${baseUrl}/api/admin-dev/copilot/status`, { headers: { cookie } });
            assert.equal(copilotStatus.status, 200);
            const copilotStatusBody = await copilotStatus.json();
            assert.equal(copilotStatusBody.costCents, 0);
            assert.equal(copilotStatusBody.localModel.ready, true);
            const copilot = await fetch(`${baseUrl}/api/admin-dev/copilot`, {
                method: 'POST', headers: { 'content-type': 'application/json', cookie },
                body: JSON.stringify({ message: 'Ändere src/sample.ts sicher so, dass value drei ist, und prüfe den Patch.' }),
            });
            assert.equal(copilot.status, 201);
            const copilotBody = await copilot.json();
            assert.equal(copilotBody.costCents, 0);
            assert.equal(copilotBody.run.mode, 'local');
            assert.equal(copilotBody.run.status, 'awaiting_approval');
            assert.match(copilotBody.run.proposedPatch, /src\/sample\.ts/);
            assert.match(copilotBody.run.proposedPatch, /value = 3/);
            const copilotMessages = await fetch(`${baseUrl}/api/admin-dev/copilot/messages`, { headers: { cookie } });
            assert.equal(copilotMessages.status, 200);
            const conversation = (await copilotMessages.json()).messages;
            assert.deepEqual(conversation.map(item => item.role), ['user', 'assistant']);
            assert.equal(conversation[1].runId, copilotBody.run.id);
            const files = await fetch(`${baseUrl}/api/admin-dev/files`, { headers: { cookie } });
            assert.deepEqual((await files.json()).entries.map(item => item.name), ['src']);
            const secret = await fetch(`${baseUrl}/api/admin-dev/file?path=.env`, { headers: { cookie } });
            assert.equal(secret.status, 403);
            const sample = await fetch(`${baseUrl}/api/admin-dev/file?path=src%2Fsample.ts`, { headers: { cookie } });
            const sampleRevision = (await sample.json()).revision;
            const saved = await fetch(`${baseUrl}/api/admin-dev/file`, {
                method: 'PUT', headers: { 'content-type': 'application/json', cookie },
                body: JSON.stringify({ path: 'src/sample.ts', content: 'export const value = 2;\n', expectedRevision: sampleRevision }),
            });
            assert.equal(saved.status, 200);
            assert.equal(await fs.readFile(path.join(workspace, 'src', 'sample.ts'), 'utf8'), 'export const value = 2;\n');
            const history = await fetch(`${baseUrl}/api/admin-dev/history?path=src%2Fsample.ts`, { headers: { cookie } });
            const historyEntry = (await history.json()).changes[0];
            assert.equal(historyEntry.action, 'saved');
            const restore = await fetch(`${baseUrl}/api/admin-dev/history/${historyEntry.id}/restore`, { method: 'POST', headers: { cookie } });
            assert.equal(restore.status, 200);
            assert.equal(await fs.readFile(path.join(workspace, 'src', 'sample.ts'), 'utf8'), 'export const value = 1;\n');
            const logout = await fetch(`${baseUrl}/api/admin-dev/logout`, { method: 'POST', headers: { cookie } });
            assert.equal(logout.status, 204);
            assert.equal((await fetch(`${baseUrl}/api/admin-dev/files`, { headers: { cookie } })).status, 401);
        } finally {
            if (child.exitCode === null) child.kill('SIGTERM');
            await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve));
            await new Promise(resolve => modelServer.close(resolve));
            await fs.rm(root, { recursive: true, force: true });
        }
    }
});
