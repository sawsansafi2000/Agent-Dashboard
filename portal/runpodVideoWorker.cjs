'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_API_BASE = 'https://api.runpod.ai/v2';
const DEFAULT_TIMEOUT_MS = 12 * 60_000;
const MAX_TIMEOUT_MS = 30 * 60_000;
const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function providerError(message, statusCode = 502, code = 'runpod_video_error') {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

function resolveConfig(env = process.env) {
    const apiKey = String(env.RUNPOD_API_KEY || '').trim();
    const endpointId = String(env.RUNPOD_VIDEO_ENDPOINT_ID || '').trim();
    const apiBase = String(env.RUNPOD_API_BASE_URL || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
    const rawTimeout = Number(env.RUNPOD_VIDEO_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);
    const issues = [];
    if (!apiKey) issues.push('api-key');
    if (!endpointId || !JOB_ID_PATTERN.test(endpointId)) issues.push('endpoint-id');
    let parsedBase;
    try {
        parsedBase = new URL(apiBase);
        if (!['http:', 'https:'].includes(parsedBase.protocol) || parsedBase.username || parsedBase.password || parsedBase.search || parsedBase.hash) issues.push('api-base-url');
    } catch {
        issues.push('api-base-url');
    }
    if (!Number.isSafeInteger(rawTimeout) || rawTimeout < 30_000 || rawTimeout > MAX_TIMEOUT_MS) issues.push('timeout');
    return {
        apiKey,
        endpointId,
        apiBase,
        timeoutMs: rawTimeout,
        configured: issues.length === 0,
        issues: [...new Set(issues)],
    };
}

function publicConfig(env = process.env) {
    const config = resolveConfig(env);
    return {
        configured: config.configured,
        endpointConfigured: Boolean(config.endpointId),
        apiKeyConfigured: Boolean(config.apiKey),
        timeoutMs: config.timeoutMs,
        issues: config.issues,
    };
}

async function readJson(response) {
    const text = await response.text();
    if (!text) return {};
    try {
        return JSON.parse(text);
    } catch {
        throw providerError('Runpod returned an invalid JSON response.', 502, 'runpod_invalid_response');
    }
}

async function request(path, options = {}) {
    const config = resolveConfig();
    if (!config.configured) throw providerError('Runpod video rendering is not fully configured.', 503, 'runpod_not_configured');
    let response;
    try {
        response = await fetch(`${config.apiBase}/${encodeURIComponent(config.endpointId)}${path}`, {
            ...options,
            headers: {
                accept: 'application/json',
                authorization: `Bearer ${config.apiKey}`,
                ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
                ...options.headers,
            },
            signal: AbortSignal.timeout(30_000),
        });
    } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        throw providerError(timedOut ? 'Runpod request timed out.' : 'Runpod could not be reached.', timedOut ? 504 : 502, timedOut ? 'runpod_timeout' : 'runpod_unavailable');
    }
    const data = await readJson(response);
    if (!response.ok) {
        const message = typeof data.error === 'string' ? data.error.slice(0, 500) : `Runpod responded with HTTP ${response.status}.`;
        throw providerError(message, response.status === 429 ? 429 : 502, 'runpod_request_failed');
    }
    return data;
}

function terminalStatus(status) {
    return ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(status);
}

async function health(env = process.env) {
    const config = resolveConfig(env);
    if (!config.configured) return { configured: false, healthy: false, issues: config.issues };
    try {
        const data = await request('/health');
        return {
            configured: true,
            healthy: data?.status !== 'UNHEALTHY',
            workers: data?.workers || null,
            jobs: data?.jobs || null,
        };
    } catch (error) {
        return { configured: true, healthy: false, reason: error.message };
    }
}

async function runWorkflow(workflow, options = {}) {
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) throw providerError('A valid ComfyUI workflow is required.', 400, 'invalid_workflow');
    const config = resolveConfig();
    const timeoutMs = Math.max(30_000, Math.min(config.timeoutMs, Number(options.timeoutMs) || config.timeoutMs));
    const submittedAt = Date.now();
    const submitted = await request('/run', {
        method: 'POST',
        body: JSON.stringify({
            input: { workflow, ...(options.images?.length ? { images: options.images } : {}) },
            policy: {
                executionTimeout: timeoutMs,
                ttl: timeoutMs + 15 * 60_000,
                lowPriority: options.lowPriority === true,
            },
        }),
    });
    if (!submitted.id || !JOB_ID_PATTERN.test(submitted.id)) throw providerError('Runpod returned an invalid job identifier.', 502, 'runpod_invalid_job');
    let job = submitted;
    let delay = 1_000;
    while (!terminalStatus(job.status)) {
        if (Date.now() - submittedAt >= timeoutMs + 5 * 60_000) {
            await request(`/cancel/${encodeURIComponent(submitted.id)}`, { method: 'POST' }).catch(() => {});
            throw providerError('Runpod video job exceeded the allowed duration.', 504, 'runpod_job_timeout');
        }
        await new Promise(resolve => setTimeout(resolve, delay));
        delay = Math.min(10_000, Math.ceil(delay * 1.5));
        job = await request(`/status/${encodeURIComponent(submitted.id)}`);
    }
    if (job.status !== 'COMPLETED') {
        const detail = typeof job.error === 'string' ? job.error.slice(0, 500) : `Runpod job ended with ${job.status}.`;
        throw providerError(detail, 502, 'runpod_job_failed');
    }
    return job;
}

