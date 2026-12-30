'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { config, synthesize } = require('./voiceRenderer.cjs');

test('voice renderer validates configuration and returns bounded audio', async t => {
    const previous = global.fetch;
    const oldKey = process.env.OPENAI_API_KEY;
    const oldEnabled = process.env.VIDEO_TTS_ENABLED;
    process.env.OPENAI_API_KEY = 'test-key';
    process.env.VIDEO_TTS_ENABLED = 'true';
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
    });

    assert.equal(config().configured, true);
    const audio = await synthesize('Eine natürliche deutsche Erzählung.');
    assert.equal(audio.length, 1024);
});
