'use strict';
const assert = require('node:assert/strict');
const { after, beforeEach, test } = require('node:test');
const worker = require('./localGpuWorker.cjs');

const ENV_KEYS = [
    'NV_GPU_WORKER_URL',
    'NV_GPU_WORKER_TOKEN',
    'NV_GPU_WORKER_MODEL',
    'NV_GPU_AVATAR_MODEL',
    'NV_GPU_WORKER_TIMEOUT_MS',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]));
const originalFetch = global.fetch;

function configure() {
    process.env.NV_GPU_WORKER_URL = 'http://gpu.example.test:8181/';
    process.env.NV_GPU_WORKER_TOKEN = 'worker-super-secret';
    process.env.NV_GPU_AVATAR_MODEL = 'nv-photoreal-avatar';
    delete process.env.NV_GPU_WORKER_MODEL;
    delete process.env.NV_GPU_WORKER_TIMEOUT_MS;
}

function jsonResponse(body, status = 200) {
    return new Response(body === undefined ? '' : JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
    });
}

beforeEach(() => {
    for (const key of ENV_KEYS) delete process.env[key];
    global.fetch = originalFetch;
    configure();
});

after(() => {
    global.fetch = originalFetch;
    for (const key of ENV_KEYS) {
        if (originalEnv[key] === undefined) delete process.env[key];
        else process.env[key] = originalEnv[key];
    }
});

test('GPU worker is disabled for missing and invalid configuration', async () => {
    delete process.env.NV_GPU_WORKER_URL;
    delete process.env.NV_GPU_WORKER_TOKEN;
    delete process.env.NV_GPU_AVATAR_MODEL;
    let status = await worker.health();
    assert.equal(status.configured, false);
    assert.equal(status.healthy, false);
    assert.equal(status.reason, 'missing_configuration');

    configure();
    process.env.NV_GPU_WORKER_URL = 'http://user:password@gpu.example.test?token=secret';
    status = await worker.health();
    assert.equal(status.configured, false);
    assert.equal(status.reason, 'invalid_configuration');

    process.env.NV_GPU_WORKER_URL = 'http://gpu.example.test';
    process.env.NV_GPU_WORKER_TIMEOUT_MS = 'NaN';
    assert.equal((await worker.health()).reason, 'invalid_configuration');
});

test('public config redacts authentication and health probes use a timeout', async () => {
    const publicConfig = worker.config();
    assert.equal(publicConfig.configured, true);
    assert.equal(publicConfig.baseUrl, 'http://gpu.example.test:8181');
    assert.equal(publicConfig.token, '[REDACTED]');
    assert.doesNotMatch(JSON.stringify(publicConfig), /worker-super-secret/);

    let request;
    global.fetch = async (url, options) => {
        request = { url, options };
        return jsonResponse({ status: 'ready', gpu: 'RTX', version: '1' });
    };
    const status = await worker.health();
    assert.equal(status.healthy, true);
    assert.equal(request.url, 'http://gpu.example.test:8181/health');
    assert.equal(request.options.method, 'GET');
    assert.equal(request.options.headers.authorization, 'Bearer ' + process.env.NV_GPU_WORKER_TOKEN);
    assert.equal(request.options.headers.accept, 'application/json');
    assert.ok(request.options.signal instanceof AbortSignal);
});

test('health rejects unsafe readiness states and redacts worker errors', async () => {
    global.fetch = async () => jsonResponse({ status: 'degraded' });
    let status = await worker.health();
    assert.equal(status.healthy, false);
    assert.match(status.reason, /not ready/);

    global.fetch = async () => jsonResponse({ error: 'invalid Bearer worker-super-secret' }, 401);
    status = await worker.health();
    assert.equal(status.healthy, false);
    assert.doesNotMatch(status.reason, /worker-super-secret/);
    assert.match(status.reason, /REDACTED/);
});

