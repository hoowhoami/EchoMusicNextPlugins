import type { EchoPluginContext, EchoPluginRegistration } from 'echo:plugin-sdk';

export function touchpad(ctx: EchoPluginContext, onError: (reason: string) => void) {
  const pad = ctx.input.touchpad;
  if (!pad.getStatus().available) return;
  const raw: EchoPluginRegistration | null = pad.subscribe(
    ({ contacts, widthMm }) => {
      const fingers = contacts.filter((p) => p.tip && p.confident);
      const x = fingers.map((p) => p.x * (widthMm ?? 100));
      void x;
      // @ts-expect-error A frame is an immutable snapshot.
      contacts.pop();
    },
    { onError },
  );
  const gesture = pad.subscribeGesture(
    (event) => {
      const phase: 'begin' | 'update' | 'end' | 'cancel' = event.phase;
      const delta: number[] = [event.dx, event.dy, event.scale];
      void [phase, delta];
      // @ts-expect-error Gesture subscriptions do not expose raw contacts.
      event.contacts;
    },
    { onError },
  );
  return () => {
    raw?.dispose();
    gesture?.dispose();
  };
}
