import path from 'node:path';
import os from 'node:os';
import {
  lstat,
  readdir,
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  realpath,
  access,
} from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import {
  preparePlatformHelpers,
  helperTargets,
  packageName,
  packageTarget,
} from './platform-helpers.mjs';
import { applyNativeBundle } from './native-shaders.mjs';
import Ajv from 'ajv/dist/2020.js';
import { parse } from 'acorn';
import { build, transform } from 'esbuild';
import ts from 'typescript';
import { sdkRoot, readJson, loadContract, rangeContains } from './contract.mjs';
import { packPluginArchive, unpackPluginArchive } from './archives.mjs';
import { dependencyOrder } from './dependencies.mjs';
import { bakeShaders, validateShader } from './shaders.mjs';
import {
  combinePublications,
  readIndex,
  publicationEntry,
  parseEntry,
  releaseLocation,
} from './index.mjs';

const maximumBytes = 128 * 1024 * 1024;
const validateSchema = new Ajv({ allErrors: true, strict: true }).compile(
  await readJson(`${sdkRoot}manifest.schema.json`),
);
export async function validateManifest(manifest, contract) {
  contract ??= await loadContract();
  if (!validateSchema(manifest))
    throw new Error(`Invalid manifest: ${JSON.stringify(validateSchema.errors)}`);
  // JSON Schema counts Unicode code points. QString and JS length count UTF-16 units.
  if (manifest.changelog?.length > 8192)
    throw new Error('Invalid manifest: changelog exceeds 8192 UTF-16 code units');
  if (
    !/^[a-z][a-z0-9.-]{1,127}$/.test(manifest.id) ||
    manifest.id.endsWith('.') ||
    manifest.id.includes('..') ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/.test(manifest.id)
  )
    throw new Error('Plugin ID is not a portable directory name');
  relativePath(manifest.entry);
  if ((manifest.windows ?? []).length && !manifest.capabilities.includes('windows'))
    throw new Error('Window declarations require windows capability');
  if (
    manifest.capabilities.includes('pluginsControl') &&
    !manifest.capabilities.includes('pluginsRead')
  )
    throw new Error('pluginsControl requires pluginsRead');
  if (
    manifest.requires.features.includes('audio.dsp.removeOnUninstall') &&
    !manifest.capabilities.includes('dspInstall')
  )
    throw new Error('audio.dsp.removeOnUninstall requires dspInstall capability');
  if (
    manifest.capabilities.includes('dspInstall') &&
    !manifest.requires.features.includes('audio.dsp.install')
  )
    throw new Error('dspInstall requires audio.dsp.install');
  if (
    manifest.capabilities.includes('pluginsRead') &&
    !manifest.requires.features.includes('plugins.management')
  )
    throw new Error('pluginsRead requires plugins.management');
  const windowIds = new Set();
  for (const window of manifest.windows ?? []) {
    relativePath(window.component);
    if (windowIds.has(window.id)) throw new Error('Duplicate window ID');
    windowIds.add(window.id);
    if (
      (window.minWidth ?? 64) > (window.maxWidth ?? 8192) ||
      (window.minHeight ?? 64) > (window.maxHeight ?? 8192)
    )
      throw new Error('Invalid window size range');
  }
  for (const key of [
    'dependencies',
    'optionalDependencies',
    'conflicts',
    'loadAfter',
    'loadBefore',
  ])
    if (
      Object.hasOwn(manifest[key] ?? {}, manifest.id) ||
      (Array.isArray(manifest[key]) && manifest[key].includes(manifest.id))
    )
      throw new Error(`Plugin cannot depend on/order/conflict with itself: ${manifest.id}`);
  for (const id of Object.keys(manifest.dependencies ?? {}))
    if (
      Object.hasOwn(manifest.optionalDependencies ?? {}, id) ||
      Object.hasOwn(manifest.conflicts ?? {}, id)
    )
      throw new Error(`Contradictory plugin dependency: ${id}`);
  for (const id of Object.keys(manifest.optionalDependencies ?? {}))
    if (Object.hasOwn(manifest.conflicts ?? {}, id))
      throw new Error(`Contradictory optional dependency: ${id}`);
  if (
    !rangeContains(manifest.requires.hostVersion, contract.hostVersion) ||
    !rangeContains(manifest.requires.sdkVersion, contract.sdkVersion)
  )
    throw new Error('Host/SDK version is incompatible');
  for (const [requested, supported, kind] of [
    [manifest.requires.features, contract.features, 'feature'],
    [manifest.capabilities, contract.capabilities, 'capability'],
  ])
    for (const item of requested)
      if (!supported.includes(item)) throw new Error(`Unavailable required ${kind}: ${item}`);
  const { distribution, ...packaged } = manifest;
  if (distribution?.targets) {
    const names = Object.keys(distribution.targets);
    const platforms = manifest.requires.platforms;
    if (
      !platforms ||
      platforms.length !== names.length ||
      !names.every((name) => platforms.includes(name))
    )
      throw Error('Invalid manifest: distribution targets must match platforms');
  }
  return packaged;
}

