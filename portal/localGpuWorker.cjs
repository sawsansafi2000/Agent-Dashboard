'use strict';

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_PAYLOAD_BYTES = 32 * 1024;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_ERROR_LENGTH = 300;
const RETRYABLE_GET_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);
const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const JOB_STATUSES = new Map([
    ['created', 'queued'], ['pending', 'queued'], ['queued', 'queued'], ['waiting', 'queued'],
    ['running', 'running'], ['processing', 'running'], ['started', 'running'],
    ['completed', 'completed'], ['complete', 'completed'], ['succeeded', 'completed'], ['success', 'completed'], ['ready', 'completed'],
    ['failed', 'failed'], ['error', 'failed'],     ['cancelled', 'cancelled'], ['canceled', 'cancelled'], ['in_progress', 'running'], ['done', 'completed'],
]);

function workerError(message, statusCode = 502, code = 'worker_error') {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

function resolveConfig() {
    const rawUrl = (process.env.NV_GPU_WORKER_URL || '').trim();
    const rawToken = (process.env.NV_GPU_WORKER_TOKEN || '').trim();
    const model = (process.env.NV_GPU_WORKER_MODEL || process.env.NV_GPU_AVATAR_MODEL || '').trim();
    const rawTimeout = (process.env.NV_GPU_WORKER_TIMEOUT_MS || '').trim();
    const missing = [];
    const invalid = [];
    if (!rawUrl) missing.push('url');
    if (!rawToken) missing.push('token');
    if (!model) missing.push('model');

    let timeoutMs = DEFAULT_TIMEOUT_MS;
    if (rawTimeout) {
        if (!/^\d+$/.test(rawTimeout)) invalid.push('timeout');
        else timeoutMs = Number(rawTimeout);
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) invalid.push('timeout');
    }

    let baseUrl = rawUrl;
    if (rawUrl) {
        try {
            const parsed = new URL(rawUrl);
            const invalidUrl = !['http:', 'https:'].includes(parsed.protocol)
                || parsed.username
                || parsed.password
                || parsed.search
                || parsed.hash;
            if (invalidUrl) invalid.push('url');
            else baseUrl = rawUrl.replace(/\/+$/, '');
        } catch {
            invalid.push('url');
        }
    }

    if (rawToken && (/\r|\n/.test(rawToken) || rawToken.length > 4096)) invalid.push('token');
    if (model && (/\r|\n/.test(model) || model.length > 256)) invalid.push('model');
    const issues = [...new Set([...missing, ...invalid])];
    return { baseUrl, token: rawToken, model, timeoutMs, configured: issues.length === 0, issues, invalid: [...new Set(invalid)] };
}

function config() {
    const worker = resolveConfig();
    return {
        baseUrl: worker.baseUrl,
        token: worker.token ? '[REDACTED]' : '',
        tokenConfigured: Boolean(worker.token),
        model: worker.model,
        timeoutMs: worker.timeoutMs,
        configured: worker.configured,
        issues: worker.issues,
    };
}

function redact(message, worker) {
    let safe = typeof message === 'string' ? message : '';
    if (worker.token) safe = safe.split(worker.token).join('[REDACTED]');
    if (worker.baseUrl) safe = safe.split(worker.baseUrl).join('[REDACTED_WORKER_URL]');
    return safe.replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]').slice(0, MAX_ERROR_LENGTH);
}

function timeoutMessage(worker) {
    return redact(`GPU-Worker did not respond within ${worker.timeoutMs} ms.`, worker);
}

async function sleep(milliseconds) {
    await new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function readJson(response) {
    if (typeof response.text === 'function') {
        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) throw workerError('GPU-Worker response is too large.', 502, 'worker_response_too_large');
        if (!text) return {};
        try { return JSON.parse(text); }
        catch { throw workerError('GPU-Worker returned invalid JSON.', 502, 'worker_invalid_json'); }
    }
    if (typeof response.json === 'function') {
        try { return await response.json(); }
        catch { throw workerError('GPU-Worker returned invalid JSON.', 502, 'worker_invalid_json'); }
    }
    throw workerError('GPU-Worker returned an unreadable response.', 502, 'worker_invalid_json');
}

function upstreamMessage(data, status, worker) {
    const candidate = data && typeof data === 'object'
        ? (typeof data.error === 'string' ? data.error : typeof data.message === 'string' ? data.message : '')
        : '';
    const detail = redact(candidate, worker);
    return detail || `GPU-Worker responded with HTTP ${status}.`;
}

async function workerRequest(path, options = {}) {
    const worker = resolveConfig();
    if (!worker.configured) throw workerError('GPU worker is configured incorrectly or incompletely.', 503, 'worker_not_configured');

    const method = (options.method || 'GET').toUpperCase();
    const attempts = method === 'GET' ? 2 : 1;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        let response;
        try {
            response = await fetch(`${worker.baseUrl}${path}`, {
                ...options,
                method,
                headers: {
                    accept: 'application/json',
                    authorization: `Bearer ${worker.token}`,
                    ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
                    ...options.headers,
                },
                signal: AbortSignal.timeout(worker.timeoutMs),
            });
        } catch (error) {
            if (attempt < attempts) {
                await sleep(100 * attempt);
                continue;
            }
            const timedOut = error && (error.name === 'TimeoutError' || error.name === 'AbortError');
            throw workerError(
                timedOut ? timeoutMessage(worker) : 'GPU-Worker could not be reached.',
                timedOut ? 504 : 502,
                timedOut ? 'worker_timeout' : 'worker_unavailable',
            );
        }

        if (!response.ok && method === 'GET' && RETRYABLE_GET_STATUSES.has(response.status) && attempt < attempts) {
            await sleep(100 * attempt);
            continue;
        }
        const data = await readJson(response);
        if (!response.ok) throw workerError(upstreamMessage(data, response.status, worker), 502, 'worker_upstream_error');
        return data;
    }
    throw workerError('GPU-Worker could not be reached.', 502, 'worker_unavailable');
}

