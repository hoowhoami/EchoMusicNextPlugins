#!/usr/bin/env node
// Publish immutable Release assets before committing any author metadata.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify, isDeepStrictEqual } from 'node:util';
import {
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  rm,
  copyFile,
  realpath,
  stat,
} from 'node:fs/promises';
import * as prettier from 'prettier';
import { localPackages } from '../packages/tools/packages.mjs';
import {
  publicationEntry,
  parseEntry,
  readIndex,
  releaseLocation,
  parsePublications,
  combinePublications,
  downloadPublication,
} from '../packages/tools/index.mjs';
import { helperTargets, packageName } from '../packages/tools/platform-helpers.mjs';
import { readJson } from '../packages/tools/contract.mjs';
import { planPlugins, buildTarget } from './plugin-plan.mjs';
import { GitHubPluginReleases, digest } from './github-plugin-releases.mjs';

const execute = promisify(execFile);
async function checkout(root, expectedCommit) {
  if (!/^[a-f0-9]{40}$/.test(expectedCommit ?? ''))
    throw Error('Publication requires the tested source commit');
  const git = async (...args) =>
    (
      await execute('git', args, {
        cwd: root,
        timeout: 120000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      })
    ).stdout.trim();
  if ((await git('rev-parse', 'HEAD')) !== expectedCommit)
    throw Error('Publication checkout differs from the tested commit');
  if (await git('status', '--porcelain')) throw Error('Publication requires a clean checkout');
  const checkRemote = async () => {
    await git('fetch', '--no-tags', 'origin', 'main');
    if ((await git('rev-parse', 'FETCH_HEAD')) !== expectedCommit)
      throw Error('main advanced after this build; run the workflow on the latest commit');
  };
  await checkRemote();
  const legacy = (await git('ls-files', 'artifacts/*.echomod')).split('\n').filter(Boolean);
  return { git, checkRemote, legacy };
}

// A first release becomes visible only when its verified distribution is committed.
function officialLocator(root, index, source, authored, versions) {
  const { id, version, distribution } = authored;
  const locator = index.plugins.find((entry) => entry.id === id);
  if (
    !locator &&
    !distribution &&
    versions[id] === version &&
    index.original.plugins.length < 512
  ) {
    const entry = { id, path: path.relative(root, source).split(path.sep).join('/') };
    const parsed = parseEntry(entry, 'https://github.com/' + index.sourceRepository);
    index.original.plugins.push(entry);
    index.plugins.push(parsed);
    return parsed;
  }
  if (
    !locator ||
    locator.repository !== index.sourceRepository ||
    path.resolve(root, locator.path) !== source
  )
    throw Error('Official index locator differs from source: ' + id);
  return locator;
}

