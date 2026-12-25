# 音源与队列

声明 feature `playback.audioSource`、`playback.queues`；音源注册及无曲库 hash 的自定义曲目还需 capability `audioSource`。API 属于 SDK 1.0.0。

## AB 循环

在 `requires.features` 中声明 `playback.abLoop`。`ctx.player.abLoop` 与 `ctx.player.snapshot.abLoop` 提供同一份只读状态。`available` 表示当前播放是否可设置循环，`startMs` 和 `endMs` 为原曲时间轴的整数毫秒，`-1` 表示未设置。开启时必须满足 `0 <= startMs < endMs <= durationMs`。

```ts
const player = ctx.player;
const lease = player.on(
  'practice',
  'abloopchange',
  ({ abLoop }) => {
    console.log(abLoop.enabled, abLoop.startMs, abLoop.endMs);
  },
  true,
);

const { abLoop, durationMs, revision } = player.snapshot;
if (abLoop.available && durationMs >= 88000) {
  player.setAbLoop({ startMs: 72000, endMs: 88000, enabled: true, revision });
}
```

`setAbLoop`、`player.control('abLoop', range)` 和皮肤的 `view.command('abLoop', range)` 一次提交两个点和开关，返回 `EchoPluginOperation`。建议传入当前 `revision`，切换音源后旧请求会被拒绝或取消。时间非法返回 `InvalidArgument`，直播、远端投放和不可定位等不可用状态返回 `Unavailable`。壁纸只读。关闭循环时保留原值并传 `enabled: false`，清空时传两点均为 `-1`。开启时定位到 A 点，暂停状态保持不变。循环期间暂停跨曲过渡，关闭后沿用用户的歌曲过渡设置。切歌清空，调整倍速或伴唱保留区间。

宿主进度条按用户设置吸附句首。插件提交的毫秒值原样生效，自绘进度条可用 `player.lyrics.snapIndexAt` 和 `singingStartAt` 取得吸附目标。QML 可绑定 `player.abLoop` 或监听 `abLoopChanged`，脚本不再需要监听每次进度更新。结束观察时调用 `lease?.dispose()`。

## 音源注册

通过 `ctx.player.audioSource.registerResolver(id, definition)` 注册，返回可撤销租约。只允许主激活上下文注册，激活提交后生效，同 ID 替换使旧租约失效；停用或更新自动撤销。最多同时 128 个贡献。

`position` 为 `before-catalog`（默认）、`after-catalog` 或 `final-fallback`。正常顺序为：插件前置 → 曲库 → 插件曲库后置 → 云盘 → 插件最终兜底。显式云盘来源仍优先云盘；本地文件、一起听专用地址和 MV 保留宿主专用流程。曲库/云盘返回的每个可用候选也会进入转换链。正常播放和预加载共用这条管线，预加载不提前更改当前曲目。

同阶段按 `order` 升序（默认 1000），再按插件/注册 ID 稳定排序。可提供 `match`、`resolve`、`transform`；至少有一个 resolve/transform。回调接受同步值或 Promise。每次 match/resolve/transform 最长 2500ms，异常、拒绝、超时或无效候选会记录具体插件错误并继续后续解析，转换出错保留已有候选。

上下文包含 `track`、`quality`、`effect`、`forceReload` 和 `preloading`。resolve 另有 `position`；transform 另有 `stage` 和只读 `source`。曲目/时长单位均为毫秒。`forceReload` 表示宿主要求重新取址，例如音质/音效切换；不要只按曲目 ID 缓存一个永久流地址。

```ts
const registration = ctx.player.audioSource.registerResolver('radio', {
  order: 100,
  position: 'before-catalog',
  match: ({ track }) => track.sourceId === `${ctx.id}/station`,
  resolve: ({ track }) =>
    lookupStream(track.id).then((url) => ({
      urls: [url],
      quality: 'standard',
      effect: 'none',
      sourceKind: 'plugin',
    })),
});
```

上例的 `lookupStream` 由插件实现，不是宿主方法。网络仍通过 `ctx.io` 的已授权请求 API。回调上下文的 `request.track(operation)` 将请求/操作绑定到本次回调；切歌、超时、租约撤销等取消会真正终止这些传输。`request.canceled` 与 `canceledChanged` 用于其它资源清理。回调完成同样关闭作用域并取消未完成的关联操作，最多跟踪 128 个。

