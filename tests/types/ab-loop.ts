import type { AbLoopRange, AbLoopSnapshot, EchoPluginContext, QtSignal } from 'echo:plugin-sdk';

export function abLoop(ctx: EchoPluginContext) {
  const player = ctx.player;
  const loop: AbLoopSnapshot = player.abLoop;
  const signal: QtSignal = player.abLoopChanged;
  const range: AbLoopRange = { startMs: 0, endMs: 3200, enabled: true, revision: player.revision };
  player.setAbLoop(range);
  player.control('abLoop', range);
  player
    .on('ab-test', 'abloopchange', (state) => {
      const active: boolean = state.abLoop.enabled;
      void active;
    })
    ?.dispose();
  void [signal, loop.available, loop.startMs, loop.endMs];
  // @ts-expect-error Loop state is owned by the player.
  player.abLoop.enabled = false;
  // @ts-expect-error Both endpoints are required.
  player.setAbLoop({ startMs: 0, enabled: false });
  // @ts-expect-error Numeric strings are not accepted.
  player.control('abLoop', { ...range, endMs: '3200' });
}
