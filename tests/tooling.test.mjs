import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, rm, cp, readFile, writeFile, symlink, chmod, stat } from 'node:fs/promises';
import {
  buildPackage,
  buildPluginArchive,
  validatePackage,
  validateManifest,
  localPackages,
  prepareIndex,
} from '../packages/tools/packages.mjs';
import { loadContract, checkBindings, rangeContains } from '../packages/tools/contract.mjs';
import { packPluginArchive, unpackPluginArchive } from '../packages/tools/archives.mjs';
import { dependencyOrder } from '../packages/tools/dependencies.mjs';
import {
  readIndex,
  indexEntry,
  parseEntry,
  parsePublication,
  publicationEntry,
  checkPublished,
} from '../packages/tools/index.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';

const root = fileURLToPath(new URL('../', import.meta.url));
async function author(t) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'echo-plugin-tools-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, 'source');
  await cp(path.join(root, 'plugins/spectrum-visualizer'), source, { recursive: true });
  // Keep publication-upgrade fixtures independent of the official plugin release.
  const manifestFile = path.join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  await writeFile(manifestFile, JSON.stringify({ ...manifest, version: '1.0.0' }));
  return { source, output: path.join(temporary, 'dist') };
}

test('bindings follow actual Qt properties, signals, methods, readonly state and enum values', async () => {
  const contract = await loadContract();
  await checkBindings(contract);
  const changed = structuredClone(contract);
  changed.types.EchoPluginPlayer.properties = changed.types.EchoPluginPlayer.properties.filter(
    (value) => value.name !== 'volume',
  );
  await assert.rejects(checkBindings(changed), /unavailable member.*volume/);
  const method = structuredClone(contract);
  method.types.EchoPluginPlayer.methods.find((value) => value.name === 'seek').parameters = [
    'QString',
  ];
  await assert.rejects(checkBindings(method), /method differs/);
});

test('lyric snapshots accept native JS documents without widening other snapshot types', async () => {
  const contract = await loadContract();
  assert.equal(
    contract.types.EchoPluginPlayer.methods.find((value) => value.name === 'lyricSnapshot')
      .returnType,
    'QJSValue',
  );
  assert.equal(
    contract.types.EchoPluginLyrics.properties.find((value) => value.name === 'snapshot').type,
    'QJSValue',
  );
  await checkBindings(contract);
  const wrong = structuredClone(contract);
  wrong.types.EchoPluginPlayer.properties.find((value) => value.name === 'lyricsInfo').type =
    'QJSValue';
  await assert.rejects(checkBindings(wrong), /property type differs.*lyricsInfo/);
});

test('resource and presentation bindings retain native return types and state', async () => {
  const contract = await loadContract();
  await checkBindings(contract);
  assert.ok(contract.types.EchoPluginAssetAnimation);
  assert.ok(contract.types.EchoPluginAssetArchive);
  assert.ok(contract.types.EchoPluginAssets);
  assert.ok(contract.types.EchoPluginText);
  assert.ok(contract.types.ImageCaptureLease);
  assert.ok(contract.types.PresentationScope);
  const changed = structuredClone(contract);
  changed.types.ImageCapture.methods.find((method) => method.name === 'encode').returnType =
    'QString';
  await assert.rejects(checkBindings(changed), /SDK method differs: ImageCapture.encode/);
  const property = structuredClone(contract);
  property.types.PointMesh.properties.find((item) => item.name === 'pointCount').type = 'bool';
  await assert.rejects(checkBindings(property), /SDK property type differs: PointMesh.pointCount/);
});

