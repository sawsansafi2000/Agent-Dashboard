'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs/promises');
const path = require('node:path');
const { planSeries, wrapText, resolveQualityPreset, QUALITY_PRESETS, parseFfmpegProbe, normalizeFfprobeResult, validateProbe, renderEpisode } = require('./videoSeries.cjs');
const voiceRenderer = require('./voiceRenderer.cjs');
const { execFile } = require('node:child_process');

function testWav(seconds = 1) {
    const sampleRate = 8000;
    const dataBytes = sampleRate * 2 * seconds;
    const wav = Buffer.alloc(44 + dataBytes);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + dataBytes, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(dataBytes, 40);
    return wav;
}

test('video series plan creates bounded one-minute episodes', () => {
    const episodes = planSeries('KI-Automatisierung für kleine Teams', 3);
    assert.equal(episodes.length, 3);
    for (const episode of episodes) {
        assert.equal(episode.durationSeconds, 60);
        assert.equal(episode.scenes.length, 4);
        assert.equal(episode.scenes.reduce((sum, scene) => sum + scene.duration, 0), 60);
        assert.match(episode.title, /KI-Automatisierung/);
        assert.match(episode.caption, /naturvitale\.tech/);
    }
});

test('video series plan validates topic and limits count', () => {
    assert.throws(() => planSeries('x'), /mindestens 3/);
    assert.equal(planSeries('Geld sparen', 99).length, 5);
    const wrapped = wrapText('Dies ist ein langer kindgerechter Untertitel mit vielen Wörtern und ohne abgeschnittenen rechten Rand.', 18, 4);
    assert.ok(wrapped.split('\n').length <= 4);
    assert.ok(wrapped.split('\n').every(line => line.length <= 21));
});

test('video quality presets, FFmpeg probe normalization and QA are explicit', () => {
    assert.equal(resolveQualityPreset('draft'), QUALITY_PRESETS.draft);
    assert.equal(resolveQualityPreset('high').crf, 20);
    assert.equal(resolveQualityPreset('cinematic').width, 1080);
    assert.equal(resolveQualityPreset('cinematic').height, 1920);
    assert.throws(() => resolveQualityPreset('cinema-8k'), /Videoqualität/);
    const parsed = parseFfmpegProbe('Duration: 00:01:02.50, start: 0.0\nStream #0:0: Video: h264, yuv420p, 720x1280\nStream #0:1: Audio: aac, 44100 Hz');
    assert.equal(parsed.durationSeconds, 62.5);
    assert.equal(parsed.width, 720);
    assert.equal(parsed.hasAudio, true);
    const normalized = normalizeFfprobeResult({ format: { duration: '60.04' }, streams: [{ codec_type: 'video', codec_name: 'h264', width: 720, height: 1280 }, { codec_type: 'audio', codec_name: 'aac' }] });
    assert.equal(validateProbe(normalized, 60, QUALITY_PRESETS.standard), true);
    assert.throws(() => validateProbe({ ...normalized, hasAudio: false }, 60, QUALITY_PRESETS.standard), /Audiospur/);
});

