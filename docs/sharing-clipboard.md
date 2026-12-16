# 分享与剪贴板

分享插件可注册通用解析器和处理器，复用宿主的分享入口、链接、确认提示和内容导航。解析规则与卡片等呈现归插件；宿主不绑定插件ID、站点或文本格式。

## 声明与授权

按用到的接口在`requires.features`声明`sharing.resolvers`、`sharing.handlers`、`sharing.operations`、`clipboard.read`、`clipboard.changed`。在`capabilities`声明`sharing`或`clipboardRead`。文本/图片写入仍只用原`clipboard.write` feature，不自动获得读取权限。

```ts
import { awaitOperation } from 'echo:plugin-sdk';

await awaitOperation(ctx.permissions.request('sharing', '识别分享文本并处理分享动作'));
```

sharing授权涵盖候选分享文本（可能来自剪贴板）和宿主分享处理。clipboardRead授权允许主动读取系统剪贴板文本并订阅变化。授权可被撤销；安装内容变化后沿宿主现有授权规则处理。

## 接收分享

先授权，再从主激活context注册。提供方收到`{text,source,request}`，source为`clipboard`、`external`或`plugin`；返回目标或null，可以返回Promise。解析不应产生复制、导航或发送等副作用。

```ts
const registration = ctx.sharing.registerResolver('external-links', {
  priority: 10,
  async resolve({ text, request }) {
    const link = extractSupportedLink(text); // 插件自己的格式识别
    if (!link) return null;
    // 异步HTTP使用request.context.net.request，继承宿主代理/预算/取消。
    return await resolveSupportedLink(link, request.context);
  },
});
if (!registration) throw new Error('分享解析器未注册');
```

目标为`{type,id,query?}`，type支持`song`、`playlist`、`artist`、`album`、`plugin`、`listen-together`。歌曲id是32位音频hash；query是字符串键值，可保留`albumAudioId`、`albumId`等既有身份。宿主校验目标并通过原有分享落地页读取内容，不接受任意宿主QObject或路由。

歌单有正式集合 ID 时直接使用该 ID。网页只提供短码时，保留非空目标 id，并把创建者与公开歌单编号作为十进制字符串一并返回，例如 `{ type: 'playlist', id: '3zb7tta9zqz087', query: { userid: '589524259', specialid: '8266680' } }`。宿主用二者查询正式集合 ID 再打开详情。不要把 `gcid_` 短码当成集合 ID，也不要把分享者当成创建者。

需要直接查询时，声明 `kugou.api`、`kugou.playlistSpecialId` 和 `kugouApi` 能力，调用 `ctx.kugou.request('playlistDetails', { creatorId: '589524259', specialId: '8266680' })`。返回已有的歌单详情数组。此参数组合和批量 `{ ids }` 互斥。只返回解析目标的插件无需调用此接口。

原生分享链接先于插件解析。其它输入按priority从高到低，同值按稳定注册键依次尝试。返回null、非法目标、异常或超时让后续解析器继续；穷尽返回null。剪贴板识别后仍由宿主显示“打开”提示，用户点击才导航。新文本、换账号或关闭取消旧结果，房间邀请保持预览确认。

## 发起分享

```ts
const registration = ctx.sharing.registerHandler('song-cards', {
  types: ['song'], // 省略覆盖全部六类资源
  async handle(input) {
    if (!canPresent(input.target)) return false;
    await showSharePanel(ctx, input); // 用主激活ctx承载持续UI
    return true;
  },
});
```

input包含`target`、`title`、`metadata`、`text`、`url`、`appUrl`和`request`。metadata是宿主已持有的公开投影，资料可缺失；歌曲来自PlaybackTrack公开值，不能假定每种资源都有封面。链接/文案由宿主生成，保留当前分享者及完整目标参数。

处理器返回true表示已经处理；false、非法返回值、异常或超时让后续处理器尝试，全部让出后沿原行为复制链接。处理器抛错前自行产生的外部副作用不能回滚，应只在接管成功后返回true。取消不执行默认复制。

插件主动操作：

```ts
const target = await awaitOperation(ctx.sharing.resolve(text));
if (target) {
  await awaitOperation(ctx.sharing.open(target));
  await awaitOperation(ctx.sharing.share(target, { title: '分享标题', metadata: {} }));
  await awaitOperation(ctx.sharing.copy(target, '分享标题'));
}
```

`copy`明确绕过处理器，适用于面板中的“复制链接”；不要在处理器里重新调用`share`。同一轮分享未结束时新share返回Busy；解析器重入自身resolve返回InvalidState。`resolve`只解析，不执行导航或复制。

## 请求取消与租约

每次提供方尝试最多15秒。注册表最多128项，最多32个并发解析；文本最多65536个UTF-16单位，目标沿宿主链接边界校验。注册时的提供方快照用于本轮，替换/退休后旧实例不能交付。

`request.context`用于本轮I/O，完成、失败、超时、取消时退休并取消在途操作。它可能因scope预算不可用而不调用提供方，随后走后续提供方。持续UI使用主激活ctx；勿缓存request.context或在后台复用。账号变化、撤权、停用取消本轮并退休注册，迟到Promise不能修改新状态。租约的`dispose()`撤销注册；处理`ctx.kugou.accountChanged`后按需重新授权、注册。

## 主动读取剪贴板

```ts
await awaitOperation(ctx.permissions.request('clipboardRead', '读取用户复制的文本'));
const text = await awaitOperation(ctx.clipboard.read());
const watcher = ctx.clipboard.onChanged('clipboard-watch', async () => {
  const current = await awaitOperation(ctx.clipboard.read());
  consumeText(current);
});
// 不再需要时：watcher?.dispose();
```

`onChanged(id, callback, immediate?)`在授权后注册，返回租约或null。通知不携带剪贴板内容；省略immediate不立即回调。复用同id替换旧订阅。原生事件在回调在途时合并，最多保留一个后续通知，不轮询，不保证逐次记录每一次变化。读取完整文本上限1MiB UTF-8，超限LimitExceeded而非截断；图片/其它格式读取不在此API。平台的剪贴板访问/事件时机沿Qt和桌面系统限制。

授权被撤销、账号变化或插件退休后不再通知，需重新注册。异步回调中的读取和其它操作继续遵守scope取消与授权检查。

## 直接复制捕获图片

声明 `clipboard.writeImageCapture` feature 后，将就绪的 `ImageCaptureLease` 交给宿主：

```ts
try {
  // capture 是已经 ready 的 ImageCaptureLease。
  await awaitOperation(ctx.clipboard.writeImageCapture(capture));
} finally {
  capture.dispose();
}
```

无需 Canvas 读回、再次 PNG 编码、data URL 或 ArrayBuffer 转换。宿主后台直接解码捕获文件，GUI 线程只交付系统剪贴板。成功提交后可提前 `dispose()`，在途任务会持有文件直到解码结束。未就绪或已释放的租约返回 `InvalidArgument`。

两种图片写入共享宿主全局两个在途名额，包含排队、取消后尚未退出的 worker 和等待 GUI 交付的结果；超限返回 `LimitExceeded`，完成释放后再由用户动作重试。图片沿用 8MiB 编码、单边 4096、16M 像素上限，不授予剪贴板读取权限；账号变化或停用阻止旧任务交付。`writeImage(bytes)` 仍适用于已有的外部编码图片。
