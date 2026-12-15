/** Starts a real Matterbridge in its own home folder, with the staged plugin connected to the mock. */
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { MOCK_TOKEN } from './mockHomeAssistant.ts';
import { MAP_OBJECT, PREFIX, ROOM_SCRIPT, ROOMS, TASK_ENTITY } from './robot.ts';

const root = join(import.meta.dirname, '../..');
const plugin = join(root, '.deploy/matterbridge-miot-vacuum');
const cli = join(root, 'node_modules/matterbridge/bin/matterbridge.js');
// The plugin links Matterbridge from node_modules below instead of running "npm link".
const env = { ...process.env, MATTERBRIDGE_LINK_LOCAL_PLUGINS: 'false' };

export interface MatterbridgeOptions {
  homeDir: string;
  hassUrl: string;
  port: number;
  frontendPort: number;
  config?: Record<string, unknown>;
}

export function startMatterbridge({ homeDir, hassUrl, port, frontendPort, config = {} }: MatterbridgeOptions): ChildProcess {
  const link = join(plugin, 'node_modules/matterbridge');
  if (!existsSync(link)) {
    mkdirSync(join(plugin, 'node_modules'), { recursive: true });
    symlinkSync(join(root, 'node_modules/matterbridge'), link, 'dir');
  }
  mkdirSync(join(homeDir, '.matterbridge'), { recursive: true });
  execFileSync(process.execPath, [cli, '--homedir', homeDir, '--add', plugin], { env, stdio: 'ignore' });

  const shipped = JSON.parse(readFileSync(join(plugin, 'matterbridge-miot-vacuum.config.json'), 'utf8')) as Record<string, unknown>;
  const settings = {
    ...shipped,
    host: hassUrl,
    token: MOCK_TOKEN,
    deviceName: 'Test-Roboter',
    serialNumber: 'TEST-1',
    entityPrefix: PREFIX,
    entities: { task: TASK_ENTITY },
    roomScript: ROOM_SCRIPT,
    rooms: ROOMS.map(({ id, name }) => ({ id, name })),
    mapObject: MAP_OBJECT,
    mapIntervalSeconds: 1,
    ...config,
  };
  writeFileSync(join(homeDir, '.matterbridge/matterbridge-miot-vacuum.config.json'), JSON.stringify(settings, null, 2));

  const args = ['--homedir', homeDir, '--port', String(port), '--frontend', String(frontendPort), '--bind', 'localhost', '--novirtual', '--no-ansi'];
  return spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}