test('GET retries transient responses and normalizes queue state', async () => {
    let calls = 0;
    global.fetch = async () => {
        calls += 1;
        return calls === 1
            ? jsonResponse({ error: 'busy' }, 503)
            : jsonResponse({ job: { job_id: 'job-123', state: 'in_progress', progress: 120 } });
    };
    const job = await worker.getRender('job-123');
    assert.equal(calls, 2);
    assert.deepEqual(job, { id: 'job-123', jobId: 'job-123', status: 'running', progress: 100 });
});

test('POST never retries and sends one strict normalized payload', async () => {
    let calls = 0;
    let request;
    global.fetch = async (url, options) => {
        calls += 1;
        request = { url, options };
        return calls === 1 ? jsonResponse({ error: 'unavailable' }, 503) : jsonResponse({ id: 'ignored', status: 'queued' });
    };
    const input = { text: '  Hello avatar  ', language: 'en', disclosure: true, avatarMode: 'synthetic' };
    await assert.rejects(() => worker.createRender(input), error => error.statusCode === 502);
    assert.equal(calls, 1);
    assert.equal(request.options.method, 'POST');
    assert.equal(request.options.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(request.options.body), {
        model: 'nv-photoreal-avatar', text: 'Hello avatar', language: 'en', disclosure: true, avatarMode: 'synthetic',
    });
});

test('render input validates fields, limits, policy, and payload byte size', async () => {
    global.fetch = async () => jsonResponse({ id: 'job-1', status: 'queued' });
    await assert.rejects(() => worker.createRender(null), { statusCode: 400, code: 'invalid_render_input' });
    await assert.rejects(() => worker.createRender({ text: 'ok', language: 'de', disclosure: true, avatarMode: 'synthetic' }), { statusCode: 400 });
    await assert.rejects(() => worker.createRender({ text: 'hello', language: 'fr', disclosure: true, avatarMode: 'synthetic' }), { statusCode: 400 });
    await assert.rejects(() => worker.createRender({ text: 'hello', language: 'de', disclosure: false, avatarMode: 'synthetic' }), { statusCode: 400 });
    await assert.rejects(() => worker.createRender({ text: 'hello', language: 'de', disclosure: true, avatarMode: 'real' }), { statusCode: 400 });
    await assert.rejects(() => worker.createRender({ text: 'hello', language: 'de', disclosure: true, avatarMode: 'synthetic', extra: true }), { statusCode: 400 });
    await assert.rejects(() => worker.createRender({ text: 'hello', language: 'de', disclosure: true, avatarMode: 'synthetic', extra: 'x'.repeat(33_000) }), { statusCode: 413 });
});

test('job identifiers and worker status values are parsed safely', async () => {
    global.fetch = async () => jsonResponse({ id: 'job-1', status: { toString() { throw new Error('unsafe'); } } });
    await assert.rejects(() => worker.getRender('../escape'), { statusCode: 400, code: 'invalid_job_id' });
    await assert.rejects(() => worker.getRender('job-1'), { statusCode: 502, code: 'worker_invalid_job_status' });

    global.fetch = async () => jsonResponse({ id: 'job-2', status: 'SUCCEEDED', outputUrl: 'javascript:alert(1)' });
    assert.deepEqual(await worker.createRender({ text: 'hello', language: 'de', disclosure: true, avatarMode: 'synthetic' }), {
        id: 'job-2', jobId: 'job-2', status: 'completed',
    });
});

test('timeout failures surface as a redacted 504 after GET retry', async () => {
    let calls = 0;
    global.fetch = async () => {
        calls += 1;
        const error = new Error('request timed out worker-super-secret');
        error.name = 'TimeoutError';
        throw error;
    };
    await assert.rejects(
        () => worker.getRender('job-timeout'),
        error => error.statusCode === 504 && error.code === 'worker_timeout' && !error.message.includes('worker-super-secret'),
    );
    assert.equal(calls, 2);
});
