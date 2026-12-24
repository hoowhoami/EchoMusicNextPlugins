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
  access,
  realpath,
  stat,
} from 'node:fs/promises';
import * as prettier from 'prettier';
import {
  localPackages,
  buildPluginArchive,
  validateManifest,
} from '../packages/tools/packages.mjs';
import {
  publicationEntry,
  readIndex,
  releaseLocation,
  parsePublication,
  downloadPublication,
} from '../packages/tools/index.mjs';
import { readJson, rangeContains } from '../packages/tools/contract.mjs';
import { GitHubPluginReleases } from './github-plugin-releases.mjs';

const execute = promisify(execFile);
async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function publishPackages(
  root,
  { versions, expectedCommit, releases, fetcher = fetch },
) {
  root = await realpath(root);
  if (!/^[a-f0-9]{40}$/.test(expectedCommit ?? ''))
    throw Error('Publication requires the tested source commit');
  if (
    !versions ||
    typeof versions !== 'object' ||
    Array.isArray(versions) ||
    Object.keys(versions).length > 128
  )
    throw Error('Publication requires an explicit plugin/version map');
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
  const config = await readJson(path.join(root, 'echo-plugin.build.json'));
  const sources = await localPackages(root);
  const index = await readIndex(root, config.repository);
  releases ??= new GitHubPluginReleases(config.repository, { fetcher });
  // Migration uses the original bytes of every tracked historical package.
  // Files leave the current tree only after ALL assets are publicly downloadable.
  const legacy = (await git('ls-files', 'artifacts/*.echomod')).split('\n').filter(Boolean);
  const output = path.join(root, 'build/published-plugins');
  await mkdir(output, { recursive: true });
  const temporary = await mkdtemp(path.join(root, 'build/release-publication-'));
  const items = new Map();
  const metadata = new Map();
  async function candidate(file) {
    const publication = await publicationEntry(file, { artifact: 'temporary.echomod' });
    const location = releaseLocation(config.repository, publication);
    publication.distribution.artifact = location.artifact;
    const item = {
      ...location,
      id: publication.id,
      version: publication.version,
      file,
      sha256: publication.distribution.sha256,
      size: (await stat(file)).size,
      commit: expectedCommit,
      publication,
    };
    const previous = items.get(item.tag);
    if (previous && previous.sha256 !== item.sha256)
      throw Error(`Published package ${item.name} differs; choose a new version`);
    items.set(item.tag, item);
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
        const locator = index.plugins.find((entry) => entry.id === authored.id);
        if (
          !locator ||
          locator.repository !== index.sourceRepository ||
          path.resolve(root, locator.path) !== source.source
        )
          throw Error(`Official index locator differs from source: ${authored.id}`);
        if (artifact) {
          const resolved = parsePublication(authored, locator);
          let previous;
          if (
            artifact === `artifacts/${authored.id}-${authored.version}.echomod` &&
            legacy.includes(artifact)
          ) {
            previous = await publicationEntry(path.join(root, artifact), { artifact });
            metadata.set(
              path.join(source.source, 'manifest.json'),
              items.get(releaseLocation(config.repository, authored).tag).publication,
            );
          } else if (artifact === releaseLocation(config.repository, authored).artifact) {
            const bytes = await downloadPublication(
              resolved.artifactUrl,
              128 * 1024 * 1024,
              fetcher,
            );
            const file = path.join(temporary, `${authored.id}-previous.echomod`);
            await writeFile(file, bytes);
            previous = await publicationEntry(file, { artifact });
          } else throw Error(`Unexpected previous official publication: ${authored.id}`);
          if (!isDeepStrictEqual(previous, authored))
            throw Error(`Existing package and author manifest differ: ${authored.id}`);
        }
      }
    }
    for (const [id, version] of Object.entries(versions)) {
      const source = sources.find((value) => value.manifest.id === id);
      if (!source) throw Error(`Not a local official plugin: ${id}`);
      await validateManifest({ ...source.manifest, version });
      if (!rangeContains(`>=${source.manifest.version}`, version))
        throw Error(`Publication cannot downgrade ${id}`);
      if (
        (config.nativeShaderPlugins ?? []).includes(id) &&
        (!process.env.ECHO_NATIVE_SHADER_PACKS ||
          !(await exists(path.resolve(process.env.ECHO_NATIVE_SHADER_PACKS, id, 'index.json'))))
      )
        throw Error(`Publication requires the complete native shader bundle for ${id}`);
      const built = await buildPluginArchive(source.source, temporary, { version });
      // Same-version publication cannot replace the already advertised bytes.
      if (
        version === source.manifest.version &&
        source.manifest.distribution &&
        built.sha256 !== source.manifest.distribution.sha256
      )
        throw Error(`Published package ${id}-${version} differs; choose a new version`);
      const item = await candidate(built.file);
      metadata.set(path.join(source.source, 'manifest.json'), item.publication);
      const configFile = path.join(source.source, 'plugin.config.json');
      const build = await readJson(configFile);
      if (Object.hasOwn(build, 'pendingRequirements') || Object.hasOwn(build, 'pendingChangelog')) {
        // Retire staged inputs in the same commit as the verified manifest.
        delete build.pendingRequirements;
        delete build.pendingChangelog;
        metadata.set(configFile, build);
      }
    }
    if (!items.size)
      return { changed: false, commit: expectedCommit, plugins: [], artifacts: [], migrated: 0 };
    // Preflight the complete batch before creating or changing any release.
    for (const item of items.values()) item.inspected = await releases.inspect(item);
    await checkRemote();
    for (const item of items.values()) await releases.publish(item, item.inspected);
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
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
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
