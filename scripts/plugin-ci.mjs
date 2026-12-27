import path from 'node:path';
import { appendFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { validatePackage } from '../packages/tools/packages.mjs';
import { preparePublication } from './publish-plugin-packages.mjs';
import { planPlugins, buildTarget } from './plugin-plan.mjs';

async function run() {
  const root = process.cwd();
  const versions = JSON.parse(process.env.PLUGIN_RELEASE_VERSIONS ?? '{}');
  const plan = await planPlugins(root, versions, process.env.FULL_CHECK === 'true');
  const [command, backend] = process.argv.slice(2);
  const output = async (key, value) => {
    console.info(key, value);
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  };
  if (command === 'plan') {
    console.info(
      'Plugin targets',
      plan.targets.map((t) => t.id + '@' + t.version),
    );
    await output('xiaomi', JSON.stringify(plan.targets.some((t) => t.id === 'xiaomi-cast')));
    for (const key of ['native', 'qt', 'full', 'platforms'])
      await output(key, JSON.stringify(plan[key]));
  } else if (command === 'stage' || command === 'merge') {
    const stage = (os, id) => path.join('build', 'native-' + os, id);
    for (const { id, source, native } of plan.targets) {
      if (!native) continue;
      const args =
        command === 'stage'
          ? [source, '--backend', backend, '--out', stage(backend, id)]
          : [
              '--windows',
              stage('windows', id),
              '--macos',
              stage('macos', id),
              '--linux',
              stage('linux', id),
              '--out',
              path.join('build/portable-packs', id),
            ];
      execFileSync(process.execPath, ['scripts/precompile-plugin-shaders.mjs', command, ...args], {
        stdio: 'inherit',
      });
    }
  } else if (command === 'build') {
    const prepare = process.env.PREPARE_RELEASE === 'true';
    for (const target of plan.targets) {
      if (process.env.NATIVE_ONLY === 'true' && !target.native) continue;
      // The Linux release preparation builds the selected versions exactly once.
      if (prepare && target.selected) continue;
      for (const built of await buildTarget(target, path.join(root, 'dist'))) {
        await validatePackage(built.file);
        console.info(built.file);
      }
    }
    if (prepare) {
      const hash = await preparePublication(root, {
        versions,
        expectedCommit: process.env.GITHUB_SHA,
      });
      await output('receipt', hash);
    }
  } else throw Error('Expected plan, stage, merge or build');
}

await run();
