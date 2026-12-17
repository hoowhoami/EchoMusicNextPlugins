# Qt 组件纹理接入 GPU

声明 `graphics.textureSources` feature 和 `graphics` capability。`surface.importTextureSource(item)` 返回只读 `EchoGpuResource`，由当前画布持有；相同画布重复导入同一对象复用租约。输入必须是同一插件激活、同一窗口的真实 Qt Quick 对象，包含 `plugin` 呈现上下文；普通 JS 对象不能代替它。

先为插件自己的源组件明确设置 `layer.enabled: true`，或提供完整的非 atlas texture provider，再导入。宿主不修改源的父级、layer、显隐和输入。插件可以管理自己位于视口外的缓存层；导入不等于窗口截图，不包含父级变换、裁剪或最终根 opacity。

```qml
Item {
    id: sourceLayer
    property var plugin: root.plugin
    width: 320
    height: 64
    layer.enabled: true
    Text { text: "Hello 星"; font.pixelSize: 28 }
}
EchoGpuSurface {
    id: effect
    graphics: root.plugin.graphics
    property var sourceTexture
    Component.onCompleted: sourceTexture = importTextureSource(sourceLayer)
    // Pass sourceTexture.id as a texture binding with an ordinary sampler.
}
```

`ready` 对借用源表示 Qt 纹理已经可采样；对自建资源表示定义可用于提交，并不保证当前设备已分配资源。先安装持久图，等待源 ready 后再做一次性 enqueue；未就绪的源不会用 CPU 截图代替。provider 内容变化按需唤醒画布，`continuous: false` 也能更新；重新配置 provider 后可再次 import/requestFrame。字体组件自己的准备完成状态仍须独立检查，纹理 ready 不保证已有非空字形或屏幕已经呈现。

GPU 使用在渲染线程借用 Qt 的 QRhiTexture，必要时先更新动态 layer；没有 grabToImage、PNG 编码或 CPU 上传往返。纹理所有权仍归 Qt，借用不会重复计入插件自建 GPU 分配；这不代表源 layer/字体缓存没有成本，源所有者仍需限制其缓存。

源只允许 sampled binding。不能 CPU 写入、存储图像写入、作为渲染/传输目标、直接 readback/copy 或导出分享 token；需要处理后的副本时先渲染至插件自建目标，再按已有接口读回/传输。每个消费者分别导入源。4096物理像素单边、8M像素、最多4096项的源子树；不接受包含 EchoGpuSurface 的源或自身/祖先反馈。不支持跨窗口、跨RHI或外部原生句柄。Image 的 atlas 子区域需要显式完整 layer，不能按0..1误采整张图集。

源销毁/换窗口、源上下文退休、消费者销毁/更换 graphics、账号变化及停用使租约失效。暂停/隐藏消费者回收其 GPU 状态和订阅；恢复重新解析 provider，底层资源更换时 generation 增长。源自身及其 Qt 缓存的创建和释放仍由源组件管理；已经编码的 GPU 工作不能回滚。

## 色彩与 alpha

采样保留源 texel 原值，不隐式转换颜色空间。常规 Qt Quick RGBA8 layer 是预乘的编码颜色；现有插件 GPU 工作纹理使用预乘线性值。将这种源送入现有线性输出链前，先解预乘、解码 sRGB，再乘 alpha：

```glsl
vec4 p = texture(sourceImage, uv);
vec3 c = p.rgb / max(p.a, 0.000001);
vec3 linear = mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)),
                  greaterThan(c, vec3(0.04045)));
color = vec4(linear * p.a, p.a);
```

自定义线性/浮点 provider 按自身的采样约定处理，不能重复解码。默认 HDR、普通窗口和 Windows 合成路径没有变更。

## 与 GlyphRun / ImageCapture 的关系

GlyphRun 仍负责字体回退、连字、原生指标、准备和绘制。组件纹理导入不提供字形 atlas、UV 或字形实例表；需要直接采样字形时使用 [字形图集 API](gpu-glyph-atlases.md)，两者不互相替代。启用原生文字层后可在此基础上增加 RHI 后处理；应同时等文字组件与借用纹理就绪。ImageCapture 的编码文件用于持久资产/导出，职责也继续保留。

## 局部背景纹理

主窗口内由 `ui.parts.mount` 或 `ui.parts.contribute` 创建的组件按用途声明 `graphics.liquidGlass`（内置材质）或 `graphics.backdropTexture`（自定义采样），并声明 `graphics`、`backdropRead` 两项 capability。先在插件入口按需申请授权。用户可随时撤销。背景可能包含个人信息，授权前请说明用途。只读限制保护的是宿主原纹理，插件可以另行渲染和读取自己的输出。

