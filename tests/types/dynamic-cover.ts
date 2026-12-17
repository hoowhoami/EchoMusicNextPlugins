import {
  awaitOperation,
  type EchoPluginContext,
  type EchoPluginDynamicCover,
  type EchoPluginViewContext,
} from 'echo:plugin-sdk';

export async function checkDynamicCover(
  ctx: EchoPluginContext,
  page: EchoPluginViewContext,
  item: EchoPluginDynamicCover,
) {
  item.view = page;
  item.radius = 18;
  const ready: boolean = item.ready;
  // @ts-expect-error A decoder owns first-frame readiness.
  item.ready = false;
  // @ts-expect-error The component does not expose a signed media URL.
  void item.source;
  // @ts-expect-error Only presentation contexts own a surface.
  item.view = ctx;
  const track = page.player.snapshot.track;
  const result = await awaitOperation(
    ctx.kugou.request('albumDynamicCover', { albumAudioId: track.songId, albumId: track.albumId }),
  );
  return ready && result !== null && result.urls.length > 0;
}
