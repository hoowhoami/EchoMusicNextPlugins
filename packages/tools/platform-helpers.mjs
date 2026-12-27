import path from 'node:path';
import { chmod, readFile, readdir } from 'node:fs/promises';

// Read the executable header rather than trusting the runner label or file extension.
export function helperTarget(bytes) {
  if (bytes.length < 64) return;
  if (bytes.readUInt32LE(0) === 0xfeedfacf && bytes.readUInt32LE(12) === 2)
    return { 0x1000007: 'macos-x64', 0x100000c: 'macos-arm64' }[bytes.readUInt32LE(4)];
  if (bytes.readUInt32BE(0) === 0x7f454c46 && bytes[4] === 2 && bytes[5] === 1)
    return { 62: 'linux-x64', 183: 'linux-arm64' }[bytes.readUInt16LE(18)];
  if (bytes.readUInt16LE(0) === 0x5a4d) {
    const offset = bytes.readUInt32LE(60);
    if (offset + 6 <= bytes.length && bytes.readUInt32LE(offset) === 0x4550)
      return { 0x8664: 'windows-x64', 0xaa64: 'windows-arm64' }[bytes.readUInt16LE(offset + 4)];
  }
}

export const helperTargets = ['linux', 'macos', 'windows'].flatMap((os) => [
  os + '-arm64',
  os + '-x64',
]);
export function packageTarget(manifest) {
  const platforms = manifest.requires?.platforms;
  return platforms?.length === 1 && helperTargets.includes(platforms[0]) ? platforms[0] : undefined;
}
export function packageName(manifest) {
  const target = packageTarget(manifest);
  return manifest.id + '-' + manifest.version + (target ? '-' + target : '') + '.echomod';
}
export async function preparePlatformHelpers(staging, name, targets = helperTargets) {
  if (
    typeof name !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(name) ||
    /\.exe$/i.test(name)
  )
    throw Error('Invalid platform helper name');
  const bin = path.join(staging, 'bin');

  const entries = await readdir(bin);
  if (entries.length !== targets.length || !targets.every((target) => entries.includes(target)))
    throw Error(
      targets.length === 6 ? 'Expected all six platform helpers' : 'Unexpected platform helper set',
    );
  for (const target of targets) {
    const directory = path.join(bin, target);
    const filename = name + (target.startsWith('windows-') ? '.exe' : '');
    const files = await readdir(directory);
    if (files.length !== 1 || files[0] !== filename)
      throw Error('Unexpected helper files for ' + target);
    const file = path.join(directory, filename);
    if (helperTarget(await readFile(file)) !== target)
      throw Error('Incorrect helper for ' + target);
    // Actions artifacts do not preserve Unix executable bits.
    await chmod(file, 0o755);
  }
}
