import { awaitOperation, type EchoPluginContext } from 'echo:plugin-sdk';
declare const c: EchoPluginContext;
async function useHost() {
  const page = await awaitOperation(
    c.ui.navigation.navigate({ name: 'search', query: { q: 'Echo', tab: 'song' } }),
  );
  if (c.ui.navigation.available().includes('song-comments')) {
    await awaitOperation(
      c.ui.navigation.navigate({
        name: 'song-comments',
        resourceId: '123',
        query: { type: 'music', mixSongId: '123' },
      }),
    );
  }
  const canBack: boolean = page.canGoBack;
  const network = await awaitOperation(
    c.settings.update('network', {
      githubProxyUrl: 'https://mirror.example',
      apiTimeoutSeconds: 10,
      playerTimeoutSeconds: 60,
      playerUserAgent: '',
    }),
  );
  const address: string = network.githubProxyUrl;
  const networkWatch = await awaitOperation(
    c.settings.observe('network', 'network', (values) => {
      const seconds: number = values.apiTimeoutSeconds;
      void seconds;
    }),
  );
  networkWatch.dispose();
  // @ts-expect-error no proxy credentials through settings
  c.settings.update('network', { proxyPassword: 'secret' });
  // @ts-expect-error snapshots are readonly
  network.githubProxyUrl = '';
  void address;
  const lyrics = await awaitOperation(c.settings.read('lyrics'));
  const showLyrics: boolean = lyrics.playerBarLyrics;
  const controls = await awaitOperation(
    c.settings.observe('controls', 'lyrics', (values) => {
      const snap: boolean = values.snapToLyric;
      const model = c.player.lyrics;
      const index: number = snap ? model.snapIndexAt(2500, c.player.durationMs) : -1;
      const target: number = c.lyrics.model.singingStartAt(index);
      if (showLyrics && index >= 0) void model.row(index);
      void target;
    }),
  );
  controls.dispose();
  const spacing = await awaitOperation(c.settings.read('lyrics.cover'));
  await awaitOperation(
    c.settings.update('lyrics.simple', { lineSpacingScale: spacing.lineSpacingScale }),
  );
  const spacingWatch = await awaitOperation(
    c.settings.observe('spacing', 'lyrics.portrait', (values) => {
      const gap: number = values.secondarySpacingScale;
      void gap;
    }),
  );
  spacingWatch.dispose();
  // @ts-expect-error spacing values are numeric multipliers
  c.settings.update('lyrics.cover', { secondarySpacingScale: '75%' });
  const full = await awaitOperation(
    c.settings.update('lyrics.fullCover', {
      fontScale: 1.2,
      fontWeight: 700,
      lineSpacingScale: 0.8,
      secondarySpacingScale: 1.1,
    }),
  );
  c.settings.update('lyrics.ktv', { fontWeight: full.fontWeight });
  c.settings.update('lyrics.photoWall', { fontScale: full.fontScale });
  const colors = await awaitOperation(
    c.settings.update('lyrics.fullCover', {
      textColor: '#66ccff',
      useCoverColor: false,
      secondaryTextColor: '',
      secondaryUseCoverColor: true,
      enableSpring: false,
      enableScale: true,
      highRefreshRate: true,
      wordFadeWidth: 0.3,
    }),
  );
  c.settings.update('lyrics.photoWall', {
    enableBlur: colors.enableBlur,
    alignPosition: colors.alignPosition,
  });
  c.settings.observe('colors', 'lyrics.simple', (v) => {
    c.settings.update('lyrics.portrait', {
      unplayedTextColor: v.unplayedTextColor,
      hidePassedLines: v.hidePassedLines,
    });
  });
  const duet = await awaitOperation(c.settings.read('lyrics.ktv'));
  c.settings.update('lyrics.ktv', { wordFadeWidth: duet.wordFadeWidth, highRefreshRate: true });
  // @ts-expect-error KTV has no scrolling list
  c.settings.update('lyrics.ktv', { enableSpring: true });
  // @ts-expect-error KTV has no scroll anchor
  void duet.alignPosition;
  // @ts-expect-error a color is a string
  c.settings.update('lyrics.cover', { secondaryTextColor: 123 });
  // @ts-expect-error skin weights use multiples of 100
  c.settings.update('lyrics.fullCover', { fontWeight: 550 });
  // @ts-expect-error unknown skins do not expose native typography
  c.settings.read('lyrics.custom');
  // @ts-expect-error spacing snapshots are readonly
  spacing.lineSpacingScale = 2;
  c.settings.update('lyrics', { fontScale: 1.2 });
  // @ts-expect-error the switch is owned by the host
  c.settings.update('lyrics', { snapToLyric: true });
  // @ts-expect-error mixing writable and read-only keys is invalid
  c.settings.update('lyrics', { fontScale: 1.2, playerBarLyrics: true });
  // @ts-expect-error do not write a whole snapshot back to the host
  c.settings.update('lyrics', lyrics);
  // @ts-expect-error only lyrics have sentence timing
  c.player.queue.snapIndexAt(2500, 20000);
  const prefs = await awaitOperation(c.settings.read('playback'));
  const fade: number = prefs.volumeFadeMs;
  const compatibility: true = prefs.compatibilityMode;
  await awaitOperation(
    c.settings.update('playback', { defaultMvQuality: 'fhd', volumeFadeMs: 250 }),
  );
  // @ts-expect-error fixed host policy cannot be changed
  c.settings.update('playback', { compatibilityMode: false });
  // @ts-expect-error only the supported MV quality keys are accepted
  c.settings.update('playback', { defaultMvQuality: '4k' });
  // @ts-expect-error automatic MV quality was removed
  c.settings.update('playback', { defaultMvQuality: 'auto' });
  void compatibility;
  await awaitOperation(c.settings.update('mini', { fontWeight: 780, alwaysOnTop: true }));
  const observer = await awaitOperation(
    c.settings.observe('playback', 'playback', (state) => {
      const n: number = state.autoNextDelaySeconds;
      void n;
    }),
  );
  observer.dispose();
  const fallback = await awaitOperation(
    c.ui.cover.setFallback(
      'icon',
      (context) =>
        context.scope === 'mini'
          ? c.cover.createThemedIconCoverUrl({
              icon: { body: '<path d="M3 3h18v18H3z"/>' },
              color: context.accentColor,
            })
          : undefined,
      20,
    ),
  );
  fallback.dispose();
  const action = c.ui.registerPlayerbarActionDefinition('main', {
    title: 'Search',
    icon: 'search',
    defaultPlacement: 'right',
    trigger: 'hover',
    badge: () => 3,
    disabled: () => !c.active,
    onClick: async () => {
      await awaitOperation(c.ui.navigation.navigate({ name: 'themes' }));
    },
  });
  action?.update({ tooltip: 'Open themes', badge: 'New' });
  action?.cancel();
  action?.refresh();
  action?.dispose();
  // @ts-expect-error no private host routes
  c.ui.navigation.navigate({ name: 'login-internal' });
  // @ts-expect-error navigation query values are strings
  c.ui.navigation.navigate({ name: 'search', query: { q: 1 } });
  // @ts-expect-error finite settings domains
  c.settings.read('credentials');
  // @ts-expect-error fields belong to the selected domain
  c.settings.update('playback', { alwaysOnTop: true });
  // @ts-expect-error settings snapshots are readonly
  prefs.autoNext = true;
  // @ts-expect-error legal acceptance cannot be changed by a plugin
  c.settings.update('shell', { userAgreementAccepted: true });
  c.ui.registerTitlebarActionDefinition('bad', {
    title: 'bad',
    icon: 'music',
    // @ts-expect-error titlebar cannot use player placement
    defaultPlacement: 'left',
    onClick() {},
  });
  // @ts-expect-error fallback callbacks are synchronous
  c.cover.setFallback('bad', async () => 'https://example.com/cover.png');
  // @ts-expect-error layout defaults are not dynamic patches
  action?.update({ order: 2 });
  return { canBack, fade };
}
void useHost;
