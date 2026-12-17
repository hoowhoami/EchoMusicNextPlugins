# 歌词解析与写入

声明 `lyrics` capability，并按使用的接口声明 `lyrics.candidates`、`lyrics.resolvers`、`lyrics.write` feature。SDK 保持 1.0.0。

`ctx.lyrics`共享宿主的歌词、预览、偏移和文字转换链路；播放页、Mini、桌面歌词和皮肤读取同一模型。

## 在「选择歌词」中提供多个版本

在 main 激活上下文调用 `ctx.lyrics.registerCandidateProvider`。只提供候选时声明 `lyrics` capability 和 `lyrics.candidates` feature 即可。读取本地目录再加 `localFiles` capability 和 `files.dialogs`、`files.references`、`files.io`。先在用户点击「选择歌词目录」时调用 `ctx.files.requestDirectory({ purpose: '匹配本地歌词', access: 'read', persist: true })`，把返回的 `directory.file` 保存到插件私有存储。取消选择时保留原设置。授权撤销或失效后由用户重新选择。

下面的例子将在线曲目匹配到所选目录中的「歌手 - 歌名.lrc」和「歌手 - 歌名.yrc」。注册时传入已授权目录的文件引用。更换目录后用同一个提供方 ID 重新注册。

```ts
import {
  awaitOperation,
  type EchoPluginContext,
  type FileReference,
  type LyricResolverContext,
} from 'echo:plugin-sdk';

export function registerLocalLyrics(ctx: EchoPluginContext, directory: FileReference) {
  const stem = ({ track }: LyricResolverContext) => track.artist + ' - ' + track.title;
  return ctx.lyrics.registerCandidateProvider('local', {
    source: '本地歌词',
    automatic: false,
    async list(context) {
      if (!context.track.artist || !context.track.title) return [];
      const op = ctx.files.listFiles(directory, { kind: 'file', depth: 0, limit: 5000 });
      context.request.track(op);
      const { entries } = await awaitOperation(op);
      const rows = [];
      for (const id of ['lrc', 'yrc']) {
        const title = stem(context) + '.' + id;
        if (entries.some((file) => file.name === title))
          rows.push({ id, title, wordTimed: id === 'yrc' });
      }
      return rows;
    },
    async load(context) {
      const id = context.candidateId;
      if (id !== 'lrc' && id !== 'yrc') return null;
      const op = ctx.files.readText({ ...directory, path: stem(context) + '.' + id });
      context.request.track(op);
      const { text, truncated } = await awaitOperation(op);
      return truncated ? null : { format: id, content: text };
    },
  });
}
```

- `source` 是列表中的来源名，最长 128 个字符。每个版本需要稳定的 `id` 和显示用的 `title`，可选 `wordTimed`、`scrollable`。同一曲目、同一提供方下 ID 必须唯一，可用 1–128 个英文字母、数字、下划线、点或短横线。标题非空，最长 256 个字符。示例每种格式只对应一个文件。多目录或多版本请使用稳定的文件标识，避免用数组下标、临时地址或授权凭据作为 ID。
- 打开列表和重新匹配时并行查询各提供方，按 `order` 升序、插件 ID 和注册 ID 排序，保持每个数组的顺序。每个提供方最多 64 项，合并最多 256 项。无结果返回空数组。不要返回正文或重复 ID，否则该批候选会被丢弃。示例仅搜索目录首层，超过单次列表上限时需要自行索引。
- 默认仅展示。选中时才调用 `load` 读取对应版本，结果为下文的歌词文档或 `null`。预览不会改变播放中的歌词。应用后，宿主按曲目、插件、提供方和版本 ID 记住选择。重播重新列出该提供方的版本并按 ID 加载。选中的文件消失后保留选择，用户可重新选择或恢复智能推荐。
- 若希望自动匹配，设置 `automatic: true`。各自动提供方同时读取首项，每个提供方的 `list` 和 `load` 共用 2500 ms。宿主按优先级依次检查提供方结果和原有解析器，采用首份有效歌词后取消其余在途读取。先返回的低优先级结果会等前面的来源完成。已有手动选择优先。只提供一份自动歌词可以继续使用 `registerResolver`。
- 浏览、预览或恢复已选版本时，`list` 和 `load` 各有 2500 ms 的回调时限。`context.track` 提供歌曲 ID、专辑 ID、Hash、歌名、歌手、专辑和时长等信息。用 `request.track` 关联文件或网络操作，关闭列表、切歌、切账号及撤销注册时宿主会取消对应任务。注册返回的句柄可以 `dispose()`。

## 提供来源

```ts
ctx.lyrics.registerResolver('catalog', {
  order: 100,
  match: ({ track }) => !!track.id,
  resolve: async ({ track, request }) => {
    const operation = ctx.io.readValue('lyrics-' + track.id);
    request.track(operation);
    const text = await awaitOperation(operation);
    return typeof text === 'string' ? { format: 'lrc', content: text, source: '本地歌词库' } : null;
  },
});
```

