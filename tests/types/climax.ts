import type { EchoPluginContext, QtSignal } from 'echo:plugin-sdk';

export function climaxBridge(ctx: EchoPluginContext) {
  const count: number = ctx.player.climax.count;
  const changed: QtSignal = ctx.player.climax.changed;
  const row = ctx.player.climax.row(0);
  ctx.player
    .on(
      'climax',
      'climaxchange',
      (state) => {
        const duration: number = state.durationMs;
        void duration;
      },
      true,
    )
    ?.dispose();
  void [count, changed, row.start, row.end];
  // @ts-expect-error Host markers are read only.
  ctx.player.climax.count = 1;
  // @ts-expect-error Host normalization is not exposed.
  ctx.player.climax.setDuration(1000);
}
