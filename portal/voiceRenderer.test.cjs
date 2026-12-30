'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { config, synthesize } = require('./voiceRenderer.cjs');

test('voice renderer validates configuration and returns bounded audio', async t => {
    const previous = global.fetch;
    const oldKey = process.env.OPENAI_API_KEY;
    const oldEnabled = process.env.VIDEO_TTS_ENABLED;
    const oldProvider = process.env.VIDEO_TTS_PROVIDER;
    process.env.OPENAI_API_KEY = 'test-key';
    process.env.VIDEO_TTS_ENABLED = 'true';
    process.env.VIDEO_TTS_PROVIDER = 'openai';
    global.fetch = async (_url, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.model, 'gpt-4o-mini-tts');
        assert.equal(body.response_format, 'mp3');
        return new Response(Buffer.alloc(1024, 1), { status: 200 });
    };
    t.after(() => {
        global.fetch = previous;
        if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
        else process.env.OPENAI_API_KEY = oldKey;
        if (oldEnabled === undefined) delete process.env.VIDEO_TTS_ENABLED;
        else process.env.VIDEO_TTS_ENABLED = oldEnabled;
        if (oldProvider === undefined) delete process.env.VIDEO_TTS_PROVIDER;
        else process.env.VIDEO_TTS_PROVIDER = oldProvider;
    });

    assert.equal(config().configured, true);
    const audio = await synthesize('Eine natürliche deutsche Erzählung.');
    assert.equal(audio.length, 1024);
});

test('voice renderer uses the internal Piper service without provider API credits', async t => {
    const previousFetch = global.fetch;
    const oldProvider = process.env.VIDEO_TTS_PROVIDER;
    const oldEnabled = process.env.VIDEO_TTS_ENABLED;
    const oldToken = process.env.PIPER_TTS_TOKEN;
    process.env.VIDEO_TTS_PROVIDER = 'piper';
    process.env.VIDEO_TTS_ENABLED = 'true';
    process.env.PIPER_TTS_TOKEN = 'internal-test-token';
    global.fetch = async (url, options) => {
        assert.equal(url, 'http://piper-tts:5100/synthesize');
        assert.equal(options.headers.authorization, 'Bearer internal-test-token');
        return new Response(Buffer.alloc(2048, 1), { status: 200, headers: { 'content-type': 'audio/wav' } });
    };
    t.after(() => {
        global.fetch = previousFetch;
        if (oldProvider === undefined) delete process.env.VIDEO_TTS_PROVIDER;
        else process.env.VIDEO_TTS_PROVIDER = oldProvider;
        if (oldEnabled === undefined) delete process.env.VIDEO_TTS_ENABLED;
        else process.env.VIDEO_TTS_ENABLED = oldEnabled;
        if (oldToken === undefined) delete process.env.PIPER_TTS_TOKEN;
        else process.env.PIPER_TTS_TOKEN = oldToken;
    });

    const audio = await synthesize('Lokale deutsche Sprachprobe.');
    assert.equal(audio.length, 2048);
    assert.equal(config().provider, 'piper');
    assert.equal(config().model, 'de_DE-thorsten_cc0-medium');
    assert.equal(config().voice, 'Thorsten-CC0');
});
