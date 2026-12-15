/**
 * Puts everything Matterbridge needs into .deploy/matterbridge-miot-vacuum, ready to copy to the host.
 * Matterbridge refuses plugins that list matterbridge in any dependency field (even devDependencies),
 * so the staged package.json goes without them.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const stage = join(root, '.deploy/matterbridge-miot-vacuum');

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const file of ['dist', 'LICENSE', 'matterbridge-miot-vacuum.config.json', 'matterbridge-miot-vacuum.schema.json']) {
  cpSync(join(root, file), join(stage, file), { recursive: true });
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
delete pkg.devDependencies;
delete pkg.scripts;
writeFileSync(join(stage, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`Staged ${String(pkg.version)} in ${stage}`);
