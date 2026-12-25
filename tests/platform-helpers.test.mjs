import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { preparePlatformHelpers } from '../packages/tools/platform-helpers.mjs';

test('platform helper staging rejects incomplete, mismatched and unexpected binaries', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'echo-helpers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  for (const [i, arch] of ['x64', 'arm64'].entries()) {
    const elf = Buffer.alloc(128);
    elf.writeUInt32BE(0x7f454c46);
    elf[4] = 2;
    elf[5] = 1;
    elf.writeUInt16LE([62, 183][i], 18);
    const pe = Buffer.alloc(128);
    pe.write('MZ');
    pe.writeUInt32LE(64, 60);
    pe.write('PE', 64);
    pe.writeUInt16LE([0x8664, 0xaa64][i], 68);
    const macho = Buffer.alloc(128);
    macho.writeUInt32LE(0xfeedfacf);
    macho.writeUInt32LE([0x1000007, 0x100000c][i], 4);
    macho.writeUInt32LE(2, 12);
    for (const [os, bytes] of Object.entries({ windows: pe, macos: macho, linux: elf })) {
      const dir = path.join(bin, os + '-' + arch);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, os === 'windows' ? 'probe.exe' : 'probe'), bytes);
    }
    if (!i) await assert.rejects(preparePlatformHelpers(root, 'probe'), /six platform/);
  }
  await preparePlatformHelpers(root, 'probe');
  const file = path.join(bin, 'linux-arm64', 'probe');
  if (process.platform !== 'win32') assert.ok((await stat(file)).mode & 0o111);
  await writeFile(file + '.bak', '');
  await assert.rejects(preparePlatformHelpers(root, 'probe'), /Unexpected helper/);
  await rm(file + '.bak');
  await writeFile(file, Buffer.alloc(64));
  await assert.rejects(preparePlatformHelpers(root, 'probe'), /Incorrect helper/);
});
