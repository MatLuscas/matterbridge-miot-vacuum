/**
 * The whole chain without Apple Home: a Matter controller (matter.js) pairs with the plugin in a real
 * Matterbridge, sends the commands Apple Home would send and reads the state back, while the
 * mock Home Assistant shows what reaches the robot.
 */
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

import { ControllerBehavior, type Endpoint, Environment, Logger, Seconds, ServerNode } from 'matterbridge/matter';
import { RvcCleanModeClient, RvcOperationalStateClient, RvcRunModeClient, ServiceAreaClient } from 'matterbridge/matter/behaviors';
import { RvcOperationalState, ServiceArea } from 'matterbridge/matter/clusters';

import { startMatterbridge } from '../support/matterbridge.ts';
import { MockHomeAssistant } from '../support/mockHomeAssistant.ts';
import { PREFIX, ROOM_SCRIPT, ROOMS } from '../support/robot.ts';
import { RUN_MODE_CLEANING, RUN_MODE_IDLE } from '../../src/mapping.ts';

const Op = RvcOperationalState.OperationalState;
const Err = RvcOperationalState.ErrorState;
const KITCHEN = ROOMS[1].id;
const HALL = ROOMS[2].id;

const homeDir = mkdtempSync(join(tmpdir(), 'miot-vacuum-e2e-'));
const hass = new MockHomeAssistant();
let matterbridge: ChildProcess | undefined;
let controller: ServerNode | undefined;
let vacuum: Endpoint;

before(async () => {
  await hass.listen();
  matterbridge = startMatterbridge({ homeDir, hassUrl: hass.url, port: 15640, frontendPort: 18383 });
  const pairingCode = await readPairingCode(matterbridge);

  Logger.level = 'error';
  Environment.default.vars.set('storage.path', join(homeDir, 'controller'));
  controller = await ServerNode.create(ServerNode.RootEndpoint.with(ControllerBehavior), {
    id: 'e2e-controller',
    network: { port: 15690 },
    commissioning: { enabled: false },
    controller: { adminFabricLabel: 'e2e' },
  });
  await controller.start();
  const peer = await controller.peers.commission({ pairingCode, timeout: Seconds(90) });
  const found = [...peer.endpoints].find((endpoint) => endpoint.behaviors.has(RvcRunModeClient));
  assert.ok(found, 'the node has a vacuum endpoint');
  vacuum = found;
});

after(async () => {
  await controller?.close();
  if (matterbridge?.exitCode === null) {
    const gone = once(matterbridge, 'exit');
    matterbridge.kill('SIGINT');
    await gone;
  }
  await hass.close();
  rmSync(homeDir, { recursive: true, force: true });
});

/** The code of the robot's own node, not the one of the bridge. */
function readPairingCode(child: ChildProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error(`No pairing code from Matterbridge:\n${log}`)), 90_000);
    child.on('exit', (code) => reject(new Error(`Matterbridge exited with ${code}:\n${log}`)));
    child.stdout?.on('data', (chunk: Buffer) => {
      log += chunk.toString();
      const code = /Test-Roboter is uncommissioned .*manual pairing code: (\d+)/.exec(log)?.[1];
      if (!code) return;
      clearTimeout(timer);
      resolve(code);
    });
  });
}

const runMode = () => vacuum.stateOf(RvcRunModeClient).currentMode;
const opState = () => vacuum.stateOf(RvcOperationalStateClient).operationalState;

