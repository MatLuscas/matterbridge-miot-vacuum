/** The real client against the mock Home Assistant, over a real WebSocket. */
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { afterEach, beforeEach, test } from 'node:test';

import { MOCK_TOKEN, MockHomeAssistant } from './support/mockHomeAssistant.ts';
import { MAP_OBJECT, PREFIX, ROOM_SCRIPT } from './support/robot.ts';
import { roomFromMap } from '../src/cloudMap.ts';
import { type HassLogger, type HassState, HomeAssistantClient, websocketUrl } from '../src/homeAssistant.ts';

const VACUUM = `vacuum.${PREFIX}_robot_cleaner`;
const STATUS = `sensor.${PREFIX}_status`;

let hass: MockHomeAssistant;
let client: HomeAssistantClient;
let errors: string[];

function connect(token = MOCK_TOKEN): void {
  const log: HassLogger = { debug: () => {}, info: () => {}, warn: () => {}, error: (message) => errors.push(message) };
  client = new HomeAssistantClient(hass.url, token, new Set([VACUUM, STATUS]), log);
  client.start();
}

beforeEach(async () => {
  errors = [];
  hass = new MockHomeAssistant();
  await hass.listen();
});

afterEach(async () => {
  client.stop();
  await hass.close();
});

test('delivers only watched entities, first as a snapshot, then live', async () => {
  connect();
  const [states] = (await once(client, 'connected')) as [HassState[]];
  assert.deepEqual(states.map((s) => s.entity_id).sort(), [STATUS, VACUUM]);

  const seen: string[] = [];
  client.on('state', (s: HassState) => seen.push(`${s.entity_id}=${s.state}`));
  await client.callService('script', 'turn_on', { variables: { rooms: [2] } }, ROOM_SCRIPT);
  assert.deepEqual(seen, [`${VACUUM}=cleaning`, `${STATUS}=relocation`]);
});

test('a failing service call rejects', async () => {
  connect();
  await once(client, 'connected');
  await assert.rejects(client.callService('vacuum', 'start', {}, 'vacuum.other'), /not_found/);
});

test('a wrong token is reported and gives no connection', async () => {
  connect('wrong');
  while (!errors.length) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.match(errors[0], /rejected the token/);
  assert.equal(client.connected, false);
  await assert.rejects(client.callService('vacuum', 'start', {}, VACUUM), /Not connected/);
});

test('reconnects after Home Assistant was gone and gets a fresh snapshot', async () => {
  connect();
  await once(client, 'connected');
  const gone = once(client, 'disconnected');
  hass.dropConnections();
  await gone;
  hass.robot.start([1]);
  const [states] = (await once(client, 'connected')) as [HassState[]];
  assert.equal(states.find((s) => s.entity_id === VACUUM)?.state, 'cleaning');
});

test('the cloud map names the room the robot is in', async () => {
  connect();
  await once(client, 'connected');
  const readRoom = async () => {
    const response = (await client.callServiceWithResponse('xiaomi_miot', 'request_xiaomi_api', { data: { obj_name: MAP_OBJECT } })) as { result: { url: string } };
    return roomFromMap(await (await fetch(response.result.url)).json());
  };
  assert.equal(await readRoom(), undefined);
  hass.robot.start([4]);
  hass.robot.tick();
  assert.equal(await readRoom(), 4);
});

test('accepts every usual way to write the address', () => {
  for (const url of ['http://ha:8123', 'ws://ha:8123/', 'ws://ha:8123/api/websocket', 'ws://ha:8123/api/websocket/']) {
    assert.equal(websocketUrl(url), 'ws://ha:8123/api/websocket');
  }
  assert.equal(websocketUrl('https://ha'), 'wss://ha/api/websocket');
});
