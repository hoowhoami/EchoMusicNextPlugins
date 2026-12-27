import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { planPlugins, buildTarget } from '../scripts/plugin-plan.mjs';
import { localPackages, validatePackage } from '../packages/tools/packages.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sources = await localPackages(root);
const release = (...ids) =>
  Object.fromEntries(
    ids.map((id) => {
      const { version } = sources.find((s) => s.manifest.id === id).manifest;
      const [major, minor, patch] = version.split('.');
      return [id, [major, minor, Number(patch) + 1].join('.')];
    }),
  );

test('plain plugins build only their selected versions without Qt', async (t) => {
  const versions = release('liquid-glass', 'webdav-backup');
  const plan = await planPlugins(root, versions);
  assert.deepEqual(plan.platforms, ['ubuntu-22.04']);
  assert.equal(plan.native, false);
  assert.equal(plan.qt, false);
  assert.equal(plan.full, false);
  assert.deepEqual(plan.targets.map((t) => t.id).sort(), Object.keys(versions).sort());
  const out = await mkdtemp(path.join(os.tmpdir(), 'plain-plugins-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const before = process.env.ECHO_QSB;
  process.env.ECHO_QSB = path.join(out, 'missing-qsb');
  t.after(() => {
    if (before === undefined) delete process.env.ECHO_QSB;
    else process.env.ECHO_QSB = before;
  });
  for (const target of plan.targets) {
    const [{ file }] = await buildTarget(target, out);
    const manifest = await validatePackage(file);
    assert.equal(manifest.id, target.id);
    assert.equal(manifest.version, versions[target.id]);
  }
});
test('portable shaders request one Qt platform without native packs', async () => {
  for (const ids of [['dynamic-themes', 'liquid-glass'], ['spectrum-visualizer']]) {
    const plan = await planPlugins(root, release(...ids));
    assert.deepEqual(plan.targets.map((t) => t.id).sort(), ids.sort());
    assert.deepEqual(plan.platforms, ['ubuntu-22.04']);
    assert.equal(plan.native, false);
    assert.equal(plan.qt, true);
  }
});
test('native and full checks keep three platforms and never expand the release set', async () => {
  const versions = release('folia-lyrics-skin');
  const native = await planPlugins(root, versions);
  assert.deepEqual(
    native.targets.map((t) => t.id),
    ['folia-lyrics-skin'],
  );
  assert.equal(native.native, true);
  assert.equal(native.qt, true);
  assert.deepEqual(native.platforms, ['ubuntu-22.04', 'macos-15', 'windows-2022']);
  for (const subset of [{}, release('liquid-glass')]) {
    const plan = await planPlugins(root, subset, Object.keys(subset).length > 0);
    assert.equal(plan.full, true);
    assert.equal(plan.native, true);
    assert.deepEqual(plan.platforms, native.platforms);
    assert.equal(plan.targets.length, sources.length);
    assert.deepEqual(
      plan.targets.filter((t) => t.selected).map((t) => t.id),
      Object.keys(subset),
    );
  }
});
test('reject invalid selections before scheduling toolchains', async () => {
  for (const input of [
    null,
    [],
    false,
    { 'dynamic-themes': true },
    { 'dynamic-themes': '0.0.1' },
    { 'unknown-plugin': '1.0.2' },
  ]) {
    await assert.rejects(planPlugins(root, input));
  }
});
