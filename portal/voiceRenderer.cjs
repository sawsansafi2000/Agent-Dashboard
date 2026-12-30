'use strict';

function voiceError(message, statusCode = 502, code = 'voice_render_error') {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

function config(env = process.env) {
    const enabled = String(env.VIDEO_TTS_ENABLED || 'false').toLowerCase() === 'true';
    const apiKey = String(env.OPENAI_API_KEY || '').trim();
    const model = String(env.VIDEO_TTS_MODEL || 'gpt-4o-mini-tts').trim();
    const voice = String(env.VIDEO_TTS_VOICE || 'alloy').trim();
    const endpoint = String(env.VIDEO_TTS_ENDPOINT || 'https://api.openai.com/v1/audio/speech').trim();
    let validEndpoint = false;
    try {
        const parsed = new URL(endpoint);
        validEndpoint = parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
    } catch {}
    return {
        configured: enabled && Boolean(apiKey) && validEndpoint && Boolean(model) && Boolean(voice),
        enabled,
        apiKeyConfigured: Boolean(apiKey),
        endpoint,
        model,
        voice,
    };
}

async function synthesize(text, options = {}) {
    const resolved = config();
    if (!resolved.configured) throw voiceError('Die natürliche Video-Stimme ist nicht konfiguriert.', 503, 'voice_not_configured');
    const input = String(text || '').replace(/\s+/g, ' ').trim();
    if (input.length < 2 || input.length > 4000) throw voiceError('Der Sprachtext ist ungültig.', 400, 'invalid_voice_text');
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
