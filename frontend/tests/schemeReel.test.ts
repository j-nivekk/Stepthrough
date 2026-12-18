import assert from 'node:assert/strict';
import test from 'node:test';

import { REEL_MIN_FACES, REEL_PITCH, frontFace, reelDuration, reelShape, reelTurn } from '../src/lib/schemeReel';

test('a drum has at least eight faces, the list of schemes going round it whole', () => {
  assert.deepEqual([2, 3, 4, 5, 9].map((count) => reelShape(count).faces), [8, 9, 8, 10, 9]);
  for (const count of [1, 2, 3, 7, 12]) {
    const shape = reelShape(count);
    assert.ok(shape.faces >= REEL_MIN_FACES);
    assert.equal(shape.faces % count, 0);
    // neighbouring faces meet: the chord between them is the pitch
    assert.ok(Math.abs(2 * shape.radius * Math.tan(Math.PI / shape.faces) - REEL_PITCH) < 1e-9);
  }
});

test('the drum turns the short way to the nearest face that carries the scheme', () => {
  const shape = reelShape(4); // eight faces, the list twice round, 45 degrees apart
  assert.equal(reelTurn(0, 1, shape), 45);
  assert.equal(reelTurn(0, 3, shape), -45); // up the list, past the top: the copy of the last scheme above
  assert.equal(reelTurn(135, 0, shape), 180); // the second time round, one face on
  assert.equal(reelTurn(-45, 3, shape), -45); // already there
  assert.equal(frontFace(-45, shape), 7);
  assert.equal(frontFace(180, shape) % 4, 0);
});

test('with both ways as far, a scheme further down the list comes up from below', () => {
  const shape = reelShape(2); // eight faces, 45 degrees apart: either way is one face
  const down = reelTurn(0, 1, shape);
  assert.equal(down, 45);
  assert.equal(reelTurn(down, 0, shape), 0);
});

test('a turn takes a little longer for each face it passes', () => {
  const shape = reelShape(4);
  assert.equal(reelDuration(0, 45, shape), 350);
  assert.equal(reelDuration(0, -90, shape), 440);
});
