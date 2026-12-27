# 开发插件

## 包与构建

独立克隆后执行README的check/test/build。可参考 `plugins/spectrum-visualizer` 的清单、入口与命令。

`manifest.json` 的 `id` 是插件唯一标识，例如 `spectrum-visualizer`。

manifest.entry指产物路径，plugin.config.json声明源码和静态资源：

```json
{ "entry": "src/entry.ts", "assets": ["qml", "assets", "LICENSE"] }
```

资源按原相对路径复制，不自动复制源码/依赖/账号数据/仓库文件。禁止链接、路径越界和资源覆盖entry/manifest/构建标记。纯JS依赖可bundle，其许可证由作者随包保留；原生QML plugin声明拒绝，DSP产品SDK仍待接入。

跨仓库索引只收录 `id/repo/ref/path`，作者清单的 `distribution` 提供包地址和哈希。发布命令及平台声明见 [包与依赖](plugin-packages.md)；`requires.platforms` 可限制支持的系统和处理器架构，省略表示所有平台。

本地构建清单在 `echo-plugin.build.json`，与公开索引分开。`build-index` 构建其中明确列出的本地插件；`prepare-index` 将候选清单与包写入 dist，仅更新索引定位并保留第三方条目；正式包先上传 GitHub Releases 并验证，再更新作者 manifest；`check-index` 不读取第三方本地源码；`check-published` 联网校验每条作者清单和实际包。频谱仍在本仓库维护，第三方可独立维护仓库。生成入口只需放在 .echomod 内。

## 类型和Qt环境

SDK开发包为@echomusicnext/plugin-sdk，实际运行时模块为echo:plugin-sdk，构建保持external；不把宿主实现bundle进插件。独立作者项目安装SDK/tools开发包，tsconfig使用ES2016、ESNext/Bundler、lib仅ES2016及types为SDK。

工具先strict类型检查再转换为ES2016 ESM，支持async源码，但语法转换不补浏览器/Node/新版标准库。没有DOM/fetch/process；网络用ctx.net.request，UI用Qt Quick。依据：[esbuild target](https://esbuild.github.io/api/#target)、[TypeScript lib](https://www.typescriptlang.org/tsconfig/lib.html)、[Qt JS环境](https://doc.qt.io/qt-6/qtqml-javascript-hostenvironment.html)。

设置组件通过SDK1.0.0的ctx.ui.registerSettings注册，required plugin使用EchoPluginContext；官方频谱Settings.qml通过settings.patch命令写入安装私有SQLite并发布ui.state；三处Layer.qml共享同一状态。QML页面通过ctx.ui.registerPage注册，声明required plugin/context属性或使用EchoPluginPage。编辑器QML import path指当前宿主构建modules目录（含PluginSdk及Shell依赖），Qt模块/qmltypes由宿主提供。页面使用scoped SDK，不访问裸router/settings/应用数据库。

## 生命周期与能力

manifest只声明真实必需能力，范围见[SDK](sdk.md)。工具按SDK快照预检，宿主按真实能力复检；未提供的required功能不执行。版本范围为三段比较器交集，拒绝npm ^/~；作者路径/元数据规则比宿主更严格，安装由宿主最终校验。

activate/deactivate支持Promise，注册先暂存再提交，失败/超时回收。模块顶层仅常量/函数，可写状态和ctx归activate作用域。停用先失效scope、移除注册、取消操作，再清理并排空worker；旧回调不得污染新会话。

awaitOperation错误有code。HTTP需unrestrictedNetwork，不提供宿主cookie/凭证/应用DB；生命周期5秒期限不能抢占GUI死循环。仅安装可信代码。

## 实际验收

```sh
npm run sdk:check -- --host /absolute/echomusicnext
npm run test:host -- --host /absolute/echomusicnext --runtime-test /absolute/echo-plugin-runtime-test
```

test:host重建包、比对真实契约，隔离smoke加载并排空；runtime-test进一步调用工具产出的频谱插件命令，检查真实PCM/SQLite/挂载与动作回收，不用Node mock代替Qt。本机offscreen不代表Windows/Linux、真实音频设备或完整UI视觉验收。

正式开发用--plugin-dir加载构建目录，runtime.reload可先停旧scope再采集新代码；管理页提供安装、启停、更新、卸载、依赖状态和设置；手动安全模式阻止执行但保留偏好。

宿主页面导航、含网络设置的分域偏好、动态工具栏操作和全局封面回退参见[宿主扩展](host-access.md)。

独立作者可用 `echo-plugin test-host dist/plugin-1.0.0.echomod --host /absolute/echomusicnext` 验证实际包，不需要官方源的本地构建清单。SDK 导出 `PluginSourceEntry` 和 `PluginSourceIndex` 索引类型。

备份由宿主按存储归属自动收集：插件 KV、全部命名 SQLite 和持久私有文件均使用同一快照链路，无需提供备份文件名名单；缓存与外部授权目录不自动进入归档。provider 继续负责归档的 save/list/load/remove，使用宿主生成的归档字节；恢复确认、取消及停用回收仍由宿主处理。

## 独立 QML 模块的构建

当 QML 或 WorkerScript 直接导入 `.mjs` 时，在 `plugin.config.json` 用 `"modules": ["qml"]` 选择需要编译的资产目录，也可指定单个 `.mjs` 文件（最多32个相对路径）。工具将这些模块转换为包要求的 ES2016，保留相对导入和法定许可注释，不打包为入口、不修改引擎原型，也不改写源文件；其余资产原样复制。路径和符号链接沿用包内检查。语法/导入或shader失败会保留上一次完整产物。现代API如Intl或Unicode属性正则仍须在作者侧转换或使用宿主接口，语法转换不会补齐运行时能力。

QML `ImageDropArea` (`EchoMusic.PluginSdk`, feature `assets.imageDrop`) accepts
native local image drops into the existing managed asset collection:

```qml
ImageDropArea {
    anchors.fill: parent
    assets: plugin.assets
    collection: "images"
    maxCount: 16
    archiveJsonPaths: ["meta.json"]
    onImportStarted: operation => handleImport(operation)
    onArchiveDropped: archive => inspectArchive(archive)
}
```

`containsDrag` is read-only. `active`, enabled state, actual presentation and
asset scope lifetime gate acceptance; hiding or retiring the owner clears drag
state. A single ZIP uses the same bounded archive lease as `openImageArchive`.
Image batches retain partial import results and the 0–16 remaining capacity.
There is no method for injecting arbitrary file paths.

A plugin build can declare at most 256 shader stages. Each source and each package-contained include remains limited to 1 MiB, with at most 16 nested includes. Outputs remain unique and generated atomically through the Qt version matched compiler.
