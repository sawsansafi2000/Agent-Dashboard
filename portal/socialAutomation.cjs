'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

const platforms = new Set(['facebook', 'instagram', 'tiktok', 'youtube', 'x']);

function required(value, name) {
    if (!value) throw new Error(`${name} ist nicht konfiguriert.`);
    return value;
}

function encryptionKey() {
    const key = String(process.env.SOCIAL_TOKEN_ENCRYPTION_KEY || process.env.PORTAL_BACKUP_KEY || '');
    if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEY fehlt oder ist ungültig.');
    return Buffer.from(key, 'hex');
}

function encryptTokens(tokens) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
    return `NVSO1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptTokens(value) {
    const [version, iv, tag, data] = String(value || '').split('.');
    if (version !== 'NVSO1' || !iv || !tag || !data) throw new Error('Soziale Zugangsdaten können nicht gelesen werden.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8'));
}

class SocialProviderError extends Error {
    constructor(message, metadata = {}) {
        super(message);
        this.name = 'SocialProviderError';
        this.status = metadata.status ?? null;
        this.code = metadata.code || null;
        this.retryable = Boolean(metadata.retryable);
        this.retryAfterMs = metadata.retryAfterMs ?? null;
    }
}

function isTransientProviderStatus(status) {
    return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

function providerFailureMetadata(error, attempt = 1, maxAttempts = 4, baseDelayMs = 30_000, maxDelayMs = 15 * 60_000) {
    const status = Number(error?.status || 0);
    const explicitRetryable = error?.retryable;
    const retryable = explicitRetryable ?? (status === 0 && (error?.name === 'AbortError' || error?.name === 'TimeoutError' || /network|fetch|timeout|timed out|socket|econn/i.test(error?.message || '')));
    const canRetry = Boolean(retryable) && attempt < maxAttempts;
    const providerDelay = Number(error?.retryAfterMs);
    const delayMs = canRetry
        ? Math.min(maxDelayMs, Math.max(Number.isFinite(providerDelay) && providerDelay > 0 ? providerDelay : 0, Math.min(maxDelayMs, baseDelayMs * (2 ** Math.max(0, attempt - 1)))))
        : null;
    return {
        retryable: Boolean(retryable),
        canRetry,
        delayMs,
        nextAttemptAt: canRetry ? Date.now() + delayMs : null,
        errorKind: retryable ? 'transient' : 'permanent',
        errorCode: String(error?.code || (status ? `HTTP_${status}` : canRetry || retryable ? 'PROVIDER_TRANSIENT' : 'PROVIDER_PERMANENT')).slice(0, 100),
        httpStatus: status || null,
    };
}

async function requestJson(url, options = {}) {
    let response;
    try {
        response = await fetch(url, { ...options, signal: options.signal || AbortSignal.timeout(30_000) });
    } catch (error) {
        const transient = error?.name === 'AbortError' || error?.name === 'TimeoutError' || /network|fetch|socket|econn/i.test(error?.message || '');
        throw new SocialProviderError(String(error?.message || 'Provider-Anfrage fehlgeschlagen.').slice(0, 500), {
            code: transient ? 'PROVIDER_NETWORK' : 'PROVIDER_REQUEST',
            retryable: transient,
        });
    }
    const text = await response.text();
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
    if (!response.ok) {
        const retryAfterHeader = response.headers.get('retry-after');
        const retryAfterSeconds = Number(retryAfterHeader);
        const retryAfterDate = retryAfterHeader ? Date.parse(retryAfterHeader) : NaN;
        throw new SocialProviderError(`${body.error?.message || body.message || body.error || `HTTP ${response.status}`}`.slice(0, 500), {
            status: response.status,
            code: body.error?.code || body.code || `HTTP_${response.status}`,
            retryable: isTransientProviderStatus(response.status),
            retryAfterMs: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds * 1000 : Number.isFinite(retryAfterDate) ? Math.max(0, retryAfterDate - Date.now()) : null,
        });
    }
    return body;
}

function providerConfiguration(platform) {
    const config = {
        facebook: { configured: Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET), label: 'Facebook' },
        instagram: { configured: Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET), label: 'Instagram' },
        tiktok: { configured: Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET), label: 'TikTok' },
        youtube: { configured: Boolean(process.env.YOUTUBE_CLIENT_ID && process.env.YOUTUBE_CLIENT_SECRET), label: 'YouTube' },
        x: { configured: Boolean(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET), label: 'X' },
    };
    return config[platform];
}

function oauthStart(platform, redirectUri, state, verifier) {
    if (!platforms.has(platform)) throw new Error('Unbekannte Plattform.');
    const status = providerConfiguration(platform);
    if (!status?.configured) throw new Error(`${status?.label || platform} ist noch nicht durch den Betreiber konfiguriert.`);
    if (platform === 'facebook' || platform === 'instagram') {
        const url = new URL('https://www.facebook.com/v23.0/dialog/oauth');
        const scope = platform === 'facebook'
            ? 'pages_show_list,pages_read_engagement,pages_manage_posts,business_management'
            : 'pages_show_list,pages_read_engagement,instagram_basic,business_management';
        url.search = new URLSearchParams({ client_id: process.env.META_APP_ID, redirect_uri: redirectUri, state, response_type: 'code', scope }).toString();
        return url.toString();
    }
    if (platform === 'tiktok') {
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        const url = new URL('https://www.tiktok.com/v2/auth/authorize/');
        url.search = new URLSearchParams({ client_key: process.env.TIKTOK_CLIENT_KEY, redirect_uri: redirectUri, state, response_type: 'code', scope: 'user.info.basic,video.upload,video.publish', code_challenge: challenge, code_challenge_method: 'S256' }).toString();
        return url.toString();
    }
    if (platform === 'youtube') {
        const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        url.search = new URLSearchParams({ client_id: process.env.YOUTUBE_CLIENT_ID, redirect_uri: redirectUri, state, response_type: 'code', access_type: 'offline', prompt: 'consent', scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly' }).toString();
        return url.toString();
    }
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const url = new URL('https://twitter.com/i/oauth2/authorize');
    url.search = new URLSearchParams({ client_id: process.env.X_CLIENT_ID, redirect_uri: redirectUri, state, response_type: 'code', scope: 'tweet.write tweet.read users.read offline.access', code_challenge: challenge, code_challenge_method: 'S256' }).toString();
    return url.toString();
}

async function exchangeCode(platform, redirectUri, code, verifier) {
    if (platform === 'facebook' || platform === 'instagram') {
        const short = await requestJson('https://graph.facebook.com/v23.0/oauth/access_token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: required(process.env.META_APP_ID, 'META_APP_ID'), client_secret: required(process.env.META_APP_SECRET, 'META_APP_SECRET'), redirect_uri: redirectUri, code }) });
        const longUrl = new URL('https://graph.facebook.com/v23.0/oauth/access_token');
        longUrl.search = new URLSearchParams({ grant_type: 'fb_exchange_token', client_id: process.env.META_APP_ID, client_secret: process.env.META_APP_SECRET, fb_exchange_token: short.access_token }).toString();
        const long = await requestJson(longUrl.toString());
        const pages = await requestJson(`https://graph.facebook.com/v23.0/me/accounts?fields=id,name,access_token,instagram_business_account&access_token=${encodeURIComponent(long.access_token)}`);
        const page = pages.data?.[0];
        if (!page) throw new Error('Kein verwaltbares Facebook-Seitenkonto gefunden.');
        return { accessToken: page.access_token, refreshToken: null, expiresAt: Date.now() + 60 * 24 * 60 * 60 * 1000, providerAccountId: platform === 'instagram' ? page.instagram_business_account?.id : page.id, label: page.name, pageId: page.id };
    }
    if (platform === 'tiktok') {
        const result = await requestJson('https://open.tiktokapis.com/v2/oauth/token/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_key: required(process.env.TIKTOK_CLIENT_KEY, 'TIKTOK_CLIENT_KEY'), client_secret: required(process.env.TIKTOK_CLIENT_SECRET, 'TIKTOK_CLIENT_SECRET'), grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }) });
        return { accessToken: result.access_token, refreshToken: result.refresh_token, expiresAt: Date.now() + Number(result.expires_in || 86400) * 1000, providerAccountId: result.open_id || null, label: 'TikTok-Konto' };
    }
    if (platform === 'youtube') {
        const result = await requestJson('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: required(process.env.YOUTUBE_CLIENT_ID, 'YOUTUBE_CLIENT_ID'), client_secret: required(process.env.YOUTUBE_CLIENT_SECRET, 'YOUTUBE_CLIENT_SECRET'), grant_type: 'authorization_code', code, redirect_uri: redirectUri }) });
        const channel = await requestJson('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { authorization: `Bearer ${result.access_token}` } });
        return { accessToken: result.access_token, refreshToken: result.refresh_token || null, expiresAt: Date.now() + Number(result.expires_in || 3600) * 1000, providerAccountId: channel.items?.[0]?.id || null, label: channel.items?.[0]?.snippet?.title || 'YouTube-Kanal' };
    }
    const result = await requestJson('https://api.twitter.com/2/oauth2/token', { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }) });
    const profile = await requestJson('https://api.twitter.com/2/users/me?user.fields=id,username,name', { headers: { authorization: `Bearer ${result.access_token}` } });
    return { accessToken: result.access_token, refreshToken: result.refresh_token || null, expiresAt: Date.now() + Number(result.expires_in || 7200) * 1000, providerAccountId: profile.data?.id || null, label: profile.data?.username ? `@${profile.data.username}` : 'X-Konto' };
}

