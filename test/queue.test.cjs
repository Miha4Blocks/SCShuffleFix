const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const runtime = vm.createContext({});
const source = readFileSync(path.join(__dirname, '../extension/queue.js'), 'utf8');
vm.runInContext(source, runtime);
const { createQueue } = runtime.scShuffleQueue;

const full = Array.from({ length: 500 }, (_, index) => ({
  position: index + 1,
  playable: true
}));
const positions = queue => Array.from(queue, track => track.position);

test('all 500 positions enter one permutation, including tracks beyond the first block', () => {
  const mixed = positions(createQueue(full, false, () => 0));
  assert.equal(mixed[49], 51);
  assert.equal(mixed[498], 500);
  assert.equal(mixed[499], 1);
  assert.deepEqual(mixed.sort((a, b) => a - b), positions(full));
  assert.equal(full[0].position, 1);
});

test('recent-first uses the playlist positions and skips unavailable tracks', () => {
  const tracks = full.map(track => ({ ...track, playable: track.position !== 500 }));
  const mixed = positions(createQueue(tracks, true, () => 0));
  assert.equal(mixed.length, 499);
  assert.deepEqual(mixed.slice(0, 19).sort((a, b) => a - b), positions(full.slice(480, 499)));
  assert.ok(mixed.slice(19).every(position => position <= 480));
});

test('both shuffle modes accept a full list without displayed numbers', () => {
  const tracks = Array.from({ length: 359 }, (_, index) => ({ id: index + 1, playable: true }));
  const all = createQueue(tracks, false, () => 0);
  const recent = createQueue(tracks, true, () => 0);
  assert.equal(new Set(all).size, 359);
  assert.equal(new Set(recent).size, 359);
  assert.deepEqual(
    Array.from(recent.slice(0, 20), track => track.id).sort((a, b) => a - b),
    tracks.slice(-20).map(track => track.id)
  );
});
