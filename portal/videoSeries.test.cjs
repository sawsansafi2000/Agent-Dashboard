'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { planSeries, wrapText } = require('./videoSeries.cjs');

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
