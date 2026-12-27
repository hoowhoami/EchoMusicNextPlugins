import { execFileSync } from 'node:child_process';
import { rm, cp, mkdir, readFile, writeFile, copyFile, chmod } from 'node:fs/promises';
import { helperTarget } from '../packages/tools/platform-helpers.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'plugins/xiaomi-cast');
const platform = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform];
if (!platform) throw Error('Unsupported target');
const out = path.join(root, 'build/xiaomi-cast');
const stage = path.join(out, 'local-package');
const exe = 'xiaomi-cast-helper' + (platform === 'windows' ? '.exe' : '');
const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: 'inherit' });
run('cargo', [
  'build',
  '--release',
  '--locked',
  '--manifest-path',
  path.join(source, 'helper/Cargo.toml'),
  '--target-dir',
  out,
]);
const target = helperTarget(await readFile(path.join(out, 'release', exe)));
if (!target || !target.startsWith(platform + '-'))
  throw Error('Unexpected local helper architecture');
const bin = path.join(stage, 'bin', target);
await rm(stage, { recursive: true, force: true });
await mkdir(bin, { recursive: true });
for (const file of ['src', 'Settings.qml', 'icon.svg', 'LICENSE', 'NOTICE'])
  await cp(path.join(source, file), path.join(stage, file), { recursive: true });
const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
delete manifest.distribution;
manifest.requires.platforms = [target];
await writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2));
const config = JSON.parse(await readFile(path.join(source, 'plugin.config.json'), 'utf8'));
delete config.platformHelper;
await writeFile(path.join(stage, 'plugin.config.json'), JSON.stringify(config));
await copyFile(path.join(out, 'release', exe), path.join(bin, exe));
await chmod(path.join(bin, exe), 0o755);
if (process.argv.includes('--all')) {
  const { buildIndex } = await import('../packages/tools/packages.mjs');
  await buildIndex(root, new Map([[manifest.id, stage]]));
} else run(process.execPath, ['packages/tools/cli.mjs', 'build', stage, '--out', 'dist']);
