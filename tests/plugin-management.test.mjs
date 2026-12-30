import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateManifest } from '../packages/tools/packages.mjs';

test('plugin management requires opt-in and control requires list access', async () => {
  const manifest = {
    schemaVersion: 1,
    format: 'echomod',
    id: 'management-fixture',
    name: 'Management fixture',
    version: '1.0.0',
    kind: 'qml-js',
    entry: 'entry.mjs',
    contexts: ['main'],
    requires: { hostVersion: '>=0.1.0', sdkVersion: '>=1.0.0', features: ['lifecycle'] },
    capabilities: ['pluginsRead'],
  };
  await assert.rejects(validateManifest(manifest), /pluginsRead requires plugins.management/);
  manifest.requires.features.push('plugins.management');
  await validateManifest(manifest);
  await assert.rejects(
    validateManifest({ ...manifest, capabilities: ['pluginsControl'] }),
    /pluginsControl requires pluginsRead/,
  );
  manifest.capabilities.push('pluginsControl');
  await validateManifest(manifest);
});

test('bundled DSP installation negotiates a dedicated host feature', async () => {
  const manifest = {
    schemaVersion: 1,
    format: 'echomod',
    id: 'engine-fixture',
    name: 'Engine fixture',
    version: '1.0.0',
    kind: 'qml-js',
    entry: 'entry.mjs',
    contexts: ['main'],
    requires: { hostVersion: '>=0.1.0', sdkVersion: '>=1.0.0', features: ['lifecycle'] },
    capabilities: ['dspInstall'],
  };
  await assert.rejects(validateManifest(manifest), /dspInstall requires audio.dsp.install/);
  manifest.requires.features.push('audio.dsp.install');
  await validateManifest(manifest);
  manifest.requires.features.push('audio.dsp.removeOnUninstall');
  await validateManifest(manifest);
  await assert.rejects(
    validateManifest({ ...manifest, capabilities: [] }),
    /audio.dsp.removeOnUninstall requires dspInstall/,
  );
});
