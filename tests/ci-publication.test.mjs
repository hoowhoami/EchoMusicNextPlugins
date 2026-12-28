import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, cp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { helperTargets } from '../packages/tools/platform-helpers.mjs';
import { unpackPluginArchive } from '../packages/tools/archives.mjs';
import { writeHelpers } from './helper-fixture.mjs';
import { buildPluginArchive } from '../packages/tools/packages.mjs';
import { parsePublications, publicationEntry, releaseLocation } from '../packages/tools/index.mjs';
import { planPlugins } from '../scripts/plugin-plan.mjs';
import { preparePublication, publishPackages } from '../scripts/publish-plugin-packages.mjs';
import { GitHubPluginReleases, digest } from '../scripts/github-plugin-releases.mjs';

const execute = promisify(execFile);
async function fixture(t) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'echo-ci-publication-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const root = path.join(temporary, 'author');
  const remote = path.join(temporary, 'remote.git');
  await mkdir(root);
  await cp(new URL('../plugins/spectrum-visualizer/', import.meta.url), path.join(root, 'source'), {
    recursive: true,
  });
  const sourceFile = path.join(root, 'source/manifest.json');
  const manifest = JSON.parse(await readFile(sourceFile, 'utf8'));
  await writeFile(sourceFile, JSON.stringify({ ...manifest, version: '1.0.0' }));
  await writeFile(path.join(root, '.gitignore'), 'dist/\nbuild/\n');
  const config = { repository: 'https://github.com/test/official', plugins: ['source'] };
  await writeFile(path.join(root, 'echo-plugin.build.json'), JSON.stringify(config));
  await writeFile(
    path.join(root, 'echo-plugins.json'),
    JSON.stringify({
      schemaVersion: 2,
      plugins: [
        { id: manifest.id, path: 'source' },
        { id: 'independent-plugin', repo: 'https://github.com/another/plugin' },
      ],
    }),
  );
  const built = await buildPluginArchive(path.join(root, 'source'), path.join(root, 'artifacts'));
  const artifact = `artifacts/${path.basename(built.file)}`;
  await rm(path.join(root, 'artifacts', manifest.id), { recursive: true });
  await writeFile(sourceFile, JSON.stringify(await publicationEntry(built.file, { artifact })));
  const git = async (...args) => (await execute('git', args, { cwd: root })).stdout.trim();
  await git('init', '--initial-branch=main');
  await git('config', 'user.name', 'Test');
  await git('config', 'user.email', 'test@example.invalid');
  // Only legacy .echomod files were tracked; build directories are irrelevant.
  await git('add', '.gitignore', 'echo-plugin.build.json', 'echo-plugins.json', 'source', artifact);
  await git('commit', '-m', 'initial publication');
  await git('init', '--bare', remote);
  await git('remote', 'add', 'origin', remote);
  await git('push', 'origin', 'main');
  const head = await git('rev-parse', 'HEAD');
  const records = new Map(),
    events = [];
  const state = { failUpload: false, corruptDownload: false };
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
  const fetcher = async (input, options = {}) => {
    const url = new URL(input),
      method = options.method ?? 'GET';
    events.push({ url: url.href, method });
    if (url.hostname === 'github.com') {
      assert.equal(
        options.headers?.Authorization,
        undefined,
        'never send the API credential to downloads',
      );
      const record = [...records.values()].find((value) => value.downloads.has(url.href));
      if (!record || record.draft) return new Response('', { status: 404 });
      return new Response(
        state.corruptDownload ? Buffer.from('corrupt download') : record.downloads.get(url.href),
      );
    }
    assert.equal(options.headers.Authorization, 'Bearer test-only');
    if (url.pathname.includes('/git/ref/')) return json({}, 404);
    if (url.pathname.includes('/releases/tags/')) {
      const tag = decodeURIComponent(url.pathname.split('/releases/tags/')[1]);
      return records.has(tag) ? json(records.get(tag)) : json({}, 404);
    }
    if (url.hostname === 'uploads.github.com') {
      const record = [...records.values()].find(
        (value) => value.id === Number(url.pathname.split('/')[5]),
      );
      assert.ok(record.draft, 'uploads only go to a draft');
      if (state.failUpload || state.failAt === record.downloads.size) {
        record.asset = {
          id: record.id,
          name: url.searchParams.get('name'),
          state: 'starter',
          size: 0,
        };
        return json({}, 503);
      }
      record.bytes = Buffer.from(options.body);
      record.asset = {
        id: record.id,
        name: url.searchParams.get('name'),
        size: record.bytes.length,
        digest: `sha256:${digest(record.bytes)}`,
        state: 'uploaded',
      };
      record.artifact = `https://github.com/test/official/releases/download/${encodeURIComponent(record.tag_name)}/${encodeURIComponent(record.asset.name)}`;
      record.downloads.set(record.artifact, record.bytes);
      record.assets.push(record.asset);
      return json(record.asset, 201);
    }
    if (method === 'DELETE') {
      const record = [...records.values()].find(
        (value) => value.asset?.id === Number(url.pathname.split('/').at(-1)),
      );
      assert.equal(record.draft, true);
      assert.equal(record.asset.state, 'starter');
      delete record.asset;
      return new Response(null, { status: 204 });
    }
    if (method === 'POST') {
      const body = JSON.parse(options.body);
      assert.equal(body.target_commitish, await git('rev-parse', 'HEAD'));
      assert.equal(body.draft, true);
      assert.equal(body.make_latest, 'false');
      const record = {
        id: records.size + 1,
        tag_name: body.tag_name,
        downloads: new Map(),
        assets: [],
        draft: true,
        upload_url: `https://uploads.github.com/repos/Test/Official/releases/${records.size + 1}/assets{?name,label}`,
      };
      records.set(body.tag_name, record);
      return json(record, 201);
    }
    const record = [...records.values()].find(
      (value) => value.id === Number(url.pathname.split('/')[5]),
    );
    assert.ok(record, `Unexpected API request ${url}`);
    if (method === 'PATCH') {
      record.draft = false;
      return json(record);
    }
    if (url.pathname.endsWith('/assets'))
      return json(
        record.asset?.state === 'starter' ? [...record.assets, record.asset] : record.assets,
      );
    throw Error(`Unexpected API request ${url}`);
  };
  const releases = new GitHubPluginReleases(config.repository, { token: 'test-only', fetcher });
  const publish = async (versions, commit = head) => {
    const options = { versions, expectedCommit: commit, releases, fetcher };
    const receiptHash = await preparePublication(root, options);
    return publishPackages(root, { ...options, receiptHash });
  };
  const pushed = async (file, ref = 'main') =>
    (
      await execute('git', ['--git-dir', remote, 'show', `${ref}:${file}`], {
        encoding: 'buffer',
        maxBuffer: 4 * 1024 * 1024,
      })
    ).stdout;
  return {
    root,
    remote,
    git,
    head,
    sourceFile,
    artifact,
    records,
    events,
    state,
    publish,
    pushed,
    releases,
    fetcher,
  };
}

