# .echomod 插件与依赖

SDK/tools1.0.0正式生成`.echomod`文件；普通开发目录仍用于编辑器和独立调试，不以普通ZIP作为正式分发入口。包为根manifest/ES2016入口/QML/资产/许可组成的确定性ZIP，manifest必须声明`format: "echomod"`。

插件是唯一扩展单元，产品界面、类型化SDK与开发工具统一使用插件 / Plugin 命名。`.echomod` 是插件安装包格式；`ctx.plugins` / `pluginService` 提供插件间依赖查询与服务协作，使用同一运行时和生命周期。SDK、工具和插件分别管理版本，版本字段用于兼容性与依赖匹配。

## 统一命名

| 层级         | 名称与职责                                                                               |
| ------------ | ---------------------------------------------------------------------------------------- |
| 产品扩展     | 插件 / Plugin，管理、安装、依赖与启停使用同一套模型                                      |
| 分发文件     | `.echomod` 插件包，manifest 的 `format` 为 `echomod`                                     |
| 作者接口     | `EchoMusic.PluginSdk` / `echo:plugin-sdk`，依赖协作使用 `ctx.plugins` 与 `pluginService` |
| 编辑源码     | `plugins/<pluginId>/`                                                                    |
| 官方发布包   | GitHub Release 通用包或分平台附件，地址和哈希见作者 manifest 的 `distribution`           |
| 临时构建输出 | `dist/`，不作为第二类扩展或安装状态                                                      |

