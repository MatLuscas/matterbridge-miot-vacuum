/** Whole cleaning runs of the simulated robot, seen through the mapping. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RvcOperationalState } from 'matterbridge/matter/clusters';

import { PREFIX, SimulatedRobot } from './support/robot.ts';
import { jonrP20Pro } from '../src/models/jonrP20Pro.ts';
import { nextTaskActive, parseNumber, RUN_MODE_CLEANING, RUN_MODE_IDLE, type RvcState, toRvcState } from '../src/mapping.ts';

const Op = RvcOperationalState.OperationalState;

/** Runs until the robot is back and returns the distinct Matter states on the way. */
function run(robot: SimulatedRobot): { runMode: number; operationalState: number }[] {
  const seen: RvcState[] = [];
  let taskActive = true;
  for (let i = 0; i < 100; i++) {
    const state = (id: string) => robot.states.find((s) => s.entity_id === id)?.state;
    const status = state(`sensor.${PREFIX}_status`);
    const activity = jonrP20Pro.status[status ?? ''];
    taskActive = nextTaskActive(taskActive, activity);
    const next = toRvcState({ activity, vacuumState: state(`vacuum.${PREFIX}_robot_cleaner`), error: parseNumber(state(`sensor.${PREFIX}_error`)), taskActive }, false, jonrP20Pro.errorCodes);
    const last = seen.at(-1);
    if (last?.runMode !== next.runMode || last.operationalState !== next.operationalState) seen.push(next);
    if (status === 'charged') break;
    robot.tick();
  }
  return seen.map(({ runMode, operationalState }) => ({ runMode, operationalState }));
}

const CLEAN_RUN = [
  { runMode: RUN_MODE_CLEANING, operationalState: Op.Running },
  { runMode: RUN_MODE_IDLE, operationalState: Op.SeekingCharger },
  { runMode: RUN_MODE_IDLE, operationalState: Op.Charging },
  { runMode: RUN_MODE_IDLE, operationalState: Op.Docked },
];

test('vacuuming two rooms is one uninterrupted run', () => {
  const robot = new SimulatedRobot();
  robot.start([1, 2]);
  assert.deepEqual(run(robot), CLEAN_RUN);
});

test('washing the mop between rooms does not interrupt the run', () => {
  const robot = new SimulatedRobot();
  robot.callService('select', 'select_option', { option: 'BothWork' }, `select.${PREFIX}_set_clean_mode`);
  robot.start([1, 2, 3]);
  const states = run(robot);
  assert.deepEqual(states.slice(0, 2), CLEAN_RUN.slice(0, 2));
  assert.equal(states.filter((s) => s.runMode === RUN_MODE_CLEANING).length, 1);
});
