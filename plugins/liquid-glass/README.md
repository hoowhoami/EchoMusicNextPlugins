# 液态玻璃

需要 EchoMusicNext 0.1.17 或更高版本，并支持 `appearance.liquidGlass`、`appearance.themeControls` 和 `appearance.settingsInheritance`。安装并启用插件后，打开「个性主题 → 静态」，点击「液态玻璃」旁的眼睛预览，点击卡片选用。安装时保留当前主题。

点击齿轮可调深浅色模式、强调色、背景氛围、背景遮罩、播放栏遮罩、窗口透明度、窗口毛玻璃和弹出层毛玻璃。初始值沿用 Echo 默认设置，之后独立保存。恢复默认保留液态玻璃材质。搜索框、按钮、页签和播放栏由宿主绘制，滚动折射需要硬件渲染。弹出层仍由「弹出层毛玻璃」开关控制。

插件只申请主题权限。停用会撤下主题，重新启用时会恢复仍选中的主题。卸载会清除该主题的选择。

在插件仓库根目录运行以下命令可单独构建安装包。

```sh
npx echo-plugin build plugins/liquid-glass --out dist
```
