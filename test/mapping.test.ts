import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PowerSource, RvcOperationalState } from 'matterbridge/matter/clusters';

import { activityFromVacuum, cleanModeFromHa, errorFromCode, getCleanModes, nextTaskActive, RUN_MODE_CLEANING, RUN_MODE_IDLE, toBatteryState, toRvcState } from '../src/mapping.ts';
import { jonrP20Pro as robot } from '../src/models/jonrP20Pro.ts';

const Op = RvcOperationalState.OperationalState;
const Err = RvcOperationalState.ErrorState;

test('status maps to run mode and operational state', () => {
  const cases: [string, string, number, number][] = [
    ['sweeping', 'cleaning', RUN_MODE_CLEANING, Op.Running],
    ['relocation', 'cleaning', RUN_MODE_CLEANING, Op.Running],
    ['gowash', 'cleaning', RUN_MODE_CLEANING, Op.Running],
    ['paused', 'paused', RUN_MODE_CLEANING, Op.Paused],
    ['go charging', 'returning', RUN_MODE_IDLE, Op.SeekingCharger],
    ['charging', 'docked', RUN_MODE_IDLE, Op.Charging],
    ['charged', 'docked', RUN_MODE_IDLE, Op.Docked],
    ['idle', 'idle', RUN_MODE_IDLE, Op.Stopped],
    ['sleeping', 'docked', RUN_MODE_IDLE, Op.Docked],
    ['sleeping', 'idle', RUN_MODE_IDLE, Op.Stopped],
    ['stationworking', 'cleaning', RUN_MODE_CLEANING, Op.Running],
    ['stationworking', 'docked', RUN_MODE_IDLE, Op.Docked],
  ];
  for (const [status, vacuumState, runMode, op] of cases) {
    const s = toRvcState({ activity: robot.status[status], vacuumState, error: 0, stationError: 0 }, true, robot.errorCodes);
    assert.equal(s.runMode, runMode, `${status}/${vacuumState} run mode`);
    assert.equal(s.operationalState, op, `${status}/${vacuumState} op state`);
    assert.equal(s.operationalError.errorStateId, Err.NoError);
  }
});

test('falls back to vacuum entity when status sensor is unavailable', () => {
  assert.equal(toRvcState({ activity: activityFromVacuum('returning'), vacuumState: 'returning' }, true, robot.errorCodes).operationalState, Op.SeekingCharger);
  assert.equal(toRvcState({ activity: activityFromVacuum('cleaning'), vacuumState: 'cleaning' }, true, robot.errorCodes).runMode, RUN_MODE_CLEANING);
  assert.equal(toRvcState({ activity: activityFromVacuum('docked'), vacuumState: 'docked' }, true, robot.errorCodes).operationalState, Op.Docked);
  assert.equal(activityFromVacuum('paused'), 'paused');
  assert.equal(activityFromVacuum('unavailable'), undefined);
  assert.equal(toRvcState({}, true, robot.errorCodes).operationalState, Op.Stopped);
});

test('robot errors map to Matter error states', () => {
  assert.equal(errorFromCode(4005, robot.errorCodes)?.errorStateId, Err.WheelsJammed);
  assert.equal(errorFromCode(4008, robot.errorCodes)?.errorStateId, Err.Stuck);
  assert.equal(errorFromCode(4501, robot.errorCodes)?.errorStateId, Err.DustBinMissing);
  assert.equal(errorFromCode(4502, robot.errorCodes)?.errorStateId, Err.WaterTankEmpty);
  assert.equal(errorFromCode(4503, robot.errorCodes)?.errorStateId, Err.WaterTankMissing);
  assert.equal(errorFromCode(4504, robot.errorCodes)?.errorStateId, Err.DirtyWaterTankFull);
  assert.equal(errorFromCode(4505, robot.errorCodes)?.errorStateId, Err.DirtyWaterTankMissing);
  assert.equal(errorFromCode(1234, robot.errorCodes)?.errorStateId, Err.UnableToCompleteOperation);
  assert.equal(errorFromCode(0, robot.errorCodes), undefined);

  const stuck = toRvcState({ activity: robot.status['sleeping'], vacuumState: 'idle', error: 4008 }, true, robot.errorCodes);
  assert.equal(stuck.operationalState, Op.Error);
  assert.equal(stuck.operationalError.errorStateId, Err.Stuck);
  assert.equal(stuck.runMode, RUN_MODE_IDLE);
});

test('stale robot error is ignored while the robot moves or sits in the station', () => {
  assert.equal(toRvcState({ activity: robot.status['sweeping'], vacuumState: 'cleaning', error: 4005 }, false, robot.errorCodes).operationalState, Op.Running);
  assert.equal(toRvcState({ activity: robot.status['sleeping'], vacuumState: 'docked', error: 4005 }, false, robot.errorCodes).operationalState, Op.Docked);
  assert.equal(toRvcState({ activity: robot.status['charging'], vacuumState: 'docked', error: 4005 }, false, robot.errorCodes).operationalState, Op.Charging);
  assert.equal(toRvcState({ activity: robot.status['paused'], vacuumState: 'paused', error: 4008 }, false, robot.errorCodes).operationalError.errorStateId, Err.Stuck);
});