此例读取插件私有存储中的歌词文本。使用 SDK 的 `awaitOperation` 等待操作；若改为外部歌词库，网络访问仍需对应 capability，HTTP 的 body 为 ArrayBuffer，需要按来源编码解码。每次回调的 `request.track(operation)` 关联实际网络等操作，切歌、账号变更、替换注册、停用和超时会取消它们。未关联的自行创建任务无法随单次解析自动取消，但仍受插件 scope 回收约束。

resolver 只在 main 激活上下文注册。按 order 升序，再按插件 ID 和注册 ID 排序；首个有效结果进入宿主来源列表及预览。`match`、`resolve`分别最多等待 2500ms，抛错、拒绝、格式错误或超时记录回调错误并继续下一个，最后回退宿主原有来源。`null`、`undefined`、`false`表示跳过；空 content 表示明确的无歌词。注册不会覆盖手动来源。手动选择某个插件来源后，只重试该来源；不可用时保留选择，等待用户重新选择或恢复智能推荐。

## 格式

```ts
{ format: 'lrc', content: '[00:01.000]第一行', source: '来源' }
{ format: 'krc', content: '[1000,1000]<0,500,0>第<500,500,0>一行' }
{ format: 'krc', encoding: 'base64', content: encryptedKrcBase64 }
{ format: 'yrc', content: '[1000,1000](1000,500,0)第(1500,500,0)一行' }
```

LRC 支持普通、增强逐字及双行配对；无时间戳文本作为静态歌词。KRC 支持文本和 krc1 压缩加密文件的 base64；YRC 使用绝对字时间，KRC 字时间相对行开始。可附加 LRC 格式的 `translation`、`romanization`，按原始行时间匹配。原文件偏移只在宿主链路应用一次，再叠加用户的全局和单曲偏移。

正文、译文、音译分别最多 1MiB，来源名最多 1024 字节；整份请求最多 4MiB，解析结果最多 20000 行、100000 字，匹配后的译文和音译合计最多 4MiB。解析在专用原生 worker 执行，不阻塞 GUI 或播放控制。取消后不再交付结果；已开始的有界解码可在 worker 完成，退出时排空线程。

## 临时写入

```ts
const revision = ctx.lyrics.snapshot.revision;
await awaitOperation(
  ctx.lyrics.write(revision, {
    format: 'yrc',
    content: document,
    source: '编辑预览',
  }),
);
await awaitOperation(ctx.lyrics.clear(revision));
```

write 返回真实解析及应用结果，不是文件写入。每个激活/呈现 scope 一层；同一 scope 的成功写入替换旧层，多个 scope 最后成功写入优先。解析失败保留上一层。clear 只撤回当前 scope 的层，停用/重载/实例销毁自动撤回，恢复下一层或原来源；正常停止播放仍保留内容及归属。

切歌或账号变化取消待写入操作并清除旧层。revision 失效返回 `StaleTrack`；用户已选手动来源返回 `ManualSelection`。解析期间发生手动选择也不能晚到覆盖。临时写入不持久化为用户的来源偏好；有持久编辑需求应使用安装私有存储，再通过 resolver 提供。

`reload(revision, preserveCurrent=true)`重新解析当前来源，仍遵守手动优先；返回重载请求是否接受，最终状态通过 snapshot 观察。它不会撤回写入层。恢复智能推荐使用宿主来源面板的正式入口。

## 读取与命令

`ctx.lyrics.snapshot`包含歌词行、revision、来源、manual/loading/errorMessage及原有偏移、转换状态。`model`是宿主同一只读模型。`onSnapshot(id, callback, immediate=true)`返回 scope 注册句柄，合并同一事件循环内的重复状态，dispose 或停用停止回调。避免在观察自己的写入结果时无条件再次写入。

行快照的`romanizationWords: LyricWord[]`复用宿主Ruby呈现分组，继承原文真实字时间，不是独立测量的音译音节时间，也不保证按词数分组的语义精确性；缺少字时间或可分组音译时为空。翻译继续提供`translation`整行字符串，不根据字符数伪造翻译时间。行`startMs`已包含快照`offsetMs`，而`words`及`romanizationWords`中的`start_ms`均为偏移前的绝对毫秒。对外发送时给字时间加一次`offsetMs`，不要再给行`startMs`加偏移。

`ctx.lyrics.snapshot`和`player.lyricSnapshot()`在同一scope及歌词文档内共享只读的`lines`与嵌套对象；重复读取仅更新当前行等轻量信息。内容、过滤或偏移变化后返回新的行数组，已持有的旧快照保持原值。需要编辑时先复制。缓存按scope惰性创建，停用时释放；订阅仍各自拥有行数组，dispose释放对应缓存。

`command`接受 `translation`、`romanization`、`conversion`、`offset`、`resetOffset`、`globalOffset`、`offsetStep`、`copyLyrics`、`seek`，参数与 `player.control` 相同，返回可取消操作。

LRC、增强 LRC、KRC 和 YRC 由宿主共享的 C++ 解析器在后台处理；在线、内嵌和插件文档使用同一格式实现。切歌、账号变化、取消或停用后不交付旧解析结果。公开文档与歌词结果结构保持不变。
