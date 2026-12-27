# @echomusicnext/plugin-tools

开发用echo-plugin CLI，依赖固定TypeScript/esbuild/Acorn/Ajv。工具不进入宿主运行时。

```sh
echo-plugin build ./my-plugin --out ./dist
echo-plugin validate ./dist/org.example.my-plugin-1.0.0.echomod
echo-plugin build-index --root ./
echo-plugin check-sdk --host /absolute/echomusicnext
echo-plugin sdk-sync --host /absolute/echomusicnext
echo-plugin test-host ./dist/my-plugin-1.0.0.echomod --host /absolute/echomusicnext --runtime-test /absolute/echo-plugin-runtime-test
```

build先严格类型检查，再bundling/transpile，资源仅复制config.assets，校验成功后替换前一份工具产物；失败保留上次可用目录，不执行插件构建脚本。validate检查manifest/版本/能力、ES2016模块图、activate导出、路径/链接、文件数/字节限额与原生QML声明。QML组件和生命周期需真实Qt验收。SDK按npm包名解析，workspace和独立打包安装均可用。

1.0.0的build正式输出.echomod并保留开发目录；validate同时支持两者，容器验证包含CRC/路径/链接/预算。源schema2的产物/哈希及插件依赖见[插件指南](../../docs/plugin-packages.md)。

官方索引只收录 id/repo/ref/path；应用从作者 manifest.json 的 distribution 读取通用包或各平台包的地址和哈希，作者升级无需修改官方源。完整字段与发布顺序见[发布指南](../../docs/plugin-packages.md)。

```sh
# 先发布实际包，再用其内容生成作者 manifest 的发布字段。
echo-plugin publish-manifest dist/my-plugin-1.0.0.echomod \
  --artifact https://github.com/author/my-plugin/releases/download/v1.0.0/my-plugin-1.0.0.echomod \
  --out my-plugin/manifest.json
# 仅首次收录时提交生成的定位。
echo-plugin index-entry dist/my-plugin-1.0.0.echomod \
  --repo https://github.com/author/my-plugin --path my-plugin
```

命令只生成本地文件，不上传或推送。`prepare-index` 在 `dist/` 生成包和 `dist/publications/<pluginId>.json` 候选清单，保留源码 manifest 的现有发布信息，仅更新索引定位并保留第三方条目；`check-index` 离线校验定位，`check-published` 校验远端 manifest、包哈希和完整清单。

官方包由手动 CI 上传 GitHub Releases，完成公开下载校验后提交作者 manifest；包不提交到 Git。首次迁移保留旧包原始字节和 Git 历史，详见[发布指南](../../docs/plugin-packages.md#官方-release-发布)。

`check-published --scope official|third-party|all` 按作者仓库选择校验范围，默认 `all`；源仓库来自 `echo-plugin.build.json.repository` 或 `--repo`。官方构建与第三方发布校验使用独立的手动 Actions，第三方失败不阻塞官方打包。

`test-host <package.echomod>` 直接验证独立作者的实际包，无需官方源或本地构建清单；省略包路径才批量构建本仓库插件。索引类型为 SDK 的 `PluginSourceIndex` / `PluginSourceEntry`。

GPU 着色器可在 plugin.config.json 的 shaders 中声明 source/output/target（rhi 或 quick），由匹配宿主 Qt 版本的 qsb 编译并验证跨后端包。设置 ECHO_QSB 或将 qsb 放入 PATH。编译失败保留旧产物，发布信息与包仍执行哈希校验。详见[GPU 绘图](../../docs/graphics.md)。

打包时可设置 `ECHO_NATIVE_SHADER_PACKS` 导入完整三端着色器缓存，并以 `ECHO_SHADER_PACK_TOOL` 指定 Qt6.12.1 的原生合并/校验工具。声明在本地构建清单 `nativeShaderPlugins` 中的插件，发布准备缺少完整缓存会失败；工具与编译器不进入运行包。见[原生着色器预编译](../../docs/graphics.md#原生着色器预编译)。

`test-host --suite startup` 检查真实宿主契约、包启动、只读启动标记在插件呈现和重载时的一致性。

`test-host --suite ab-loop` 通过宿主播放本地音频，检查 AB 循环、倍速、曲尾、切歌和插件作用域取消。

`test-host --suite climax` 保留真实宿主契约和实际包启动检查，并定向执行高潮标记共源投影、异步到达、时长变化及会话/停用回归。

`test-host --suite favorites` 保留真实宿主契约/包启动检查，定向执行自定义曲目收藏的生产底栏、页内状态同步与取消回归；完整 SDK 验收仍使用默认 `all`。

`test-host --suite touchpad` 校验真实宿主契约与插件包启动，离屏验证触控板分包、双指平移缩放、照片墙输入和插件订阅生命周期。使用注入的触点，Windows 设备兼容性需单独实测。