async function refreshTokens(account) {
    const tokens = decryptTokens(account.token_ciphertext);
    if (!tokens.refreshToken || account.expires_at > Date.now() + 120_000) return tokens;
    let result;
    if (account.platform === 'tiktok') result = await requestJson('https://open.tiktokapis.com/v2/oauth/token/', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_key: process.env.TIKTOK_CLIENT_KEY, client_secret: process.env.TIKTOK_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: tokens.refreshToken }) });
    else if (account.platform === 'youtube') result = await requestJson('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: process.env.YOUTUBE_CLIENT_ID, client_secret: process.env.YOUTUBE_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: tokens.refreshToken }) });
    else if (account.platform === 'x') result = await requestJson('https://api.twitter.com/2/oauth2/token', { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refreshToken }) });
    else return tokens;
    return { accessToken: result.access_token, refreshToken: result.refresh_token || tokens.refreshToken, expiresAt: Date.now() + Number(result.expires_in || 3600) * 1000, providerAccountId: tokens.providerAccountId, label: tokens.label, pageId: tokens.pageId };
}

async function checkAccount(account) {
    const tokens = await refreshTokens(account);
    let url;
    if (account.platform === 'facebook') url = `https://graph.facebook.com/v23.0/${encodeURIComponent(tokens.providerAccountId)}?fields=id,name&access_token=${encodeURIComponent(tokens.accessToken)}`;
    if (account.platform === 'instagram') url = `https://graph.facebook.com/v23.0/${encodeURIComponent(tokens.providerAccountId)}?fields=id,username&access_token=${encodeURIComponent(tokens.accessToken)}`;
    if (account.platform === 'youtube') url = 'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true';
    if (account.platform === 'x') url = 'https://api.twitter.com/2/users/me';
    if (account.platform === 'tiktok') url = 'https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name,avatar_url';
    if (!url) throw new Error('Plattformprüfung wird nicht unterstützt.');
    const result = await requestJson(url, { headers: { authorization: `Bearer ${tokens.accessToken}` } });
    const profile = account.platform === 'facebook' || account.platform === 'instagram'
        ? result
        : account.platform === 'youtube'
            ? result.items?.[0]
            : account.platform === 'tiktok'
                ? result.data?.user
                : result.data;
    return { healthy: Boolean(profile), providerAccountId: profile?.id || profile?.open_id || tokens.providerAccountId, label: profile?.name || profile?.username || profile?.display_name || profile?.snippet?.title || tokens.label, tokens };
}

