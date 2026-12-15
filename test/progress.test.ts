import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ServiceArea } from 'matterbridge/matter/clusters';

import { enterRoom, finishProgress, startProgress, taskRooms } from '../src/progress.ts';

const { Pending, Operating, Completed } = ServiceArea.OperationalStatus;
const ALL = [1, 2, 3];
const statuses = (progress: ServiceArea.Progress[]) => progress.map((p) => [p.areaId, p.status]);

test('rooms go from pending over operating to completed', () => {
  let progress = enterRoom(startProgress([1, 2]), 1, ALL);
  assert.deepEqual(statuses(progress), [[1, Operating], [2, Pending]]);
  progress = enterRoom(progress, 2, ALL);
  assert.deepEqual(statuses(progress), [[1, Completed], [2, Operating]]);
  assert.deepEqual(statuses(finishProgress(progress)), [[1, Completed], [2, Completed]]);
});

test('a room that was not reached stays pending', () => {
  assert.deepEqual(statuses(finishProgress(enterRoom(startProgress([1, 2]), 1, ALL))), [[1, Completed], [2, Pending]]);
});

test('an unexpected room means the whole flat is being cleaned', () => {
  assert.deepEqual(statuses(enterRoom(startProgress([1]), 3, ALL)), [[1, Pending], [2, Pending], [3, Operating]]);
});

test('crossing another room on the way does not change the rooms of a known task', () => {
  let progress = enterRoom(startProgress([1, 2]), 3, ALL, true);
  assert.deepEqual(statuses(progress), [[1, Pending], [2, Pending]]);
  progress = enterRoom(enterRoom(progress, 1, ALL, true), 3, ALL, true);
  assert.deepEqual(statuses(progress), [[1, Completed], [2, Pending]]);
});

test('task rooms: stored list, then selection, then everything', () => {
  assert.deepEqual(taskRooms('[2, 9]', [1], ALL), [2]);
  assert.deepEqual(taskRooms('[]', [1], ALL), [1]);
  assert.deepEqual(taskRooms('unknown', [1], ALL), [1]);
  assert.deepEqual(taskRooms(undefined, [], ALL), ALL);
});
