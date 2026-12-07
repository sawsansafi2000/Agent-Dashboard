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
