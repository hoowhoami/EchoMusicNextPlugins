# 主题、完整皮肤与浮窗

主题和皮肤是候选贡献，注册后进入宿主原有主题中心或换肤抽屉，不自动选中。声明`theme`或`lyricsPage` capability，以及实际使用的`appearance.themes`、`ui.lyricsPage`、`appearance.snapshot`、`appearance.fonts`、`playback.context`、`windows.floating` features。版本仍为1.0.0。

## 复用主题设置

在清单中声明 `theme` 能力，按需把 `appearance.themes`、`appearance.themeControls` 和 `appearance.settingsInheritance` 加进 `requires.features`，让旧宿主识别缺少的功能。内置预设由宿主提供，无需在 `dependencies` 中安装主题插件。

```ts
ctx.theme.registerTheme({
  id: 'night',
  title: '夜色',
  extends: 'echo',
  material: { windowFrosted: true },
  colorMode: 'dark',
  settingsSections: [
    { id: 'transparency', default: 45, min: 15, max: 80 },
    'accent',
    'panelOpacity',
    'floatingFrost',
  ],
  settingsOrder: 'hostFirst',
  settingsComponent: 'Settings.qml',
  defaults: { sparkles: true },
  validate: (values) => typeof values.sparkles === 'boolean',
});
```

示例固定开启窗口毛玻璃，用户可以调透明度、强调色、播放栏遮罩和弹出层毛玻璃。要让用户也能开关窗口毛玻璃，去掉 `material.windowFrosted`，在 `settingsSections` 中加入 `{ id: 'windowFrost', default: true }`。固定值会覆盖同名设置。

所有主题都提供「背景遮罩」。宿主将 `backgroundShade` 放在播放栏遮罩之前，没有播放栏遮罩时放在末尾。可在 `settingsSections` 中显式指定位置和默认值，如 `{ id: 'backgroundShade', default: 30 }`。宿主统一默认 0%，与主题类型和深浅色模式无关。插件可通过 `defaults.backgroundShade` 为每个主题单独指定初始值和重置值。调节范围为 0–85%，浅色模式使用白色遮罩，深色模式使用黑色遮罩。切换深浅色保留用户设置。此项不改变窗口透明度，也不作用于播放页皮肤。

通过 `settingsSections: ['transparency', 'windowFrost']` 可额外提供窗口透明度、窗口毛玻璃。可省略 `settingsComponent`、`defaults` 和 `validate`，只用标准设置。要加自己的开关，包内的 `Settings.qml` 可以这样写。

```qml
import QtQuick
import QtQuick.Controls.Basic
import EchoMusic.PluginSdk
import EchoMusic.Theme

Item {
    id: form
    required property EchoPluginContext plugin
    required property EchoPluginViewContext page
    required property AppearanceConfiguration configuration
    implicitHeight: toggle.implicitHeight
    Switch {
        id: toggle
        text: "显示星光"
        checked: form.configuration.values.sparkles
        onToggled: form.configuration.patch({ sparkles: checked })
    }
}
```

背景组件从同一份 `configuration.values.sparkles` 读取开关。自定义区域作为一整块显示，默认 `pluginFirst`，也可用 `hostFirst` 将它放在标准设置下方。宿主负责滚动、分隔线、错误提示和恢复默认。每个插件主题独立保存，校验顺序是宿主字段校验、插件 `validate`、异步原子写入。拖动滑杆时可连续提交修改。控件可用性绑定 `configuration.active`，避免每次写入期间因 `busy` 变化而闪烁。

