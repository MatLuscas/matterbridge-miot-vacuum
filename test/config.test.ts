import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { RvcOperationalState } from 'matterbridge/matter/clusters';

import { resolveConfig } from '../src/config.ts';
import { errorFromCode, toRvcState } from '../src/mapping.ts';

const Err = RvcOperationalState.ErrorState;
const base = { host: 'ws://localhost:1', token: 'x', entityPrefix: 'my_robot' };
const readJson = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')) as Record<string, unknown>;

test('entities follow from the prefix and can be overridden one by one', () => {
  const { config, problems } = resolveConfig({ ...base, entities: { vacuum: 'vacuum.robby', status: '' } });
  assert.deepEqual(problems, []);
  assert.equal(config.entities.vacuum, 'vacuum.robby');
  assert.equal(config.entities.status, 'sensor.my_robot_status');
  assert.equal(config.entities.setCleanMode, 'select.my_robot_set_clean_mode');
  assert.equal(config.entities.task, '');
});

test('missing settings are named', () => {
  assert.equal(resolveConfig({}, {}).problems.length, 3);
  assert.deepEqual(resolveConfig({ ...base, token: ' ' }, {}).problems, ['token is missing (or HA_TOKEN)']);
});

test('credentials: configuration first, then the environment', () => {
  const env = { HA_URL: 'ws://env:1', HA_TOKEN: 'from-env' };
  const { config, problems } = resolveConfig({ entityPrefix: 'my_robot' }, env);
  assert.deepEqual(problems, []);
  assert.deepEqual([config.host, config.token], ['ws://env:1', 'from-env']);
  assert.equal(resolveConfig(base, env).config.token, base.token);
});

test('an unknown model is reported and falls back to the default', () => {
  const { config, problems } = resolveConfig({ ...base, model: 'other' });
  assert.match(problems[0], /model "other" is unknown/);
  assert.equal(config.entities.status, 'sensor.my_robot_status');
});

test('rooms: keeps valid ones, reports the rest', () => {
  const { config, problems } = resolveConfig({
    ...base,
    rooms: [{ id: 1, name: 'Küche' }, { id: 2 }, { id: 1, name: 'Flur' }, { id: 3, name: 'Küche' }, { id: 4, name: 'Bad', type: 'Bathroom' }],
  });
  assert.deepEqual(config.rooms, [
    { id: 1, name: 'Küche', type: undefined },
    { id: 4, name: 'Bad', type: 'Bathroom' },
  ]);
  assert.equal(problems.length, 3);
});

test('error codes of other models come from the configuration', () => {
  const { config, problems } = resolveConfig({
    ...base,
    errorCodes: [
      { code: 12, state: 'BrushJammed', text: 'Bürste blockiert' },
      { code: 4008, state: 'CannotReachTargetArea' },
      { code: 13, state: 'NoSuchState' },
    ],
  });
  assert.equal(problems.length, 1);
  assert.deepEqual(errorFromCode(12, config.profile.errorCodes), { errorStateId: Err.BrushJammed, errorStateDetails: 'Bürste blockiert' });
  assert.equal(errorFromCode(4005, config.profile.errorCodes)?.errorStateId, Err.WheelsJammed);
  assert.equal(toRvcState({ activity: 'paused', error: 4008 }, false, config.profile.errorCodes).operationalError.errorStateId, Err.CannotReachTargetArea);
});

test('the shipped config only misses the connection and matches the schema', () => {
  const shipped = readJson('matterbridge-miot-vacuum.config.json');
  assert.deepEqual(resolveConfig(shipped, {}).problems, ['host is missing (or HA_URL)', 'token is missing (or HA_TOKEN)']);
  const { properties } = readJson('matterbridge-miot-vacuum.schema.json') as { properties: Record<string, unknown> };
  assert.deepEqual(Object.keys(shipped), Object.keys(properties).filter((key) => key in shipped));
  assert.deepEqual(Object.keys(properties).filter((key) => !(key in shipped)), []);
});