候选允许 `url`、`urls`、`sources`（每项 `url` 与可选 `audioTrackId`）、`quality`、`effect`、`durationMs`、`sourceKind`、`noticeCode`、`loudness`。音轨为 FFmpeg audio ordinal，0 表示默认，范围 0..256。最多 32 个流，URL 支持 HTTP/HTTPS/file；每个 URL 最多 16384 字符。同一地址的不同音轨保持为独立备用流。响度为 `lufs/gain/peak` 数值，沿用宿主响度归一化设置；`noticeCode` 从播放器 snapshot.sourceNoticeCode 读取。

转换的 `transformStages` 可选上述三个插件阶段与 `catalog`、`cloud`；默认全部。返回规则：

- `null/undefined`：不改当前候选；resolve 表示未匹配到结果。
- `false`：拒绝候选，尝试同阶段下一解析器或宿主后备来源。
- 字符串：替换全部地址并重置显式音轨，保留其它有效元信息。
- 对象：局部覆盖。只更新 `url/urls` 会替换旧流与音轨；只更新 `sources` 则从新流生成地址。

切歌、账号变化、来源替换、预加载失效、注册撤销或插件停用会取消相应回调等待；迟到结果不会回写新曲目。已加载的音频与用户队列不因注销自动删除。

## 自定义曲目与多队列

`ctx.playlist` 操作唯一宿主队列目录。`snapshot` 是最多四个真实来源的头部快照，含 `key/title/count/currentIndex/revision/active`；`changed` 通知目录或歌曲变更。`tracks(key, offset=0, limit=100)` 分页读取，单次最多 500 条。

`replace(id, title, tracks, startIndex=-1)` 创建或替换本插件的来源，实际 key 为 `plugin/<插件ID>/<id>`。默认仅保存队列、不抢占当前播放；非负 startIndex 为显式开始播放。替换正在播放的队列但不指定开始位置时，停止其已移除的曲目并清空旧歌词。队列遵守宿主四来源容量、候播、持久化与跨账号共用规则。

```ts
awaitOperation(
  ctx.playlist.replace(
    'radio',
    '网络电台',
    [{ id: 'live', title: '电台', sourceId: 'station' }],
    0,
  ),
);
```

已知酷狗歌曲版本号时，在曲目顶层传入 `songId`（十进制 MixSongID 字符串）。即使 `id` 使用 `kugou:<hash>` 这样的自定义标识，宿主也能按 `songId` 合并和移除本机与云端的最近播放记录。未知时可省略，勿填插件私有编号。`data` 内的同名字段不参与匹配。

曲库曲目提供稳定 `id/hash`，可选 `title/artist/album/cover/albumId/songId/durationMs/data`；ID 数字使用十进制字符串。自定义曲目不提供 hash，改用 `sourceId`，由音源解析器取址。宿主为自定义曲目和 sourceId 增加插件内部身份，回读后可原样再次入队；`data` 是一并持久化和传给解析器的有界 JSON 对象，不要在其中放临时流地址或凭证。不会保存解析结果中的临时流 URL。一次提交最多 10000 条、JSON 4MiB。

`play(key,index)` 在指定宿主队列开始播放；`append(key, tracks, placement)` 支持 `last`（普通追加）、`next`（插入候播头）与 `after`（候播尾）。`remove(key,revision,index)`、`move(key,revision,from,to)`、`clear(key,revision)` 使用快照的 revision。命令执行前若队列被替换/移除或行序发生变化，返回 `StaleQueue`，应重新读取快照，而不是盲目重试旧索引。账号切换、scope结束与调用者取消也会阻止排队命令。

操作成功代表宿主接受命令；实际取址/解码/播放状态仍从 `ctx.player` 观察。插件不能通过队列输入写入宿主凭证、原始服务对象或临时地址。

## HLS 音频直播

音源解析器可直接返回 HTTP(S) HLS 清单 URL。宿主负责清单刷新、相对分片、解码、音量和系统媒体控制；插件无需维持另一套播放状态。

`ctx.player.snapshot` 与 `ctx.player.clock` 的 `timelineKind` 为 `finite`、`live` 或 `unknown`，`live` 标记直播，`seekable` 表示当前输入能否跳转。皮肤按这些事实呈现，不用 `durationMs === 0` 判断直播。直播暂停后停止接收，恢复接入当前直播位置；首期不提供 DVR 回看。加密/DRM 与低延迟 HLS 不在本轮兼容范围内。

## Icecast / ICY 广播

HTTP(S) MP3/AAC 电台直链同样通过原音源解析器返回。宿主从实际响应的明确 `icy-*` 广播声明判定 `timelineKind=live`、`seekable=false`，沿用已有直播暂停/恢复、进度呈现和系统媒体控制；不能根据 `.mp3`、零时长、chunked 或缺少长度自行判定。没有广播声明的普通 HTTP 文件保持原行为，HLS 继续按清单判定。