for (const indexed of [true, false])
  test('first release publishes verified metadata atomically, indexed=' + indexed, async (t) => {
    const { root, git, state, publish, pushed } = await fixture(t);
    const source = 'plugins/liquid-glass';
    await cp(new URL('../plugins/liquid-glass/', import.meta.url), path.join(root, source), {
      recursive: true,
    });
    const themeFile = path.join(root, source, 'manifest.json');
    const initial = JSON.parse(await readFile(themeFile, 'utf8'));
    delete initial.distribution;
    await writeFile(themeFile, JSON.stringify(initial));
    const configPath = path.join(root, 'echo-plugin.build.json');
    const config = JSON.parse(await readFile(configPath, 'utf8'));
    config.plugins.push(source);
    await writeFile(configPath, JSON.stringify(config));
    const indexFile = path.join(root, 'echo-plugins.json');
    const catalog = JSON.parse(await readFile(indexFile, 'utf8'));
    if (indexed) catalog.plugins.push({ id: initial.id, path: source });
    await writeFile(indexFile, JSON.stringify(catalog));
    await git('add', source, 'echo-plugin.build.json', 'echo-plugins.json');
    await git('commit', '-m', 'new official theme');
    await git('push', 'origin', 'main');
    const commit = await git('rev-parse', 'HEAD');
    const original = JSON.parse(await pushed('echo-plugins.json'));
    const versions = { [initial.id]: initial.version };
    state.corruptDownload = true;
    await assert.rejects(publish(versions, commit));
    assert.deepEqual(JSON.parse(await pushed('echo-plugins.json')), original);
    assert.deepEqual(JSON.parse(await pushed(source + '/manifest.json')), initial);
    state.corruptDownload = false;
    await publish(versions, commit);
    const index = JSON.parse(await pushed('echo-plugins.json'));
    if (!indexed) original.plugins.push({ id: initial.id, path: source });
    assert.deepEqual(index, original);
    const theme = JSON.parse(await pushed(source + '/manifest.json'));
    assert.equal(theme.distribution.artifact, releaseLocation(config.repository, theme).artifact);
  });