function healthValue(value) {
    return typeof value === 'string' ? value.slice(0, 256) : 'unknown';
}

async function health() {
    const worker = resolveConfig();
    if (!worker.configured) {
        return { configured: false, healthy: false, model: worker.model, reason: worker.invalid.length ? 'invalid_configuration' : 'missing_configuration' };
    }
    try {
        const data = await workerRequest('/health');
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw workerError('GPU-Worker returned an invalid health response.', 502, 'worker_invalid_health');
        const rawStatus = typeof data.status === 'string' ? data.status.trim().toLowerCase() : '';
        if (rawStatus && !['ok', 'healthy', 'ready'].includes(rawStatus)) throw workerError(`GPU-Worker is not ready (${rawStatus.slice(0, 64)}).`, 502, 'worker_not_ready');
        if (data.healthy === false || data.ready === false) throw workerError('GPU-Worker is not ready.', 502, 'worker_not_ready');
        return { configured: true, healthy: true, model: worker.model, gpu: healthValue(data.gpu), version: healthValue(data.version) };
    } catch (error) {
        return { configured: true, healthy: false, model: worker.model, reason: error.message };
    }
}

function validateRenderInput(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw workerError('Render input must be an object.', 400, 'invalid_render_input');
    let serialized;
    try { serialized = JSON.stringify(input); }
    catch { throw workerError('Render input is not serializable.', 400, 'invalid_render_input'); }
    if (typeof serialized !== 'string') throw workerError('Render input is not serializable.', 400, 'invalid_render_input');
    if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES) throw workerError('Render input exceeds the payload limit.', 413, 'render_input_too_large');

    const allowed = new Set(['text', 'language', 'disclosure', 'avatarMode']);
    if (Object.keys(input).some(key => !allowed.has(key))) throw workerError('Render input contains unsupported fields.', 400, 'invalid_render_input');
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (text.length < 3 || text.length > 4000) throw workerError('Render text is invalid.', 400, 'invalid_render_text');
    if (!['de', 'en'].includes(input.language)) throw workerError('Render language is invalid.', 400, 'invalid_render_language');
    if (input.disclosure !== true) throw workerError('Synthetic avatar disclosure is required.', 400, 'invalid_render_disclosure');
    if (input.avatarMode !== 'synthetic') throw workerError('Render avatar mode is invalid.', 400, 'invalid_render_avatar_mode');
    return { text, language: input.language, disclosure: true, avatarMode: 'synthetic' };
}

function normalizeJob(data, fallbackId, worker, defaultStatus) {
    const payload = data && typeof data === 'object' && !Array.isArray(data) && data.job && typeof data.job === 'object' && !Array.isArray(data.job)
        ? data.job
        : data;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw workerError('GPU-Worker returned an invalid job response.', 502, 'worker_invalid_job');
    const rawId = payload.id ?? payload.jobId ?? payload.job_id ?? fallbackId;
    if (typeof rawId !== 'string' || !JOB_ID_PATTERN.test(rawId)) throw workerError('GPU-Worker returned an invalid job identifier.', 502, 'worker_invalid_job');
    const rawStatus = payload.status ?? payload.state ?? defaultStatus;
    const status = typeof rawStatus === 'string' ? JOB_STATUSES.get(rawStatus.trim().toLowerCase()) : undefined;
    if (!status) throw workerError('GPU-Worker returned an invalid job status.', 502, 'worker_invalid_job_status');

    const job = { id: rawId, jobId: rawId, status };
    if (typeof payload.model === 'string' && payload.model.length <= 256) job.model = payload.model;
    const progress = payload.progress;
    if (typeof progress === 'number' && Number.isFinite(progress)) job.progress = Math.max(0, Math.min(100, progress));
    const outputUrl = payload.outputUrl ?? payload.output_url ?? payload.url;
    if (typeof outputUrl === 'string' && outputUrl.length <= 2048) {
        try {
            const parsed = new URL(outputUrl, worker.baseUrl);
            if (['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password) job.outputUrl = outputUrl.startsWith('/') ? parsed.href : outputUrl;
        } catch { /* Ignore invalid optional output URLs. */ }
    }
    if (typeof payload.error === 'string' && payload.error) job.error = redact(payload.error, worker);
    return job;
}

async function createRender(input) {
    const worker = resolveConfig();
    const payload = validateRenderInput(input);
    const body = JSON.stringify({ model: worker.model, ...payload });
    if (Buffer.byteLength(body, 'utf8') > MAX_PAYLOAD_BYTES) throw workerError('Render request exceeds the payload limit.', 413, 'render_input_too_large');
    const data = await workerRequest('/v1/avatar/render', { method: 'POST', body });
    return normalizeJob(data, undefined, worker, 'queued');
}

async function getRender(jobId) {
    if (typeof jobId !== 'string' || !JOB_ID_PATTERN.test(jobId)) throw workerError('Render job identifier is invalid.', 400, 'invalid_job_id');
    const data = await workerRequest(`/v1/avatar/jobs/${encodeURIComponent(jobId)}`);
    return normalizeJob(data, jobId, resolveConfig());
}

module.exports = { config, health, createRender, getRender };
