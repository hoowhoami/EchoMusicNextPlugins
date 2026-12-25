import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile, copyFile, chmod } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = path.join(root, 'plugins/xiaomi-cast');
const platform = { darwin: 'macos', linux: 'linux', win32: 'windows' }[process.platform];
if (!platform) throw Error('Unsupported target');
const out = path.join(root, 'build/xiaomi-cast');
const stage = path.join(out, 'package-' + platform);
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
await mkdir(path.join(stage, 'bin'), { recursive: true });
for (const file of ['src', 'plugin.config.json', 'Settings.qml', 'icon.svg', 'LICENSE', 'NOTICE'])
  await cp(path.join(source, file), path.join(stage, file), { recursive: true });
const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
manifest.requires.platforms = [platform];
await writeFile(path.join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2));
await copyFile(path.join(out, 'release', exe), path.join(stage, 'bin', exe));
await chmod(path.join(stage, 'bin', exe), 0o755);
run(process.execPath, ['packages/tools/cli.mjs', 'build', stage, '--out', 'dist']);
