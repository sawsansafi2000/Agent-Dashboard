'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const worker = require('./localGpuWorker.cjs');

test('GPU worker remains disabled without owned hardware configuration', async () => {
    delete process.env.NV_GPU_WORKER_URL;
    delete process.env.NV_GPU_WORKER_TOKEN;
    const status = await worker.health();
    assert.equal(status.configured, false);
    assert.equal(status.healthy, false);
    assert.equal(status.reason, 'missing_configuration');
});
