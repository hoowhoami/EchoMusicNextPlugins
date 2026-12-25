import { awaitOperation, type EchoPluginContext } from 'echo:plugin-sdk';

// Ordinary values and data files are portable. Only the installation's private
// cache is device-local and removed even when uninstall keeps preferences.
export function sessionStore(ctx: EchoPluginContext) {
  const { userId, revision } = ctx.kugou.account;
  const path = 'login-' + ctx.installationId + '-' + userId + '.json';
  function checkScope() {
    if (
      !ctx.active ||
      ctx.kugou.account.revision !== revision ||
      ctx.kugou.account.userId !== userId
    )
      throw new Error('Stale account');
  }
  function file() {
    return awaitOperation(ctx.files.privateDirectory('cache')).then(({ file: root }) =>
      awaitOperation(ctx.files.listFiles(root, { kind: 'file', limit: 5000 })).then(
        ({ entries, truncated }) => {
          checkScope();
          const present = entries.some((entry) => entry.name === path);
          if (!present && truncated) throw new Error('Incomplete directory listing');
          return { ref: { ...root, path }, present };
        },
      ),
    );
  }
  // Serialize renewal writes and logout. A pending save must never resurrect
  // a deleted login.
  let pending = Promise.resolve();
  function enqueue(task: () => Promise<void>) {
    const job = pending.then(() => {
      checkScope();
      return task();
    });
    pending = job.catch(() => {});
    return job;
  }
  return {
    load() {
      return file().then(({ ref, present }) => {
        if (!present) return undefined;
        return awaitOperation(ctx.files.readText(ref, { maxBytes: 65536 })).then(
          ({ text, truncated }) => {
            if (truncated) throw new Error('Invalid session');
            const saved = JSON.parse(text);
            if (
              !saved ||
              typeof saved.text !== 'string' ||
              !saved.text ||
              saved.text.length > 16384
            )
              throw new Error('Invalid session');
            return { text: saved.text as string, windows: saved.windows === true };
          },
        );
      });
    },
    save(text: string, windows: boolean) {
      return enqueue(() =>
        file().then(({ ref, present }) => {
          const data = JSON.stringify({ text, windows });
          if (!text || data.length > 16384) throw new Error('Invalid session');
          return awaitOperation(
            ctx.files.writeText(ref, data, { conflict: present ? 'replace' : 'fail' }),
          ).then(() => {});
        }),
      );
    },
    clear() {
      return enqueue(() =>
        file().then(({ ref, present }) => {
          if (present) return awaitOperation(ctx.files.deleteFile(ref)).then(() => {});
        }),
      );
    },
  };
}