在 `requires.features` 中声明 [`storage.removeOnUninstall`](sdk.md#卸载时删除私有数据) 可让卸载确认框默认勾选删除插件私有数据。省略时默认保留，最终以用户选择为准。

原生 DSP 使用独立音频 ABI 与生命周期。插件可将动态库作为资产打入对应平台的包，经用户授权后[安装音效引擎](sdk.md#安装音效引擎)。声明 `audio.dsp.removeOnUninstall` 可在卸载时默认勾选删除该插件独占的引擎。

```sh
npm ci
npm run sdk:check -- --host /absolute/path/to/echomusicnext
npx echo-plugin build plugins/spectrum-visualizer --out dist
npx echo-plugin validate dist/spectrum-visualizer-1.0.4.echomod
npm run prepare:source
npm run format:write
npm run check:published:official
```

官方 `echo-plugins.json`（schema2）只收录稳定定位：`id`、作者 GitHub `repo`、可选 `path` 和 `ref`。省略 `repo` 表示同仓，省略 `path` 表示仓库根，省略 `ref` 使用 HEAD。跟随作者更新应使用默认分支或持续维护的分支，不固定到版本 tag。

```json
{
  "schemaVersion": 2,
  "plugins": [{ "id": "my-plugin", "repo": "https://github.com/author/my-plugin" }]
}
```

应用从作者仓库的 `manifest.json` 读取最新版本、能力和 `distribution`，无需额外发布文件：

```json
"distribution": {
  "artifact": "https://github.com/author/my-plugin/releases/download/v1.0.0/my-plugin-1.0.0.echomod",
  "sha256": "<由工具计算的64位小写哈希>"
}
```

`artifact` 也可使用相对作者仓库根的 `.echomod` 路径。发布字段不进入包内 manifest，避免哈希自引用。应用刷新一次取得完整版本/包地址/哈希快照；安装验证哈希，并按[支持平台](#支持平台)规则比对完整清单。作者请求失败时保留整份缓存并标记过期，不混用新旧字段。不同作者仓库不能接管现有安装的数据或授权。

独立作者首次收录与后续发布：

```sh
# 构建真实包；发布包后，再更新作者仓库的 manifest。
echo-plugin build ./my-plugin --out dist
echo-plugin publish-manifest dist/my-plugin-1.0.0.echomod \
  --artifact https://github.com/author/my-plugin/releases/download/v1.0.0/my-plugin-1.0.0.echomod \
  --out my-plugin/manifest.json
# 只在首次收录或仓库/路径变化时提交该定位到官方源。
echo-plugin index-entry dist/my-plugin-1.0.0.echomod \
  --repo https://github.com/author/my-plugin --path my-plugin
```

`publish-manifest` 从实际包提取清单并计算哈希，原子写入指定 manifest；省略 `--out` 输出 JSON。上述命令不上传或推送。后续版本只需更新作者仓库的包与 manifest，官方索引不动；先确保包地址可下载，再提交新 manifest，历史版本包应保留以便已刷新客户端完成安装。

新官方插件同时加入 `echo-plugin.build.json` 和 `echo-plugins.json`。首次发布时在工作流中指定插件 ID 与清单版本。工作流验证公开下载后写入 `distribution`，在此之前该条目暂不可在线安装。

本仓库的 `echo-plugin.build.json` 明确本地构建集合。`prepare-index` 构建本地插件，将包与开发目录保留在 `dist/`，将含 Release 地址的候选清单写入 `dist/publications/<pluginId>.json`；源码 manifest 的版本与 `distribution` 不变，避免提前宣告尚未上传的包。它只在首次添加或定位变化时更新本地索引，并保留第三方条目。`check-index` 离线校验定位；`check-published` 联网校验每个作者 manifest、包哈希与包内完整清单。频谱继续同仓维护，第三方无需将源码迁入官方源。

发布校验可通过 `check-published --scope official|third-party|all` 分开运行，默认 `all`。官方范围按作者仓库是否等于 `echo-plugin.build.json.repository`（或 `--repo`）判断，显式填写同仓 `repo` 仍属官方。`npm run check:published:official` 与 `npm run check:published:third-party` 分别提供对应入口。GitHub Actions 的 `Plugin SDK and packages` 只构建和校验官方插件并保存安装包；`Third-party plugin publications` 独立校验第三方发布，失败不影响官方打包。两个工作流都仅手动触发。

### 官方 Release 发布

已发布插件可在 `plugin.config.json` 中用 `pendingVersion` 指定高于已发布版本的开发包版本，用 `pendingChangelog` 填写更新说明。提高宿主版本要求或新增必需的 SDK 能力时，在 `pendingRequirements` 中填写 `hostVersion` 或 `additionalFeatures`。本地构建和全量检查使用待发布版本，手动发布以明确填写的 `plugin_versions` 为准。公开的 `manifest.json` 保持与线上包一致。CI 验证公开下载后会在同一次提交中更新清单并移除该插件的待发布字段。

在 `main` 手动运行 `Plugin SDK and packages`，`publish` 控制是否执行发布，`plugin_versions` 为明确的插件与版本映射（例如 `{"folia-lyrics-skin":"1.0.5"}`，版本由维护者选择）。关闭 `publish` 或从其它分支触发时仅构建检查。

默认只为 `plugin_versions` 中的插件构建指定版本。构建范围由插件配置决定。

小爱音箱使用 `plugin.config.json` 的 `platformHelper` 指定程序名，并把 `bin` 列入资源。正式工作流会先构建 Windows、macOS、Linux 各自的 x64 和 ARM64 程序，在同一版本的 Release 下生成六个 `<id>-<version>-<系统>-<架构>.echomod` 附件。每个包只包含自身的 `bin/<系统>-<架构>/` 目录。打包工具检查目录、文件名、系统、CPU 类型和执行权限。缺少任何平台或混入其他文件都会中止构建。本机运行 `npm run build:xiaomi-cast` 或 `npm run build` 只生成当前平台的测试包。

| 选择                                           | 构建与检查                                                 |
| ---------------------------------------------- | ---------------------------------------------------------- |
| 小爱音箱                                       | 六个平台分别构建辅助程序，在 Linux 分包并逐个校验          |
| 液态玻璃、WebDAV 备份                          | Linux 构建，无需 Qt                                        |
| 动态主题、频谱可视化                           | Linux 使用与 SDK 匹配的 Qt 编译并验证通用 QSB              |
| `nativeShaderPlugins` 中的插件（目前为 Folia） | Windows、macOS、Linux 分别生成原生着色器，合并后在三端验证 |
| 勾选 `full_check` 或版本映射为 `{}`            | 三端检查全部官方插件，运行完整测试及线上官方包校验         |

例如填写 `{"dynamic-themes":"1.0.3","liquid-glass":"1.0.1"}` 时，只需在 Linux 安装一次 Qt。Qt SDK 和原生着色器工具分别缓存。全量检查不会扩大实际发布范围。调整 SDK、打包工具或工作流时建议运行全量检查。只想验证时关闭 `publish`。

只读构建任务会核对选定插件的旧包和清单，验证新包，将 Linux 候选包和验证记录上传为 `verified-release`。发布任务通过独立的任务输出核对记录摘要，校验提交、版本映射、文件集合与每个包的 SHA-256，直接上传已验证的文件。每个插件版本使用独立标签 `<pluginId>-v<version>`，例如：

```text
https://github.com/hoowhoami/echomusicnextplugins/releases/download/folia-lyrics-skin-v1.0.5/folia-lyrics-skin-1.0.5.echomod
```

发布顺序为：校验整批候选与已有版本，创建 Release 草稿，上传 `.echomod` 并核对附件大小和 SHA-256，公开 Release 后匿名下载核验，再以一个普通 Git 提交更新匹配的源码 manifest。包不提交到 Git，首次发布时同一提交补齐缺失的官方索引条目，已有条目和第三方条目保持不变；`build/published-plugins/` 和同名 Actions 产物只保存本次发布副本，不作为客户端下载地址。Release 不设为仓库的 Latest，安装按清单中的固定版本地址进行。

已存在的相同版本必须保持相同字节，禁止删除或覆盖已上传附件、重定向标签；失败上传在草稿中留下的空 starter 对象可清理后重试。相同内容重跑会复用已有附件；中途留下的草稿可继续上传。任一上传、公开下载或哈希校验失败，都不会提前切换清单或移除旧包。若部分 Release 已成功而后续失败，保留它们供重跑复用。构建或上传期间 `main` 前进会停止清单提交；推送也不使用 force，维护者从最新提交重跑。CI 使用仅发布任务具有的 `contents: write` 与 `GH_TOKEN`，客户端下载不需要凭证。

### 开发者操作

日常开发仍在现有仓库中修改源码、执行 `npm run check`、`npm test` 和 `npm run build`，不手工提交 `.echomod`。正式发布时维护者从 `main` 手动触发工作流，填写本次插件及目标版本；CI 自动生成 `<pluginId>-v<version>` 标签、上传附件、计算并回写下载地址和哈希，不要求开发者手工操作这些字段。

发布使用同仓 GitHub Actions 自带的 token，仅发布任务需要 `contents: write`；无需新增仓库、服务器或在播放器中配置 GitHub Token，也不增加开发工具依赖。版本内容变更必须选择新版本；发布期间 `main` 前进时从最新提交重跑。Releases 列表和仓库级订阅仍会包含各插件的发布，插件市场的更新发现始终以各作者 manifest 为准。

### 从 Git 中的旧包迁移

`plugin_versions` 默认 `{}`，表示仅迁移当前分支仍跟踪的 `artifacts/*.echomod`，不重建已发布包、不改版本号。发布器将全部历史版本包的原始字节上传到对应 Release；核对当前作者清单与旧包一致，并在全部附件公开可下载后，切换当前清单、以普通提交移除这些受跟踪文件。`.gitignore` 排除后续成品包。没有旧包时，空映射重跑不产生变更。

迁移提交执行前，旧清单与 Git 包继续提供下载，避免切换期间断链。迁移脚本只做普通提交，不自动重写 Git 历史，因此不会立即缩小已有完整克隆的 `.git`。单独清理旧包历史时，须另行明确授权、保留完整 Git 备份，确认 Release 附件及当前清单可用后再过滤 `artifacts/`；重写后协作者应重新克隆或按维护者提供的新提交重新同步，避免把旧历史推回。新版本可在迁移同批明确指定，仍遵循同版本字节不可变规则。第三方作者继续支持 HTTPS 地址或原有相对路径，协议不变。

## 更新公告与更新日志

已发布的官方插件在 `plugin.config.json` 的 `pendingChangelog` 中填写新版更新日志，保留当前线上版本的清单。开发构建和发布候选会将这段文字写入包内的 `changelog`。CI 验证新包后会同步更新公开清单并移除 `pendingChangelog`。

作者可在 `manifest.json` 的当前版本写可选 `changelog` 字符串（非空，最多 8192 个 UTF-16 代码单元），用于说明本版本的更新内容。内容按纯文本保留换行，不解析 Markdown 或 HTML；字段描述清单所在版本，不单独保存跨版本历史，需要时由作者在文本中列出多个版本条目。 例如，🎵 占两个代码单元。

`echo-plugin build` 和 `publish-manifest` 会从实际包提取并保留包内清单的 `changelog`。应用市场在更新前通过版本号链接展示目标版本的更新公告，更新后已安装插件列表通过版本号链接展示当前安装包的更新日志；没有填写更新内容时链接仍可点击，弹层显示空状态。旧宿主会忽略不认识的字段，但包含该字段的包仍需通过宿主清单校验。

独立作者可在上传各平台包后生成一份发布清单。使用下列命令时，附件名遵循工具生成的文件名，Release 标签为 `<id>-v<version>`。请传入同一版本的所有目标包。

```sh
echo-plugin publish-manifest dist/my-plugin-1.0.0-*.echomod --repo https://github.com/author/my-plugin --out my-plugin/manifest.json
```

## 支持平台

仅支持部分系统的插件在 `manifest.json` 中声明：

```json
"requires": {
  "hostVersion": ">=0.1.0",
  "sdkVersion": ">=1.0.0",
  "features": ["lifecycle", "manifest.platforms"],
  "platforms": ["windows"]
}
```

`requires.platforms` 可列出系统名（`windows`、`macos`、`linux`），也可列出带架构的目标（如 `windows-x64`、`macos-arm64`）。两种写法不能混用。列表非空、无重复，声明时须包含 `manifest.platforms` 功能。省略表示所有平台。

分平台发布仍使用同一个插件 ID、版本和市场条目。作者清单的 `distribution.targets` 按目标分别保存下载地址与 SHA-256，键必须与 `requires.platforms` 完全一致。例如，同一插件可分别提供两个 Windows 安装包。

```json
{
  "targets": {
    "windows-x64": {
      "artifact": "packages/helper-1.0.0-windows-x64.echomod",
      "sha256": "<x64 包的 SHA-256>"
    },
    "windows-arm64": {
      "artifact": "packages/helper-1.0.0-windows-arm64.echomod",
      "sha256": "<ARM64 包的 SHA-256>"
    }
  }
}
```

每个包内的 `requires.platforms` 只列出自身目标，移除 `distribution` 后其他字段与作者清单一致。宿主按自身构建架构选择下载地址和哈希。无匹配包时显示不兼容，保留已安装版本。手动安装也按包内清单检查，不依赖文件名。发布分包前应先提供支持目标选择的宿主版本。

在线与已安装卡片显示支持平台及不兼容原因；目录缓存按当前宿主重新判断。本地目录、`.echomod`、启动、分享安装及更新共用检查。不兼容更新保留现有版本；已安装插件在另一系统启动时不执行入口，保留数据与启用偏好。必需依赖和已启用的可选依赖传播提供者的不兼容原因，未启用的可选依赖不阻塞。

发布工具允许跨平台构建和发布，例如在 macOS 上生成 Windows 专用的 `.echomod`。`test-host` 按指定真实宿主导出的 `platform` 和 `target` 判断，不用 Node 所在系统推断目标；不适用时报错，不跳过后宣称验收成功。

## 依赖声明

manifest支持dependencies/optionalDependencies/conflicts（ID到版本范围）及loadAfter/loadBefore（ID数组）。范围使用`>=1.0.0 <2.0.0`等比较交集；拒绝自依赖和矛盾声明。完整源索引构建验证依赖闭包、版本、冲突与循环；单独build允许声明由其它可信来源提供的依赖，最终由宿主基于实际安装集合检查。

依赖安装并启用、成功activate及提交贡献后，消费者才执行；可选依赖不存在时自行降级。缺失时宿主保留安装和启用偏好、明确显示“依赖未就绪”，补齐后自动协调。不静默下载另一来源、强制启用用户关闭的插件或取消版本要求。停用/卸载/更新先排空消费者，更新失败恢复代码/私有数据，消费者随提供者恢复。

依赖提供者也是普通 `.echomod` 插件包，可仅提供服务、不注册页面或设置。它有自己的 manifest、版本、activate/deactivate、安装记录和私有存储；不需要嵌入消费者包，也不需要另做原生 Qt 动态库。消费者在 manifest 声明提供者的 ID 和版本范围，双方安装在同一宿主中后由依赖图协调。提供者也可同时注册页面、设置或播放栏贡献；同一安装只激活一次，不按消费者重复注册UI。界面实例与服务租约分别受其原有生命周期管理，关闭设置/离开页面不会停用提供者；显式停用或卸载提供者才触发消费者先排空。

提供服务：

```ts
ctx.plugins.registerService('volume', '1.0.0', {
  set: async (args) => {
    if (typeof args.percent !== 'number') throw new Error('percent必须是数值');
    await awaitOperation(ctx.player.setVolume(args.percent));
    return { percent: ctx.player.volume };
  },
});
```

调用服务：

```ts
const volume = pluginService<{
  set: { arguments: { percent: number }; result: { percent: number } };
}>(ctx, 'audio-library', 'volume', '>=1.0.0 <2.0.0');
await volume.call('set', { percent: 50 });
```

消费者必须声明对应依赖；服务租约由提供者scope管理，只交换有界JSON，不返回提供者QObject。Promise调用30秒截止，任一方停用/账号切换或取消时失效；`ctx.plugins.availabilityChanged`通知可用性变化。QML直接调用同一typed ctx.plugins facade。

上述代码展示可选的插件间服务契约，官方源不再分发依赖演示插件；依赖图和服务隔离由宿主集成测试覆盖。正式频谱插件直接消费播放器频谱，无附加插件依赖。完整EchoMusic扩展能力按宿主迁移清单推进，本轮不声称任意修改全部宿主界面或所有65项已落地。

A graphics plugin can declare `graphicsLimits` with four explicit limits and require `graphics.limits`. The host validates bounded positive integer values and the graphics capability. Omission uses the common defaults; limits remain fixed for an activation. This does not change the host window or playback engine. See [graphics](graphics.md) for exact limits and snapshot accounting.

构建工具对可缩小的文件使用标准 ZIP DEFLATE，已压缩的资源可保留原样；解包内容和可执行权限不变，无需新增宿主能力。
