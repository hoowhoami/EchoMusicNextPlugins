import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { localPackages } from '../packages/tools/packages.mjs';
import {
  publicationEntry,
  parsePublication,
  parseEntry,
  releaseLocation,
} from '../packages/tools/index.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('local publication metadata uses immutable Releases or a matching pending Git migration snapshot', async () => {
  for (const { source } of await localPackages(root)) {
    const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
    const artifact = manifest.distribution.artifact;
    parsePublication(
      manifest,
      parseEntry({ id: manifest.id, repo: 'https://github.com/hoowhoami/EchoMusicNextPlugins' }),
    );
    if (artifact.startsWith('https:')) {
      assert.equal(
        artifact,
        releaseLocation('https://github.com/hoowhoami/EchoMusicNextPlugins', manifest).artifact,
      );
      continue; // Full remote bytes are verified by check:published, not an offline build.
    }
    assert.equal(artifact, `artifacts/${manifest.id}-${manifest.version}.echomod`);
    const published = await publicationEntry(path.join(root, artifact), { artifact });
    assert.deepEqual(
      published,
      manifest,
      `${manifest.id}: publish the matching archive and author manifest together`,
    );
  }
});
