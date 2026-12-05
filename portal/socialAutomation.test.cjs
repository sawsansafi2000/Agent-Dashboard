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

test('Meta OAuth uses platform-specific scopes', () => {
    process.env.META_APP_ID = '123';
    process.env.META_APP_SECRET = 'secret';
    const facebook = new URL(social.oauthStart('facebook', 'https://naturvitale.tech/callback', 'state', 'verifier'));
    const instagram = new URL(social.oauthStart('instagram', 'https://naturvitale.tech/callback', 'state', 'verifier'));
    assert.doesNotMatch(facebook.searchParams.get('scope'), /instagram_/);
    assert.match(instagram.searchParams.get('scope'), /instagram_basic/);
});

test('provider tokens are encrypted and round-trip with an explicit key', () => {
    process.env.SOCIAL_TOKEN_ENCRYPTION_KEY = 'ab'.repeat(32);
    const encrypted = social.encryptTokens({ accessToken: 'secret', refreshToken: 'refresh', expiresAt: 123 });
    assert.doesNotMatch(encrypted, /secret/);
    assert.deepEqual(social.decryptTokens(encrypted), { accessToken: 'secret', refreshToken: 'refresh', expiresAt: 123 });
});