test('render pipeline emits normalized audio, FFmpeg QA, thumbnail and manifest', async () => {
    const directory = await fs.mkdtemp(path.join(__dirname, '.video-series-render-test-'));
    const outputPath = path.join(directory, 'clip.mp4');
    const statuses = [];
    try {
        const rendered = await renderEpisode({
            episode: 1,
            title: 'Pipeline-Test',
            hook: 'Hallo',
            seriesBible: null,
            scenes: [{ duration: 2, action: 'establishing', narration: 'Hallo zusammen. Dies ist ein Test.', visual: 'business', subtitle: 'Hallo zusammen.' }],
        }, outputPath, { qualityPreset: 'draft', maxRetries: 1, onStatus: status => statuses.push(status.status) });
        assert.equal(rendered.qualityPreset, 'draft');
        assert.equal(rendered.qa.videoCodec, 'h264');
        assert.equal(rendered.qa.hasAudio, true);
        assert.ok(rendered.bytes > 1000);
        assert.equal(rendered.manifest.status, 'completed');
        assert.ok((await fs.stat(rendered.thumbnailPath)).size > 0);
        const persistedManifest = JSON.parse(await fs.readFile(rendered.manifestPath, 'utf8'));
        assert.equal(persistedManifest.qa.width, 720);
        assert.ok(statuses.includes('probing'));
        assert.ok(statuses.includes('completed'));
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test('failed renders retry and remove incomplete media while preserving failure manifest', async () => {
    const directory = await fs.mkdtemp(path.join(__dirname, '.video-series-test-'));
    const outputPath = path.join(directory, 'failed.mp4');
    try {
        const episode = { episode: 1, title: 'Test', hook: 'Hallo', scenes: [{ duration: 1, action: 'establishing', narration: 'Hallo.', visual: 'business', subtitle: 'Hallo.' }] };
        await assert.rejects(() => renderEpisode(episode, outputPath, { ffmpegPath: path.join(directory, 'missing-ffmpeg'), maxRetries: 2 }), /ENOENT/);
        await assert.rejects(() => fs.stat(outputPath), /ENOENT/);
        await assert.rejects(() => fs.stat(outputPath.replace(/\.mp4$/, '.jpg')), /ENOENT/);
        const manifest = JSON.parse(await fs.readFile(`${outputPath}.manifest.json`, 'utf8'));
        assert.equal(manifest.status, 'failed');
        assert.equal(manifest.attempts.length, 2);
        assert.deepEqual(manifest.attempts.map(attempt => attempt.status), ['failed', 'failed']);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test('cinematic render uses generated scene assets and 1080p FFmpeg output', async t => {
    const directory = await fs.mkdtemp(path.join(__dirname, '.video-series-cinematic-test-'));
    const outputPath = path.join(directory, 'cinematic.mp4');
    const originalSynthesize = voiceRenderer.synthesize;
    const ffmpegPath = require('ffmpeg-static');
    voiceRenderer.synthesize = async () => testWav();
    t.after(() => { voiceRenderer.synthesize = originalSynthesize; });
    try {
        const rendered = await renderEpisode({
            episode: 1,
            title: 'Cinematic Pipeline',
            hook: 'Ein hochwertiges Bild.',
            seriesBible: null,
            scenes: [{ duration: 1, action: 'establishing', narration: 'Ein hochwertiger Test.', visual: 'cinematic', subtitle: 'Ein hochwertiger Test.' }],
        }, outputPath, {
            qualityPreset: 'cinematic',
            maxRetries: 1,
            sceneGenerator: async (_scene, _episode, _index, destination) => new Promise((resolve, reject) => {
                execFile(ffmpegPath, ['-y', '-f', 'lavfi', '-i', 'color=c=0x183b2d:s=1024x1792', '-frames:v', '1', destination], error => error ? reject(error) : resolve());
            }),
        });
        assert.equal(rendered.renderingMode, 'generative-scene-pipeline');
        assert.equal(rendered.qa.width, 1080);
        assert.equal(rendered.qa.height, 1920);
        assert.equal(rendered.qa.hasAudio, true);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test('video series plan creates original child-safe stories for children topics', () => {
    const episodes = planSeries('Sternenfreunde: kindgerechte Kinderserie über Teamgeist und Natur', 3);
    assert.deepEqual(episodes.map(episode => episode.format), ['childrens-story', 'childrens-story', 'childrens-story']);
    assert.match(episodes[0].title, /verlorene Sternenkarte/);
    assert.match(episodes[0].caption, /Sternenkarte/);
    assert.match(episodes[1].caption, /Mutstern|Gefühle/);
    assert.match(episodes[2].caption, /Mondblume|Natur/);
    for (const episode of episodes) {
        assert.equal(episode.scenes.length, 8);
        assert.equal(episode.sceneCount, 8);
        assert.equal(episode.scenes.reduce((sum, scene) => sum + scene.duration, 0), 60);
        assert.equal(episode.seriesBible.id, episodes[0].seriesBible.id);
        assert.equal(episode.seriesBible.styleSeed, episodes[0].seriesBible.styleSeed);
        assert.deepEqual(episode.seriesBible.characters.map(character => [character.id, character.bodyColor, character.clothing]), episodes[0].seriesBible.characters.map(character => [character.id, character.bodyColor, character.clothing]));
        assert.ok(episode.scenes.every(scene => scene.narration.length > 20 && scene.subtitle.length > 5));
        assert.doesNotMatch(episode.caption, /Zielgruppe|messbares Erfolgskriterium|Geld kostet/i);
        assert.ok(episode.scenes.every(scene => ['characters-enter', 'problem', 'teamwork', 'resolution', 'lesson'].some(action => scene.action === action) || scene.action.length > 3));
    }
});