export async function preparePublication(root, { versions, expectedCommit, fetcher = fetch }) {
  root = await realpath(root);
  const { legacy } = await checkout(root, expectedCommit);
  const { targets, config, sources } = await planPlugins(root, versions);
  const index = await readIndex(root, config.repository);
  const output = path.join(root, 'build/plugin-candidates');
  await mkdir(output, { recursive: true });
  const temporary = await mkdtemp(path.join(root, 'build/release-publication-'));
  const items = new Map();

  async function candidate(file) {
    const publication = await publicationEntry(file, { artifact: 'temporary.echomod' });
    const location = releaseLocation(config.repository, publication);
    publication.distribution.artifact = location.artifact;
    const item = {
      ...location,
      id: publication.id,
      file,
      sha256: publication.distribution.sha256,
      publication,
    };
    const previous = items.get(item.name);
    if (previous && previous.sha256 !== item.sha256)
      throw Error(`Published package ${item.name} differs; choose a new version`);
    items.set(item.name, item);
    return item;
  }
  try {
    for (const relative of legacy) {
      const item = await candidate(path.join(root, relative));
      if (relative !== `artifacts/${item.name}`)
        throw Error(`Legacy archive name differs: ${relative}`);
      if (!sources.some((source) => source.manifest.id === item.id))
        throw Error(`Legacy archive is not a local official plugin: ${relative}`);
    }
    // Verify currently advertised snapshots before publishing replacements.
    for (const source of sources) {
      const authored = await readJson(path.join(source.source, 'manifest.json'));
      const selected = Object.hasOwn(versions, authored.id);
      const artifact = authored.distribution?.artifact;
      if (selected || (artifact && !artifact.startsWith('https:'))) {
        const locator = officialLocator(root, index, source.source, authored, versions);
        if (authored.distribution) {
          for (const resolved of parsePublications(authored, locator)) {
            const { artifact, manifest, sha256 } = resolved;
            let file;
            if (
              artifact === `artifacts/${authored.id}-${authored.version}.echomod` &&
              legacy.includes(artifact)
            ) {
              file = path.join(root, artifact);
            } else if (artifact === releaseLocation(config.repository, manifest).artifact) {
              const bytes = await downloadPublication(
                resolved.artifactUrl,
                128 * 1024 * 1024,
                fetcher,
              );
              file = path.join(temporary, 'previous.echomod');
              await writeFile(file, bytes);
            } else throw Error(`Unexpected previous official publication: ${authored.id}`);
            const previous = await publicationEntry(file, { artifact });
            if (!isDeepStrictEqual(previous, { ...manifest, distribution: { artifact, sha256 } }))
              throw Error(`Existing package and author manifest differ: ${authored.id}`);
          }
        }
      }
    }
    for (const target of targets) {
      if (!target.selected) continue;
      const { id, version } = target;
      const previous = await readJson(path.join(target.source, 'manifest.json'));
      const packages = [];
      for (const built of await buildTarget(target, temporary))
        packages.push((await candidate(built.file)).publication);
      const next = combinePublications(packages);
      if (
        version === previous.version &&
        previous.distribution &&
        !isDeepStrictEqual(previous.distribution, next.distribution)
      )
        throw Error(`Published package ${id}-${version} differs; choose a new version`);
    }
    for (const item of items.values()) await copyFile(item.file, path.join(output, item.name));
    // Only this digest crosses the job boundary through Actions outputs.
    const receipt = JSON.stringify({
      commit: expectedCommit,
      versions,
      publications: [...items.values()].map((item) => item.publication),
    });
    await writeFile(path.join(output, 'verified.json'), receipt);
    return digest(receipt);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function publishPackages(
  root,
  { versions, expectedCommit, receiptHash, releases, fetcher = fetch },
) {
  root = await realpath(root);
  const { git, checkRemote, legacy } = await checkout(root, expectedCommit);
  const config = await readJson(path.join(root, 'echo-plugin.build.json'));
  const sources = await localPackages(root);
  const input = path.join(root, 'build/plugin-candidates');
  const bytes = await readFile(path.join(input, 'verified.json'));
  if (digest(bytes) !== receiptHash) throw Error('Candidate receipt digest mismatch');
  const receipt = JSON.parse(bytes);
  if (receipt.commit !== expectedCommit || !isDeepStrictEqual(receipt.versions, versions))
    throw Error('Candidate commit or release versions differ');
  const expected = new Set(legacy.map((file) => path.basename(file)));
  for (const [id, version] of Object.entries(versions)) {
    const source = sources.find((s) => s.manifest.id === id);
    if (!source) throw Error('Not a local official plugin: ' + id);
    const build = await readJson(path.join(source.source, 'plugin.config.json'));
    if (Object.hasOwn(build, 'platformHelper')) {
      for (const target of helperTargets)
        expected.add(packageName({ id, version, requires: { platforms: [target] } }));
    } else expected.add(packageName({ ...source.manifest, version }));
  }
  const items = new Map();
  for (const publication of receipt.publications) {
    const { id, version, distribution } = publication;
    const location = releaseLocation(config.repository, publication);
    if (
      !expected.delete(location.name) ||
      location.artifact !== distribution.artifact ||
      !sources.some((source) => source.manifest.id === id)
    )
      throw Error('Unexpected candidate: ' + location.name);
    const file = path.join(input, location.name);
    const sha256 = digest(await readFile(file));
    if (sha256 !== distribution.sha256)
      throw Error('Candidate package digest mismatch: ' + location.name);
    items.set(location.name, {
      ...location,
      id,
      version,
      file,
      sha256,
      size: (await stat(file)).size,
      commit: expectedCommit,
      publication,
    });
  }
  if (expected.size) throw Error('Missing candidates: ' + [...expected].join(', '));
  const groups = Map.groupBy(items.values(), (item) => item.tag);
  const metadata = new Map();
  const index = await readIndex(root, config.repository);
  const originalCount = index.plugins.length;
  for (const source of sources) {
    const authored = await readJson(path.join(source.source, 'manifest.json'));
    const { id, version, distribution } = authored;
    const selected = Object.hasOwn(versions, id);
    if (!selected && !legacy.includes(distribution?.artifact)) continue;
    officialLocator(root, index, source.source, authored, versions);
    const location = releaseLocation(config.repository, {
      id,
      version: selected ? versions[id] : version,
    });
    metadata.set(
      path.join(source.source, 'manifest.json'),
      combinePublications(groups.get(location.tag).map((item) => item.publication)),
    );
    if (selected) {
      const configFile = path.join(source.source, 'plugin.config.json');
      const build = await readJson(configFile);
      const staged = ['pendingVersion', 'pendingRequirements', 'pendingChangelog'];
      if (staged.some((key) => Object.hasOwn(build, key))) {
        // Retire staged inputs in the same commit as the verified manifest.
        for (const key of staged) delete build[key];
        metadata.set(configFile, build);
      }
    }
  }
  if (index.plugins.length !== originalCount)
    metadata.set(path.join(root, 'echo-plugins.json'), index.original);
  const output = path.join(root, 'build/published-plugins');
  await mkdir(output, { recursive: true });
  releases ??= new GitHubPluginReleases(config.repository, { fetcher });
  if (!items.size)
    return { changed: false, commit: expectedCommit, plugins: [], artifacts: [], migrated: 0 };
  // Preflight the complete batch before creating or changing any release.
  for (const group of groups.values()) group[0].inspected = await releases.inspect(group[0], group);
  await checkRemote();
  for (const group of groups.values()) await releases.publish(group, group[0].inspected);
  await checkRemote();
  const paths = [];
  for (const [file, value] of metadata) {
    const body = await prettier.format(JSON.stringify(value), {
      ...(await prettier.resolveConfig(file)),
      parser: 'json',
    });
    await writeFile(file, body);
    paths.push(path.relative(root, file));
  }
  for (const item of items.values()) await copyFile(item.file, path.join(output, item.name));
  if (legacy.length) await git('rm', '--', ...legacy);
  if (paths.length) await git('add', '--', ...paths);
  const changed = Boolean(await git('diff', '--cached', '--name-only'));
  if (changed) {
    await git(
      '-c',
      'user.name=github-actions[bot]',
      '-c',
      'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit',
      '-m',
      'chore(plugins): publish GitHub Release package manifests',
    );
    // A stale push is rejected; public immutable assets remain reusable on retry.
    await git('push', 'origin', 'HEAD:refs/heads/main');
  }
  const commit = await git('rev-parse', 'HEAD');
  const remote = await git('ls-remote', 'origin', 'refs/heads/main');
  if (remote.split(/\s/)[0] !== commit)
    throw Error('Published commit did not become the remote main');
  for (const item of items.values()) await releases.verify(item);
  return {
    changed,
    commit,
    plugins: [...new Set([...items.values()].map((item) => item.id))],
    artifacts: [...items.values()].map((item) => path.join(output, item.name)),
    migrated: legacy.length,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (
    process.env.GITHUB_ACTIONS !== 'true' ||
    process.env.GITHUB_REF !== 'refs/heads/main' ||
    process.env.GITHUB_EVENT_NAME !== 'workflow_dispatch'
  )
    throw Error('CI publication runs only from a manual main workflow');
  const result = await publishPackages(process.cwd(), {
    versions: JSON.parse(process.env.PLUGIN_RELEASE_VERSIONS ?? '{}'),
    expectedCommit: process.env.GITHUB_SHA,
    receiptHash: process.env.CANDIDATE_RECEIPT,
  });
  console.info(JSON.stringify(result));
  if (process.env.GITHUB_OUTPUT)
    await writeFile(process.env.GITHUB_OUTPUT, `count=${result.artifacts.length}\n`, { flag: 'a' });
  if (process.env.GITHUB_STEP_SUMMARY)
    await writeFile(
      process.env.GITHUB_STEP_SUMMARY,
      `Published plugins: ${result.plugins.join(', ')}\n\nCommit: ${result.commit}\n\nMigrated Git packages: ${result.migrated}\n`,
      { flag: 'a' },
    );
}