// Packaging is platform-neutral; only acceptance against an actual host checks
// its exported platform. Never infer the target from the author's Node process.
export function validateHostPlatform(manifest, contract) {
  const platforms = manifest.requires.platforms;
  if (platforms && !platforms.includes(contract.platform) && !platforms.includes(contract.target))
    throw new Error(
      `Plugin ${manifest.id} supports ${platforms.join(', ')}; host platform is ${contract.target ?? contract.platform ?? 'unknown'}`,
    );
}

export function relativePath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.includes('\\') ||
    path.posix.isAbsolute(value) ||
    /^[a-z]:/i.test(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error(`Package path must be a contained relative path: ${value}`);
  return value;
}

export async function containedFile(root, relative) {
  relativePath(relative);
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error(`Package symlink: ${relative}`);
  }
  const canonical = await realpath(current);
  const base = await realpath(root);
  if (!canonical.startsWith(`${base}${path.sep}`))
    throw new Error(`Path escaped package: ${relative}`);
  return canonical;
}

async function inventory(root) {
  const files = [];
  let bytes = 0;
  const walk = async (directory) => {
    for (const name of (await readdir(directory)).sort()) {
      const file = path.join(directory, name);
      const stat = await lstat(file);
      if (stat.isSymbolicLink()) throw new Error(`Package symlink: ${file}`);
      if (stat.isDirectory()) await walk(file);
      else if (stat.isFile()) {
        bytes += stat.size;
        files.push(path.relative(root, file).split(path.sep).join('/'));
        if (bytes > maximumBytes || files.length > 4096)
          throw new Error('Package exceeds 128 MiB or 4096 files');
      } else throw new Error(`Unsupported package file: ${file}`);
    }
  };
  await walk(root);
  return files;
}

export async function validatePackage(root) {
  if (root.toLowerCase().endsWith('.echomod')) {
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'echomod-check-'));
    try {
      await unpackPluginArchive(root, temporary);
      return await validatePackage(temporary);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  if ((await lstat(root)).isSymbolicLink()) throw new Error('Package root is a symlink');
  const manifestPath = await containedFile(root, 'manifest.json');
  if ((await lstat(manifestPath)).size > 256 * 1024) throw new Error('Oversized manifest');
  const published = await readJson(manifestPath);
  if (Object.hasOwn(published, 'distribution'))
    throw new Error('Distribution metadata must remain outside the plugin package');
  const manifest = await validateManifest(published);
  for (const window of manifest.windows ?? []) await containedFile(root, window.component);
  const files = await inventory(root);
  const entries = new Map();
  for (const file of files) {
    if (file.endsWith('.qsb')) await validateShader(path.join(root, file), await loadContract());
    if (
      path.basename(file) === 'qmldir' &&
      /^\s*(optional\s+)?plugin\s+/m.test(await readFile(path.join(root, file), 'utf8'))
    )
      throw new Error('UI packages cannot load native QML plugins');
    if (file.endsWith('.mjs')) {
      const ast = parse(await readFile(path.join(root, file), 'utf8'), {
        ecmaVersion: 2016,
        sourceType: 'module',
      });
      entries.set(file, ast);
      for (const node of ast.body) {
        if (!node.source) continue;
        const specifier = node.source.value;
        if (specifier === 'echo:plugin-sdk') continue;
        if (!specifier.startsWith('./') && !specifier.startsWith('../'))
          throw new Error(`Unsupported runtime module: ${specifier}`);
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
        await containedFile(root, resolved);
        if (!resolved.endsWith('.mjs')) throw new Error(`ES module must use .mjs: ${specifier}`);
      }
    }
  }
  const entry = entries.get(manifest.entry);
  if (!entry) throw new Error('Entry module is missing');
  const exportsActivate = entry.body.some(
    (node) =>
      node.type === 'ExportNamedDeclaration' &&
      (node.declaration?.id?.name === 'activate' ||
        node.declaration?.declarations?.some((value) => value.id.name === 'activate') ||
        node.specifiers?.some((value) => value.exported.name === 'activate')),
  );
  if (!exportsActivate) throw new Error('Entry must export activate(context)');
  return manifest;
}

