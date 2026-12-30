SDK协议当前1.0.0，QML模块URI保留EchoMusic.PluginSdk 1.0。

# 插件 SDK 1.0：运行时首批契约

2026-10-13 已接入 Qt 6.12.0 正式应用。此文档描述已经存在的 API；完整 EchoMusic 扩展能力仍以[迁移表](https://github.com/hoowhoami/EchoMusicNext/blob/main/docs/migration/plugins.md)为准。主界面和插件页面使用 Qt Quick；插件按可信代码安装。能力声明管理 SDK 访问，QML 引擎不是安全沙盒，不提供恶意代码隔离或同线程死循环抢占。

## 包与启动

本地包包含 `manifest.json` 和 ES module 入口，入口必须导出 `activate(context)`，可选导出 `deactivate(context)`。两者支持同步值与 Promise。当前Qt6.12引擎实测不接受async/await语法，使用Promise链；需要该语法的作者在开发构建阶段转换，宿主不引入Node运行时。[Qt JavaScript环境](https://doc.qt.io/qt-6/qtqml-javascript-hostenvironment.html)说明标准支持基线为ECMAScript第7版。每次启用创建新的 `EchoPluginContext`；同一代码版本的 ES module 顶层会被 Qt 缓存，顶层不保存激活上下文或可写业务状态。

```json
{
  "schemaVersion": 1,
  "id": "org.example.tools",
  "name": "Tools",
  "version": "1.0.0",
  "kind": "qml-js",
  "entry": "entry.mjs",
  "requires": {
    "hostVersion": ">=0.1.0 <1.0.0",
    "sdkVersion": ">=1.0.0 <2.0.0",
    "features": ["lifecycle", "playback.controls", "ui.titlebar", "storage"]
  },
  "capabilities": [],
  "contexts": ["main"]
}
```

版本约束支持空格分隔的 `>=`、`>`、`<=`、`<`、`=` 三段数值版本比较交集，不接受 npm 的完整 range 语法。必需 feature、capability、context 或版本不受支持时，包进入 Incompatible，入口不会执行。当前只提供 `main` context；其它窗口 scope 随相应宿主窗口接入。

通过正式可执行文件的 `--plugin-dir /absolute/package/path` 导入可信本地目录或 `.echomod`，可重复传入。包在工作线程验证和复制；安装目录、私有数据、发布和平台声明见[包与依赖](plugin-packages.md)。拒绝包内符号链接、路径越界、qmldir 原生 plugin 声明、超过 128 MiB 或 4096 文件的包。
退出后从安装副本恢复，不需要原始源码目录继续存在。`PluginRuntime.reload(installationId)` 会先停用和排空旧 scope，再重新采集该来源，按摘要发布新版本；启用偏好和安装身份保留。不提供旧Vue/Electron插件兼容。正式管理/源/分享及开发目录/.echomod/批量安装、更新/卸载已接入；更新失败同时回滚安装代码和私有数据，外部授权目录不回滚。

## 卸载时删除私有数据

在 `manifest.json` 的 `requires.features` 中加入 `storage.removeOnUninstall`，卸载确认框就会默认勾选“同时删除插件私有数据”。例如，使用私有键值存储的插件可以这样声明：

```json
{
  "requires": {
    "hostVersion": ">=0.1.18",
    "sdkVersion": ">=1.0.0",
    "features": ["lifecycle", "storage", "storage.removeOnUninstall"]
  }
}
```

省略时默认保留。用户可以在确认前改选，取消卸载会放弃这次选择。该声明无需额外权限，和 `audio.dsp.removeOnUninstall` 分别控制两个选项。删除仅涉及插件私有数据，授权目录中的文件会保留。不支持该 feature 的宿主会将声明它的包判为不兼容。

## 识别开机自启动

`ctx.autoStarted` 是当前宿主进程的只读布尔值。依赖该字段时，在清单 `requires.features` 声明 `app.autoStarted`，无需额外权限。兼容旧宿主的插件可以先检查支持情况。

```js
export function activate(ctx) {
  if (ctx.supports('app.autoStarted') && ctx.autoStarted) {
    // 仅在系统登录时拉起的进程里安排后台任务。
  }
}
```

Windows、Linux 登录项带有 `--autostart`，macOS 识别系统登录项事件。显式传入 `--autostart` 也会返回 `true`。手动启动、应用内重启和未带标记的旧登录项返回 `false`。是否启用了自启动、窗口是否最小化、开机时间都不参与判断。

同一进程中，用户再次打开应用、切换设置或重载插件不会改变该值。插件稍后启用时也能读到它。需要只执行一次的任务应自行去重，自动退出前还要检查当前播放和用户操作。

## 类型与作用域

QML 导入 `EchoMusic.PluginSdk 1.0`，由 Qt 生成 `.qmltypes`。JS/TypeScript作者使用 `@echomusicnext/plugin-sdk`（本仓库`packages/sdk/index.d.ts`），提供只读上下文、具名服务、操作结果与Signal契约；类型检查示例在 `tests/types/authoring.ts`，只用于开发。公开类型为 `EchoPluginContext`、`EchoPluginPlayer`、`EchoPluginReadModel`、`EchoPluginUi`、`EchoPluginIo`、`EchoPluginRegistry`、`EchoPluginOperation`、`EchoPluginRegistration`、`EchoPluginTask`、`EchoPluginPage`。服务和句柄均由宿主创建；业务页面不接触裸 FFI、SQL 连接、账号凭证或宿主服务 QObject。

Context 只读属性：`id`、`installationId`、`activationGeneration`、`contextId`、`active`、`audio`、`player`、`ui`、`io`、`sqlite`、`font`、`accent`、`dark`。世代以十进制字符串表示，避免 JS 的整数精度问题。字体读取现有 ThemeStore 的完整 QFont；没有新的字体状态来源。

当前 `supports(feature)` 返回如下宿主实现状态，不代表权限已授予：

Qt公开信号还提供`context.callbackFailed(message)`、`context.resourcesDrained`及`io.drained`诊断；生命周期和排空由宿主负责，作者不手动关闭worker。类型绑定与实际Qt元对象一起检查。

- `lifecycle`、`operations`、`commands`、`events`、`timers`。
- `playback.controls`、`playback.queue`、`playback.queues`、`playback.audioSource`、`playback.favorites`、`playback.lyrics`、`lyrics.resolvers`、`lyrics.write`、`appearance.read`。
- `audio.spectrum`、`ui.state`、`ui.surfaces`、`ui.pages`、`ui.settings`、`ui.titlebar`、`ui.playerbar`、`tasks`、`storage`、`net.request`。

结构化数据另提供 `storage.sqlite`，要求 capability `sqlite`；使用命名库、迁移与事务见 [SQLite](sqlite.md)。

`net.request` 还要求 manifest 的 `unrestrictedNetwork` capability。文件与下载另提供`files.references/files.dialogs/files.io/files.media/net.downloads`，实际用法见[文件、媒体与网络](files-and-network.md)。其它旧能力仍为待接入。

## 操作和注册

异步方法返回 `EchoPluginOperation`：只读 `id`、`state`、`result`、`errorCode`、`errorMessage`；信号 `changed`、`completed`；方法 `cancel()`。状态 Pending=0、Running=1、Succeeded=2、Failed=3、Canceled=4，终态只发生一次。SDK 控制操作成功表示命令被宿主接收；播放加载/音频错误继续从唯一播放服务的状态读取，不将命令接受当作音乐已开始。

```js
import { awaitOperation } from 'echo:plugin-sdk';

export function activate(ctx) {
  return awaitOperation(ctx.io.writeValue('enabled', true)).then(() => {
    ctx.ui.registerTitlebarAction('pause', '暂停音乐', 'music', () => ctx.player.pause());
  });
}
```

Promise adapter 同时处理已经完成和延迟完成的操作。账号会话改变取消在途操作；定位当前曲目的 seek 还校验播放源世代。取消 SQL 任务会阻止尚未开始的写入，但不能撤销已经提交的事务；停用仍等待该 worker 排空。停用后新命令返回 ScopeClosed，旧回调不能重新注册或发布结果。

注册返回 `EchoPluginRegistration`，属性 `key`、`revision`、`active`，方法 `dispose()`。稳定键为 `pluginId:kind:contributionId`。同键替换先回收旧注册；旧句柄重复 dispose 不影响新注册。激活中的 UI、事件、定时器和命令暂存，Promise 成功后统一提交，失败全部回收。`onDispose(callback)` 在激活未提交时也会执行，按逆序调用；清理函数异常不会跳过其他资源。

生命周期 Promise 当前期限为 5 秒，超时记录失败并继续回收。该期限不可能抢占阻塞 GUI 的脚本。Promise 延迟回调经失效桥接对象安全忽略。崩溃日志在执行入口顶层之前同步写入；进程被强制结束不会自动开启安全模式；真正的插件错误会记录并提示。显式 `--safe-mode` 只发现包而不执行插件，保留启用偏好。正式退出等待所有导入和 SQL 工作完成后才关闭业务服务及引擎。

## 已连接的 SDK

| 服务                  | 契约                                                                                                                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| player.abLoop         | 读取、设置与订阅当前歌曲的 [AB 循环](audio-sources-and-queues.md#ab-循环)，声明 feature `playback.abLoop`。                                                                                                                                                                                                   |
| player                | 只读 title/artist/album/coverUrl/loading/hasTrack/errorMessage/playing/positionMs/durationMs/volume/speed 等属性，各自独立通知。命名事件使用 player.on。play/pause/toggle/stop/previous/next/seek/setVolume/setSpeed/playIndex/remove/move/clear 返回操作。volume 沿用宿主的 0..150 百分比，speed 为 0.1..5。 |
| player.queue / lyrics | 只读 QAbstractListModel 投影宿主增量通知，保留真实 roleNames；不公开原模型 mutation slots。使用 ListView 等虚拟化视图。                                                                                                                                                                                       |
| context events        | 播放状态使用 player 的属性信号或 player.on。定时器 setTimer(id,intervalMs,repeat,callback)，1..86400000 ms，提交后才开始。                                                                                                                                                                                    |
| context commands      | registerCommand(id,callback)、executeCommand(id,arguments)，回调结果支持 Promise；运行时也可按 installationId 执行命令。                                                                                                                                                                                      |
| ui pages              | registerPage(id,packageRelativeQml)、navigate(id,query)。页面只收到 plugin/context，使用 EchoPluginPage 或同属性契约的 Item；注册并不自动导航。卸载清理挂载项、缓存和历史，当前页恢复到可用宿主页。                                                                                                           |
| ui settings           | SDK1.0.0：registerSettings(packageRelativeQml) 返回注册租约；只读settingsComponent URL与settingsChanged。成功激活后管理页按需加载，只注入EchoPluginContext；停用清空URL并销毁组件。                                                                                                                           |
| ui actions            | registerTitlebarAction / registerPlayerbarAction(id,title,icon,callback)，真实 ShellActionModel 渲染、可使用原布局编辑；图标使用宿主已有语义图标名。                                                                                                                                                          |
| ui tasks              | createTask(id,title) 返回 EchoPluginTask；setProgress(percent,label)、complete/fail/abort/dispose，cancelRequested 信号。当前接入任务中心的单任务进度/取消/终态，旧任务明细、操作及策略覆盖仍待接入。                                                                                                         |
| io storage            | readValue/writeValue/removeValue(key)，JSON 值、key 1..512字符、单值最多1 MiB。安装私有 SQLite 串行 worker，不暴露应用 DB，不导入旧插件数据。                                                                                                                                                                 |
| net request           | ctx.net.request(options)，支持HTTP(S)、自定义方法/请求头/正文、响应解码/TLS/重定向；不复用宿主账号cookie，实际reply随操作取消。见[文件、媒体与网络](files-and-network.md)。                                                                                                                                   |

可用功能以宿主导出的 feature/capability 为准，平台验证边界见各 API 说明。

## SDK1.0.0 插件依赖与服务

新增`EchoPluginContext.plugins` / `EchoPluginRegistry`，正式`.echomod`包、依赖图、版本化服务、可用性、异步JSON调用与取消/账号/停用语义见[插件指南](plugin-packages.md)。声明唯一在index.d.ts；运行时成员仍以真实宿主导出为准。

## 播放器频谱与原生挂载（2026-10-18）

`ctx.audio.spectrum.status/getStatus()`返回available/running/provider/reason/subscriberCount。
声明feature `audio.spectrum`与capability `audioSpectrum`后，`subscribe(options)`返回类型化订阅：active、paused、frame、status与frameChanged/statusChanged；setPaused/dispose控制投递。dispose后宿主销毁完整订阅，不能继续使用旧句柄。

选项fps0（不额外限帧）或1..60、binCount8..512、fftSize256/512/1024/2048/4096/8192、smoothing0..0.95、scale log/linear/mel、minFrequency/maxFrequency、includeWaveform。frame含source(player/silence/unavailable)、state、timestamp毫秒、timePos秒、sampleRate、fftSize、bins、可选waveform、peak/rms和频率边界。取播放器实际输出后的PCM，不采集系统混音；FFI控制队列最多一帧在途，Qt投递合并最新帧，音频回调仅try_lock写入有界环形缓冲。原生 FFT 数组由 Rust 持有，Qt 读取有生命周期的只读视图。

声明 `audio.spectrum.frames` 后，在 `frameChanged` 中读取 `subscription.currentFrame`。同一个对象随新帧更新，提供 `sequence`、`binCount`、`waveformCount` 和上述标量。需要保留数组时调用 `copyBins()` 或 `copyWaveform()` 获取独立的 `Float64Array`，暂停或释放订阅后副本仍有效。只需要音量或频段均值时直接读取 `rms`、`peak` 或 `bandMeans`。线性订阅可用 `rangesHz: [[20, 150], [150, 400]]` 声明最多 32 个区间，均值按线性频带与区间的重叠宽度加权，结果顺序与声明一致。原有 `subscription.frame` 在访问时才构造。

多个活跃订阅共用一次分析，合并帧率/FFT/频段/波形需求，再按订阅频率投递、映射频带。暂停或没有可见订阅时停止采集与FFT请求；曲目/配置世代阻止迟到帧。播放状态始终只读宿主PlaybackService。

`ctx.ui.setState(JSON object)`发布最多1MiB的只读ui.state/stateChanged，供同一插件的设置与绘制组件共享私有偏好，不保存另一套播放器状态。`registerSurface(id,target,packageRelativeQml)`只支持playerbar.background、mini.background、lyrics.aboveControls三个原生位置；注入plugin/placement，宿主隐藏、最小化和停用时销毁挂载实例，重新显示按需创建。这不是任意改写宿主UI的接口。

官方频谱插件沿用旧插件的五种模式、配色、可见性、采样与设置。高级绘图已接入 ctx.graphics / EchoGpuSurface；HDR 默认关闭，局部输出不可用时禁用开关；GPU 绘图不改变宿主窗口。参见[GPU绘图](graphics.md)。

2026-10-19：官方频谱使用Qt Quick Shapes CurveRenderer与GPU光晕/模糊/遮罩，保留源五种模式路径与配色；不使用Canvas.Image逐帧CPU栅格。普通柱状/波形随新帧更新，中心频谱暂停后保留衰减至不可见再停掉插值时钟；公开SDK契约和版本不变。

## 公开宿主界面

[按需监听插件数据](plugin-change-notifications.md)介绍 `ui.parts.changes`、`playback.currentTrack`、播放属性、列表行和滚动容器的迁移方式。

`ui.parts`与`ui.styles`提供查询、观察、公开动作、真实QML挂载和分属性视觉优先级；`ui.composition`增加布局插入、包裹原生内容、替换、隐藏、移动及事务更新。声明对应features后，使用`ctx.ui.parts`和`ctx.ui.styles`；所有句柄随激活scope撤销，实例引用不会跟随虚拟委托复用。宿主基础绑定持续有效，停用恢复当前外观，不写用户主题偏好。完整接口与生命周期见[ui.parts文档](ui-parts.md)。主题中心候选、完整皮肤、Mini主题和播放/歌词/字体/浮窗SDK见[外观文档](appearance.md)。

音源五阶段解析/转换与自定义曲目、多队列接口见[音源与队列](audio-sources-and-queues.md)。

歌词 resolver、LRC/KRC/YRC 和作用域写入见[歌词接口](lyrics.md)。

业务与验证、入口、快捷键/Toast/滚动、完整任务及页面/桌面歌词动效见[扩展接口](ecosystem.md)。

完整备份、检查、恢复和设置中的存储提供者见 [备份](backups.md)。

独立 QML 窗口、资源授权、TCP 与同端口 HTTP/WebSocket 服务见[窗口与网络服务](windows-network.md)。

### 包内程序与宿主请求

[多平台辅助程序](remote-output.md#包内程序通信)可声明 `process.platformSpecific`，启动时传入 `platformSpecific: true` 和程序名，由宿主选择当前平台的可执行文件。

`process` 能力提供 `ctx.process.launch({executable,args,cwd,env})`、`running`、`exited` 和 `terminate(id)`。路径相对插件包，不能启动系统路径或 shell 命令；包内脚本仍须有可执行位及正确 shebang。作者工具会保留资源执行位。首次运行确认具体程序与当前用户权限，授权绑定安装内容、相对路径及可执行 SHA-256。取消待启动操作、账号切换、撤销授权、窗口 scope 结束、停用和退出均回收资源；Unix 用独立进程组，Windows 用创建时加入的 Job，父进程正常退出也清理后代。最多 8 个启动或运行中的进程。默认关闭标准流。声明 process.messages 并显式开启 messages 后，可通过 stdin 和 stdout 收发 JSON，详见[远端输出与进程消息](remote-output.md)。原生程序是受信任代码，不是沙箱，主动脱离进程组等行为不属于隔离保证。

`serverIntercept` 能力提供 `ctx.server.intercept({id,stage,priority,match,timeoutMs,handle})`，异步授权后返回可 dispose 的租约。默认 `stage:'api'` 修改签名前的类型化操作 query，`await awaitOperation(request.next({query}))` 得到宿主状态和领域数据 `{status,body}`。登录与验证命令不进入链；受信任拦截器可读取冻结的 `request.headers.Authorization`，身份字段不可覆写。

`stage:'transport'` 取得实际 HTTP `url/method/headers/bodyBase64`，next 同名补丁可转发，得到 `{status,headers,bodyBase64}`；返回同形响应可短路或在端点 Wire 转换之前修改原始响应。请求头保留重复值，数据使用 Base64 保持任意字节；JSON/UTF-8 正文可用 `ctx.server.encodeBody/decodeBody` 转换。传输层已签名，修改签名覆盖的 URL/正文时作者须负责相应协议；普通查询修改应使用 api 阶段，由宿主重新签名。该权限能读取请求中的账号资料，只授予信任的插件。它不处理播放器流、图片、插件 `net.request` 或插件 `kugou` 请求。

优先级从高到低，等优先级按注册顺序。每次宿主请求固定链快照，next 的首次补丁生效，重复 next 观察同一个下游请求；先 next 再抛错、超时或停用，均复用该结果，写请求不会重发。默认回调期限 2500ms、可选 1–30000ms；未调用 next 时抛错/返回无效值会放行原请求。显式取消与账号变化直接终止，不放行旧请求；账号切换撤下旧拦截租约，插件应在新会话重新注册。管理页“插件授权”可撤销程序与拦截权限，停用自动清理，无需手工移除租约。

## 宿主界面与设置

导航、分域设置、动态工具栏操作与全局封面 API 的使用和生命周期见[宿主扩展](host-access.md)。

2026-10-29：频谱改由宿主RHI API执行GPU插值与绘制；旧Shapes保留为不支持GPU/compute时的回退。着色器由发布工具生成，版本保持1.0.0。

公开依赖目录、服务方法发现、变化订阅及公开命令注册/互调见[插件协作](plugin-cooperation.md)。已有 context 私有命令不会自动公开。

播放时钟、按优先级撤销的临时主题、应用图标与完整文件标签见[呈现与元数据 API](presentation-services.md)。

GPU资源、命令与生命周期见 [GPU提交](gpu-submissions.md)；主题目录、材质和浮窗见 [呈现服务](presentation-services.md)。

## 资源与原生呈现类型

`ctx.assets` 提供安装私有的图片/字体导入、集合列举、图片采样、动画租约和图片归档。声明实际使用的 `assets.images`、`assets.fonts`、`assets.sampleImage`、`assets.animation` 或 `assets.imageArchives` feature。异步操作用 `awaitOperation`；动画和归档返回可空租约，使用前检查，结束时 `dispose()`。动画的 `playing` 可写，`ready/frameSource/frameCount` 等准备结果只读。URL 使用 `QtUrl` 类型，可将 `ctx.player.coverUrl` 直接交给采样或动画接口，持久保存前用 `toString()` 转换。

`ctx.text.segmentWords(texts, locale)` 返回按输入行排列的词段，`index` 为 UTF-16 偏移。先检查 `ctx.text.available`；构建缺少兼容 ICU 时，该接口仍有声明，但宿主不提供 `text.segmentation` 能力，调用会明确失败。

QML 的 `ImageCapture` 返回只读结果 `ImageCaptureLease`，`encode()` 的结果不是直接可用的 URL，应等待 `ready` 后使用 `url`，替换或退出时释放租约。`PointMesh.pointCount` 可写，`vertexBytes/errorString` 只读；`PresentationScope.presented` 只读，用于跟随实际可见呈现状态。`ctx.fonts.familiesChanged` 通知字体目录变化；视图的 `aboutToClose` 和 `closeSkinSettings()` 分别用于关闭前通知与主动关闭皮肤设置。

## 按需会话、主窗口弹窗与剪贴板

声明 `kugouAuth` 后，`await awaitOperation(ctx.kugou.authSnapshot())` 触发独立授权并返回 `{ Authorization, revision }`。Authorization 与 API 阶段 `server.intercept` 同名头的9字段完全一致，空值省略；只读当前账号/设备内存快照，不发送网络请求或等待其它业务请求。授权按安装与包内容绑定，可在插件授权管理撤销。普通 `kugouApi` 不允许读取；未登录时返回当前设备字段。订阅 `ctx.kugou.accountChanged` 后按需重取，处理取消/拒绝；不要日志记录、持久化或公开凭证，撤权无法收回已交付的字符串。

```ts
const auth = await awaitOperation(ctx.kugou.authSnapshot());
const dialog = await awaitOperation(
  ctx.ui.showDialog({
    component: 'Panel.qml',
    width: 400,
    modal: true,
    closeOnMask: true,
  }),
);
await awaitOperation(ctx.clipboard.write('要复制的文本'));
dialog.close();
```

`showDialog` 使用主窗口共享弹层，保留当前页面，不需windows授权。宽度160..2048逻辑px并服从主窗边界，title默认插件名，modal/closeOnMask默认true；Escape始终可关闭。声明 `ui.dialogs.height` 后可指定可选 `height`（含标题与内边距的总高度，160..2048逻辑px），服从主窗可用高度；省略时按正文或加载区域的自然高度布局。弹层立即整体入场，正文异步构造期间显示默认加载动画与文案，就绪后原位替换，不重新播放入场。返回operation在弹层已打开且正文实例完成时交付句柄，不等待业务数据、图片或首个渲染帧；可取消尚未完成的打开。句柄支持active/changed/closed/close。最多同时8个。正文自备自然高度和必要滚动：

```qml
import QtQuick
import EchoMusic.PluginSdk
Item {
    required property EchoPluginContext plugin
    required property EchoPluginDialog dialog
    implicitHeight: 160
    // 按钮调用 dialog.close()；命令使用本呈现作用域的 plugin。
}
```

声明 `ui.dialogs.loading` 可控制业务加载和加载界面：

```ts
const dialog = await awaitOperation(
  ctx.ui.showDialog({
    component: 'ShareDialog.qml',
    title: '分享歌曲',
    height: 480,
    loading: true,
    loadingText: '正在生成分享卡片…',
    // 可选：整体替换默认加载界面
    loadingComponent: 'ShareLoading.qml',
  }),
);
try {
  await prepareShareCard();
  if (dialog.active) dialog.loading = false;
} catch (error) {
  if (dialog.active) dialog.errorMessage = '分享卡片生成失败，请关闭后重试';
}
```

- `loading` 写入控制业务加载；读取还包含正文构造状态。业务数据未就绪时需显式设为true，宿主不会猜测网络/图片是否完成。也可在正文用原生QML Binding绑定 `dialog.loading` 到业务状态。
- 默认加载区域是宿主转圈动画和文案，随主题/动效偏好，关闭沿用弹窗原有入口。`loadingText` 默认“正在加载…”，可在选项或句柄动态配置，最多256字符；传空字符串隐藏文案。
- `loadingComponent` 是包内QML Item，和正文一样声明必需的 `plugin`、`dialog` 属性并提供 `implicitHeight`。它整体接管加载区域，宿主不再额外叠加文案；可自行使用 `dialog.loadingText`。自定义组件异步构造期间或失败时回退默认加载界面。结束加载即销毁自定义加载实例，再次加载按需重建；不要将持久业务任务放在其中。
- `errorMessage` 非空时显示宿主错误反馈，优先于加载和正文，赋空恢复当前状态；最多2048字符。正文QML结构加载失败会返回ComponentError并保留可关闭的错误界面，需关闭后重试。
- `contentReady` 只表示正文已实例化、loading为false且无错误。加载/错误切换保留正文及草稿，不重开弹层；关闭、账号切换或作用域退休后设置状态无效。在加载组件内需要额外按钮时可自行添加并调用 `dialog.close()`。

自定义加载组件可复用宿主动画：

```qml
import QtQuick
import QtQuick.Layouts
import EchoMusic.Controls
import EchoMusic.PluginSdk
import EchoMusic.Theme
Item {
    required property EchoPluginContext plugin
    required property EchoPluginDialog dialog
    implicitHeight: 180
    ColumnLayout {
        anchors.centerIn: parent
        EchoSpinner { Layout.alignment: Qt.AlignHCenter; color: Theme.floating.accentText }
        Text { text: dialog.loadingText; color: Theme.floating.secondaryText }
    }
}
```

弹窗跟随主窗主题/缩放/移动；最小化保留实例和草稿。关闭、主窗真正隐藏、账号变化、调用者呈现结束或插件停用会释放正文与作用域。系统安全验证覆盖期间保留原实例并暂停交互；不将验证覆盖当作离页。

弹窗正文与内部共享控件显式使用 `Theme.floating`；`showDialog` 不会自动重写正文的 `Theme.text` 或控件的默认 `colors`。外框毛玻璃跟随宿主“弹出层毛玻璃”设置。页面/弹窗共用正文的配色传参示例及材质边界见[页面与弹出层配色](appearance.md#页面与弹出层配色)。

`clipboard.write(text)` 只写系统文本剪贴板，允许空文本，最多1MiB UTF-8，不读剪贴板、不依赖焦点；账号/停用取消尚未执行的写入。API存在性可通过 `kugou.authSnapshot`、`ui.dialogs`、`clipboard.write` feature声明，SDK版本仍为1.0.0。

## Windows 精确式触控板

在 manifest 的 `capabilities` 中加入 `nativeTouchpad`，在 `requires.features` 中加入 `input.touchpad`。宿主直接从 Windows Raw Input 读取 HID 触点，保留斜向移动的两个分量。macOS、Linux、普通鼠标和不支持原始输入的设备请保留 Qt 滚轮与捏合操作。

### 双指平移和缩放

只在需要操作的区域可见、指针位于该区域时订阅。以下函数使用触控板宽高的比例换算画布位移，比例可按画布调整。返回的函数用于退出区域或卸载时释放订阅。

```ts
import type { EchoPluginContext } from 'echo:plugin-sdk';

function attachPad(
  ctx: EchoPluginContext,
  view: {
    nativeGesture: boolean;
    moveBy(dx: number, dy: number): void;
    zoomByFactor(scale: number): void;
  },
) {
  const pad = ctx.input.touchpad;
  const lease = pad.getStatus().available
    ? pad.subscribeGesture(
        (g) => {
          view.nativeGesture = g.phase === 'begin' || g.phase === 'update';
          if (g.phase === 'update') {
            view.moveBy(g.dx * 1000, g.dy * 650);
            view.zoomByFactor(g.scale);
          }
        },
        {
          onError() {
            view.nativeGesture = false;
          },
        },
      )
    : null;
  return () => {
    lease?.dispose();
    view.nativeGesture = false;
  };
}
```

- `begin` 建立两个可信按下触点的基准。每次 `update` 的 `dx/dy` 是相对上一帧的中心点位移，分别以触控板宽、高为 1，向右、向下为正。`scale` 是两指间距与上帧的比值，有物理尺寸时按实际宽高计算。平移和缩放可同时发生，宿主不合成惯性。
- 抬指为 `end`，换指、第三指、置信度丢失或输入中断为 `cancel`。非更新帧的位移为 0，缩放为 1。插件应在两种结束状态清除手势，并在取消时放弃惯性。
- 订阅不会吞掉 Qt 事件。处理原生手势期间，用示例中的 `nativeGesture` 跳过同一手势产生的滚轮与捏合回调。无有效手势时沿用原交互。

### 原始触点和生命周期

`subscribe(frame => { … }, { onError })` 提供按扫描合并的 `contacts` 数组，每个触点包含 `id, x, y, tip, confident`。按 ID 跨帧跟踪，ID 可以是 0。坐标分别归一化到 0..1，`tip` 表示按下，`confident` 表示可信，设备提供有效尺寸时另有 `widthMm/heightMm`。没有按下的触点时结束本次输入。

`getStatus()` 返回权限声明 `declared`、平台支持 `supported`、设备存在 `devicePresent`、当前能否订阅 `available`、共享服务读取状态 `reading` 和原因 `reason`。读取状态不代表当前窗口正在收帧。两种订阅均返回可 `dispose()` 的租约。未声明能力、平台或设备不可用时返回 `null`，通过 `onError(message)` 报告。激活期间的订阅在激活提交时生效。已订阅后设备断开会中断本次手势并报告错误，重新连接后可继续使用现有租约。

只向插件所属的焦点窗口投递。手势中失焦、隐藏、切换账号或停用时，原始订阅补空数组，手势订阅收到 `cancel`。切换账号、停用会回收租约。手动释放后没有后续回调，调用方应自行清除交互状态。最后一个使用者退出后，宿主注销输入并释放设备描述数据。

## 安装音效引擎

插件可以随包携带原生 DSP 动态库。用户从插件的安装按钮发起授权，无需另行选择本地文件。插件激活完成后再调用。将下面的声明合并到清单，保留已有的能力和版本范围。示例是 macOS Apple Silicon 单平台包。

```json
{
  "requires": {
    "hostVersion": ">=0.1.18",
    "sdkVersion": ">=1.0.0 <2.0.0",
    "platforms": ["macos-arm64"],
    "features": [
      "lifecycle",
      "operations",
      "manifest.platforms",
      "audio.dsp.install",
      "audio.dsp.removeOnUninstall"
    ]
  },
  "capabilities": ["dspInstall"]
}
```

`audio.dsp.removeOnUninstall` 是可选的。示例声明后，卸载确认框会默认勾选“同时删除音效引擎”，用户可以取消。省略时默认保留，用户仍可在卸载时勾选。此项与删除插件私有数据相互独立。

在 `plugin.config.json` 的 `assets` 中包含 `engines`。构建时对最终入包的动态库计算 SHA-256，例如用 `shasum -a 256 engines/engine.dylib`。把输出的 64 位十六进制摘要传给安装操作。

```ts
import { awaitOperation, type EchoPluginContext } from 'echo:plugin-sdk';

export async function installEngine(ctx: EchoPluginContext, sha256: string) {
  const engine = await awaitOperation(ctx.audio.installDspEngine('engines/engine.dylib', sha256));
  return engine.name;
}
```

- `path` 从插件包根目录起算，用正斜线分隔，最长 512 个 UTF-16 代码单元。使用当前平台的单个独立动态库，Windows 为 `.dll`，macOS 为 `.dylib`，Linux 为 `.so`。包仍受 128 MiB 总量限制。不要传 URL、外部绝对路径、私有目录或符号链接。
- 首次调用由宿主提示用户，授权绑定到安装实例、插件内容、库路径和摘要。不要用 `permissions.request` 预申请。宿主先核对复制后的字节，再加载动态库检查 ABI。原生代码会在宿主进程运行，摘要只用于一致性校验。只分发可信且有权分发的库。
- 成功时返回 `{ id, name, version }`，表示引擎目录已更新。用户通过“音效引擎”页顶部的选择框切换。更新正在使用的引擎前先在设置中停用。撤权、停用或更新插件均保留引擎。
- 宿主只允许随插件移除该安装实例独占的引擎。手动导入、未记录来源及其他插件仍在使用的引擎会保留。删除选中的引擎时，宿主先停用，再从引擎目录移除。动态库文件按宿主的延迟清理规则释放。用户也可在“设置 → 音效管理”手动移除。
- 用户拒绝返回 `PermissionDenied`，忙时返回 `Busy`，库不合规或安装失败返回 `InstallFailed`。等待中的操作可调用 `cancel()`，切换账号、停用或撤权也取消未完成的操作。已进入目录提交的写入可完成，不会自动重试。