```ts
await awaitOperation(ctx.permissions.request('backdropRead', '在搜索浮层中根据背景绘制折射'));
```

### 内置液态玻璃

`LiquidGlass` 随宿主提供，插件不需要打包着色器。把它放在图标或文字下方，让原控件继续处理点击与焦点。它自行获取所在区域的背景，无需再放一个 `BackdropTexture`。宿主可在「个性主题 → 主题 → 静态」选用「液态玻璃」。只需让宿主绘制玻璃按钮的主题可直接声明[共享材质](appearance.md)，无需读取背景。「弹出层毛玻璃」保留原有独立开关。两者均不会授权插件或切换插件的独立组件。

```qml
import QtQuick
import EchoMusic.PluginSdk

Item {
    id: view
    required property EchoPluginContext plugin
    required property EchoUiPartRef part

    LiquidGlass {
        anchors.fill: parent
        graphics: view.plugin.graphics
        radius: 24
        thickness: 18
        refraction: 0.65
        dispersion: 0.12
        blur: 8
        highlight: 0.8
        interactive: true
    }
}
```

示例使用默认值。`radius` 为逻辑像素，最大为短边的一半。`thickness` 控制边缘折射宽度，最大为 64 逻辑像素且不超过短边的一半。`refraction`、`dispersion`、`highlight` 分别控制折射、色散和反光，取值 0–1。`blur` 控制采样扩散强度，取值 0–16。`interactive` 在允许动效时让高光跟随指针，不接管点击。`tint` 默认使用 18% 的主题浮层色。

一排按钮共用一个 `LiquidGlass` 时，将它放在整行下方，设置 `anchors.fill: parent` 和 `buttonGroup: true`。这个选项默认关闭。开启后整组只有一层玻璃，上下边平直，两端半圆，半径随短边自动更新。此时忽略 `radius` 和 `interactive` 的指针追光。每个按钮保留独立的点击、键盘焦点和悬停底色，按钮自身背景设为透明。

只读 `ready` 表示已获得背景并启用了着色器。没有授权、资源不足或后端不支持时显示 `fallbackColor`（默认主题浮层色），恢复后自动切回。组件不会自行弹出授权请求。下面的采样范围、预算和释放条件也适用于内置材质。

### 自定义采样

在挂载组件内用 `BackdropTexture` 的位置和尺寸指定采样矩形。下面的 `source` 是 Qt Quick 默认片段着色器使用的采样器名。自定义着色器可按自己的法线和 UV 偏移采样。

```qml
import QtQuick
import EchoMusic.PluginSdk

Item {
    id: view
    required property EchoPluginContext plugin
    required property EchoUiPartRef part

    BackdropTexture {
        id: glass
        anchors.fill: parent
        graphics: view.plugin.graphics
    }
    Rectangle {
        anchors.fill: parent
        visible: glass.texture === null
        color: "#30343a"
    }
    Loader {
        anchors.fill: parent
        active: glass.texture !== null
        sourceComponent: ShaderEffect {
            property var source: glass.texture
        }
    }
}
```

使用 RHI 时另声明 `graphics.rhi` 与 `graphics.textureSources`。在同一插件和窗口的画布已就绪且 `glass.texture` 非空时，调用 `surface.importTextureSource(glass.texture)`，将返回资源的 `id` 作为只读 texture binding，搭配 sampler。首次绘制后通过资源的 `ready` 和 `generation` 跟踪原生纹理。收到 `textureChanged` 后放弃旧绑定，非空时重新导入和提交。不要写入、分享或直接回读借用纹理。

- 浮层位于主场景上方时，可取主场景中的背景和正文。整个 Overlay（包括其它弹窗）、系统桌面和系统材质均不在采样范围。
- 同一插件在主场景内有挂载时，改取独立的主题背景层（含播放栏面板底色）。这里不含其上的正文、其它控件或弹窗内容。若采样会包含本插件的主题或挂载，返回空。这个接口无法在任意两层之间截取最终合成画面。
- 采样矩形必须完整落在挂载范围、祖先裁剪、源和窗口内。按实际场景缩放和窗口 DPR 分配，单边最多 4096 设备像素、最多 8 Mi 像素，受 16 个绘制面及渲染目标预算约束。旋转、镜像、越界、预算不足、软件渲染、登录、验证及未开放的窗口或场景均使用回退。
- 隐藏、最小化、撤权、账号或呈现切换会释放旧资源。恢复可用时以新纹理为准。插件可通过 `enabled` 主动停用采样，独立于宿主浮层的模糊开关。