async function until(what: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timeout: ${what} (run mode ${runMode()}, state ${opState()}, robot ${hass.robot.status})`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const calls = () => hass.calls.map((c) => `${c.domain}.${c.service} ${c.entityId}`);

test('offers the configured rooms and clean modes', () => {
  const areas = vacuum.stateOf(ServiceAreaClient).supportedAreas;
  assert.deepEqual(
    areas.map((a) => [a.areaId, a.areaInfo.locationInfo?.locationName]),
    ROOMS.map((r) => [r.id, r.name]),
  );
  assert.equal(vacuum.stateOf(RvcCleanModeClient).supportedModes.length, 6);
  assert.equal(opState(), Op.Docked);
});

test('choosing a clean mode sets mode and suction of the robot', async () => {
  await vacuum.commandsOf(RvcCleanModeClient).changeToMode({ newMode: 3 });
  await until('suction set', () => hass.calls.length === 2);
  assert.deepEqual(
    hass.calls.map((c) => [c.entityId, c.data.option]),
    [
      [`select.${PREFIX}_set_clean_mode`, 'OnlySweep'],
      [`select.${PREFIX}_set_fan_mode`, 'Max'],
    ],
  );
});

test('cleans exactly the selected rooms and reports room and progress', async () => {
  hass.calls.length = 0;
  await vacuum.commandsOf(ServiceAreaClient).selectAreas({ newAreas: [KITCHEN, HALL] });
  await vacuum.commandsOf(RvcRunModeClient).changeToMode({ newMode: RUN_MODE_CLEANING });
  await until('script called', () => hass.calls.length === 1);
  assert.deepEqual(hass.calls[0], { domain: 'script', service: 'turn_on', entityId: ROOM_SCRIPT, data: { variables: { rooms: [KITCHEN, HALL] } } });

  hass.robot.tick();
  const area = () => vacuum.stateOf(ServiceAreaClient);
  await until('current room', () => area().currentArea === KITCHEN);
  assert.equal(opState(), Op.Running);
  await until('progress', () => area().progress?.find((p) => p.areaId === KITCHEN)?.status === ServiceArea.OperationalStatus.Operating);
  assert.deepEqual(area().progress?.map((p) => p.areaId), [KITCHEN, HALL]);
});

test('pause and resume', async () => {
  hass.calls.length = 0;
  await vacuum.commandsOf(RvcOperationalStateClient).pause();
  await until('paused', () => opState() === Op.Paused && hass.robot.status === 'paused');
  await vacuum.commandsOf(RvcOperationalStateClient).resume();
  await until('running', () => opState() === Op.Running && hass.robot.status === 'sweeping');
  assert.deepEqual(calls(), [`vacuum.pause vacuum.${PREFIX}_robot_cleaner`, `vacuum.start vacuum.${PREFIX}_robot_cleaner`]);
});

test('an error on the way is shown and disappears once solved', async () => {
  const error = () => vacuum.stateOf(RvcOperationalStateClient).operationalError.errorStateId;
  hass.robot.fail(4012);
  await until('stuck', () => opState() === Op.Error && error() === Err.Stuck);
  hass.robot.resume();
  await until('running again', () => opState() === Op.Running && error() === Err.NoError);
});

test('go home ends in the station', async () => {
  await vacuum.commandsOf(RvcOperationalStateClient).goHome();
  await until('robot returns', () => hass.robot.status === 'go charging');
  hass.robot.tick();
  await until('charging', () => opState() === Op.Charging && runMode() === RUN_MODE_IDLE);
  hass.robot.tick();
  await until('docked', () => opState() === Op.Docked);
  assert.equal(vacuum.stateOf(ServiceAreaClient).currentArea, null);
});

test('starting without a selection cleans and reports the whole flat', async () => {
  hass.calls.length = 0;
  await vacuum.commandsOf(ServiceAreaClient).selectAreas({ newAreas: [] });
  await vacuum.commandsOf(RvcRunModeClient).changeToMode({ newMode: RUN_MODE_CLEANING });
  await until('running', () => hass.robot.status === 'relocation');
  assert.deepEqual(hass.calls[0].data, { variables: { rooms: [] } });
  await until('progress of all rooms', () => vacuum.stateOf(ServiceAreaClient).progress?.length === ROOMS.length);
  hass.robot.goHome();
  hass.robot.tick();
  hass.robot.tick();
  await until('docked', () => opState() === Op.Docked && runMode() === RUN_MODE_IDLE);
});

test('a command that cannot reach Home Assistant does not leave a false state', async () => {
  hass.calls.length = 0;
  hass.dropConnections();
  await new Promise((resolve) => setTimeout(resolve, 200));
  await vacuum.commandsOf(RvcRunModeClient).changeToMode({ newMode: RUN_MODE_CLEANING });
  // Long enough for the optimistic state to arrive and to be taken back
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  assert.deepEqual([opState(), runMode()], [Op.Docked, RUN_MODE_IDLE]);
  assert.equal(hass.calls.length, 0);
});