function materialize(template, values) {
    if (typeof template === 'string') {
        return Object.prototype.hasOwnProperty.call(values, template) ? values[template] : template;
    }
    if (Array.isArray(template)) return template.map(value => materialize(value, values));
    if (template && typeof template === 'object') {
        return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, materialize(value, values)]));
    }
    return template;
}

async function loadWorkflow(workflowPath = process.env.RUNPOD_COMFYUI_WORKFLOW_PATH) {
    const candidate = workflowPath || path.join(__dirname, 'video-workflows', 'flux-portrait.json');
    let raw;
    try {
        raw = await fs.readFile(candidate, 'utf8');
    } catch (error) {
        throw providerError(`ComfyUI workflow could not be loaded: ${error.message}`, 500, 'video_workflow_unavailable');
    }
    try {
        return JSON.parse(raw);
    } catch {
        throw providerError('ComfyUI workflow is not valid JSON.', 500, 'video_workflow_invalid');
    }
}

function scenePrompt(scene, episode) {
    const bible = episode?.seriesBible;
    const style = bible?.visualStyle || 'cinematic, premium commercial campaign, natural German setting, photorealistic lighting';
    const continuity = bible?.characters?.map(character => `${character.name}: ${character.face}, ${character.clothing}`).join('; ') || '';
    return [
        scene.visual || scene.action || 'cinematic scene',
        scene.subtitle || scene.narration || episode.title,
        `Visual style: ${style}`,
        continuity ? `Character continuity: ${continuity}` : '',
        'Vertical composition, 9:16, cinematic key light, premium color grade, clear focal subject, shallow depth of field, no text, no logo, no watermark, no extra limbs, no duplicate people.',
    ].filter(Boolean).join('\n');
}

async function generateSceneImage(scene, episode, sceneIndex, destination) {
    const template = await loadWorkflow();
    const seed = Number(process.env.RUNPOD_VIDEO_SEED || 31_337) + Number(episode?.seriesBible?.styleSeed || 0) + sceneIndex;
    const workflow = materialize(template, {
        '__POSITIVE_PROMPT__': scenePrompt(scene, episode),
        '__NEGATIVE_PROMPT__': 'text, caption, subtitle, logo, watermark, deformed hands, duplicate faces, blurry face, low detail, bad anatomy, extra limbs, low resolution, oversaturated, cartoon watermark',
        '__WIDTH__': 1024,
        '__HEIGHT__': 1792,
        '__SEED__': seed >>> 0,
    });
    const job = await runWorkflow(workflow, { timeoutMs: Number(process.env.RUNPOD_VIDEO_JOB_TIMEOUT_MS) || undefined });
    const image = job.output?.images?.find(item => item?.data && ['base64', 's3_url'].includes(item.type));
    if (!image) throw providerError('Runpod returned no generated scene image.', 502, 'runpod_no_output');
    if (image.type === 'base64') {
        const encoded = String(image.data).replace(/^data:[^;]+;base64,/, '');
        const buffer = Buffer.from(encoded, 'base64');
        if (!buffer.length || buffer.length > 12 * 1024 * 1024) throw providerError('Runpod image output is invalid or too large.', 502, 'runpod_invalid_output');
        await fs.writeFile(destination, buffer, { mode: 0o600 });
    } else {
        const url = new URL(image.data);
        if (!['http:', 'https:'].includes(url.protocol)) throw providerError('Runpod returned an invalid output URL.', 502, 'runpod_invalid_output_url');
        const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (!response.ok) throw providerError(`Runpod output download failed with HTTP ${response.status}.`, 502, 'runpod_output_download');
        const length = Number(response.headers.get('content-length') || 0);
        if (length > 12 * 1024 * 1024) throw providerError('Runpod image output is too large.', 502, 'runpod_invalid_output');
        await fs.writeFile(destination, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
    }
    return destination;
}

module.exports = { resolveConfig, publicConfig, health, runWorkflow, loadWorkflow, generateSceneImage, scenePrompt, materialize };
