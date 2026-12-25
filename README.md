# EchoMusicNextPlugins

EchoMusicNext的独立插件仓库：公开类型SDK、开发工具、文档、官方插件和插件索引。插件运行在Qt6.12 / Qt Quick宿主中，采用可信扩展模型。

## 开发与构建

安装 Node.js 24。完整构建还需要 Rust stable 和本机编译工具，用于生成[小爱音箱](plugins/xiaomi-cast/README.md)的辅助程序。克隆本仓库后执行以下命令。

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build
```

正式产物为`dist/<pluginId>-<version>.echomod`，并保留`dist/<pluginId>/`开发目录；包含manifest.json、entry.mjs及声明资源，可直接由宿主加载，不携带Node/node_modules/浏览器页面。TypeScript/async源码转换为Qt支持的ES2016模块。

```sh
/absolute/echomusicnext \
  --plugin-dir /absolute/EchoMusicNextPlugins/dist/spectrum-visualizer-1.0.4.echomod
```

宿主正式设置“插件→管理面板”提供已安装与在线插件、自定义源、安装/更新/卸载、开发目录/.echomod拖入、设置和分享；默认官方源为本仓库。echo-plugins.json 支持同仓插件与独立作者仓库，条目只含 id/repo/ref/path；版本、.echomod 地址和 SHA-256 从作者 manifest 的 distribution 自动读取，作者更新无需修改官方索引。频谱继续同仓维护，本地构建集合单独声明在 echo-plugin.build.json。

```sh
npm run prepare:source
npm run check:published
```

prepare:source 将本地包和候选发布清单写入 dist/，只更新索引定位并保留第三方条目，不提前修改源码 manifest 的发布信息。check:published 检查远端作者资源，不重建第三方源码。正式 .echomod 作为 GitHub Release 附件分发，源码仓库仅提交源码、索引与 manifest；本地命令不上传或推送。官方手动 Actions 按所选插件准备构建环境，支持三平台全量检查。发布时直接上传已验证的候选包，核对公开下载后再提交匹配的作者 manifest；详见[发布指南](docs/plugin-packages.md)。

## 文档和插件

- [开发指南](docs/plugin-development.md)：类型SDK、构建、资源、生命周期与宿主验收。
- [已实现SDK](docs/sdk.md)：真实API、能力和限制。
- [双仓库契约](docs/repository-contract.md)：宿主导出、SDK检查和版本维护。
- [频谱可视化](plugins/spectrum-visualizer/README.md)：真实播放器 PCM、五种模式、播放栏/Mini/歌词页与持久设置。
- [液态玻璃](plugins/liquid-glass/README.md) 沿用 Echo 背景的静态主题，支持浅色和深色模式。
- [动态主题](plugins/dynamic-themes/README.md)：五款整窗主题、实时光效与分层动画，可单独构建安装包。
- [WebDAV 备份](plugins/webdav-backup/README.md)：将应用设置、插件和插件数据保存到自己的 WebDAV 存储，接入主程序备份与恢复。

## 许可证

保留原有[MIT License](LICENSE)。SDK、工具和频谱可视化携带各自许可证副本；依赖保留各自许可证。EchoMusicNext宿主继续为GPL-3.0-only，本仓库不改变宿主许可。

## 正式插件格式与依赖

SDK/tools当前1.0.0，正式包使用`.echomod`。依赖/可选依赖/冲突/加载顺序和typed跨插件服务见[插件指南](docs/plugin-packages.md)。官方频谱可视化直接使用宿主类型化频谱服务，不需要依赖演示插件。完整EchoMusic扩展能力继续按宿主65项对照推进，不将本阶段记为全部完成。

业务、侧栏/卡片/歌曲菜单、快捷键/通知/滚动、任务中心及歌词动效见[扩展接口](docs/ecosystem.md)。

结构化持久数据见 [SQLite](docs/sqlite.md)。

备份与存储提供者见 [备份 API](docs/backups.md)。

分享接收/动作处理与剪贴板读取、订阅见[分享与剪贴板](docs/sharing-clipboard.md)。
