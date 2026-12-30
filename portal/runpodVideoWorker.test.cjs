'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { materialize, runWorkflow, resolveConfig, scenePrompt, loadWorkflow } = require('./runpodVideoWorker.cjs');

test('Runpod worker configuration, workflow materialization, and scene prompts are bounded', () => {
    assert.equal(resolveConfig({ RUNPOD_API_KEY: 'test-key', RUNPOD_VIDEO_ENDPOINT_ID: 'endpoint-123', RUNPOD_VIDEO_TIMEOUT_MS: '600000' }).configured, true);
    assert.equal(resolveConfig({ RUNPOD_API_KEY: '', RUNPOD_VIDEO_ENDPOINT_ID: 'endpoint-123' }).configured, false);
    const workflow = materialize({ text: '__POSITIVE_PROMPT__', width: '__WIDTH__', seed: '__SEED__' }, {
        '__POSITIVE_PROMPT__': 'cinematic product shot',
        '__WIDTH__': 1080,
        '__SEED__': 42,
    });

    test('default Runpod workflow targets the deployed FLUX worker model', async () => {
        const workflow = await loadWorkflow(path.join(__dirname, 'video-workflows', 'flux-portrait.json'));
        assert.equal(workflow['30'].inputs.ckpt_name, 'flux1-dev-fp8.safetensors');
        assert.equal(workflow['31'].class_type, 'KSampler');
        assert.equal(workflow['35'].class_type, 'FluxGuidance');
    });
    assert.deepEqual(workflow, { text: 'cinematic product shot', width: 1080, seed: 42 });
    const prompt = scenePrompt({ visual: 'garden', narration: 'Eine ruhige Szene.' }, { title: 'Test' });
    assert.match(prompt, /no watermark/);
    assert.match(prompt, /9:16/);
});

test('Runpod worker submits once and polls an asynchronous job', async t => {
    const previousFetch = global.fetch;
    const previousKey = process.env.RUNPOD_API_KEY;
    const previousEndpoint = process.env.RUNPOD_VIDEO_ENDPOINT_ID;
    const calls = [];
    process.env.RUNPOD_API_KEY = 'test-key';
    process.env.RUNPOD_VIDEO_ENDPOINT_ID = 'endpoint-123';
    process.env.RUNPOD_VIDEO_TIMEOUT_MS = '120000';
    global.fetch = async (url, options = {}) => {
        calls.push({ url: String(url), method: options.method || 'GET' });
        if (String(url).endsWith('/run')) {
            return new Response(JSON.stringify({ id: 'job-123', status: 'IN_QUEUE' }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: 'job-123', status: 'COMPLETED', output: { images: [{ type: 'base64', data: 'AA==' }] } }), { status: 200 });
    };
    t.after(() => {
        global.fetch = previousFetch;
        if (previousKey === undefined) delete process.env.RUNPOD_API_KEY;
        else process.env.RUNPOD_API_KEY = previousKey;
        if (previousEndpoint === undefined) delete process.env.RUNPOD_VIDEO_ENDPOINT_ID;
        else process.env.RUNPOD_VIDEO_ENDPOINT_ID = previousEndpoint;
    });

    const result = await runWorkflow({ workflow: { '1': { class_type: 'Test' } } });
    assert.equal(result.status, 'COMPLETED');
    assert.equal(calls.filter(call => call.url.endsWith('/run')).length, 1);
    assert.ok(calls.some(call => call.url.endsWith('/status/job-123')));
});
