import { awaitOperation, type EchoPluginContext, type InstalledPlugin } from 'echo:plugin-sdk';

export async function manage(ctx: EchoPluginContext) {
  const api = ctx.pluginManagement;
  const plugins = await awaitOperation(api.list());
  const subscription = await awaitOperation(
    api.observe('panel', (rows) => {
      const states: readonly InstalledPlugin['state'][] = rows.map((row) => row.state);
      void states;
      // @ts-expect-error Only the host owns runtime state.
      rows[0].enabled = false;
      // @ts-expect-error Installation paths are private.
      void rows[0].path;
    }),
  );
  const target = plugins.find((row) => row.canToggle);
  if (target && ctx.permissions.granted('pluginsRead')) {
    const saved: InstalledPlugin = await awaitOperation(
      api.setEnabled(target.installationId, !target.enabled),
    );
    void saved;
  }
  subscription.dispose();
  // @ts-expect-error A string must never coerce to true.
  api.setEnabled('target', 'false');
  // @ts-expect-error Dependency services do not grant installation control.
  ctx.plugins.setEnabled('target', false);
  // @ts-expect-error No uninstall access.
  api.uninstall('target');
}
