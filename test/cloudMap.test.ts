import assert from 'node:assert/strict';
import { test } from 'node:test';

import { roomFromMap } from '../src/cloudMap.ts';

// Two square rooms side by side; the position in fields[2] has swapped axes.
const polygons = [
  { id: 6, data: [0, 0, 10, 0, 10, 10, 0, 10] },
  { id: 7, data: [10, 0, 20, 0, 20, 10, 10, 10] },
];
const mapAt = (x: number, y: number) => ({ fields: ['', '', JSON.stringify({ x: y, y: x }), '[]', polygons] });

test('finds the room under the robot', () => {
  assert.equal(roomFromMap(mapAt(5, 5)), 6);
  assert.equal(roomFromMap(mapAt(15, 2)), 7);
});

test('unknown or outside position gives no room', () => {
  assert.equal(roomFromMap(mapAt(25, 5)), undefined);
  assert.equal(roomFromMap({ fields: ['', '', JSON.stringify({ x: 0, y: 0 }), '[]', polygons] }), undefined);
  assert.equal(roomFromMap({}), undefined);
  assert.equal(roomFromMap({ fields: ['', '', 'broken'] }), undefined);
});
