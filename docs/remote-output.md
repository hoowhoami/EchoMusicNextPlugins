# 接入播放器投放

声明 `requires.features` 中的 `playback.remoteOutput` 和 `capabilities` 中的 `remoteOutput`。在主上下文完成激活后发布设备。宿主负责播放队列、解析音源、选择输出、音量记忆和本机恢复。插件负责发现设备、控制协议和状态回报。可参考[小爱音箱](../plugins/xiaomi-cast/README.md)。

## 设备与授权

`ctx.player.setRemoteDevices(rows)` 返回 operation，每次按当前安装替换全部设备，传空数组撤下。设备 id 在同一安装内唯一且稳定，最多 32 台，整个数组最多 64 KiB。设备列表以用户授权为准。设备被移除或投递方式改变时，宿主自动切回本机。

```js
const rows = [
  {
    id: 'study',
    title: '书房',
    sourceLabel: '家庭音响',
    sourceColor: '#0d9488',
    detail: '局域网',
    address: '192.168.1.30',
    seek: 'relay',
    audioFormats: ['mp3'],
    maxQuality: 1,
  },
];
return awaitOperation(ctx.player.setRemoteDevices(rows));
```

- `sourceLabel` 是设备名称下方的来源标签，也用于当前投放提示。建议用简短的品牌或协议名。宿主保留前 32 个字符，未填则使用插件名称。`sourceColor` 可选，填写 `#RRGGBB`，缺省或无效时使用主题强调色。标签只影响展示，不改变设备身份、音源或授权。
- `address` 填接收设备的 IPv4 地址。宿主提供仅该地址可访问的临时 HTTP 链接。不要保存、记录或转交给其它设备。
- `seek` 默认 `none`。设备自行定位用 `native`，只能从头播放时可用 `relay`。后者按已知时长与文件大小估算，重新生成从目标字节开始的地址。可变码率有误差，部分容器需要原始文件头，在线源需要有效长度且可能需要等待跳过前段内容。
- `maxQuality` 为在线选源上限，0 标准、1 高品、2 无损、6 不限制。只更新音质上限时保留连接，下一次在线取源时采用新上限。不会对本地文件转码。
- `audioFormats` 可选，填写设备支持的在线曲库文件扩展名，例如 `["mp3", "flac"]`。每台设备可声明 1 至 32 项，每项为 1 至 16 位英文字母或数字，不带点，忽略大小写和首尾空白。省略表示不限制。宿主只在当前设备连接时按地址路径匹配，忽略签名和查询参数。没有扩展名或不匹配的地址会跳过，同档主备地址都不匹配时再尝试低一档，保留用户音质偏好。更新格式列表不打断当前歌曲，下次取源时生效。该字段不触发转码或播放中的带宽检测。
- 直链另声明 `remoteDirect`，先等待 `ctx.permissions.request('remoteDirect', purpose)` 成功，再发布 `direct: true`。宿主按主备顺序选择首个合规的酷狗目录原始地址，支持 HTTP（80）和 HTTPS（443），只接受酷狗子域且不含用户信息。保留协议、路径、签名和查询顺序。HTTP 传输未经加密。若同时提供 `address`，本地文件、插件替换的地址等不适合直投的音源改用局域网中转。此时 `seek: "relay"` 仅在实际中转时生效，未提供地址时请选择 `none` 或 `native`。直链可能带临时签名，交付后宿主无法使其立即失效。必须告知用户接收方与影响。

## 命令与回报

订阅 `ctx.player.remoteCommand`。除 `refresh` 外，各命令携带 `device`、`session`、`generation`。后二者为字符串，异步完成时原样回传该次命令的值。旧会话、旧曲目、定位前的回报会被拒绝。

```js
function report(command, event, fields = {}) {
  const { session, generation } = command;
  return ctx.player.reportRemoteEvent({ session, generation, event, ...fields });
}
```

| 命令              | 插件行为                                                                                     |
| ----------------- | -------------------------------------------------------------------------------------------- |
| refresh           | 重新发现并发布设备                                                                           |
| connect           | 验证可用后在 20 秒内回报 connected，可带 volume                                              |
| load              | 接收 url、durationMs、positionMs，准备好后回报 ready，等待 play                              |
| play / pause      | 回报 state，包含布尔 playing 与毫秒 positionMs。播放和暂停期间定期同步，避免超过 30 秒无回应 |
| seek              | 按 positionMs 定位，中转模式改用新 url。回报 seeked 与实际位置，宿主随后恢复播放或暂停       |
| volume            | 设置并回报 volume，范围 0–100                                                                |
| stop / disconnect | 停止旧媒体并丢弃地址，disconnect 同时关闭会话                                                |

设备正常播放时定期传回实际位置，宿主在相邻回报间按单调时钟补间，最多推算 5 秒。重复位置会暂停推算，补间不会续期或触发曲终。

自然曲终仅报一次 `ended`。设备以停止模拟暂停时可报 `state` 暂停再报 `stopped` 和当前位置，供中转模式恢复。失败报 `error` 或 `disconnected`，message 只包含适合展示的原因。账号切换、停用、撤权时自行收尾，设备移除后不要等待新命令。

## 包内程序通信

要[按系统与架构分包](plugin-packages.md#支持平台)并自动定位辅助程序，在 `requires.features` 中声明 `process.platformSpecific`，调用 `ctx.process.launch({executable: 'helper', platformSpecific: true, messages: true})`。宿主从 `bin/<系统>-<架构>/helper` 选择程序，Windows 自动补 `.exe`。系统为 windows、macos 或 linux，架构为 x64 或 arm64。传入不含路径和 .exe 后缀的文件名。程序仍需单独授权。

需要原生程序时另声明 `process.launch`、`process.messages` 和能力 `process`。用 `ctx.process.launch({ executable, messages: true })` 请求授权。用 `ctx.process.send(id, object)` 写入，按进程 id 接收 `ctx.process.message`。双向每行一个 UTF-8 JSON 对象，单行上限 256 KiB，缓冲上限 512 KiB，单次读取最多处理 128 条。发送失败、异常退出均应撤下设备。stdout 专用于消息，程序读到 EOF 时应尽快停止设备并退出。登录凭证留在程序内部。
