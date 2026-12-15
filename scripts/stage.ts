/**
 * Puts everything Matterbridge needs into .deploy/matterbridge-miot-vacuum, ready for npm publish or to copy to the host.
 * Matterbridge refuses plugins that list matterbridge in any dependency field (even devDependencies),
 * so the staged package.json goes without them. The root package.json is private so that only this copy can be published.
 */
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const stage = join(root, '.deploy/matterbridge-miot-vacuum');

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
for (const file of ['dist', 'LICENSE', 'README.md', 'matterbridge-miot-vacuum.config.json', 'matterbridge-miot-vacuum.schema.json']) {
  cpSync(join(root, file), join(stage, file), { recursive: true });
}
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
delete pkg.devDependencies;
delete pkg.scripts;
delete pkg.private;
pkg.engines = { node: '>=22.13.0' }; // the tests need a newer Node.js than the plugin
writeFileSync(join(stage, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
console.log(`Staged ${String(pkg.version)} in ${stage}`);
