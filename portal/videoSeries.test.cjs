'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { planSeries } = require('./videoSeries.cjs');

test('video series plan creates bounded one-minute episodes', () => {
    const episodes = planSeries('KI-Automatisierung für kleine Teams', 3);
    assert.equal(episodes.length, 3);
    for (const episode of episodes) {
        assert.equal(episode.durationSeconds, 60);
        assert.equal(episode.scenes.length, 4);
        assert.match(episode.title, /KI-Automatisierung/);
        assert.match(episode.caption, /naturvitale\.tech/);
    }
});

test('video series plan validates topic and limits count', () => {
    assert.throws(() => planSeries('x'), /mindestens 3/);
    assert.equal(planSeries('Geld sparen', 99).length, 5);
});

test('video series plan creates original child-safe stories for children topics', () => {
    const episodes = planSeries('Sternenfreunde: kindgerechte Kinderserie über Teamgeist und Natur', 3);
    assert.deepEqual(episodes.map(episode => episode.format), ['childrens-story', 'childrens-story', 'childrens-story']);
    assert.match(episodes[0].title, /verlorene Sternenkarte/);
    assert.match(episodes[0].caption, /Teamgeist und Problemlösen/);
    assert.match(episodes[1].caption, /sicheren kleinen Schritt/);
    assert.match(episodes[2].caption, /Natur respektieren/);
});