test('migration publishes original bytes before switching manifests and removing tracked archives without rewriting history', async (t) => {
  const { root, git, head, sourceFile, artifact, records, publish, pushed } = await fixture(t);
  const original = await readFile(path.join(root, artifact));
  const index = await readFile(path.join(root, 'echo-plugins.json'));
  const result = await publish({});
  assert.equal(result.migrated, 1);
  const authored = JSON.parse(await pushed('source/manifest.json'));
  assert.equal(
    authored.distribution.artifact,
    releaseLocation('https://github.com/test/official', authored).artifact,
  );
  assert.equal(authored.distribution.sha256, digest(original));
  assert.deepEqual([...records.values()][0].bytes, original);
  assert.deepEqual(await pushed(artifact, head), original, 'old Git history is retained');
  await assert.rejects(pushed(artifact));
  assert.equal(await git('status', '--porcelain'), '');
  assert.equal(await git('rev-parse', 'HEAD^'), head, 'migration is an ordinary child commit');
  assert.deepEqual(await pushed('echo-plugins.json'), index);
  assert.deepEqual(await readFile(sourceFile), await pushed('source/manifest.json'));
  assert.equal((await publish({}, result.commit)).changed, false);
});

test('new versions use Release assets and idempotent retries never commit or replace a binary', async (t) => {
  const { root, git, records, events, publish, pushed } = await fixture(t);
  const result = await publish({ 'spectrum-visualizer': '1.0.1' });
  assert.equal(result.changed, true);
  assert.equal(records.size, 2);
  const authored = JSON.parse(await pushed('source/manifest.json'));
  const record = records.get('spectrum-visualizer-v1.0.1');
  assert.deepEqual(
    await publicationEntry(
      result.artifacts.find((file) => file.endsWith('-1.0.1.echomod')),
      { artifact: authored.distribution.artifact },
    ),
    authored,
  );
  assert.deepEqual(
    record.bytes,
    await readFile(path.join(root, 'build/published-plugins/spectrum-visualizer-1.0.1.echomod')),
  );
  assert.equal(await git('ls-files', '*.echomod'), '');
  const uploads = events.filter((value) => value.method === 'POST').length;
  assert.equal((await publish({ 'spectrum-visualizer': '1.0.1' }, result.commit)).changed, false);
  assert.equal(events.filter((value) => value.method === 'POST').length, uploads);
});