async function getPostMetrics(account, providerPostId) {
    if (!providerPostId) return null;
    const tokens = await refreshTokens(account);
    if (account.platform === 'facebook') {
        const url = new URL(`https://graph.facebook.com/v23.0/${encodeURIComponent(providerPostId)}`);
        url.search = new URLSearchParams({
            fields: 'created_time,permalink_url,likes.summary(true),comments.summary(true),shares',
            access_token: tokens.accessToken,
        }).toString();
        const result = await requestJson(url.toString());
        return {
            likes: Number(result.likes?.summary?.total_count || 0),
            comments: Number(result.comments?.summary?.total_count || 0),
            shares: Number(result.shares?.count || 0),
            providerUrl: result.permalink_url || null,
            collectedAt: Date.now(),
        };
    }
    return null;
}

async function publishPost(account, post, mediaUrl, mediaBuffer) {
    const tokens = await refreshTokens(account);
    const headers = { authorization: `Bearer ${tokens.accessToken}` };
    if (account.platform === 'x') {
        const result = await requestJson('https://api.twitter.com/2/tweets', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ text: post.content }) });
        return { providerPostId: result.data?.id, url: result.data?.id ? `https://x.com/i/web/status/${result.data.id}` : null, tokens };
    }
    if (account.platform === 'facebook') {
        if (mediaBuffer?.length) {
            const form = new FormData();
            form.set('source', new Blob([mediaBuffer], { type: 'video/mp4' }), 'naturvitale-series.mp4');
            form.set('description', post.content);
            form.set('access_token', tokens.accessToken);
            const result = await requestJson(`https://graph.facebook.com/v23.0/${encodeURIComponent(tokens.providerAccountId)}/videos`, { method: 'POST', body: form });
            return { providerPostId: result.id, url: result.id ? `https://www.facebook.com/${tokens.providerAccountId}/videos/${result.id}` : null, tokens };
        }
        const result = await requestJson(`https://graph.facebook.com/v23.0/${encodeURIComponent(tokens.providerAccountId)}/feed`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ message: post.content, access_token: tokens.accessToken }) });
        return { providerPostId: result.id, url: result.id ? `https://www.facebook.com/${result.id.replace('_', '/posts/')}` : null, tokens };
    }
    if (account.platform === 'instagram') {
        if (!mediaUrl) throw new Error('Instagram benötigt ein öffentlich abrufbares Medium.');
        const creation = await requestJson(`https://graph.facebook.com/v23.0/${encodeURIComponent(tokens.providerAccountId)}/media`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ video_url: mediaUrl, media_type: 'REELS', caption: post.content, access_token: tokens.accessToken }) });
        const result = await requestJson(`https://graph.facebook.com/v23.0/${encodeURIComponent(tokens.providerAccountId)}/media_publish`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ creation_id: creation.id, access_token: tokens.accessToken }) });
        return { providerPostId: result.id, url: null, tokens };
    }
    if (account.platform === 'tiktok') {
        if (!mediaUrl) throw new Error('TikTok benötigt ein öffentlich abrufbares Medium.');
        const result = await requestJson('https://open.tiktokapis.com/v2/post/publish/video/init/', { method: 'POST', headers: { ...headers, 'content-type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ post_info: { title: post.content.slice(0, 150), privacy_level: 'SELF_ONLY' }, source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl } }) });
        return { providerPostId: result.data?.publish_id, url: null, tokens };
    }
    if (account.platform === 'youtube') {
        if (!mediaBuffer) throw new Error('YouTube benötigt eine lokale Mediendatei.');
        let session;
        try {
            session = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', { method: 'POST', headers: { ...headers, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(mediaBuffer.length), 'x-upload-content-type': 'video/mp4' }, body: JSON.stringify({ snippet: { title: post.title || post.content.slice(0, 100), description: post.content }, status: { privacyStatus: 'private' } }), signal: AbortSignal.timeout(20_000) });
        } catch (error) {
            throw new SocialProviderError(error?.message || 'YouTube-Upload konnte nicht initialisiert werden.', { code: 'PROVIDER_NETWORK', retryable: true });
        }
        if (!session.ok) throw new SocialProviderError(`YouTube-Upload konnte nicht initialisiert werden: HTTP ${session.status}`, { status: session.status, code: `HTTP_${session.status}`, retryable: isTransientProviderStatus(session.status) });
        const uploadUrl = session.headers.get('location');
        if (!uploadUrl) throw new Error('YouTube lieferte keine Upload-URL.');
        const upload = await requestJson(uploadUrl, { method: 'PUT', headers: { authorization: `Bearer ${tokens.accessToken}`, 'content-type': 'video/mp4' }, body: mediaBuffer });
        return { providerPostId: upload.id, url: upload.id ? `https://youtu.be/${upload.id}` : null, tokens };
    }
    throw new Error('Plattform wird nicht unterstützt.');
}

function clipSegments(raw, maxDuration = 60) {
    const segments = String(raw || '').split(/\n+/).map(line => line.trim()).filter(Boolean).map(line => {
        const match = line.match(/^(\d{1,2}:)?\d{1,2}(?::\d{1,2})?(?:\.\d+)?\s*[-–]\s*(\d{1,2}:)?\d{1,2}(?::\d{1,2})?(?:\.\d+)?/);
        if (!match) return null;
        const values = match[0].split(/[-–]/).map(value => value.trim()).map(time => time.split(':').reduce((total, part) => total * 60 + Number(part.replace(',', '.')), 0));
        if (values[1] <= values[0] || values[1] - values[0] > maxDuration) return null;
        return { start: values[0], duration: values[1] - values[0] };
    }).filter(Boolean).slice(0, 12);
    if (!segments.length) throw new Error('Keine gültigen Clipbereiche erkannt. Nutze Zeilen wie „00:00:10 - 00:00:35“.');
    return segments;
}

function runProcess(command, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = ''; let stderr = '';
        child.stdout.on('data', chunk => { stdout += chunk.toString(); if (stdout.length > 100_000) stdout = stdout.slice(-100_000); });
        child.stderr.on('data', chunk => { stderr += chunk.toString(); if (stderr.length > 100_000) stderr = stderr.slice(-100_000); });
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${command} fehlgeschlagen (${code}): ${stderr.slice(-1000)}`)));
    });
}

function runFfmpeg(args) { return runProcess('ffmpeg', args); }

async function analyzeClipSegments(sourcePath, count = 6) {
    const probe = await runProcess('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', sourcePath]);
    const duration = Number.parseFloat(probe.stdout.trim());
    if (!Number.isFinite(duration) || duration <= 2) throw new Error('Videodauer konnte nicht bestimmt werden.');
    const silence = await runFfmpeg(['-hide_banner', '-i', sourcePath, '-af', 'silencedetect=noise=-35dB:d=0.7', '-f', 'null', '-']);
    const starts = [...silence.stderr.matchAll(/silence_start:\s*([\d.]+)/g)].map(match => Number(match[1]));
    const ends = [...silence.stderr.matchAll(/silence_end:\s*([\d.]+)/g)].map(match => Number(match[1]));
    const candidates = [];
    let cursor = 0;
    for (let index = 0; index < starts.length; index += 1) {
        if (starts[index] - cursor >= 8) candidates.push({ start: cursor, duration: Math.min(60, starts[index] - cursor) });
        cursor = Math.max(cursor, ends[index] || 0);
    }
    if (duration - cursor >= 8) candidates.push({ start: cursor, duration: Math.min(60, duration - cursor) });
    if (!candidates.length) {
        for (let start = 0; start < duration && candidates.length < count; start += 30) candidates.push({ start, duration: Math.min(30, duration - start) });
    }
    return candidates.filter(segment => segment.duration >= 5).sort((a, b) => b.duration - a.duration).slice(0, count).sort((a, b) => a.start - b.start);
}

async function renderClip(sourcePath, outputPath, segment, format = '9:16') {
    const crop = format === '1:1' ? 'crop=min(iw\\,ih):min(iw\\,ih),scale=1080:1080' : format === '16:9' ? 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2' : 'crop=ih*9/16:ih,scale=1080:1920';
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await runFfmpeg(['-y', '-ss', String(segment.start), '-i', sourcePath, '-t', String(segment.duration), '-vf', `${crop},setsar=1`, '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outputPath]);
}

module.exports = { platforms, providerConfiguration, oauthStart, exchangeCode, encryptTokens, decryptTokens, refreshTokens, checkAccount, getPostMetrics, publishPost, providerFailureMetadata, SocialProviderError, isTransientProviderStatus, clipSegments, analyzeClipSegments, renderClip };
