import type { EchoPluginContext } from 'echo:plugin-sdk';

export function activate(ctx: EchoPluginContext) {
  const theme = ctx.theme.registerTheme({
    id: 'glass',
    title: '液态玻璃',
    description: '沿用 Echo 背景，控件随滚动折射。',
    type: 'default',
    extends: 'echo',
    material: { style: 'liquidGlass' },
  });
  if (!theme) throw new Error(ctx.theme.errorMessage);
}