test('version, requirements and changelog switch together only after publication is verified', async (t) => {
  const { root, git, publish, pushed, state } = await fixture(t);
  const current = await publish({});
  const previous = await pushed('source/manifest.json');
  const configPath = 'source/plugin.config.json';
  const config = JSON.parse(await pushed(configPath));
  const feature = 'playback.properties';
  assert.ok(!JSON.parse(previous).requires.features.includes(feature));
  const file = path.join(root, configPath);
  const pendingRequirements = { hostVersion: '>=0.1.16', additionalFeatures: [feature] };
  const pendingChangelog = '新增播放属性。\n优化显示。';
  const staged = { ...config, pendingVersion: '1.0.1', pendingRequirements, pendingChangelog };
  await writeFile(file, JSON.stringify({ ...staged, pendingVersion: '1.0.0' }));
  await assert.rejects(planPlugins(root, {}), /pendingVersion/);
  await writeFile(file, JSON.stringify(staged));
  const [target] = (await planPlugins(root, {})).targets;
  assert.equal(target.version, staged.pendingVersion);
  const local = await buildPluginArchive(target.source, path.join(root, 'dist'));
  const preview = await publicationEntry(local.file, { artifact: 'temporary.echomod' });
  assert.equal(preview.version, staged.pendingVersion);
  assert.equal(preview.requires.hostVersion, pendingRequirements.hostVersion);
  assert.equal(preview.changelog, pendingChangelog);
  assert.deepEqual(await readFile(path.join(root, 'source/manifest.json')), previous);
  await git('add', configPath);
  await git('commit', '-m', 'stage feature');
  await git('push', 'origin', 'main');
  const head = await git('rev-parse', 'HEAD');
  const versions = { 'spectrum-visualizer': '1.0.1' };
  assert.equal(await git('rev-parse', 'HEAD^'), current.commit);
  state.failUpload = true;
  await assert.rejects(publish(versions, head), /HTTP 503/);
  assert.deepEqual(await pushed('source/manifest.json'), previous);
  assert.deepEqual(JSON.parse(await pushed(configPath)), staged);
  assert.equal(await git('status', '--porcelain'), '');
  state.failUpload = false;
  const result = await publish(versions, head);
  const next = JSON.parse(await pushed('source/manifest.json'));
  assert.equal(next.changelog, pendingChangelog);
  assert.equal(next.requires.hostVersion, pendingRequirements.hostVersion);
  assert.deepEqual(next.requires.features, [...JSON.parse(previous).requires.features, feature]);
  assert.deepEqual(
    await publicationEntry(result.artifacts[0], { artifact: next.distribution.artifact }),
    next,
  );
  assert.deepEqual(JSON.parse(await pushed(configPath)), config);
  assert.equal((await publish(versions, result.commit)).changed, false);
});

test('upload failures leave manifests, tracked binaries and main intact; draft recovery reuses the same release', async (t) => {
  const { git, head, sourceFile, state, publish, records } = await fixture(t);
  const original = await readFile(sourceFile);
  state.failUpload = true;
  await assert.rejects(publish({}), /HTTP 503/);
  assert.deepEqual(await readFile(sourceFile), original);
  assert.equal(await git('rev-parse', 'HEAD'), head);
  assert.equal(await git('status', '--porcelain'), '');
  state.failUpload = false;
  await publish({});
  assert.equal(records.size, 1);
});

test('public download corruption blocks manifest switch and removal', async (t) => {
  const { git, sourceFile, state, publish } = await fixture(t);
  const original = await readFile(sourceFile);
  state.corruptDownload = true;
  await assert.rejects(publish({}), /download checksum mismatch/);
  assert.deepEqual(await readFile(sourceFile), original);
  assert.equal(await git('status', '--porcelain'), '');
});

test('same-version changes and broken prior manifests fail before any Release write', async (t) => {
  const { root, git, sourceFile, publish, events } = await fixture(t);
  const entry = path.join(root, 'source/src/entry.ts');
  await writeFile(entry, `${await readFile(entry, 'utf8')}\nconsole.log('changed payload');\n`);
  await git('add', 'source');
  await git('commit', '-m', 'change without version bump');
  await git('push', 'origin', 'main');
  await assert.rejects(
    publish({ 'spectrum-visualizer': '1.0.0' }, await git('rev-parse', 'HEAD')),
    /choose a new version/,
  );
  assert.equal(events.length, 0);
  const authored = JSON.parse(await readFile(sourceFile));
  await writeFile(sourceFile, JSON.stringify({ ...authored, description: 'not in archive' }));
  await git('add', 'source');
  await git('commit', '-m', 'broken metadata');
  await git('push', 'origin', 'main');
  await assert.rejects(
    publish({ 'spectrum-visualizer': '1.0.1' }, await git('rev-parse', 'HEAD')),
    /Existing package and author manifest differ/,
  );
  assert.equal(events.length, 0);
});

