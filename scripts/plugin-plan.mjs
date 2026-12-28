// Plan from the requested release set, never from a diff against a mutable branch.
import path from 'node:path';
import { existsSync } from 'node:fs';
import {
  localPackages,
  validateManifest,
  buildPluginArchives,
  buildVersion,
} from '../packages/tools/packages.mjs';
import { readJson, rangeContains } from '../packages/tools/contract.mjs';

export async function planPlugins(root, versions, full = false) {
  if (
    !versions ||
    typeof versions !== 'object' ||
    Array.isArray(versions) ||
    Object.keys(versions).length > 128
  )
    throw Error('Publication requires an explicit plugin/version map');
  const sources = await localPackages(root);
  const config = await readJson(path.join(root, 'echo-plugin.build.json'));
  const { nativeShaderPlugins = [] } = config;
  if (
    !Array.isArray(nativeShaderPlugins) ||
    new Set(nativeShaderPlugins).size !== nativeShaderPlugins.length ||
    nativeShaderPlugins.some((id) => !sources.some(({ manifest }) => manifest.id === id))
  )
    throw Error('nativeShaderPlugins must name unique local plugins');
  for (const [id, version] of Object.entries(versions)) {
    const source = sources.find((value) => value.manifest.id === id);
    if (!source) throw Error(`Not a local official plugin: ${id}`);
    await validateManifest({ ...source.manifest, version });
    if (!rangeContains(`>=${source.manifest.version}`, version))
      throw Error(`Publication cannot downgrade ${id}`);
  }
  full ||= Object.keys(versions).length === 0;
  const targets = [];
  for (const { source, manifest } of sources) {
    const selected = Object.hasOwn(versions, manifest.id);
    if (!full && !selected) continue;
    const build = await readJson(path.join(source, 'plugin.config.json'));
    const native = nativeShaderPlugins.includes(manifest.id);
    targets.push({
      id: manifest.id,
      source,
      version: buildVersion(manifest, build, selected ? versions[manifest.id] : undefined),
      native,
      selected,
      qt: native || !!build.shaders?.length,
    });
  }
  const native = targets.some((target) => target.native);
  return {
    sources,
    config,
    full,
    targets,
    native,
    qt: full || targets.some((target) => target.qt),
    platforms: full || native ? ['ubuntu-22.04', 'macos-15', 'windows-2022'] : ['ubuntu-22.04'],
  };
}

export async function buildTarget(target, output) {
  if (target.native) {
    const packs = process.env.ECHO_NATIVE_SHADER_PACKS;
    if (!packs || !existsSync(path.join(packs, target.id, 'index.json')))
      throw Error(`Publication requires the complete native shader bundle for ${target.id}`);
  }
  return buildPluginArchives(target.source, output, { version: target.version });
}
