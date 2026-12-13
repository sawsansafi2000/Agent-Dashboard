'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const social = require('./socialAutomation.cjs');

test('social clip parser accepts bounded time ranges and rejects invalid text', () => {
    assert.deepEqual(social.clipSegments('00:10 - 00:35\n01:00 - 01:20'), [
        { start: 10, duration: 25 },
        { start: 60, duration: 20 },
    ]);
    assert.throws(() => social.clipSegments('kein Zeitbereich'), /Keine gültigen/);
    assert.throws(() => social.clipSegments('00:10 - 02:00'), /Keine gültigen/);
});

test('checkAccount verifies provider profile identity', async () => {
    const oldFetch = global.fetch;
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = 'cd'.repeat(32);
    global.fetch = async () => new Response(JSON.stringify({ data: { id: '42', username: 'nv' } }), { status: 200 });
    try {
        const tokens = { accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 60_000, providerAccountId: 'old', label: 'Old' };
        const account = { platform: 'x', expires_at: Date.now() + 60_000, token_ciphertext: social.encryptTokens(tokens) };
        const result = await social.checkAccount(account);
        assert.equal(result.healthy, true);
        assert.equal(result.providerAccountId, '42');
        assert.equal(result.label, 'nv');
    } finally { global.fetch = oldFetch; }
});

test('Meta OAuth uses platform-specific scopes', () => {
    process.env.META_APP_ID = '123';
    process.env.META_APP_SECRET = 'secret';
    const facebook = new URL(social.oauthStart('facebook', 'https://naturvitale.tech/callback', 'state', 'verifier'));
    const instagram = new URL(social.oauthStart('instagram', 'https://naturvitale.tech/callback', 'state', 'verifier'));
    assert.doesNotMatch(facebook.searchParams.get('scope'), /instagram_/);
    assert.match(instagram.searchParams.get('scope'), /instagram_basic/);
});

test('Facebook post metrics normalize live engagement data', async () => {
    const oldFetch = global.fetch;
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = 'ef'.repeat(32);
    global.fetch = async url => {
        assert.match(String(url), /fields=created_time/);
        return new Response(JSON.stringify({
            permalink_url: 'https://facebook.com/example',
            likes: { summary: { total_count: 4 } },
            comments: { summary: { total_count: 2 } },
            shares: { count: 1 },
        }), { status: 200 });
    };
    try {
        const tokens = { accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 60_000, providerAccountId: 'page' };
        const result = await social.getPostMetrics({ platform: 'facebook', expires_at: tokens.expiresAt, token_ciphertext: social.encryptTokens(tokens) }, 'post_1');
        assert.deepEqual({ likes: result.likes, comments: result.comments, shares: result.shares }, { likes: 4, comments: 2, shares: 1 });
        assert.equal(result.providerUrl, 'https://facebook.com/example');
    } finally { global.fetch = oldFetch; }
});

test('provider tokens are encrypted and round-trip with an explicit key', () => {
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
    const encrypted = social.encryptTokens({ accessToken: 'secret', refreshToken: 'refresh', expiresAt: 123 });
    assert.doesNotMatch(encrypted, /secret/);
    assert.deepEqual(social.decryptTokens(encrypted), { accessToken: 'secret', refreshToken: 'refresh', expiresAt: 123 });
});

test('classifies transient provider failures for bounded backoff and permanent failures without retry', () => {
    const transient = social.providerFailureMetadata({ status: 429, code: 'RATE_LIMIT', retryable: true }, 1, 4, 10_000, 60_000);
    assert.equal(transient.canRetry, true);
    assert.equal(transient.errorKind, 'transient');
    assert.equal(transient.delayMs, 10_000);

    const lastAttempt = social.providerFailureMetadata({ status: 503, retryable: true }, 4, 4, 10_000, 60_000);
    assert.equal(lastAttempt.canRetry, false);
    assert.equal(lastAttempt.nextAttemptAt, null);

    const permanent = social.providerFailureMetadata({ status: 401, retryable: false }, 1, 4, 10_000, 60_000);
    assert.equal(permanent.canRetry, false);
    assert.equal(permanent.errorKind, 'permanent');
});

test('publish errors retain provider HTTP metadata for retry decisions', async () => {
    const oldFetch = global.fetch;
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = 'bc'.repeat(32);
    global.fetch = async () => new Response(JSON.stringify({ error: { message: 'Rate limit exceeded', code: 'RATE_LIMIT' } }), { status: 429, headers: { 'retry-after': '2' } });
    try {
        const tokens = { accessToken: 'token', refreshToken: null, expiresAt: Date.now() + 60_000, providerAccountId: 'owner' };
        await assert.rejects(
            () => social.publishPost({ platform: 'x', expires_at: tokens.expiresAt, token_ciphertext: social.encryptTokens(tokens) }, { content: 'Deduplizierter Beitrag' }),
            error => error.status === 429 && error.retryable === true && error.retryAfterMs === 2_000 && error.code === 'RATE_LIMIT',
        );
    } finally { global.fetch = oldFetch; }
});
