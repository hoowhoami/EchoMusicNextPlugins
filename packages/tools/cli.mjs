#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readJson } from './contract.mjs';
import { checkBindings, checkHost } from './contract.mjs';
import { readIndex, indexEntry, publicationEntry, checkPublished } from './index.mjs';
import {
  buildPackage,
  buildPluginArchive,
  buildIndex,
  localPackages,
  validatePackage,
  validateHostPlatform,
  prepareIndex,
} from './packages.mjs';

const usage = `echo-plugin build <source> [--out <directory>]
echo-plugin validate <built-package>
echo-plugin index-entry <package.echomod> --repo <github-url> [--ref <branch>] [--path <plugin-directory>]
echo-plugin publish-manifest <package.echomod> --artifact <path-or-https-url> [--out <manifest.json>]
echo-plugin build-index [--root <repository>]
echo-plugin prepare-index [--root <repository>]
echo-plugin check-published [--root <repository>] [--repo <github-url>] [--scope all|official|third-party]
echo-plugin check-index [--root <repository>]
echo-plugin check-sdk [--host <executable>]
echo-plugin sdk-sync --host <executable>
echo-plugin test-host [package.echomod] --host <executable> [--runtime-test <executable>] [--suite all|ui|startup|favorites|websocket|ab-loop|climax|dynamic-cover|appearance|management|lyrics|sharing|dialogs|graphics|touchpad] [--root <repository>]`;

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      host: { type: 'string' },
      out: { type: 'string' },
      root: { type: 'string' },
      repo: { type: 'string' },
      ref: { type: 'string' },
      path: { type: 'string' },
      artifact: { type: 'string' },
      'runtime-test': { type: 'string' },
      suite: { type: 'string' },
      scope: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  const [command, input, ...extra] = positionals;
  if (extra.length) throw new Error('Unexpected positional arguments');
  const root = path.resolve(values.root ?? '.');
  if (values.help) console.info(usage);
  else if (command === 'build' && input)
    console.info(
      (await buildPluginArchive(path.resolve(input), values.out ?? path.join(root, 'dist'))).file,
    );
  else if (command === 'validate' && input)
    console.info((await validatePackage(path.resolve(input))).id);
  else if (command === 'index-entry' && input)
    console.info(JSON.stringify(await indexEntry(path.resolve(input), values), null, 2));
  else if (command === 'publish-manifest' && input) {
    const publication = await publicationEntry(path.resolve(input), values);
    const body = `${JSON.stringify(publication, null, 2)}\n`;
    if (values.out) {
      const file = path.resolve(values.out),
        pending = `${file}.${randomUUID()}.tmp`;
      await mkdir(path.dirname(file), { recursive: true });
      try {
        await writeFile(pending, body);
        await rename(pending, file);
      } finally {
        await rm(pending, { force: true });
      }
      console.info(file);
    } else console.info(body.trimEnd());
  } else if (command === 'build-index')
    for (const destination of await buildIndex(root)) {
      const manifest = await readJson(path.join(destination, 'manifest.json'));
      console.info(path.join(root, 'dist', `${manifest.id}-${manifest.version}.echomod`));
    }
  else if (command === 'prepare-index') console.info(await prepareIndex(root));
  else if (command === 'check-published')
    console.info(
      `Verified ${(await checkPublished(root, { sourceRepo: values.repo, scope: values.scope, firstReleases: JSON.parse(process.env.PLUGIN_RELEASE_VERSIONS || '{}') })).length} published packages (${values.scope ?? 'all'})`,
    );
  else if (command === 'check-index')
    console.info(
      `Validated ${(await readIndex(root, values.repo)).plugins.length} curated entries`,
    );
  else if (command === 'check-sdk') {
    if (values.host) await checkHost(path.resolve(values.host));
    else await checkBindings();
    console.info('SDK bindings match the Qt contract');
  } else if (command === 'sdk-sync' && values.host) {
    await checkHost(path.resolve(values.host), true);
    console.info('Synchronized actual Qt contract; review and commit the snapshot');
  } else if (command === 'test-host' && values.host) {
    const host = path.resolve(values.host);
    const contract = await checkHost(host);
    let destinations;
    if (input) {
      destinations = [path.resolve(input)];
    } else {
      const directories = await buildIndex(root);
      destinations = await Promise.all(
        directories.map(async (directory) => {
          const manifest = await readJson(path.join(directory, 'manifest.json'));
          return path.join(root, 'dist', `${manifest.id}-${manifest.version}.echomod`);
        }),
      );
    }
    if (!destinations.length)
      throw new Error('Host acceptance requires at least one actual package');
    const packages = new Map();
    for (const destination of destinations) {
      const manifest = await validatePackage(destination);
      validateHostPlatform(manifest, contract);
      packages.set(manifest.id, destination);
    }
    const logDirectory = path.join(root, 'build/host-smoke-logs');
    await mkdir(logDirectory, { recursive: true });
    const execute = promisify(execFile);
    const { stdout, stderr } = await execute(
      host,
      [
        '--smoke-test',
        '--log-dir',
        logDirectory,
        ...destinations.flatMap((destination) => ['--plugin-dir', destination]),
      ],
      {
        env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
        timeout: 20000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    console.info(stdout + stderr);
    if (values['runtime-test']) {
      const glass = packages.get('liquid-glass');
      const spectrum = packages.get('spectrum-visualizer');
      if (
        values.suite &&
        ![
          'all',
          'ui',
          'startup',
          'favorites',
          'websocket',
          'ab-loop',
          'climax',
          'dynamic-cover',
          'appearance',
          'management',
          'lyrics',
          'sharing',
          'dialogs',
          'graphics',
          'touchpad',
        ].includes(values.suite)
      )
        throw new Error('Unknown host test suite');
      const touchpadTests = [
        'nativeTouchpadAccessAndPlatformStatus',
        'touchpadHybridFramesAndGestures',
        'touchpadSubscriptionsAndRetirement',
        'photoWallNativeTouchpad',
      ];
      const dynamicCoverTests = [
        'pluginDynamicCoverPresentation',
        'pluginOptionalBusinessResponses',
      ];
      const managementTests = [
        'installedPluginDirectoryAndControl',
        'installedPluginAuthorizationAndLifetime',
        'installedPluginDependencyProtection',
      ];
      const graphicsTests = [
        'graphicsValidationOwnershipAndAccount',
        'graphicsMultipleTargetsMipRenderingAndLifetime',
        'graphicsIndirectGpuArgumentsAndRetirement',
        'graphicsTextureArraysTransfersAndLifetime',
        'graphicsCubeVolumeSlicesAndRecovery',
        'graphicsSharedResourcesScopesDevicesAndRecovery',
        'graphicsQtTextureSourcesLifecycle',
        'graphicsBackdropTexture',
        'graphicsLiquidGlass',
        'graphicsNativeGlyphAtlasLifecycle',
        'graphicsMultipleStreamsInstancesAndReflection',
      ];
      const favoriteTests = [
        'favoriteProviderPageAndPlayerbarStaySynchronized',
        'favoriteProviderErrorsCancellationAndNamespaces',
        'favoriteProviderTimeoutAbortsLinkedOperation',
        'favoriteProviderReplacementAndAccountRetireOldResults',
      ];
      const websocketTests = [
        'outboundWebSocketDuplexAndClose',
        'outboundWebSocketErrorsAuthorizationAndLimits',
        'outboundWebSocketConfiguredLimits',
        'outboundWebSocketTls',
        'outboundWebSocketLifecycle',
        'outboundWebSocketHostProxy',
        'localWebSocketUpgradeBinaryPingAndLimits',
        'localWebSocketConfiguredLimits',
      ];
      const appearanceTests = [
        'appearanceProductionThemeSkinAndMini',
        'appearanceSkinHostBackground',
        'appearanceWallpaperHostBackground',
        'appearanceNativeFallbackRetirement',
      ];
      const compositionTests = [
        'pluginClipboardReadsSubscriptionsAndRevocation',
        'pluginSharingResolversHandlersAndCancellation',
        ...favoriteTests,
        'nativeUiActionsCommitBusinessIntent',
        'nativeUiModelSelectionAndLiveCells',
        'nativeUiModelRelativeOrderAndRejectedRevision',
        'nativeUiCompositeColumnsVirtualizationAndRecovery',
        'nativeUiModelContextProvidersAndStaleCommands',
        'nativeUiMixedModelBatchAndPreflight',
        'nativeUiBatchPreparationCommitAndRollback',
        'nativeUiAdjacentFocusAndCapacity',
        'nativeUiBoundedPublicValues',
        'modelProjectionValueForms',
        'nativeUiTabModelContentAndSelection',
        'nativeUiSettingsModelSections',
        'nativeUiInspectorPointerPick',
        'nativeUiMenuModelActions',
        'nativeUiStateStylesAndCommands',
        'nativeUiPresentationBoundary',
        'nativeUiControlContentFactories',
        'nativeUiFocusOrderAndCoordinateMapping',
        'modelProjectionNativeDataAndLifecycles',
        'compositionNativeContainers',
        'compositionDecorationDoesNotLayout',
        'compositionAddressesAndScopedPreferences',
        'compositionVirtualDelegateGeneration',
        'compositionAnchoredSiblingRestoresBindings',
        'compositionNativeWindowsDiscoveryAndOwnership',
        'compositionProductionAnchoredInputActions',
        'compositionNativeStylesRestoreBindings',
        'compositionProductionLyricToolbar',
        'compositionSemanticTreeAndLayoutRestore',
        'compositionInsertionParticipatesInLayout',
        'compositionWrapPreservesNativeContentAndRetires',
        'compositionMoveConflictAndRestoration',
        'compositionRevisionRollbackAndReplacementLayers',
        'compositionStateAccountAndPreferences',
        'compositionProductionRegionsAndInspector',
        'uiStyleLayersRestoreLiveBindings',
        'uiPartsIdentityObservationAndPublicActions',
        'uiPartMountsReplaceAndRetire',
        'uiPartsProductionPlaybackAndMini',
        'uiPartInstanceStylesAndLeasesStayBounded',
        ...appearanceTests,
        'appearanceMaterialsAndRouteLifecycle',
      ];
      const result = await execute(
        path.resolve(values['runtime-test']),
        [
          'startup',
          'favorites',
          'websocket',
          'ab-loop',
          'climax',
          'dynamic-cover',
          'appearance',
          'management',
          'lyrics',
          'sharing',
          'dialogs',
          'graphics',
          'touchpad',
        ].includes(values.suite)
          ? {
              startup: ['processLaunchFlagAcrossPluginScopes'],
              favorites: favoriteTests,
              graphics: graphicsTests,
              touchpad: touchpadTests,
              websocket: websocketTests,
              'ab-loop': ['abLoopNativePlaybackAndPluginLifetime'],
              climax: ['playbackClimaxReadModelAndEvents'],
              'dynamic-cover': dynamicCoverTests,
              appearance: appearanceTests,
              management: managementTests,
              lyrics: [
                'lyricControlsAndProgressSnapping',
                'lyricSpacingPerSkin',
                'lyricCandidateProvidersAndLocalFiles',
                'lyricRomanizationSnapshotsUseBaseTiming',
                'lyricSnapshotsShareDocumentsAcrossLineChanges',
              ],
              sharing: [
                'pluginClipboardWritesAndScopeCancellation',
                'pluginClipboardCaptureLifetimeAndAdmission',
                'pluginClipboardReadsSubscriptionsAndRevocation',
                'pluginSharingResolversHandlersAndCancellation',
              ],
              dialogs: [
                'pluginMainWindowDialogsLifecycle',
                'pluginDialogReservedHeightLifecycle',
                'pluginDialogLoadingStates',
                'pluginSharedPopupTriggersUseHostControls',
              ],
            }[values.suite]
          : [
              'processLaunchFlagAcrossPluginScopes',
              'platformManifestValidationAndDependencies',
              'platformInstallationUpdateAndStartup',
              'platformCatalogCacheAndProductionCard',
              'pluginCardStateChangesPreserveDelegateAndScroll',
              'pluginCardPresentationStates',
              ...compositionTests,
              ...(glass ? ['builtLiquidGlassThemePackage'] : []),
              ...(spectrum
                ? ['builtAuthorPackageCommands', 'builtAuthorPackageSettingsPaletteAndMaterial']
                : []),
              ...(values.suite === 'ui'
                ? []
                : [
                    ...touchpadTests,
                    ...dynamicCoverTests,
                    ...managementTests,
                    ...graphicsTests,
                    'appearancePreviewCatalogAndFloatingIsolation',
                    'appearanceMaterialsAndRouteLifecycle',
                    'floatingWindowsNativeStateAuthorizationAndObservation',
                    'publicPluginCatalogCommandsAndRetirement',
                    'publicPluginCatalogScopeAccountAndReplacement',
                    'playbackClockNativeSamplesAndPluginLifetime',
                    'abLoopNativePlaybackAndPluginLifetime',
                    'playbackClimaxReadModelAndEvents',
                    'currentMediaReadAuthorizationLimitsAndCancellation',
                    'lyricCandidateProvidersAndLocalFiles',
                    'lyricRomanizationSnapshotsUseBaseTiming',
                    'lyricSnapshotsShareDocumentsAcrossLineChanges',
                    'temporaryAppearancePriorityLiveBaseAndRevocation',
                    'applicationIconsPriorityNativeOwnersAndCancellation',
                    'completeAudioMetadataRealFilesAndCancellation',
                    'shortcutIconTransactionPreservesCurrentFields',
                    ...(process.env.ECHO_TEST_NATIVE_GPU
                      ? [
                          'graphicsNativePixelsComputeAndRecovery',
                          'graphicsOrderedTransfersMipmapsAndCompletion',
                        ]
                      : []),
                    'authSnapshotAuthorizationCurrentSessionAndCancellation',
                    'pluginClipboardWritesAndScopeCancellation',
                    'pluginClipboardCaptureLifetimeAndAdmission',
                    'pluginMainWindowDialogsLifecycle',
                    'pluginDialogReservedHeightLifecycle',
                    'pluginDialogLoadingStates',
                    'hostNavigationRoutesHistoryCancellationAndAccount',
                    'hostSettingsPersistenceSubscriptionsAndRevocation',
                    'lyricControlsAndProgressSnapping',
                    'lyricSpacingPerSkin',
                    'hostActionsDynamicAsyncAndLifecycle',
                    'hostActionsProductionHoverBadgeAndBusy',
                    'hostCoverFallbackPriorityErrorsThemeAndRetirement',
                    'hostAccessAuthorizationCancellationAndDisable',
                    'processAuthorizationOwnershipAndTreeRetirement',
                    'processCancellationAccountAndContentGrant',
                    'hostInterceptorsPriorityForwardOnceAndOrigin',
                    'hostInterceptorsCancellationRetirementAndErrors',
                    'hostInterceptorAuthorizationRevocationAndSessionIsolation',
                    'hostTransportMocksRecoveryAndCancellation',
                    'customWindowsRealEntryScopesAndRetirement',
                    'tcpRealBinaryCancellationAndRevocation',
                    ...websocketTests,
                    'tcpHalfCloseReceivesResponseAfterFin',
                    'localHttpRealRequestsChunkingAndErrors',
                    'resourceAccountAndDisableDrainRealTransports',
                  ]),
            ],
        {
          env: {
            ...process.env,
            QT_QPA_PLATFORM: process.env.QT_QPA_PLATFORM || 'offscreen',
            ...(glass ? { ECHO_GLASS_THEME_PACKAGE: glass } : {}),
            ...(spectrum ? { ECHO_AUTHOR_PLUGIN_PACKAGE: spectrum } : {}),
          },
          timeout: values.suite === 'ui' ? 180000 : 300000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      console.info(result.stdout + result.stderr);
    }
  } else throw new Error(usage);
} catch (error) {
  console.error(error.message);
  if (error.stdout || error.stderr) console.error((error.stdout ?? '') + (error.stderr ?? ''));
  process.exitCode = 1;
}