test('manifest compatibility, source-only index and comparator intersections', async () => {
  assert.deepEqual(
    (await localPackages(root)).map(({ manifest }) => manifest.id),
    [
      'spectrum-visualizer',
      'dynamic-themes',
      'liquid-glass',
      'webdav-backup',
      'folia-lyrics-skin',
      'xiaomi-cast',
    ],
  );
  assert.equal(rangeContains('>=0.1.0 <1.0.0', '0.1.0'), true);
  assert.equal(rangeContains('>=1.0.0', '0.1.0'), false);
  assert.equal(rangeContains('^1.0.0', '1.0.0'), false);
  const manifest = JSON.parse(
    await readFile(path.join(root, 'plugins/spectrum-visualizer/manifest.json'), 'utf8'),
  );
  await validateManifest(manifest);
  manifest.requires.features.push('lyrics.resolver');
  await assert.rejects(validateManifest(manifest), /Unavailable required feature/);
  manifest.requires.features.pop();
  manifest.entry = '../entry.mjs';
  await assert.rejects(validateManifest(manifest), /contained relative path/);
});

test('manifest changelog is bounded and preserved in packages', async (t) => {
  const { source, output } = await author(t);
  const manifestFile = path.join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  await validateManifest({ ...manifest, changelog: '1.0.0\n- 首次发布' });
  await validateManifest({ ...manifest, changelog: '🎵'.repeat(4096) });
  for (const changelog of ['x'.repeat(8191) + '🎵', '🎵'.repeat(4097)])
    await assert.rejects(
      validateManifest({ ...manifest, changelog }),
      /changelog exceeds 8192 UTF-16/,
    );
  await assert.rejects(validateManifest({ ...manifest, changelog: '   ' }), /Invalid manifest/);
  await assert.rejects(
    validateManifest({ ...manifest, changelog: 'x'.repeat(8193) }),
    /Invalid manifest/,
  );
  await writeFile(manifestFile, JSON.stringify({ ...manifest, changelog: '1.0.0\n- 首次发布' }));
  const built = await buildPluginArchive(source, output);
  assert.equal((await validatePackage(built.file)).changelog, '1.0.0\n- 首次发布');
});

test('liquid glass requires host theme controls and only theme access', async (t) => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'echo-glass-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const { file } = await buildPluginArchive(path.join(root, 'plugins/liquid-glass'), output);
  const manifest = await validatePackage(file);
  assert.equal(rangeContains(manifest.requires.hostVersion, '0.1.16'), false);
  assert.equal(rangeContains(manifest.requires.hostVersion, '0.1.17'), true);
  for (const feature of [
    'appearance.liquidGlass',
    'appearance.themeControls',
    'appearance.settingsInheritance',
  ])
    assert.ok(manifest.requires.features.includes(feature));
  assert.deepEqual(manifest.capabilities, ['theme']);
});

