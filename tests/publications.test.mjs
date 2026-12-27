import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { localPackages } from '../packages/tools/packages.mjs';
import {
  publicationEntry,
  parsePublications,
  parseEntry,
  readIndex,
  releaseLocation,
} from '../packages/tools/index.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('published local packages have an official locator and published metadata matches its release', async () => {
  const index = await readIndex(root);
  for (const { source } of await localPackages(root)) {
    const manifest = JSON.parse(await readFile(path.join(source, 'manifest.json'), 'utf8'));
    const entry = index.plugins.find((item) => item.id === manifest.id);
    if (!entry && !Object.hasOwn(manifest, 'distribution')) continue; // Unlisted until first release.
    assert.equal(entry?.repository, index.sourceRepository);
    assert.equal(path.resolve(root, entry.path), source);
    if (!Object.hasOwn(manifest, 'distribution')) continue; // First release pending.
    const entries = parsePublications(
      manifest,
      parseEntry({ id: manifest.id, repo: 'https://github.com/hoowhoami/EchoMusicNextPlugins' }),
    );
    for (const { artifact, manifest: packaged } of entries) {
      if (artifact.startsWith('https:')) {
        assert.equal(
          artifact,
          releaseLocation('https://github.com/hoowhoami/EchoMusicNextPlugins', packaged).artifact,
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
  }
});