test('existing Release content mismatch is rejected without overwriting assets', async (t) => {
  const { records, events, publish, git } = await fixture(t);
  // First attempt can leave a valid draft after a transient public-read failure.
  const first = await publish({});
  records.get('spectrum-visualizer-v1.0.0').asset.digest = `sha256:${'0'.repeat(64)}`;
  const before = events.filter((value) => value.method !== 'GET').length;
  await assert.rejects(
    publish({ 'spectrum-visualizer': '1.0.0' }, first.commit),
    /choose a new version/,
  );
  assert.equal(events.filter((value) => value.method !== 'GET').length, before);
  assert.equal(await git('status', '--porcelain'), '');
});

test('stale main is rejected before any Release writes', async (t) => {
  const { head, git, publish, events } = await fixture(t);
  const next = await git('commit-tree', `${head}^{tree}`, '-p', head, '-m', 'newer source');
  await git('push', 'origin', `${next}:refs/heads/main`);
  await assert.rejects(publish({}), /main advanced/);
  assert.equal(events.length, 0);
});

test('unknown targets, downgrades and missing native bundles cannot publish', async (t) => {
  const { root, git, publish, events } = await fixture(t);
  await assert.rejects(publish({ 'independent-plugin': '1.0.1' }), /Not a local official/);
  await assert.rejects(publish({ 'spectrum-visualizer': '0.9.0' }), /cannot downgrade/);
  const file = path.join(root, 'echo-plugin.build.json');
  const config = JSON.parse(await readFile(file));
  config.nativeShaderPlugins = ['spectrum-visualizer'];
  await writeFile(file, JSON.stringify(config));
  await git('add', 'echo-plugin.build.json');
  await git('commit', '-m', 'require native bytecode');
  await git('push', 'origin', 'main');
  const previous = process.env.ECHO_NATIVE_SHADER_PACKS;
  try {
    delete process.env.ECHO_NATIVE_SHADER_PACKS;
    await assert.rejects(
      publish({ 'spectrum-visualizer': '1.0.1' }, await git('rev-parse', 'HEAD')),
      /requires the complete native shader bundle/,
    );
  } finally {
    if (previous === undefined) delete process.env.ECHO_NATIVE_SHADER_PACKS;
    else process.env.ECHO_NATIVE_SHADER_PACKS = previous;
  }
  assert.equal(events.length, 0);
});

test('a pre-existing tag on another commit is never reused or moved', async () => {
  const requests = [];
  const releases = new GitHubPluginReleases('https://github.com/test/official', {
    token: 'test-only',
    fetcher: async (url, options) => {
      requests.push(options.method);
      if (url.includes('/releases/tags/')) return new Response(null, { status: 404 });
      return Response.json({ object: { type: 'commit', sha: 'b'.repeat(40) } });
    },
  });
  await assert.rejects(
    releases.inspect({ tag: 'spectrum-v1.0.0', commit: 'a'.repeat(40) }),
    /another commit/,
  );
  assert.deepEqual(requests, ['GET', 'GET']);
});

