'use strict';

function voiceError(message, statusCode = 502, code = 'voice_render_error') {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

function resolveConfig(env = process.env) {
    const enabled = String(env.VIDEO_TTS_ENABLED || 'true').toLowerCase() === 'true';
    const provider = String(env.VIDEO_TTS_PROVIDER || 'piper').trim().toLowerCase();
    const apiKey = String(env.OPENAI_API_KEY || '').trim();
    const model = String(env.VIDEO_TTS_MODEL || 'gpt-4o-mini-tts').trim();
    const voice = String(env.VIDEO_TTS_VOICE || 'alloy').trim();
    const endpoint = String(env.VIDEO_TTS_ENDPOINT || 'https://api.openai.com/v1/audio/speech').trim();
    const piperEndpoint = String(env.VIDEO_TTS_ENDPOINT || 'http://piper-tts:5100/synthesize').trim();
    const piperToken = String(env.PIPER_TTS_TOKEN || env.INTERNAL_AGENT_API_TOKEN || '').trim();
    let validEndpoint = false;
    try {
        const parsed = new URL(endpoint);
        validEndpoint = parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
    } catch {}
    let validPiperEndpoint = false;
    try {
        const parsed = new URL(piperEndpoint);
        validPiperEndpoint = ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
    } catch {}
    const piperConfigured = validPiperEndpoint && Boolean(piperToken);
    return {
        configured: enabled && (provider === 'piper' ? piperConfigured : Boolean(apiKey) && validEndpoint && Boolean(model) && Boolean(voice)),
        enabled,
        provider,
        apiKeyConfigured: Boolean(apiKey),
        endpoint,
        model,
        voice,
        piperEndpoint,
        piperToken,
    };
}

function config(env = process.env) {
    const resolved = resolveConfig(env);
    return {
        configured: resolved.configured,
        enabled: resolved.enabled,
        provider: resolved.provider,
        apiKeyConfigured: resolved.provider === 'piper' ? Boolean(resolved.piperToken) : resolved.apiKeyConfigured,
        endpoint: resolved.provider === 'piper' ? resolved.piperEndpoint : resolved.endpoint,
        model: resolved.provider === 'piper' ? 'de_DE-thorsten_cc0-medium' : resolved.model,
        voice: resolved.provider === 'piper' ? 'Thorsten-CC0' : resolved.voice,
    };
}

async function synthesize(text, options = {}) {
    const resolved = resolveConfig();
    if (!resolved.configured) throw voiceError('Die natürliche Video-Stimme ist nicht konfiguriert oder wurde deaktiviert.', 503, 'voice_not_configured');
    const input = String(text || '').replace(/\s+/g, ' ').trim();
    if (input.length < 2 || input.length > 4000) throw voiceError('Der Sprachtext ist ungültig.', 400, 'invalid_voice_text');
    if (resolved.provider === 'piper') {
        let response;
        try {
            response = await fetch(resolved.piperEndpoint, {
                method: 'POST',
                headers: { authorization: `Bearer ${resolved.piperToken}`, 'content-type': 'application/json' },
                body: JSON.stringify({ text: input }),
                signal: AbortSignal.timeout(120_000),
            });
        } catch (error) {
            throw voiceError(error?.name === 'TimeoutError' ? 'Piper-TTS überschritt das Zeitlimit.' : 'Piper-TTS konnte nicht erreicht werden.', error?.name === 'TimeoutError' ? 504 : 502);
        }
        if (!response.ok) throw voiceError(`Piper-TTS antwortete mit HTTP ${response.status}.`, 502, 'piper_error');
        const data = Buffer.from(await response.arrayBuffer());
        if (data.length < 256 || data.length > 20 * 1024 * 1024) throw voiceError('Piper-Ausgabe ist ungültig oder zu groß.', 502, 'voice_invalid_output');
        return data;
    }
    let response;
    try {
        response = await fetch(resolved.endpoint, {
            method: 'POST',
            headers: {
                authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
                'content-type': 'application/json',
            },
            body: JSON.stringify({
                model: options.model || resolved.model,
                voice: options.voice || resolved.voice,
                input,
                response_format: 'mp3',
                instructions: options.instructions || 'Sprich natürlich, warm und sicher auf Deutsch. Klare Betonung, ruhiges professionelles Tempo, kurze Pausen an Satzzeichen.',
            }),
            signal: AbortSignal.timeout(120_000),
        });
    } catch (error) {
        throw voiceError(error?.name === 'TimeoutError' ? 'TTS-Anfrage überschritt das Zeitlimit.' : 'TTS-Dienst konnte nicht erreicht werden.', error?.name === 'TimeoutError' ? 504 : 502);
    }
    if (!response.ok) {
        let detail = '';
        try {
            const body = await response.json();
            detail = typeof body?.error?.message === 'string' ? body.error.message.slice(0, 500) : '';
        } catch {}
        throw voiceError(detail || `TTS-Dienst antwortete mit HTTP ${response.status}.`, 502, 'voice_provider_error');
    }
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length < 256 || data.length > 20 * 1024 * 1024) throw voiceError('TTS-Ausgabe ist ungültig oder zu groß.', 502, 'voice_invalid_output');
    return data;
}

module.exports = { config, synthesize };