test('dynamic themes use standard controls without inheriting a background', async (t) => {
  const output = await mkdtemp(path.join(os.tmpdir(), 'echo-dynamic-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const { file } = await buildPluginArchive(path.join(root, 'plugins/dynamic-themes'), output);
  const manifest = await validatePackage(file);
  assert.equal(rangeContains(manifest.requires.hostVersion, '0.1.16'), false);
  assert.equal(rangeContains(manifest.requires.hostVersion, '0.1.17'), true);
  assert.ok(manifest.requires.features.includes('appearance.themeControls'));
  assert.ok(!manifest.requires.features.includes('appearance.settingsInheritance'));
  assert.deepEqual(manifest.capabilities, ['theme']);
  const extracted = path.join(output, 'extracted');
  await unpackPluginArchive(file, extracted);
  const { activate } = await import(pathToFileURL(path.join(extracted, manifest.entry)).href);
  const shades = {};
  activate({
    theme: {
      registerTheme({ id, defaults }) {
        shades[id] = defaults.backgroundShade;
        return true;
      },
    },
  });
  assert.deepEqual(shades, {
    autumn: 0,
    prism: 0,
    'golden-ribbon': 0,
    willow: 30,
    'ferris-wheel': 30,
  });
});

test('echomod is a deterministic validated container and corrupted contents are rejected', async (t) => {
  const { source, output } = await author(t);
  const first = await buildPluginArchive(source, output);
  const bytes = await readFile(first.file);
  assert.equal(bytes.readUInt32LE(0), 0x04034b50);
  assert.equal((await validatePackage(first.file)).format, 'echomod');
  const second = await buildPluginArchive(source, output);
  assert.deepEqual(await readFile(second.file), bytes);
  assert.equal(second.sha256, first.sha256);
  const bad = Buffer.from(bytes);
  bad[30 + bad.readUInt16LE(26)] ^= 1;
  await writeFile(first.file, bad);
  await assert.rejects(
    validatePackage(first.file),
    /checksum mismatch|Invalid compressed plugin payload/,
  );
});

test('archive compression preserves bytes and executable modes while storing incompressible data', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'echo-archive-deflate-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, 'source');
  await import('node:fs/promises').then(({ mkdir }) => mkdir(source));
  const text = Buffer.from('dictionary shader and module data\n'.repeat(2048));
  const binary = Buffer.from([213, 91, 147, 78, 255, 0, 32, 43, 17, 99, 118, 233, 54, 72, 41, 3]);
  await writeFile(path.join(source, 'a-text.mjs'), text, { mode: 0o755 });
  await writeFile(path.join(source, 'z-binary.bin'), binary);
  await writeFile(path.join(source, 'manifest.json'), '{}');
  const archive = path.join(temporary, 'test.echomod');
  await packPluginArchive(source, archive);
  const bytes = await readFile(archive);
  assert.equal(bytes.readUInt16LE(8), 8);
  assert.ok(bytes.length < text.length / 4);
  let cursor = 0;
  const methods = new Map();
  while (bytes.readUInt32LE(cursor) === 0x04034b50) {
    const length = bytes.readUInt16LE(cursor + 26);
    methods.set(
      bytes.subarray(cursor + 30, cursor + 30 + length).toString(),
      bytes.readUInt16LE(cursor + 8),
    );
    cursor += 30 + length + bytes.readUInt16LE(cursor + 28) + bytes.readUInt32LE(cursor + 18);
  }
  assert.equal(methods.get('z-binary.bin'), 0);
  const extracted = path.join(temporary, 'extracted');
  await unpackPluginArchive(archive, extracted);
  assert.deepEqual(await readFile(path.join(extracted, 'a-text.mjs')), text);
  assert.deepEqual(await readFile(path.join(extracted, 'z-binary.bin')), binary);
  if (process.platform !== 'win32')
    assert.equal((await stat(path.join(extracted, 'a-text.mjs'))).mode & 0o111, 0o111);
});

test('highly compressible source files still respect the unpacked byte budget', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'echo-archive-budget-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const { mkdir, truncate } = await import('node:fs/promises');
  const source = path.join(temporary, 'source');
  await mkdir(source);
  const oversized = path.join(source, 'zeros.bin');
  await writeFile(oversized, '');
  await truncate(oversized, 128 * 1024 * 1024 + 1);
  await assert.rejects(
    packPluginArchive(source, path.join(temporary, 'oversized.echomod')),
    /contents exceed 128 MiB/,
  );
});