响应声明 `icy-metaint` 时，宿主消费交错的元数据长度及内容，只把音频交给解码器；没有该字段时按纯音频读取，`icy-metadata: 1` 本身不是字节间隔。默认不主动请求交错元数据，每次重连重新读取间隔，取消会中止等待中的读取。元数据文本不会覆盖插件提供的曲目名称或队列身份。本能力无需新增 feature、接口或版本字段，播放状态仍观察已有 snapshot/clock。

## 自定义曲目收藏

声明 feature `playback.favorites` 与 capability `audioSource` 后，在主激活上下文使用 `ctx.player.favorites.registerProvider(id, definition)`。收藏数据和持久化仍由插件拥有；宿主管理底栏、播放页、Mini、歌词窗口和皮肤共享的状态及操作。无需登录酷狗，自定义曲目收藏不会写入酷狗“我喜欢的音乐”。带曲库 hash 的歌曲始终沿宿主原有收藏流程，包括仅由插件替换音频地址的歌曲。

```ts
const favorites = ctx.player.favorites.registerProvider('stations', {
  sourcePrefix: `${ctx.id}/station/`,
  async getState({ track, request }) {
    return { favorite: await radioFavorites.read(track.sourceId, request) };
  },
  async setState({ track, favorite, request }) {
    const saved = await radioFavorites.save(track.sourceId, favorite, request);
    return { favorite: saved };
  },
});

ctx.player.on('station-heart', 'favoritechange', (snapshot) => {
  // 更新页内当前曲目的只读呈现，不在这个回调里再次执行收藏写入。
  showCurrentFavorite(snapshot.track.sourceId, {
    favorite: snapshot.favorite,
    known: snapshot.favoriteKnown,
    busy: snapshot.favoriteBusy,
  });
});

// 插件页内独立编辑收藏，保存成功后再让宿主重读。
await radioFavorites.save(sourceId, desiredFavorite, pageRequest);
favorites?.invalidate(sourceId);
```

`radioFavorites`、`showCurrentFavorite` 和 `pageRequest` 是插件自己的存储、呈现及页面操作作用域。回调中的 `request` 则由宿主提供；用 `request.track(operation)` 关联实际 SDK 网络/存储操作，以便取消时真正终止它们。注册属于主激活，不应绑定到可销毁的页面实例；页内需要编辑同一份插件收藏数据，不能另存一份红心状态。

`sourcePrefix` 必须是本插件完整命名空间内的非空字符串，例如 `tingfm-radio/station/`。前缀按字面匹配，不是正则表达式；不允许接管其它插件或曲库收藏，重叠前缀不能同时生效。定义只接受 `sourcePrefix/getState/setState`，两个方法必需，均支持同步结果或 Promise，结果必须包含布尔值 `favorite`。返回实际已保存状态，不以发起写入当作成功。

返回 `EchoPluginFavoriteProvider` 的 `active/key/revision` 标识本次注册，`dispose()` 撤销；同 ID 注册替换旧租约。参数无效返回 `null`，激活后发布冲突返回失效句柄；激活事务内发布失败会回滚激活。`invalidate(sourceId?)` 只对本租约负责的来源有效，省略参数刷新已缓存的全部来源，返回是否接受。它不直接注入收藏值；写入期间到达的通知在本次写入结束后重读，避免旧读结果覆盖新写。状态缓存最多 128 项、8 MiB，按需读取且不轮询。

快照新增 `favoriteAvailable/favoriteKnown/favoriteLoading/favoriteError`，原 `favorite` 为收藏值，`favoriteBusy` 覆盖显式读写。`favoriteKnown=false` 表示未知，不应显示为已确认未收藏；没有提供方时 `favoriteAvailable=false`。`favoritechange` 事件在收藏值或可用、已知、加载、忙碌、错误状态变化时交付完整播放器快照；通过 `snapshotChanged` 绑定也可得到同一状态。首次读取和写入时宿主红心禁用重复提交；失败保留已有确认值，呈现实际原因，显式操作可重试，不自动重放写入。

每次回调最长 5 秒；完成、超时、当前曲目切换、账号变化、注册替换或停用会取消对应请求并阻断旧交付。宿主取消不能撤回已经提交到插件存储或远端的写入，重新进入曲目时会重读。非当前曲目列表中的显式收藏按所选曲目处理，不被其它曲目的播放切换改投目标。

本机定向宿主验证可执行 `echo-plugin test-host <package.echomod> --host <executable> --runtime-test <runtime-test> --suite favorites`：先检查真实宿主契约与包启动，再运行收藏同步、错误、取消和隔离测试；这不是完整 SDK 或其它平台验收。
