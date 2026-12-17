import {
  awaitOperation,
  type EchoPluginContext,
  type FileReference,
  type LyricResolverContext,
  type LyricCandidate,
} from 'echo:plugin-sdk';

export function registerLocalLyrics(ctx: EchoPluginContext, directory: FileReference) {
  const stem = ({ track }: LyricResolverContext) => track.artist + ' - ' + track.title;
  return ctx.lyrics.registerCandidateProvider('local', {
    source: '本地歌词',
    automatic: false,
    async list(context) {
      if (!context.track.artist || !context.track.title) return [];
      const op = ctx.files.listFiles(directory, { kind: 'file', depth: 0, limit: 5000 });
      context.request.track(op);
      const { entries } = await awaitOperation(op);
      const rows = [];
      for (const id of ['lrc', 'yrc']) {
        const title = stem(context) + '.' + id;
        if (entries.some((file) => file.name === title))
          rows.push({ id, title, wordTimed: id === 'yrc' });
      }
      return rows;
    },
    async load(context) {
      const id = context.candidateId;
      if (id !== 'lrc' && id !== 'yrc') return null;
      const op = ctx.files.readText({ ...directory, path: stem(context) + '.' + id });
      context.request.track(op);
      const { text, truncated } = await awaitOperation(op);
      return truncated ? null : { format: id, content: text };
    },
  });
}
function negativeTests(ctx: EchoPluginContext) {
  // @ts-expect-error Catalog metadata must not contain lyrics.
  const invalid: LyricCandidate = { id: 'x', title: 'x', content: 'text' };
  // @ts-expect-error A provider must implement deferred loading.
  ctx.lyrics.registerCandidateProvider('incomplete', { source: 'local', list: () => [] });
  ctx.lyrics.registerCandidateProvider('bad', {
    source: 'x',
    list: () => [],
    // @ts-expect-error Loading one candidate returns a document, not a path.
    load: () => '/a.lrc',
  });
  return invalid;
}