test('release only accepts the exact verified files, commit and versions without rebuilding', async (t) => {
  const { root, head, events, records, releases, fetcher } = await fixture(t);
  const versions = { 'spectrum-visualizer': '1.0.1' };
  const options = { versions, expectedCommit: head, releases, fetcher };
  const receiptHash = await preparePublication(root, options);
  const publish = (overrides = {}) =>
    publishPackages(root, { ...options, receiptHash, ...overrides });
  await assert.rejects(publish({ receiptHash: '0'.repeat(64) }), /receipt digest/);
  await assert.rejects(publish({ versions: {} }), /release versions/);
  await assert.rejects(publish({ expectedCommit: '0'.repeat(40) }), /checkout differs/);
  const file = path.join(root, 'build/plugin-candidates/spectrum-visualizer-1.0.1.echomod');
  const bytes = await readFile(file);
  await writeFile(file, Buffer.from('corrupt'));
  await assert.rejects(publish(), /package digest/);
  assert.equal(events.length, 0);
  await writeFile(file, bytes);
  const old = process.env.ECHO_QSB;
  try {
    process.env.ECHO_QSB = path.join(root, 'no-qt-installed');
    await publish();
  } finally {
    if (old === undefined) delete process.env.ECHO_QSB;
    else process.env.ECHO_QSB = old;
  }
  assert.deepEqual(records.get('spectrum-visualizer-v1.0.1').bytes, bytes);
});

test('one release contains six isolated helpers, resumes a partial draft and verifies every variant', async (t) => {
  const { root, git, publish, records, state, events, pushed } = await fixture(t);
  const source = path.join(root, 'speaker');
  await mkdir(source);
  for (const file of [
    'src',
    'Settings.qml',
    'icon.svg',
    'LICENSE',
    'NOTICE',
    'manifest.json',
    'plugin.config.json',
  ])
    await cp(new URL('../plugins/xiaomi-cast/' + file, import.meta.url), path.join(source, file), {
      recursive: true,
    });
  const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json')));
  delete manifest.distribution;
  manifest.version = '1.0.0';
  await writeFile(path.join(source, 'manifest.json'), JSON.stringify(manifest));
  await writeHelpers(source, 'xiaomi-cast-helper');
  const config = JSON.parse(await readFile(path.join(root, 'echo-plugin.build.json')));
  config.plugins.push('speaker');
  await writeFile(path.join(root, 'echo-plugin.build.json'), JSON.stringify(config));
  await git('add', 'speaker', 'echo-plugin.build.json');
  await git('commit', '-m', 'platform fixtures');
  await git('push', 'origin', 'main');
  const commit = await git('rev-parse', 'HEAD');
  const versions = { 'xiaomi-cast': '1.0.0' };
  state.failAt = 2;
  await assert.rejects(publish(versions, commit), /HTTP 503/);
  const release = records.get('xiaomi-cast-v1.0.0');
  assert.equal(release.draft, true);
  assert.equal(release.assets.length, 2);
  assert.ok(!JSON.parse(await pushed('speaker/manifest.json')).distribution);
  state.failAt = undefined;
  const result = await publish(versions, commit);
  assert.equal(release.draft, false);
  assert.equal(release.assets.length, 6);
  const published = JSON.parse(await pushed('speaker/manifest.json'));
  const resolved = parsePublications(published, { id: 'xiaomi-cast' });
  assert.equal(resolved.length, 6);
  assert.deepEqual(published.requires.platforms, helperTargets);
  for (const entry of resolved) {
    const [target] = entry.manifest.requires.platforms;
    const file = result.artifacts.find((f) => f.endsWith('-' + target + '.echomod'));
    assert.equal(digest(await readFile(file)), entry.sha256);
    assert.ok(entry.artifactUrl.endsWith('/' + path.basename(file)));
    const unpacked = path.join(root, 'build', 'unpacked-' + target);
    await unpackPluginArchive(file, unpacked);
    assert.deepEqual(await readdir(path.join(unpacked, 'bin')), [target]);
    assert.deepEqual(
      JSON.parse(await readFile(path.join(unpacked, 'manifest.json'))),
      entry.manifest,
    );
  }
  const before = events.filter((e) => e.method !== 'GET').length;
  assert.equal((await publish(versions, result.commit)).changed, false);
  assert.equal(events.filter((e) => e.method !== 'GET').length, before);
});
