# 插件监听接口迁移指南

本次调整移除了全量监听接口。使用旧方法的脚本可能在激活时失败，引用已删除信号的 QML 可能无法加载或停止更新。更新 SDK 后请重新检查脚本与 QML，并在目标宿主上实际打开相关界面。

## 按依赖替换

| 已移除                                         | 替代方式                                                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| `ctx.onPlayerChanged`、`player.changed`        | QML 绑定需要的属性，脚本连接对应的信号                                             |
| `player.eventOccurred`                         | 用 `player.on(id, event, callback, immediate)` 分别注册需要的事件，每项使用独立 ID |
| `page.changed`                                 | 页面有效性用 `page.active` 或 `activeChanged`，播放数据用 `page.player` 的具体属性 |
| `part.changed`、对应的 `Connections.onChanged` | 绑定具体属性，或在需要执行副作用时连接对应信号                                     |
| `ctx.ui.parts.observe`                         | 改用 `observeChanges`，在选择器与回调之间传入变化组数组                            |

只迁移表中的对象。配置、模型等其他对象仍有各自的 `changed` 信号。事件对象中的 `type === 'changed'` 也仍然有效。

在 manifest 的 `requires.features` 中保留已有能力，按实际用到的接口追加以下条目。缺少必需能力的宿主会拒绝加载，避免新版 QML 在旧宿主上启动后才报错。

| 能力                      | 用途                                                        |
| ------------------------- | ----------------------------------------------------------- |
| `playback.currentTrack`   | 当前曲目及同曲资料更新                                      |
| `playback.properties`     | 播放属性独立通知和页面有效性信号                            |
| `ui.parts.changes`        | 部件分类通知、局部尺寸、按组订阅                            |
| `ui.parts.scrollPosition` | 滚动位置和到底状态。用作变化组时同时声明 `ui.parts.changes` |

## 播放数据与页面生命周期

一次性读取可使用 `player.snapshot` 或有效页面的 `page.snapshot`。在持续 QML 绑定中读取快照的单个字段也会订阅整份快照，包括高频进度更新。

- 只显示标题时直接绑定 `page.player.title`。音量、播放模式、收藏状态、收藏处理中、私人电台状态和封面色分别使用 `volume`、`playMode`、`favorite`、`favoriteBusy`、`personalFm` 和 `coverColor`。
- 需要曲目资料时使用 `currentTrack`。同一播放源的资料补全也会通知。只关心播放源切换时用 `ctx.player.on('source', 'trackchange', callback, true)`。
- 进度使用 `positionMs`，时钟锚点使用 `clock`。页面有效性使用 `page.active`。需要在页面关闭前处理资源时使用 `aboutToClose`。
- 动作和侧栏的状态函数直接读取所需的可通知属性。依赖会随执行分支更新。普通 JS 变量自身没有 Qt 属性通知。

脚本直接连接信号时要手动初始化和断开。以下示例的 `render` 由调用方提供。

```ts
function watchTrack(ctx: EchoPluginContext, render: (track: PluginTrack) => void) {
  const update = () => render(ctx.player.currentTrack);
  ctx.player.currentTrackChanged.connect(update);
  ctx.onDispose(() => ctx.player.currentTrackChanged.disconnect(update));
  update();
}
```

## 部件与列表行

`ctx.ui.parts.observeChanges(id, selector, changes, callback, immediate = true)` 返回可撤销租约，注册失败返回 `null`。每个变化组只观察匹配实例。重复组去重，未知组会导致注册失败。

| 变化组                             | 适用场景                                  |
| ---------------------------------- | ----------------------------------------- |
| `[]`                               | 仅跟踪实例加入和移除                      |
| `event`                            | 显式交互事件，用 `event.event` 区分事件名 |
| `modelContext`                     | 目标自身的行数据和模型上下文              |
| `state`、`visuals`、`palette`      | 控件状态、外观、色板                      |
| `visible`、`structure`             | 有效可见性、结构声明                      |
| `localSize`、`geometry`            | 变换前的本地尺寸、窗口坐标或变换          |
| `scrollPosition`、`scrollAtBottom` | 滚动容器位置、是否到底                    |

所有组合均保留后续 `added` 和 `removed`。`immediate: false` 只省略现有实例的首次加入通知。同一实例在一轮事件循环内合并属性变化，加入时读取最新值即可。交互事件独立投递。实例移除后引用失效，列表复用时不要用旧引用操作新行。

```ts
const lease = ctx.ui.parts.observeChanges(
  'row-activation',
  { role: 'song.row' },
  ['event'],
  ({ type, event, part }) => {
    if (type !== 'event' || event !== 'activated' || !part.valid) return;
    // 仅在交互发生时读取本行数据。
    const row = part.modelContext.values.song;
    if (row) handleRow(row);
  },
  false,
);
if (!lease) throw new Error(ctx.ui.parts.errorMessage);
```

示例中的 `handleRow` 是调用方提供的函数。读取本行上下文需声明 `ui.parts`、`ui.models.context` 和 `ui.parts.changes`。需要持续展示行数据时，直接绑定该行的 `part.modelContext.values.song`，或订阅 `['modelContext']`。不要把当前播放曲目当成每一行的数据源。

## 跟随容器的悬浮控件

使用 `role: 'scroll.container'` 的前景插入位置，根项占据挂载区域，子项通过锚点贴边。仅关心滚动位置和是否到底时，调整视口高度无需执行脚本重新定位。

```js
ctx.ui.parts.contribute(
  'edge-control',
  { role: 'scroll.container' },
  { operation: 'insert', position: 'foreground', component: 'qml/EdgeControl.qml' },
);
```

```qml
import QtQuick
import QtQuick.Controls.Basic
import EchoMusic.PluginSdk

Item {
    required property EchoPluginContext plugin
    required property EchoUiPartRef part
    Button {
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.rightMargin: 12
        anchors.bottomMargin: 60
        visible: part.valid && part.visible && part.scrollPosition > 0 && !part.scrollAtBottom
        text: qsTr("到底部")
        onClicked: part.invoke("bottom")
    }
}
```

其他角色或无效引用的 `scrollPosition` 为 0、`scrollAtBottom` 为 false。替换控件需要本地尺寸时使用 `part.localSize.width` 和 `part.localSize.height`。只有跨坐标系定位才需要 `geometry` 和 `mapPoint`。

## 升级自查

1. 检查脚本里的旧方法、信号连接以及 QML 中 `Connections` 的目标类型。运行类型检查和宿主加载测试。
2. 分别验证切歌、同曲资料更新、进度、音量、列表行复用、滚动到底与窗口缩放。确认仅依赖单项属性的回调不会被无关变化触发。
3. 提前结束订阅时调用租约的 `dispose()`。检查换账号、关闭页面和停用后的回调与失效引用。