test('stable author locators discover updates through manifests and verify package snapshots', async (t) => {
  const { source, output } = await author(t);
  const repository = path.dirname(source);
  const indexFile = path.join(repository, 'echo-plugins.json');
  const sourceManifest = path.join(source, 'manifest.json');
  const originalSource = await readFile(sourceManifest);
  const manifestFile = path.join(repository, 'dist/publications/spectrum-visualizer.json');
  await writeFile(indexFile, JSON.stringify({ schemaVersion: 2, plugins: [] }));
  await writeFile(
    path.join(repository, 'echo-plugin.build.json'),
    JSON.stringify({ repository: 'https://github.com/test/official', plugins: ['source'] }),
  );
  await prepareIndex(repository);
  const originalIndex = await readFile(indexFile, 'utf8');
  const index = JSON.parse(originalIndex);
  const [locator] = index.plugins;
  assert.deepEqual(locator, { id: 'spectrum-visualizer', path: 'source' });
  const first = JSON.parse(await readFile(manifestFile, 'utf8'));
  assert.equal(
    first.distribution.artifact,
    'https://github.com/test/official/releases/download/spectrum-visualizer-v1.0.0/spectrum-visualizer-1.0.0.echomod',
  );
  assert.deepEqual(
    await readFile(sourceManifest),
    originalSource,
    'preparation must not advertise an unpublished asset',
  );
  await assert.rejects(stat(path.join(repository, 'artifacts')));
  assert.deepEqual(
    await readFile(path.join(output, 'spectrum-visualizer-1.0.0.echomod')),
    await readFile(path.join(output, 'spectrum-visualizer-1.0.0.echomod')),
  );
  assert.equal(
    Object.hasOwn(
      await validatePackage(path.join(output, 'spectrum-visualizer-1.0.0.echomod')),
      'distribution',
    ),
    false,
  );
  const server = createServer(async (req, res) => {
    const url = new URL(decodeURIComponent(req.url.slice(1)));
    const resource = url.pathname.endsWith('manifest.json')
      ? manifestFile
      : path.join(output, decodeURIComponent(url.pathname.split('/').at(-1)));
    res.end(await readFile(resource));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const fetcher = (url, options) =>
    fetch(`http://127.0.0.1:${server.address().port}/${encodeURIComponent(url)}`, options);
  assert.equal((await checkPublished(repository, { fetcher }))[0].version, '1.0.0');
  await writeFile(sourceManifest, JSON.stringify({ ...first, version: '1.0.1' }));
  await prepareIndex(repository);
  assert.equal(await readFile(indexFile, 'utf8'), originalIndex);
  const second = JSON.parse(await readFile(manifestFile, 'utf8'));
  assert.notEqual(second.distribution.sha256, first.distribution.sha256);
  assert.equal((await checkPublished(repository, { fetcher }))[0].version, '1.0.1');
  // Publication metadata cannot recursively enter the package or alter a rebuild's hash.
  assert.equal((await buildPluginArchive(source, output)).sha256, second.distribution.sha256);
  const independent = await indexEntry(path.join(output, 'spectrum-visualizer-1.0.1.echomod'), {
    repo: 'https://github.com/another/independent.git/',
    path: '',
  });
  const parsed = parseEntry(independent);
  assert.equal(parsed.repository, 'another/independent');
  assert.equal(parsed.ref, 'HEAD');
  assert.match(parsed.manifestUrl, /HEAD\/manifest.json$/);
  const publication = await publicationEntry(
    path.join(output, 'spectrum-visualizer-1.0.1.echomod'),
    {
      artifact: 'https://github.com/another/independent/releases/download/v1/plugin.echomod',
    },
  );
  assert.equal(
    parsePublication(publication, parsed).artifactUrl,
    publication.distribution.artifact,
  );
  for (const change of [
    { repo: 'http://github.com/a/b' },
    { path: '../x' },
    { artifact: 'x.echomod' },
    { sha256: 'a'.repeat(64) },
    { id: 'con.txt' },
    { id: 'tail.' },
    { ref: '../escape' },
  ])
    assert.throws(() => parseEntry({ ...independent, ...change }));
  for (const change of [
    { artifact: 'https://user:secret@example.org/a.echomod' },
    { artifact: 'https://example.org/a.zip?x=.echomod' },
    { artifact: '../a.echomod' },
    { artifact: '//example.org/a.echomod' },
    { sha256: 'a'.repeat(63) },
    { sha256: 'A'.repeat(64) },
    { extra: true },
  ])
    assert.throws(() =>
      parsePublication(
        { ...publication, distribution: { ...publication.distribution, ...change } },
        parsed,
      ),
    );
  assert.throws(() => parsePublication({ ...publication, id: 'another-plugin' }, parsed));
  // Local preparation keeps other authors' stable locators untouched.
  const third = { ...independent, id: 'second-plugin', ref: 'release/rolling' };
  index.plugins.push(third);
  await writeFile(indexFile, JSON.stringify(index));
  await prepareIndex(repository);
  assert.deepEqual((await readIndex(repository)).original.plugins[1], third);
  await writeFile(indexFile, originalIndex);
  await writeFile(
    manifestFile,
    JSON.stringify({ ...second, distribution: { ...second.distribution, sha256: '0'.repeat(64) } }),
  );
  await assert.rejects(checkPublished(repository, { fetcher }), /SHA-256/);
  await writeFile(manifestFile, JSON.stringify({ ...second, description: 'not in the package' }));
  await assert.rejects(checkPublished(repository, { fetcher }), /manifest differs/);
});

test('plugin dependency closure has deterministic order and rejects missing/version/cycle/conflict errors', () => {
  const library = { id: 'z.library', version: '1.2.0' };
  const consumer = {
    id: 'a.consumer',
    version: '1.0.0',
    dependencies: { 'z.library': '>=1.0.0 <2.0.0' },
  };
  assert.deepEqual(dependencyOrder([consumer, library]), ['z.library', 'a.consumer']);
  assert.throws(() => dependencyOrder([consumer]), /Missing plugin dependency/);
  assert.throws(
    () => dependencyOrder([consumer, { ...library, version: '2.0.0' }]),
    /version mismatch/,
  );
  assert.throws(
    () => dependencyOrder([consumer, { ...library, dependencies: { 'a.consumer': '1.0.0' } }]),
    /Cyclic/,
  );
  assert.throws(
    () => dependencyOrder([consumer, { ...library, conflicts: { 'a.consumer': '>=1.0.0' } }]),
    /Conflicting/,
  );
  assert.deepEqual(
    dependencyOrder([
      { id: 'optional', version: '1.0.0', optionalDependencies: { absent: '1.0.0' } },
    ]),
    ['optional'],
  );
});

test('build transforms typed async source into self-contained Qt ES2016 and preserves last successful output on failure', async (t) => {
  const { source, output } = await author(t);
  const built = await buildPackage(source, output);
  await validatePackage(built);
  const entry = await readFile(path.join(built, 'entry.mjs'), 'utf8');
  assert.match(entry, /echo:plugin-sdk/);
  assert.doesNotMatch(entry, /async\s+(function|\()/);
  assert.equal(
    (await readFile(path.join(built, 'LICENSE'), 'utf8')).startsWith('MIT License'),
    true,
  );
  await writeFile(
    path.join(source, 'src/entry.ts'),
    `import type { EchoPluginContext } from 'echo:plugin-sdk';
export function activate(ctx: EchoPluginContext) { ctx.player.volume = 9; }
`,
  );
  await assert.rejects(buildPackage(source, output), /read-only property/);
  assert.equal(await readFile(path.join(built, 'entry.mjs'), 'utf8'), entry);
});

test('validator rejects incompatible syntax, missing activation and native QML plugins', async (t) => {
  const { source, output } = await author(t);
  const built = await buildPackage(source, output);
  await writeFile(path.join(built, 'entry.mjs'), 'export async function activate(ctx) {}');
  await assert.rejects(validatePackage(built), /Unexpected token/);
  await writeFile(path.join(built, 'entry.mjs'), 'export function deactivate(ctx) {}');
  await assert.rejects(validatePackage(built), /export activate/);
  await writeFile(path.join(built, 'entry.mjs'), 'export function activate(ctx) {}');
  await writeFile(path.join(built, 'qmldir'), 'module Unsafe\noptional plugin NativeCode\n');
  await assert.rejects(validatePackage(built), /native QML plugins/);
});

test('package copies reject symbolic links', async (t) => {
  const { source, output } = await author(t);
  const built = await buildPackage(source, output);
  try {
    await symlink(path.join(source, 'manifest.json'), path.join(built, 'linked.json'));
  } catch (error) {
    if (error.code === 'EPERM') return t.skip('Symlink creation requires Windows privileges');
    throw error;
  }
  await assert.rejects(validatePackage(built), /symlink/);
});

test('asset directories cannot recursively include the build output', async (t) => {
  const { source } = await author(t);
  await writeFile(
    path.join(source, 'plugin.config.json'),
    JSON.stringify({ entry: 'src/entry.ts', assets: ['artifacts'] }),
  );
  await assert.rejects(
    buildPackage(source, path.join(source, 'artifacts')),
    /Assets cannot contain/,
  );
});

test('custom windows validate declaration, capability and contained component files', async (t) => {
  const { source, output } = await author(t);
  const file = path.join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  const contract = await loadContract();
  manifest.windows = [{ id: 'tools', component: 'Tools.qml', minWidth: 200, maxWidth: 600 }];
  await assert.rejects(validateManifest(manifest, contract), /windows capability/);
  manifest.capabilities.push('windows');
  await validateManifest(manifest, contract);
  manifest.windows.push({ ...manifest.windows[0] });
  await assert.rejects(validateManifest(manifest, contract), /Duplicate window/);
  manifest.windows.pop();
  manifest.windows[0].minWidth = 700;
  await assert.rejects(validateManifest(manifest, contract), /size range/);
  manifest.windows[0].minWidth = 200;
  manifest.windows[0].component = '../Escape.qml';
  await assert.rejects(validateManifest(manifest, contract), /contained relative path/);
  manifest.windows[0].component = 'Missing.qml';
  await writeFile(file, JSON.stringify(manifest));
  await assert.rejects(buildPackage(source, output), /ENOENT|Missing|missing/);
});

test('echomod archives preserve executable resources without setuid or writable mode bits', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'echo-executable-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const source = path.join(temporary, 'source');
  await cp(path.join(root, 'plugins/spectrum-visualizer'), source, { recursive: true });
  const helper = path.join(source, 'helper');
  await writeFile(helper, '#!/bin/sh\nexit 0\n');
  await chmod(helper, 0o755);
  const archive = path.join(temporary, 'helper.echomod');
  await packPluginArchive(source, archive);
  const extracted = path.join(temporary, 'extracted');
  await unpackPluginArchive(archive, extracted);
  if (process.platform !== 'win32')
    assert.equal((await stat(path.join(extracted, 'helper'))).mode & 0o7777, 0o755);
});

test('GPU shaders compile all backends and invalid changes preserve the published package', async (t) => {
  const { source, output } = await author(t);
  const first = await buildPluginArchive(source, output);
  const original = await readFile(first.file);
  const qsb = path.join(output, 'spectrum-visualizer', 'shaders/gpu/profile.comp.qsb');
  assert.ok((await stat(qsb)).size > 100);
  await writeFile(path.join(source, 'shaders/gpu/profile.comp'), 'invalid compute shader');
  await assert.rejects(buildPluginArchive(source, output));
  assert.deepEqual(await readFile(first.file), original);
  const config = JSON.parse(await readFile(path.join(source, 'plugin.config.json'), 'utf8'));
  config.shaders = [{ source: 'shaders/gpu/spectrum.vert', output: '../escape.qsb' }];
  await writeFile(path.join(source, 'plugin.config.json'), JSON.stringify(config));
  await assert.rejects(buildPackage(source, output), /contained relative path/);
  config.shaders = [{ source: 'shaders/gpu/spectrum.vert', output: 'shaders/gpu/spectrum.vert' }];
  await writeFile(path.join(source, 'plugin.config.json'), JSON.stringify(config));
  await assert.rejects(buildPackage(source, output), /shader output/);
  config.shaders = [
    { source: 'shaders/gpu/spectrum.vert', output: 'shaders/gpu/escaped.vert.qsb' },
  ];
  await writeFile(path.join(source, 'plugin.config.json'), JSON.stringify(config));
  await writeFile(
    path.join(source, 'shaders/gpu/spectrum.vert'),
    '#version 440\n#include "../../../../outside.glsl"\nvoid main(){}',
  );
  await assert.rejects(buildPackage(source, output), /contained relative path/);
});

test('prebaked shader assets must be real portable QSB packs', async (t) => {
  const { source, output } = await author(t);
  const directory = await buildPackage(source, output);
  await writeFile(path.join(directory, 'shaders/gpu/spectrum.vert.qsb'), 'not a shader');
  await assert.rejects(validatePackage(directory));
});

test('glyph atlas bindings retain native producer, readonly pages and unsigned generations', async () => {
  const contract = await loadContract();
  await checkBindings(contract);
  const method = contract.types.EchoGpuSurface.methods.find(
    (value) => value.name === 'importGlyphAtlas',
  );
  assert.deepEqual(method.parameters, ['EchoMusic::GlyphRun*']);
  assert.equal(
    contract.types.EchoGpuGlyphAtlas.properties.find((value) => value.name === 'generation').type,
    'qulonglong',
  );
  const wrong = structuredClone(contract);
  wrong.types.EchoGpuSurface.methods.find((value) => value.name === 'importGlyphAtlas').parameters =
    ['QString'];
  await assert.rejects(checkBindings(wrong), /method differs/);
  const badCounter = structuredClone(contract);
  badCounter.types.EchoGpuGlyphAtlas.properties.find((value) => value.name === 'generation').type =
    'QString';
  await assert.rejects(checkBindings(badCounter), /property type differs/);
});

test('opt-in QML modules preserve relative imports in encoded paths and publish atomically', async (t) => {
  const { source, output: outputBase } = await author(t);
  const output = path.join(outputBase, '模块 % # output');
  const configFile = path.join(source, 'plugin.config.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  config.assets.push('modules');
  config.modules = ['modules'];
  await import('node:fs/promises').then(({ mkdir }) => mkdir(path.join(source, 'modules')));
  await writeFile(path.join(source, 'modules/value.mjs'), 'export const value = 7;');
  const input =
    '/*! @license MIT test fixture */\nimport {value} from "./value.mjs";\nexport async function sample() { return {...{value}, total:value+2}; }';
  await writeFile(path.join(source, 'modules/sample.mjs'), input);
  await writeFile(configFile, JSON.stringify(config));
  const built = await buildPackage(source, output);
  const compiled = await readFile(path.join(built, 'modules/sample.mjs'), 'utf8');
  assert.match(compiled, /@license MIT test fixture/);
  assert.match(compiled, /\.\/value\.mjs/);
  assert.doesNotMatch(compiled, /async function|\.\.\./);
  const loaded = await import(pathToFileURL(path.join(built, 'modules/sample.mjs')).href);
  assert.deepEqual(await loaded.sample(), { value: 7, total: 9 });
  assert.equal(await readFile(path.join(source, 'modules/sample.mjs'), 'utf8'), input);
  await writeFile(path.join(source, 'modules/sample.mjs'), 'export const invalid = ;');
  await assert.rejects(buildPackage(source, output));
  assert.equal(await readFile(path.join(built, 'modules/sample.mjs'), 'utf8'), compiled);
  config.modules = ['../escape'];
  await writeFile(configFile, JSON.stringify(config));
  await assert.rejects(buildPackage(source, output), /contained relative path/);
});

test('graphics limits use explicit bounded integers, a required feature and capability', async () => {
  const source = JSON.parse(
    await readFile(path.join(root, 'plugins/spectrum-visualizer/manifest.json'), 'utf8'),
  );
  const graphicsLimits = {
    logicalBytes: 192 * 1024 * 1024,
    nativeBytes: 384 * 1024 * 1024,
    renderTargetBytes: 640 * 1024 * 1024,
    maxCommands: 73,
  };
  const manifest = {
    ...source,
    graphicsLimits,
    requires: { ...source.requires, features: [...source.requires.features, 'graphics.limits'] },
  };
  await validateManifest(manifest);
  for (const logicalBytes of [true, 0, -1, 1.5, 1024 * 1024 * 1024])
    await assert.rejects(
      validateManifest({ ...manifest, graphicsLimits: { ...graphicsLimits, logicalBytes } }),
      /manifest/i,
    );
  await assert.rejects(
    validateManifest({ ...manifest, graphicsLimits: { ...graphicsLimits, maxCommands: 129 } }),
    /manifest/i,
  );
  await assert.rejects(validateManifest({ ...manifest, capabilities: [] }), /manifest/i);
  await assert.rejects(
    validateManifest({
      ...manifest,
      requires: { ...manifest.requires, features: source.requires.features },
    }),
    /manifest/i,
  );
  const { nativeBytes: _native, ...incomplete } = graphicsLimits;
  await assert.rejects(validateManifest({ ...manifest, graphicsLimits: incomplete }), /manifest/i);
});
