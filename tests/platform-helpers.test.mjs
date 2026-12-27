import { writeHelpers } from './helper-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { preparePlatformHelpers } from '../packages/tools/platform-helpers.mjs';

test('platform helper staging rejects incomplete, mismatched and unexpected binaries', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'echo-helpers-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bin = path.join(root, 'bin');
  await writeHelpers(root, 'probe', () =>
    assert.rejects(preparePlatformHelpers(root, 'probe'), /six platform/),
  );
  await preparePlatformHelpers(root, 'probe');
  const file = path.join(bin, 'linux-arm64', 'probe');
  if (process.platform !== 'win32') assert.ok((await stat(file)).mode & 0o111);
  await writeFile(file + '.bak', '');
  await assert.rejects(preparePlatformHelpers(root, 'probe'), /Unexpected helper/);
  await rm(file + '.bak');
  await writeFile(file, Buffer.alloc(64));
  await assert.rejects(preparePlatformHelpers(root, 'probe'), /Incorrect helper/);
});