- `extends` 可选 `echo` 或 `solid`，只继承默认行为，不读取用户档案。自定义壁纸和其他插件不作为父主题。
- 省略 `settingsSections` 使用预设的全部标准块，显式列表按顺序替换，空列表只保留背景遮罩。也可单独声明列表。未知或重复块会被拒绝。对象的 `default` 改写首个配置键，插件 `defaults` 优先。`transparency`、`panelOpacity` 可在 0 到 100 内指定整数 `min` 和 `max`，`backgroundShade` 的上限为 85。
- 设置块与配置键分别为 `colorMode` → `colorMode`，`solidColor` → `seedColor`，`accent` → `accentSource/customAccent`，`atmosphere` → `coverAtmosphere/atmosphereHeight/atmosphereStrength`，`backgroundShade`、`panelOpacity` 和 `transparency` 使用同名键，`windowFrost` → `windowFrosted`，`floatingFrost` → `floatingFrosted`。
- 软件模式 `hostMode` 仅有 `system`、`light`、`dark`，对应 `appearance.mode` 的 0、1、2。当主题声明 `defaultMode` 为 `light` 或 `dark` 时，标准设置 `colorMode` 显示「主题默认」（`default`），首次使用和恢复默认时选中该项。其余主题初始跟随软件设置（`inherit`），不显示「主题默认」。用户手动选择后按主题保存。也可直接选择 `system`、`light`、`dark`。主题选择不会改写软件模式。`resolve({dark,systemDark,hostMode,coverColor,supportsWindowFrost,settings})` 改变明暗时最多重算一次。
- 宿主依次合并继承设置、公共 `material`、明暗分支、`resolve()` 和获授权的 `setOverride()` 所提供的外观字段。覆盖使用 `ctx.appearance.setOverride(id, { colorMode, light, dark }, priority)`。分支和解析结果支持 `material.transparency/panelOpacity`（0 到 100）、`accent.source`（`theme`、`cover`、`custom`）、不透明的 `accent.color` 和 `atmosphere.enabled/height/strength`（布尔值、20 到 100、20 到 200）。
- `ctx.appearance.snapshot` 可读取 `backgroundShade`、`panelOpacity`、`accentSource`、`coverAtmosphere`、`atmosphereHeight`、`atmosphereStrength`、`supportsWindowFrost`、`windowAppearanceError`、`colorModeOverridden` 和 `effectiveColorMode`。调用 `useTheme(id)` 可选择 `echo`、`solid`、`custom`，`custom` 需要已有图片。
- 通过宿主偏好接口修改外观时，只能写当前内置主题支持的调整项。三个内置主题各自保存 `transparency`、`windowFrosted` 和 `floatingFrosted`。插件主题可通过自己的 `material` 或 `windowFrost` 设置块控制它。

## 宿主液态玻璃材质

[液态玻璃插件](../plugins/liquid-glass/src/entry.ts) 只注册静态主题并声明材质。省略背景和调色板时沿用 Echo 的配色。省略预览图时，宿主根据明暗变体的材质绘制缩略图。

使用这项材质的插件在清单中设置 `requires.hostVersion` 为 `>=0.1.15`，并声明 `theme` capability 和 `appearance.themes`、`appearance.liquidGlass` features。下例注册静态主题，用户可以在「个性主题 → 静态」预览和选用。动态背景主题也可使用同一材质。

```ts
const crystal = ctx.theme.registerTheme({
  id: 'crystal',
  title: '水晶玻璃',
  type: 'default',
  material: {
    style: 'liquidGlass',
    refraction: 0.75,
    dispersion: 0.12,
    blur: 8,
    highlight: 0.8,
    elasticity: 0.6,
  },
  light: { background: { kind: 'color', color: '#dceef9' } },
  dark: { background: { kind: 'color', color: '#14243a' }, material: { highlight: 0.5 } },
});
if (!crystal) throw new Error(ctx.theme.errorMessage);
```

`material` 为公共配置，`light.material`、`dark.material` 和 `resolve()` 返回的材质按字段覆盖，临时外观覆盖最后应用。`style` 可选 `standard` 或 `liquidGlass`。折射、色散、高光、弹性取 0 到 1，玻璃的 `blur` 为 0 到 16，`thickness` 为 0 到 64 逻辑像素。省略厚度、模糊和高光时使用控件自身的默认值。宿主保留减少动效、软件回退和弹出层毛玻璃偏好。

宿主绘制共享按钮、播放栏和可用区域的滚动折射，主题不获得页面像素，无需 `graphics` 或 `backdropRead`。插件在自绘挂载中自行读取背景时，仍按 [GPU 纹理来源](gpu-texture-sources.md) 申请授权。

## 注册与配置

```ts
export function activate(ctx) {
  const theme = ctx.theme.registerTheme({
    id: 'night',
    title: '夜色',
    light: { palette: { main: '#e8edf3', text: '#18222b' } },
    dark: { palette: { main: '#18222b', text: '#e8edf3' }, mini: { background: '#20303f' } },
    miniComponent: 'Mini.qml',
    settingsComponent: 'Settings.qml',
    defaults: { glow: true },
    validate: (values) => typeof values.glow === 'boolean',
  });
  if (!theme) throw new Error(ctx.theme.errorMessage);
  const skin = ctx.ui.lyricsPage.registerSkin({
    id: 'wide',
    title: '宽屏',
    component: 'Page.qml',
    titlebar: 'none',
    tools: 'none',
    keepsHostBackground: true,
    defaults: { spacing: 24 },
    settingsComponent: 'SkinSettings.qml',
  });
  if (!skin) throw new Error(ctx.theme.errorMessage);
}
```

