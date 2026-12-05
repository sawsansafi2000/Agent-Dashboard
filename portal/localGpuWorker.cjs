'use strict';

function config() {
    const baseUrl = (process.env.NV_GPU_WORKER_URL || '').replace(/\/$/, '');
    const token = process.env.NV_GPU_WORKER_TOKEN || '';
    return { baseUrl, token, configured: Boolean(baseUrl && token && process.env.NV_GPU_AVATAR_MODEL) , model: process.env.NV_GPU_AVATAR_MODEL || 'nv-photoreal-avatar' };
}

async function workerRequest(path, options = {}) {
    const worker = config();
    if (!worker.configured) {
        const error = new Error('Eigener GPU-Worker ist noch nicht konfiguriert. URL, Token und Modell fehlen.');
        error.statusCode = 503;
        throw error;
    }
    const response = await fetch(`${worker.baseUrl}${path}`, {
        ...options,
        headers: { authorization: `Bearer ${worker.token}`, 'content-type': 'application/json', ...options.headers },
        signal: AbortSignal.timeout(Number(process.env.NV_GPU_WORKER_TIMEOUT_MS || 30_000)),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const error = new Error(data.error || `GPU-Worker antwortete mit HTTP ${response.status}.`);
        error.statusCode = 502;
        throw error;
    }
    return data;
}

async function health() {
    const worker = config();
    if (!worker.configured) return { configured: false, healthy: false, model: worker.model, reason: 'missing_configuration' };
    try {
        const data = await workerRequest('/health');
        return { configured: true, healthy: true, model: worker.model, gpu: data.gpu || 'unknown', version: data.version || 'unknown' };
    } catch (error) {
        return { configured: true, healthy: false, model: worker.model, reason: error.message };
    }
}

async function createRender(input) {
    return workerRequest('/v1/avatar/render', { method: 'POST', body: JSON.stringify({ model: config().model, ...input }) });
}

async function getRender(jobId) {
    return workerRequest(`/v1/avatar/jobs/${encodeURIComponent(jobId)}`);
}

module.exports = { config, health, createRender, getRender };