test('station errors show only while the robot rests, and can be switched off', () => {
  const docked = toRvcState({ activity: robot.status['charged'], vacuumState: 'docked', error: 0, stationError: 4502 }, true, robot.errorCodes);
  assert.equal(docked.operationalState, Op.Error);
  assert.equal(docked.operationalError.errorStateId, Err.WaterTankEmpty);
  assert.equal(toRvcState({ activity: robot.status['charged'], vacuumState: 'docked', stationError: 4502 }, false, robot.errorCodes).operationalState, Op.Docked);
  assert.equal(toRvcState({ activity: robot.status['sweeping'], vacuumState: 'cleaning', stationError: 4503 }, true, robot.errorCodes).operationalState, Op.Running);
  assert.equal(toRvcState({ activity: robot.status['charged'], vacuumState: 'docked', stationError: 4503 }, false, robot.errorCodes).operationalState, Op.Docked);
});

test('robot error wins over station error', () => {
  const s = toRvcState({ activity: robot.status['idle'], vacuumState: 'idle', error: 4005, stationError: 4502 }, true, robot.errorCodes);
  assert.equal(s.operationalError.errorStateId, Err.WheelsJammed);
});

test('clean modes follow clean mode and suction', () => {
  assert.equal(cleanModeFromHa(robot, 'OnlySweep', 'Auto', true), 1);
  assert.equal(cleanModeFromHa(robot, 'OnlySweep', 'Quiet', true), 2);
  assert.equal(cleanModeFromHa(robot, 'OnlySweep', 'Strong', true), 3);
  assert.equal(cleanModeFromHa(robot, 'OnlySweep', 'Max', true), 3);
  assert.equal(cleanModeFromHa(robot, 'OnlySweep', 'Max', false), 1);
  assert.equal(cleanModeFromHa(robot, 'OnlyMop', 'Max', true), 4);
  assert.equal(cleanModeFromHa(robot, 'BothWork', 'Auto', true), 5);
  assert.equal(cleanModeFromHa(robot, 'BothWork', 'Max', true), 6);
  assert.equal(cleanModeFromHa(robot, 'BothWork', 'Max', false), 5);
  assert.equal(cleanModeFromHa(robot, undefined, 'Max', true), undefined);
  assert.deepEqual(
    getCleanModes(robot, false).map((m) => m.mode),
    [1, 4, 5],
  );
  assert.equal(getCleanModes(robot, true).length, 6);
});

test('battery', () => {
  assert.deepEqual(toBatteryState({ activity: robot.status['charging'], battery: 42 }), {
    batPercentRemaining: 84,
    batChargeLevel: PowerSource.BatChargeLevel.Ok,
    batChargeState: PowerSource.BatChargeState.IsCharging,
  });
  assert.equal(toBatteryState({ activity: robot.status['charged'], battery: 100 }).batChargeState, PowerSource.BatChargeState.IsAtFullCharge);
  assert.equal(toBatteryState({ activity: robot.status['sweeping'], battery: 20 }).batChargeLevel, PowerSource.BatChargeLevel.Warning);
  assert.equal(toBatteryState({ activity: robot.status['sweeping'], battery: 10 }).batChargeLevel, PowerSource.BatChargeLevel.Critical);
  assert.equal(toBatteryState({}).batPercentRemaining, null);
});

test('mop wash in the middle of a task stays a cleaning run', () => {
  let task = false;
  for (const status of ['sweeping', 'gowash', 'stationworking']) task = nextTaskActive(task, robot.status[status]);
  assert.equal(task, true);
  const wash = toRvcState({ activity: robot.status['stationworking'], vacuumState: 'docked', taskActive: task }, false, robot.errorCodes);
  assert.equal(wash.runMode, RUN_MODE_CLEANING);
  assert.equal(wash.operationalState, Op.Running);

  // the final wash after heading home is not part of the task
  for (const status of ['go charging', 'stationworking']) task = nextTaskActive(task, robot.status[status]);
  assert.equal(task, false);
  assert.equal(toRvcState({ activity: robot.status['stationworking'], vacuumState: 'docked', taskActive: task }, false, robot.errorCodes).runMode, RUN_MODE_IDLE);
});

test('recharging mid-task keeps the cleaning run mode', () => {
  const s = toRvcState({ activity: robot.status['charging'], vacuumState: 'docked', taskActive: true }, false, robot.errorCodes);
  assert.equal(s.runMode, RUN_MODE_CLEANING);
  assert.equal(s.operationalState, Op.Charging);
});