function typecheck(entry) {
  const program = ts.createProgram([entry, `${sdkRoot}index.d.ts`], {
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2016,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2016.d.ts'],
    types: [],
    allowJs: true,
    checkJs: true,
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length)
    throw new Error(
      ts.formatDiagnosticsWithColorAndContext(diagnostics, {
        getCurrentDirectory: () => process.cwd(),
        getCanonicalFileName: (name) => name,
        getNewLine: () => '\n',
      }),
    );
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export function buildVersion(manifest, config, version) {
  if (!Object.hasOwn(config, 'pendingVersion')) return version ?? manifest.version;
  const pending = config.pendingVersion;
  if (
    typeof pending !== 'string' ||
    !/^\d+\.\d+\.\d+$/.test(pending) ||
    !rangeContains('>' + manifest.version, pending)
  )
    throw Error('pendingVersion must be higher than the published version of ' + manifest.id);
  return version ?? pending;
}

export async function buildPackage(source, outputRoot, { version, target } = {}) {
  source = await realpath(source);
  const authored = await readJson(path.join(source, 'manifest.json'));
  const config = await readJson(path.join(source, 'plugin.config.json'));
  if (
    !config ||
    Object.keys(config).some(
      (key) =>
        ![
          'entry',
          'assets',
          'shaders',
          'modules',
          'pendingVersion',
          'pendingRequirements',
          'pendingChangelog',
          'platformHelper',
        ].includes(key),
    ) ||
    !Array.isArray(config.assets)
  )
    throw new Error('plugin.config.json requires entry, assets and optional shaders/modules');
  // The public manifest must keep matching the downloadable version until publication.
  if (Object.hasOwn(config, 'pendingChangelog')) authored.changelog = config.pendingChangelog;
  if (Object.hasOwn(config, 'pendingRequirements')) {
    const next = config.pendingRequirements;
    if (
      !next ||
      typeof next !== 'object' ||
      Array.isArray(next) ||
      Object.keys(next).some((key) => !['hostVersion', 'additionalFeatures'].includes(key))
    )
      throw new Error('pendingRequirements supports hostVersion and additionalFeatures');
    if (Object.hasOwn(next, 'hostVersion')) authored.requires.hostVersion = next.hostVersion;
    if (Object.hasOwn(next, 'additionalFeatures')) {
      if (!Array.isArray(next.additionalFeatures))
        throw new Error('additionalFeatures must be an array of SDK features');
      authored.requires.features = authored.requires.features.concat(next.additionalFeatures);
    }
  }
  // A published author manifest describes every variant. An archive describes only itself.
  if (Object.hasOwn(authored, 'distribution')) await validateManifest(authored);
  delete authored.distribution;
  if (Object.hasOwn(config, 'platformHelper')) {
    if (!helperTargets.includes(target) || !config.assets.includes('bin'))
      throw Error('Platform helper packages require a build target and bin assets');
    authored.requires.platforms = [target];
  }
  const manifest = await validateManifest({
    ...authored,
    version: buildVersion(authored, config, version),
  });
  const modules = config.modules ?? [];
  if (!Array.isArray(modules) || modules.length > 32)
    throw new Error('modules must contain at most 32 package-relative input paths');
  for (const module of modules) await containedFile(source, relativePath(module));
  if (relativePath(config.entry) === manifest.entry)
    throw new Error('Author entry must differ from the published entry');
  const entry = await containedFile(source, config.entry);
  if (!/\.(ts|js|mjs)$/.test(entry)) throw new Error('Author entry must be .ts/.js/.mjs');
  typecheck(entry);
  const result = await build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    outfile: 'entry.mjs',
    target: 'es2016',
    format: 'esm',
    platform: 'neutral',
    external: ['echo:plugin-sdk'],
    charset: 'utf8',
    legalComments: 'inline',
    logLevel: 'silent',
  });
  outputRoot = path.resolve(outputRoot);
  if (outputRoot === source || source.startsWith(`${outputRoot}${path.sep}`))
    throw new Error('Output cannot replace source tree');
  await mkdir(outputRoot, { recursive: true });
  outputRoot = await realpath(outputRoot);
  if (outputRoot === source || source.startsWith(`${outputRoot}${path.sep}`))
    throw new Error('Output cannot replace source tree');
  const platform = packageTarget(manifest);
  const destination = path.join(outputRoot, platform ? manifest.id + '-' + platform : manifest.id);
  if (await exists(destination)) {
    const marker = await readJson(path.join(destination, '.echo-build.json'));
    if (marker.id !== manifest.id)
      throw new Error('Refusing to replace a directory not produced by this builder');
  }
  const staging = await mkdtemp(path.join(outputRoot, '.staging-'));
  let backup;
  try {
    await mkdir(path.dirname(path.join(staging, manifest.entry)), { recursive: true });
    await writeFile(path.join(staging, manifest.entry), result.outputFiles[0].contents);
    await writeFile(path.join(staging, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    await writeFile(
      path.join(staging, '.echo-build.json'),
      `${JSON.stringify({ id: manifest.id, sdkVersion: (await loadContract()).sdkVersion })}\n`,
    );
    const copy = async (relative) => {
      const file = await containedFile(source, relative);
      const stat = await lstat(file);
      if (outputRoot === file || outputRoot.startsWith(`${file}${path.sep}`))
        throw new Error('Assets cannot contain the build output directory');
      if (stat.isDirectory())
        for (const name of await readdir(file)) await copy(`${relative}/${name}`);
      else if (stat.isFile()) {
        const target = path.join(staging, relative);
        if (await exists(target)) throw new Error(`Asset overwrites generated file: ${relative}`);
        if (stat.size > maximumBytes) throw new Error('Asset exceeds package limit');
        await mkdir(path.dirname(target), { recursive: true });
        let contents = await readFile(file);
        if (
          relative.endsWith('.mjs') &&
          modules.some((module) => relative === module || relative.startsWith(module + '/'))
        ) {
          const compiled = await transform(contents.toString('utf8'), {
            sourcefile: relative,
            target: 'es2016',
            format: 'esm',
            charset: 'utf8',
            legalComments: 'inline',
          });
          contents = compiled.code;
        }
        await writeFile(target, contents, { mode: 0o644 | (stat.mode & 0o111) });
      } else throw new Error(`Unsupported asset: ${relative}`);
    };
    for (const asset of config.assets) {
      await copy(relativePath(asset === 'bin' && target ? 'bin/' + target : asset));
    }
    await bakeShaders(
      source,
      staging,
      config.shaders,
      containedFile,
      relativePath,
      await loadContract(),
    );
    const nativeRoot = process.env.ECHO_NATIVE_SHADER_PACKS;
    if (nativeRoot) {
      const nativeBundle = path.resolve(nativeRoot, manifest.id);
      if (await exists(path.join(nativeBundle, 'index.json')))
        await applyNativeBundle(staging, nativeBundle, manifest.id);
    }
    if (Object.hasOwn(config, 'platformHelper'))
      await preparePlatformHelpers(staging, config.platformHelper, [target]);
    await validatePackage(staging);
    if (await exists(destination)) {
      backup = `${destination}.previous-${randomUUID()}`;
      await rename(destination, backup);
    }
    try {
      await rename(staging, destination);
    } catch (error) {
      if (backup) await rename(backup, destination);
      throw error;
    }
    if (backup) await rm(backup, { recursive: true, force: true });
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  return destination;
}

export async function buildPluginArchive(source, outputRoot, options) {
  const directory = await buildPackage(source, outputRoot, options);
  const manifest = await readJson(path.join(directory, 'manifest.json'));
  return packPluginArchive(directory, path.join(path.dirname(directory), packageName(manifest)));
}

export async function localPackages(root) {
  const config = await readJson(path.join(root, 'echo-plugin.build.json'));
  if (!Array.isArray(config.plugins) || config.plugins.length > 128)
    throw new Error('echo-plugin.build.json must explicitly list local plugin sources');
  const ids = new Set();
  const result = [];
  for (const relative of config.plugins) {
    const source = await containedFile(root, relative);
    const manifest = await validateManifest(await readJson(path.join(source, 'manifest.json')));
    if (ids.has(manifest.id)) throw new Error(`Duplicate local plugin ID: ${manifest.id}`);
    ids.add(manifest.id);
    result.push({ source, manifest });
  }
  return result;
}
export async function buildPluginArchives(source, output, options = {}) {
  const config = await readJson(path.join(source, 'plugin.config.json'));
  if (!Object.hasOwn(config, 'platformHelper'))
    return [await buildPluginArchive(source, output, options)];
  const directories = await readdir(path.join(source, 'bin'));
  if (
    directories.length !== helperTargets.length ||
    !helperTargets.every((t) => directories.includes(t))
  )
    throw Error('Expected all six platform helpers');
  const archives = [];
  for (const target of helperTargets)
    archives.push(await buildPluginArchive(source, output, { ...options, target }));
  return archives;
}
export async function buildIndex(root, localStages = new Map()) {
  const archives = [];
  for (const { source, manifest } of await localPackages(root))
    archives.push(
      ...(await buildPluginArchives(
        localStages.get(manifest.id) ?? source,
        path.join(root, 'dist'),
      )),
    );
  return archives.map((item) => item.file);
}
// Local official packages and remote curated entries are independent. Preparing
// a local package never requires another author's source or rewrites their entry.
export async function prepareIndex(root) {
  root = await realpath(root);
  const config = await readJson(path.join(root, 'echo-plugin.build.json'));
  const published = await readIndex(root, config.repository);
  const sources = await localPackages(root);
  const nativePlugins = config.nativeShaderPlugins ?? [];
  if (
    !Array.isArray(nativePlugins) ||
    new Set(nativePlugins).size !== nativePlugins.length ||
    nativePlugins.some((id) => !sources.some((source) => source.manifest.id === id))
  )
    throw new Error('nativeShaderPlugins must name unique local plugins');
  for (const id of nativePlugins) {
    if (
      !process.env.ECHO_NATIVE_SHADER_PACKS ||
      !(await exists(path.resolve(process.env.ECHO_NATIVE_SHADER_PACKS, id, 'index.json')))
    )
      throw new Error(
        `Release preparation requires the complete native shader bundle for ${id}; set ECHO_NATIVE_SHADER_PACKS`,
      );
  }
  const destinations = await buildIndex(root);
  const groups = new Map();
  for (const file of destinations) {
    const packaged = await validatePackage(file);
    const { artifact } = releaseLocation(config.repository, packaged);
    if (!groups.has(packaged.id)) groups.set(packaged.id, []);
    groups.get(packaged.id).push(await publicationEntry(file, { artifact }));
  }
  const publications = path.join(root, 'dist/publications');
  await mkdir(publications, { recursive: true });
  for (const { manifest, source } of sources) {
    const publication = combinePublications(groups.get(manifest.id));
    const entry = parseEntry({
      id: manifest.id,
      repo: config.repository,
      ref: config.ref ?? 'HEAD',
      path: path.relative(root, source).split(path.sep).join('/'),
    });
    const previous = published.plugins.findIndex((value) => value.id === entry.id);
    if (previous >= 0 && published.plugins[previous].repository !== entry.repository)
      throw new Error(`Local package conflicts with a curated author: ${entry.id}`);
    const portable = { id: entry.id, path: entry.path };
    if (entry.ref && entry.ref !== 'HEAD') portable.ref = entry.ref;
    if (previous >= 0) published.original.plugins[previous] = portable;
    else published.original.plugins.push(portable);

    // Candidate metadata stays beside local outputs until the asset is published.
    const manifestFile = path.join(publications, `${manifest.id}.json`);
    const pending = `${manifestFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(pending, `${JSON.stringify(publication, null, 2)}\n`);
      await rename(pending, manifestFile);
    } finally {
      await rm(pending, { force: true });
    }
  }
  await writeFile(
    path.join(root, 'echo-plugins.json'),
    `${JSON.stringify(published.original, null, 2)}\n`,
  );
  return destinations;
}
