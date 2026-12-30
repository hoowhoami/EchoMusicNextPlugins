#!/usr/bin/env node
import path from 'node:path';
import { parseArgs } from 'node:util';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { checkBindings, checkHost } from './contract.mjs';
import {
  readIndex,
  indexEntry,
  publicationEntry,
  checkPublished,
  releaseLocation,
  combinePublications,
} from './index.mjs';
import {
  buildPluginArchives,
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
echo-plugin publish-manifest <packages...> --repo <github-url> [--out <manifest.json>]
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
  if (extra.length && command !== 'publish-manifest')
    throw new Error('Unexpected positional arguments');
  const root = path.resolve(values.root ?? '.');
  if (values.help) console.info(usage);
  else if (command === 'build' && input)
    for (const archive of await buildPluginArchives(
      path.resolve(input),
      values.out ?? path.join(root, 'dist'),
    ))
      console.info(archive.file);
  else if (command === 'validate' && input)
    console.info((await validatePackage(path.resolve(input))).id);
  else if (command === 'index-entry' && input)
    console.info(JSON.stringify(await indexEntry(path.resolve(input), values), null, 2));
  else if (command === 'publish-manifest' && input) {
    if (values.artifact && (extra.length || values.repo))
      throw Error('Use --repo for a group of Release assets');
    const packages = [];
    for (const filename of [input, ...extra]) {
      const file = path.resolve(filename);
      let artifact = values.artifact;
      if (values.repo) {
        const location = releaseLocation(values.repo, await validatePackage(file));
        if (path.basename(file) !== location.name)
          throw Error('Expected Release asset ' + location.name);
        artifact = location.artifact;
      }
      packages.push(await publicationEntry(file, { artifact }));
    }
    const publication = combinePublications(packages);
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
    for (const file of await buildIndex(root)) console.info(file);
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
    const files = input ? [path.resolve(input)] : await buildIndex(root);
    if (!files.length) throw new Error('Host acceptance requires at least one actual package');
    const candidates = new Map();
    for (const file of files) {
      const manifest = await validatePackage(file);
      if (!candidates.has(manifest.id)) candidates.set(manifest.id, []);
      candidates.get(manifest.id).push({ file, manifest });
    }
    const packages = new Map();
    for (const [id, group] of candidates) {
      const matching =
        group.find((item) => item.manifest.requires.platforms?.includes(contract.target)) ??
        group[0];
      validateHostPlatform(matching.manifest, contract);
      packages.set(id, matching.file);
    }
    const destinations = [...packages.values()];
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
        'bundledDspEngineInstallation',
        'bundledDspEngineRemoval',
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