两个候选各有独立配置。`useTheme(id)`、`useSkin(id)`可显式应用本插件的局部ID或目录key，`openThemes/openSkins`打开实际宿主入口。完整皮肤可以替换整个播放页，不强制宿主封面、布局或底部播放栏；titlebar/tools分别选择host或none。Mini属于当前主题的独立呈现，不跟随播放页皮肤切换，也不维护另一份主题或播放器。

### 保留播放页背景

上例的 `keepsHostBackground: true` 让宿主在皮肤下方继续绘制用户选择的播放页背景。把 `Page.qml` 根项设为 `Item` 或透明的 `Rectangle`，移除原先铺满页面的底色。换曲淡化、背景律动、暂停冻结、透明度和毛玻璃都沿用内置播放页。播放页开合时背景和皮肤同步淡入淡出。跟随播放页的动态歌词壁纸也使用这个选项，按各屏的帧率运行。

这个布尔值按皮肤在 `registerSkin` 里声明。省略或传 `false` 时，皮肤加载成功后自行绘制背景。需要宿主背景时，在清单的 `requires.features` 中加入 `ui.lyricsPage.hostBackground`，旧宿主就能提示缺少能力。保留原有的 `lyricsPage` 权限和 `ui.lyricsPage` 功能声明。无需读取背景纹理、导入宿主内部组件或移动宿主对象。

## QML契约

主题背景、侧栏/播放栏装饰、Mini和完整播放页、专属设置均使用同一注入约定：

```qml
import QtQuick
import QtQuick.Layouts
import EchoMusic.Theme
import EchoMusic.Controls
import EchoMusic.PluginSdk
Item {
    id: root
    required property EchoPluginContext plugin
    required property EchoPluginViewContext page
    required property AppearanceConfiguration configuration
    implicitHeight: 600
    ColumnLayout {
        anchors.fill: parent
        EchoPluginLyricsView { Layout.fillWidth: true; Layout.fillHeight: true; page: root.page }
        EchoPluginPlaybackControls { page: root.page }
        EchoPluginProgress { Layout.fillWidth: true; page: root.page }
    }
}
```

`plugin.player`提供完整只读播放快照、队列和歌词模型。`lyricSnapshot()`按需返回完整歌词，与`ctx.lyrics.snapshot`共享当前文档的只读行数组，切行不重新投影整首歌词；`lyricsInfo`提供当前行、翻译/音译和偏移信息。`page.command(action,args)`调用真实宿主命令，返回operation表示分发结果；网络、播放和收藏的后续状态由同一宿主快照通知。对曲目敏感的操作可携带`revision`，不会作用到已经切换的新歌曲。组件失效、隐藏或账号变化时，旧操作拒绝或取消；曲目敏感操作及显式携带revision的命令也会在切歌后取消。音量、播放模式和浮窗等全局操作不因切歌失效。

