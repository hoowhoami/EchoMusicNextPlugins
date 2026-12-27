import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { repository, downloadPublication } from '../packages/tools/index.mjs';

const limit = 128 * 1024 * 1024;
export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Credentials are used only for the GitHub API and its asset upload endpoint.
// Public downloads deliberately use the same anonymous HTTPS path as the host.
export class GitHubPluginReleases {
  constructor(repo, { token = process.env.GH_TOKEN, fetcher = fetch } = {}) {
    this.repo = repository(repo);
    this.token = token;
    this.fetcher = fetcher;
  }

  async request(route, { method = 'GET', body, missing = false, binary = false } = {}) {
    if (!this.token) throw Error('GitHub Releases publication requires GH_TOKEN');
    const url = new URL(route, 'https://api.github.com');
    if (
      !['api.github.com', 'uploads.github.com'].includes(url.hostname) ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port
    )
      throw Error('Unexpected GitHub API endpoint');
    const response = await this.fetcher(url.href, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(120000),
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body === undefined
          ? {}
          : { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }),
      },
      ...(body === undefined ? {} : { body: binary ? body : JSON.stringify(body) }),
    });
    if (missing && response.status === 404) {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw Error(`GitHub Releases ${method} ${url.pathname}: HTTP ${response.status}`);
    }
    return response.status === 204 ? undefined : response.json();
  }

  async inspect(item, group = [item]) {
    const base = `/repos/${this.repo}`;
    const release = await this.request(`${base}/releases/tags/${encodeURIComponent(item.tag)}`, {
      missing: true,
    });
    if (!release) {
      // Never reuse an unrelated tag when recovering a failed draft creation.
      let ref = await this.request(`${base}/git/ref/tags/${encodeURIComponent(item.tag)}`, {
        missing: true,
      });
      for (let depth = 0; ref?.object?.type === 'tag' && depth < 8; depth++)
        ref = await this.request(`${base}/git/tags/${ref.object.sha}`);
      if (ref && (ref.object?.type !== 'commit' || ref.object.sha !== item.commit))
        throw Error(`Release tag already targets another commit: ${item.tag}`);
      return undefined;
    }
    if (release.tag_name !== item.tag) throw Error(`Release tag differs: ${item.tag}`);
    const assets = [];
    for (let page = 1; ; page++) {
      const entries = await this.request(
        `${base}/releases/${release.id}/assets?per_page=100&page=${page}`,
      );
      assets.push(...entries);
      if (entries.length < 100) break;
      if (page >= 10) throw Error(`Too many release assets: ${item.tag}`);
    }
    return { release, matches: group.map((file) => this.matchAsset(file, release, assets)) };
  }

  matchAsset(item, release, assets) {
    const matching = assets.filter((value) => value.name === item.name);
    if (matching.length > 1) throw Error(`Duplicate release asset: ${item.name}`);
    const asset = matching[0];
    // A failed upload may leave GitHub's empty starter object in our draft.
    if (release.draft && asset?.state === 'starter' && asset.size === 0)
      return { incompleteAsset: asset };
    if (asset) {
      if (
        asset.state !== 'uploaded' ||
        asset.size !== item.size ||
        asset.digest !== `sha256:${item.sha256}`
      )
        throw Error(`Published package ${item.name} differs; choose a new version`);
    } else if (!release.draft) {
      throw Error(`Published release is missing its package: ${item.tag}`);
    }
    return { asset };
  }

  async publish(group, inspected) {
    const [item] = group;
    const base = `/repos/${this.repo}`;
    let { release } = inspected ?? {};
    if (!release) {
      release = await this.request(`${base}/releases`, {
        method: 'POST',
        body: {
          tag_name: item.tag,
          target_commitish: item.commit,
          name: `${item.id} ${item.version}`,
          body: `Plugin package from source commit ${item.commit}.\n\nSHA-256:\n${group.map((file) => file.name + ' ' + file.sha256).join('\n\n')}`,
          draft: true,
          prerelease: item.version.split('+')[0].includes('-'),
          make_latest: 'false',
        },
      });
    }
    for (const [i, file] of group.entries())
      await this.upload(file, release, inspected?.matches[i]);
    if (release.draft)
      await this.request(`${base}/releases/${release.id}`, {
        method: 'PATCH',
        body: { draft: false, make_latest: 'false' },
      });
    for (const file of group) await this.verify(file);
  }

  async upload(item, release, { asset, incompleteAsset } = {}) {
    const base = `/repos/${this.repo}`;
    if (incompleteAsset)
      await this.request(`${base}/releases/assets/${incompleteAsset.id}`, { method: 'DELETE' });
    if (!asset) {
      const upload = new URL(release.upload_url.split('{')[0]);
      if (
        upload.origin !== 'https://uploads.github.com' ||
        upload.pathname.toLowerCase() !== `/repos/${this.repo}/releases/${release.id}/assets`
      )
        throw Error('Unexpected release asset upload endpoint');
      upload.searchParams.set('name', item.name);
      asset = await this.request(upload.href, {
        method: 'POST',
        body: await readFile(item.file),
        binary: true,
      });
      if (
        asset.name !== item.name ||
        asset.state !== 'uploaded' ||
        asset.size !== item.size ||
        asset.digest !== `sha256:${item.sha256}`
      )
        throw Error(`Uploaded release asset verification failed: ${item.name}`);
    }
  }

  async verify(item) {
    const bytes = await downloadPublication(item.artifact, limit, this.fetcher);
    if (bytes.length !== item.size || digest(bytes) !== item.sha256)
      throw Error(`Release download checksum mismatch: ${item.name}`);
  }
}