自绘进度条可用 `page.player.lyrics.snapIndexAt(ms, durationMs)` 和 `singingStartAt(row)` 取得宿主落点。参见[歌词开关与自绘进度条](host-access.md#歌词开关与自绘进度条)了解授权、订阅和键盘处理。

`EchoPluginPlaybackControls`、`EchoPluginProgress`和`EchoPluginLyricsView`直接接受typed page，复用共享控件、原生歌词绘制及宿主时间源。封面可直接用`EchoCover`绑定`page.player.coverUrl`。不把PlaybackService、可写模型或裸Window交给作者。

## 动态专辑封面

在 manifest 的 `requires.features` 中追加 `playback.dynamicCover`。播放页皮肤将宿主注入的 `page` 传给组件，布局和圆角由皮肤决定。

```qml
import QtQuick
import EchoMusic.PluginSdk

Item {
    id: skin
    required property EchoPluginViewContext page

    EchoPluginDynamicCover {
        anchors.fill: parent
        view: skin.page
        radius: 16
    }
}
```

组件自动显示当前歌曲的静态封面。开启「动态专辑封面」和动效并播放时，宿主尝试无声循环播放视频，首帧可用后 `ready` 为真。无视频、加载中、备用地址耗尽或暂停时仍显示静态封面。无需自行轮询、创建 MediaPlayer 或申请 `kugouApi`、`mediaRead`、`hostSettings`。组件没有视频地址或播放器控制接口。

同一首歌的多个可见视图共享宿主查询和缓存，各自按需解码。隐藏组件、最小化窗口、切歌和退出皮肤时释放相应资源。暂时移出布局的组件请设 `visible: false` 或卸载。该组件跟随普通封面的动态开关，全屏封面背景沿用独立设置。

如需单独查询业务数据，声明 `kugou.api` 和 `kugouApi` 后直接调用 `plugin.kugou.request('albumDynamicCover', { albumAudioId: track.songId, albumId: track.albumId })`，其中 `track` 来自 `page.player.snapshot.track`。没有可用视频时操作成功，结果为 `null`。不要把临时地址写入设置或日志。业务能力无需使用 `permissions.request`。

## 页面与弹出层配色

插件正文需要按实际承载区域选择配色。自定义壁纸的页面文字可能为白色，而弹出层仍为浅色；`Theme.dark` 不能用于判断每个区域应使用黑字还是白字。不要将页面文字色与浮层卡片底色混用，也不要固定正文为黑色或白色。

| 区域                                           | 配色对象         | 文字与背景示例                              |
| ---------------------------------------------- | ---------------- | ------------------------------------------- |
| 普通页面                                       | `Theme.colors`   | `text`、`secondaryText`、`card`、`elevated` |
| 插件设置弹窗、`ui.showDialog` 正文、菜单等浮层 | `Theme.floating` | `text`、`secondaryText`、`card`、`elevated` |

弹窗的标题、关闭按钮和外框由宿主负责；正文不会因为装入弹窗而自动切换配色。`Theme.floatingText`、`Theme.floatingSecondaryText`、`Theme.floatingCard` 等是对应浮层颜色的快捷属性。`EchoButton`、`EchoSoftButton`、`EchoIconButton`、`EchoSwitch`、`EchoSlider`、`EchoSelect`、`EchoTextField` 和 `EchoTag` 等共享控件默认使用页面配色，放入弹窗时需要逐个绑定 `colors: Theme.floating`；只改外层 Rectangle 或 Label 的颜色不够。

页面与弹窗共用正文时，让正文显式接受 `ThemeColors`，并将同一配色对象传给内部控件。例如 `PanelBody.qml`：

```qml
pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import EchoMusic.Theme
import EchoMusic.Controls

ColumnLayout {
    id: body
    required property ThemeColors colors
    spacing: 12

    Text {
        Layout.fillWidth: true
        text: "领取进度"
        color: body.colors.text
        font: Theme.font(14, Theme.semiboldWeight)
    }
    Text {
        Layout.fillWidth: true
        text: "等待任务运行"
        color: body.colors.secondaryText
        font: Theme.font(12, Theme.regularWeight)
    }
    EchoSwitch {
        text: "自动运行"
        colors: body.colors
    }
    EchoSlider {
        Layout.fillWidth: true
        colors: body.colors
        from: 0
        to: 100
        value: 50
    }
}
```

普通页面使用 `PanelBody { colors: Theme.colors }`；`ui.showDialog` 加载的 `Panel.qml` 则显式传入浮层配色：

```qml
pragma ComponentBehavior: Bound
import QtQuick
import EchoMusic.Theme
import EchoMusic.PluginSdk

Item {
    required property EchoPluginContext plugin
    required property EchoPluginDialog dialog
    implicitHeight: body.implicitHeight

    PanelBody {
        id: body
        width: parent.width
        colors: Theme.floating
    }
}
```

自绘卡片也使用同一个 `colors.card`、`colors.border` 与 `colors.text`。这些属性保持 QML 绑定，主题、壁纸和外观预览变化后即可同步更新，不要只在 `Component.onCompleted` 时复制一次颜色。JS 读取 `ctx.appearance.snapshot` 时，根级颜色属于页面，`snapshot.floating` 属于浮层；快照中的浮层背景名为 `background`，QML `Theme.floating` 中对应 `elevated`。根级 `dark` 仍表示全局模式，不代表浮层背景明暗。

### 弹出层毛玻璃

宿主负责插件设置弹窗与 `ui.showDialog` 的外框材质，正文不需要再铺一层完整背景或增加模糊效果。插件自行创建浮层背景时，复用 `EchoPopupSurface`；其 `frostedEnabled` 默认绑定 `Theme.store.floatingFrosted`，不要写死为 `true`。关闭“弹出层毛玻璃”后应回到主题实色；软件渲染后端会自动使用实色回退。需要观察该偏好的 JS 组件可读取 `ctx.appearance.snapshot.floatingFrosted` 并订阅快照变化。

弹出层毛玻璃只控制浮层材质；频谱雾状模式、光晕等内容效果按各自设置运行。自定义背景若覆盖整个宿主弹窗，会遮住底下的毛玻璃；分区卡片与控件只绘制自身区域。

发布前至少检查浅色、深色、自定义壁纸白字、与页面明暗不同的浮层配色，以及毛玻璃开/关。覆盖文字、卡片、标签、按钮、开关、滑杆和下拉框的正常/禁用/悬停/焦点状态，并在弹窗已打开时切换外观设置，检查实时更新。

## 共享弹窗触发

插件自定义浮层直接复用宿主 `EchoMusic.Controls`，无需再实现“按下先关闭、点击又打开”的防重入逻辑。下面是可嵌入页面或弹窗正文的子组件；`ui.showDialog` 的根组件仍需按前文声明 `plugin` 和 `dialog` 属性：

```qml
pragma ComponentBehavior: Bound
import QtQuick
import EchoMusic.Controls
import EchoMusic.Theme

Item {
    id: panel
    property ThemeColors colors: Theme.colors
    implicitHeight: trigger.implicitHeight
    EchoButton {
        id: trigger
        colors: panel.colors
        text: "更多"
        onClicked: owner.toggle()
    }
    EchoPopupLoader {
        id: owner
        hostItem: panel
        sourceComponent: EchoAnchoredPopup {
            anchorItem: trigger
            preferredWidth: 240
            implicitHeight: 100
            contentItem: EchoTextLine {
                text: "插件操作"
                color: Theme.floating.text
            }
        }
    }
}
```

页面沿用 `Theme.colors`；嵌入弹窗正文时传入 `colors: Theme.floating`。`anchorItem` 决定定位，`triggerItem` 默认与它相同；如果定位使用整个字段或标题区，把 `triggerItem` 指向真实按钮。共享组件使用 Qt 的 `CloseOnPressOutsideParent` 排除触发区，按钮点击只切换一次，点击其他控件仍可关闭浮层并执行该控件的原操作。不要覆盖 `parent`、另加全窗点击层或用悬停状态阻止外部关闭。

同一所有者呈现多个目标时，使用 `owner.toggle({kind: "speed", anchorItem: trigger})`：给定属性均相同则关闭，不同则切换呈现。退出动画期间再次触发会重新打开，旧销毁回调不会释放新打开的实例。程序化展示、纯悬停说明和编辑输入继续 `open()`，模态 `EchoDialog` 保留原遮罩；非模态 `EchoDialog` 可指定 `triggerItem` 并由同一个 `toggle()` 驱动；自定位置也须避开其只读 `triggerRect`，并按 `placementItem` 限界。常规按钮浮层优先使用自动定位的 `EchoAnchoredPopup`。

按钮型原生菜单使用 `owner.togglePopup(trigger, 0, trigger.height)`，共享所有者自动应用触发区排除及 Escape 关闭；右键菜单仍用 `popup()`。关闭后 `owner.item` 为空并完整销毁，重开时重新读取实例。持久业务状态放在插件服务或外部所有者；插件停用、宿主隐藏和父组件销毁继续按原作用域退出。`ctx.ui.showDialog()` 的创建及句柄契约保持原样，嵌套浮层同样可使用这些控件。

## 配置与生命周期

主题设置弹窗由宿主提供统一的正文边距、配置错误提示和恢复默认入口。主题的 `settingsComponent` 只需提供设置项并按宿主宽度计算 `implicitHeight`，无需重复提供同一配置的重置按钮或错误提示。

每个可见组件拿到受自身作用域保护的配置句柄，共享同一份`configuration.values`和持久写入队列。`patch`验证合并后的完整JSON，`reset`回默认值；每份配置64KiB、写入队列有界。返回true表示已接受，`busy`降为false且`values`变化表示持久提交，失败读取`errorMessage`。配置保存在安装私有data目录，参与更新快照/回滚和卸载数据选项。注册尚未提交时不接受写入。停用后不接受新写入，已经接受的写入先排空。

隐藏/最小化、退出或切换贡献时销毁组件树，恢复显示按需创建；仅注册或列出候选不会创建隐藏页面、设置或Mini。主题提供者停用保留选择意图并暂时回退，恢复后重新解析；皮肤失败回封面并重置选择，用户显式重选才重试。失败按注册revision记录，不循环自动加载。

## 当前曲目的高潮标记

在清单的 `requires.features` 中声明 `playback.climax`，即可读取与宿主进度条相同的只读模型；无需 `kugouApi` 或再次调用 `songClimax`。

```ts
export function activate(ctx) {
  ctx.player.on(
    'bridge-climax',
    'climaxchange',
    (state) => {
      const marks = [];
      for (let i = 0; i < ctx.player.climax.count; ++i) {
        const row = ctx.player.climax.row(i);
        marks.push({ start: row.start, end: row.end });
      }
      // 将 marks 与 state.durationMs 交给自己的桥接发送逻辑。
    },
    true,
  );
}
```

`start/end` 是宿主归一化后的 0–1 比例，不是毫秒；换算时间可乘回调快照的 `durationMs`，二者相等表示单点。无数据时 `count` 为 0，越界 `row(i)` 返回空对象。标记异步到达、时长变化使标记重新归一化，以及切歌、账号会话变化或切到 MV 音源清空数据时，会发出更新；即使数量不变，内容变化也通知，内容未变不重复通知。QML 可将模型直接交给视图，或监听 `climax.changed`。`player.on` 返回的租约支持 `dispose()`，停用或账号作用域退休后不再交付回调；`immediate: true` 在订阅生效后交付当前状态，避免错过插件激活前已就绪的标记。

## 外观

主题type提供default/solid/dynamic分类；defaultMode 可声明为 system、light 或 dark。主题light/dark和同步resolve可贡献palette、floating、mini、background、surface、accentGradient和pageTransition。颜色为Qt颜色字符串；图片/视频、QML组件、预览均为包内相对资源。background支持color/gradient/image/video，stops最多8个、位置单调；surface按语义区域指定0–1透明度。页面过渡使用原生位移、缩放和透明度，遵循减少动效，不使用CSS。

`ctx.appearance.snapshot`与`ctx.fonts`复用ThemeStore及完整字体回退链。用户显式字体、强调色、透明度、系统材质和减少动效优先。插件自己的动画也应读取motionEnabled，重资源须属于可见组件scope。

`ctx.windows.snapshot/command`统一控制Mini和桌面歌词的显示、面板、置顶等设置、锁定和有效窗口边界。窗口未开时查询不创建窗口；边界设置需要窗口已打开并满足宿主原生尺寸范围。窗口定位、拖动、持久化和关闭仍由FloatingPlayerController负责。

## 弹窗和抽屉的加载界面

宿主及插件QML共用 `EchoDialog` / `EchoDrawer` 的 `loading`、`loadingText` 和 `loadingComponent`。未传自定义组件时显示宿主转圈动画与文案；`loadingText: ""` 隐藏文案。自定义组件整体替换正文加载区域，按需引用外层文案，不再叠加默认文字。`errorMessage` 非空优先显示错误反馈；`contentReady` 表示正文完成实例化且无显式加载/错误，不等同业务资源已就绪。

```qml
EchoDialog {
    id: panel
    heading: "分享"
    loading: model.preparing
    loadingText: "正在生成分享卡片…"
    loadingComponent: Component {
        Item {
            implicitHeight: 180
            // 可在这里绘制骨架、进度或动画，也可使用panel.loadingText。
        }
    }
    body: Component { ShareContent {} }
}
```

`EchoDrawer` 同样支持这些属性，以 `headerContent`、`body`、`footerContent` 配置三个区域。使用共享加载能力时通过 `body` 提供正文，避免覆盖整个 `contentItem`。加载切换保留正文实例、草稿和当前弹层，只替换正文区域，不重播打开动画；自定义加载实例在加载结束时销毁。关闭沿既有标题按钮、Escape及遮罩配置，默认加载区不另加取消按钮。

`ctx.ui.showDialog()` 对应的JS配置中，`loadingComponent` 使用包内QML文件路径，加载组件收到必需的 `plugin`、`dialog` 属性；共享QML组件本身则传 `Component`，使用QML原生上下文与绑定。调用者声明 `ui.dialogs.loading`，完整示例见[SDK](sdk.md)。
