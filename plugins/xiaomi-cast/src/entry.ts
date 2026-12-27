import {
  awaitOperation,
  type EchoPluginContext,
  type JsonValue,
  type RemoteDevice,
  type RemoteEvent,
} from 'echo:plugin-sdk';
import { sessionStore } from './session';
declare const console: { warn(message: string): void };
const pollKinds = ['deadline', 'timeout', 'auth', 'network', 'response', 'request', 'recovered'];
type Speaker = { id: string; title: string; model: string; address: string };
type Mode = 'auto' | 'relay' | 'direct';
function validMode(value: unknown): value is Mode {
  return value === 'auto' || value === 'relay' || value === 'direct';
}
function useDirect(mode: Mode, address: string) {
  return mode === 'direct' || (mode === 'auto' && !address);
}
const mp3Only = ['L05B', 'L05C', 'LX05', 'LX06', 'L16A'];
export function deviceRows(
  speakers: Speaker[],
  overrides: Record<string, string>,
  mode: Mode,
  allowed: boolean,
  standardDirect = false,
): RemoteDevice[] {
  const result: RemoteDevice[] = [];
  for (const speaker of speakers) {
    const address = overrides[speaker.id] || speaker.address;
    const direct = useDirect(mode, address);
    if (direct ? !allowed : !address) continue;
    const model = speaker.model.trim().toUpperCase();
    const onlyMp3 = mp3Only.includes(model);
    result.push({
      id: speaker.id,
      sourceLabel: '小爱音箱',
      sourceColor: '#d97706',
      title: speaker.title || model || '小爱音箱',
      detail: [
        model,
        direct ? '公网直链' : '局域网中转',
        direct && standardDirect ? '标准音质' : '',
      ]
        .filter(Boolean)
        .join(' · '),
      address,
      direct,
      seek: address ? 'relay' : 'none',
      maxQuality: direct && standardDirect ? 0 : onlyMp3 ? 1 : 2,
      audioFormats: onlyMp3 ? ['mp3'] : ['mp3', 'flac'],
    });
  }
  return result;
}
export function activate(ctx: EchoPluginContext) {
  let store = sessionStore(ctx);
  let savedLogin = false,
    savingFailed = false,
    restoring = false;
  let processId = '',
    image = '',
    message = '';
  let mode: Mode = 'auto';
  let standardDirect = false;
  let loginPhase: 'idle' | 'request' | 'scan' | 'confirm' | 'error' = 'idle';
  let busy = false,
    signedIn = false,
    needsGrant = false,
    promptOnLogin = false,
    epoch = 0,
    publishing = 0;
  let rows: Speaker[] = [];
  let overrides: Record<string, string> = Object.create(null);
  function render() {
    if (!ctx.active) return;
    ctx.ui.setState({
      message,
      loginPhase,
      savedLogin,
      savingFailed,
      restoring,
      busy,
      image,
      signedIn,
      mode,
      standardDirect,
      needsGrant,
      devices: rows.map((d) => {
        const address = overrides[d.id] || d.address;
        const direct = useDirect(mode, address);
        return {
          ...d,
          address,
          manual: !!overrides[d.id],
          route: direct
            ? needsGrant
              ? '待授权'
              : '公网直链'
            : address
              ? '局域网中转'
              : '待填地址',
        };
      }),
    });
  }
  function reset(reason: string) {
    epoch++;
    publishing++;
    if (ctx.active && processId) {
      ctx.player.setRemoteDevices([]);
      ctx.process.terminate(processId);
    }
    image = processId = '';
    rows = [];
    overrides = Object.create(null);
    signedIn = busy = needsGrant = promptOnLogin = restoring = savingFailed = false;
    loginPhase = reason ? 'error' : 'idle';
    message = reason;
    render();
  }
  function publish(prompt = false) {
    const ticket = ++publishing;
    busy = true;
    const needsDirect = rows.some((d) => useDirect(mode, overrides[d.id] || d.address));
    needsGrant = needsDirect && !ctx.permissions.granted('remoteDirect');
    message = '';
    render();
    const finish = (text: string) => {
      if (ticket !== publishing || !ctx.active) return;
      message = text;
      busy = false;
      render();
    };
    const update = () => {
      if (ticket !== publishing || !ctx.active) return;
      const allowed = ctx.permissions.granted('remoteDirect');
      needsGrant = needsDirect && !allowed;
      const devices = deviceRows(rows, overrides, mode, allowed, standardDirect);
      return awaitOperation(ctx.player.setRemoteDevices(devices)).then(
        () => finish(rows.length ? '' : '该账号下没有可用音箱。'),
        () => finish('添加设备失败，请检查投放权限和音箱地址。'),
      );
    };
    if (!needsGrant || !prompt) return update();
    // On denial publish only the devices that can relay without direct access.
    return awaitOperation(
      ctx.permissions.request(
        'remoteDirect',
        '音箱将通过小米服务获取酷狗原始播放链接。链接可能含临时签名，发出后无法撤回，HTTP 传输未经加密。',
      ),
    ).then(update, update);
  }
  function send(value: Record<string, JsonValue>) {
    if (!processId || !ctx.process.send(processId, value)) {
      reset('音箱服务已断开，请重新登录。');
    }
  }
  ctx.process.message.connect((id, data) => {
    if (id !== processId || !ctx.active) return;
    switch (data.type) {
      case 'progress':
        if (
          typeof console !== 'undefined' &&
          typeof data.elapsedMs === 'number' &&
          typeof data.advancedMs === 'number' &&
          typeof data.slow === 'boolean'
        ) {
          console.warn(
            `[xiaomi-cast] progress=${data.slow ? 'slow' : 'resumed'} elapsedMs=${data.elapsedMs} advancedMs=${data.advancedMs}`,
          );
        }
        break;
      case 'poll':
        if (
          typeof console !== 'undefined' &&
          typeof data.kind === 'string' &&
          pollKinds.includes(data.kind) &&
          typeof data.elapsedMs === 'number' &&
          typeof data.failures === 'number'
        ) {
          console.warn(
            `[xiaomi-cast] status=${data.kind} failures=${data.failures} elapsedMs=${data.elapsedMs}`,
          );
        }
        break;
      case 'saveSession': {
        if (typeof data.text !== 'string') break;
        const current = epoch;
        void store.save(data.text).then(
          () => {
            if (!ctx.active || current !== epoch) return;
            savedLogin = true;
            savingFailed = false;
            render();
          },
          () => {
            if (!ctx.active || current !== epoch) return;
            savingFailed = true;
            render();
          },
        );
        break;
      }
      case 'invalidSession':
        reset('本机登录信息无效，请重新扫码。');
        break;
      case 'authFailed':
        reset('小米账号验证失败，请重新扫码或稍后重试。');
        break;
      case 'output':
        if (
          ctx.player.reportRemoteEvent(data as unknown as RemoteEvent) &&
          data.event === 'connected'
        ) {
          ctx.toast.info('若投放断续或无声，请手动断开电脑与这台小爱音箱的蓝牙连接。', {
            presentation: 'standard',
            durationMs: 6000,
          });
        }
        break;
      case 'qr':
        image = String(data.image);
        loginPhase = 'scan';
        render();
        break;
      case 'scanned':
        loginPhase = 'confirm';
        render();
        break;
      case 'signedIn':
        image = '';
        loginPhase = 'idle';
        signedIn = true;
        promptOnLogin = true;
        message = '正在读取音箱…';
        render();
        break;
      case 'loginFailed':
        reset('二维码失效或登录失败，请重新扫码。');
        break;
      case 'listFailed':
        if (restoring) {
          reset('');
          message = '暂时无法读取音箱，已保留登录信息。';
          render();
          break;
        }
        busy = false;
        message = '读取设备失败，请刷新或重新登录。';
        render();
        break;
      case 'devices':
        restoring = false;
        signedIn = true;
        rows = data.rows as unknown as Speaker[];
        void publish(promptOnLogin);
        promptOnLogin = false;
        break;
    }
  });
  ctx.process.exited.connect((info) => {
    if (info.id === processId) reset('音箱服务已退出，请重新登录。');
  });
  ctx.player.remoteCommand.connect((command) => {
    if (!processId || !ctx.active) return;
    if (command.action === 'refresh' && busy) return;
    send({ ...command });
  });
  function login(session?: string) {
    if (busy || processId) return;
    const current = ++epoch;
    busy = true;
    restoring = !!session;
    loginPhase = restoring ? 'idle' : 'request';
    message = restoring ? '正在恢复登录…' : '';
    render();
    return awaitOperation(
      ctx.process.launch({
        executable: 'xiaomi-cast-helper',
        platformSpecific: true,
        messages: true,
      }),
    ).then(
      (info) => {
        if (epoch !== current || !ctx.active) {
          if (ctx.active) ctx.process.terminate(info.id);
          return;
        }
        processId = info.id;
        send(session ? { action: 'restore', text: session } : { action: 'login' });
      },
      () => {
        if (current === epoch) reset('无法启动音箱服务，请检查程序权限和安装包平台。');
      },
    );
  }
  function restore() {
    if (!ctx.active || busy || processId) return;
    const current = epoch;
    return store.load().then(
      (saved) => {
        if (!ctx.active || current !== epoch || busy || processId) return;
        savedLogin = !!saved;
        if (saved) return login(saved.text);
        render();
      },
      () => {
        if (!ctx.active || current !== epoch || busy || processId) return;
        savedLogin = true;
        message = '本机登录信息读取失败，请清除后重新扫码。';
        render();
      },
    );
  }
  ctx.setTimer('speaker.restore', 1, false, () => {
    void restore();
  });
  ctx.registerCommand('speaker.restore', restore);
  ctx.registerCommand('speaker.login', () => login());
  ctx.registerCommand('speaker.retry', () => {
    if (signedIn || !['scan', 'error'].includes(loginPhase)) return;
    reset('');
    return login();
  });
  ctx.registerCommand('speaker.logout', () => {
    reset('');
    const current = epoch;
    busy = true;
    message = '正在清除登录信息…';
    render();
    return store.clear().then(
      () => {
        if (!ctx.active || current !== epoch) return;
        savedLogin = busy = false;
        message = '';
        render();
      },
      () => {
        if (!ctx.active || current !== epoch) return;
        savedLogin = true;
        busy = false;
        message = '未能清除本机登录信息，请重试。';
        render();
      },
    );
  });
  ctx.registerCommand('speaker.refresh', () => {
    if (signedIn && !busy) {
      busy = true;
      message = '正在刷新音箱…';
      render();
      send({ action: 'refresh' });
    }
  });
  ctx.registerCommand('speaker.address', (args) => {
    const id = String(args.id),
      ip = String(args.address || '').trim();
    if (busy || !signedIn || !rows.some((s) => s.id === id)) return;
    if (
      ip &&
      (!/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ||
        ip.split('.').length !== 4 ||
        ip.split('.').some((x) => !/^\d{1,3}$/.test(x) || Number(x) > 255))
    ) {
      message = '请填写有效的局域网 IPv4 地址。';
      render();
      return;
    }
    overrides[id] = ip;
    return publish(!ip);
  });
  ctx.registerCommand('speaker.authorize', () => {
    if (signedIn && !busy && needsGrant) return publish(true);
  });
  function preference(key: 'deliveryMode' | 'standardDirect', next: Mode | boolean) {
    if (busy) return;
    const current = epoch;
    busy = true;
    message = '';
    render();
    return awaitOperation(ctx.io.writeValue(key, next)).then(
      () => {
        if (current !== epoch || !ctx.active) return;
        if (typeof next === 'boolean') standardDirect = next;
        else mode = next;
        if (signedIn) return publish(key === 'deliveryMode');
        busy = false;
        render();
      },
      () => {
        if (current !== epoch || !ctx.active) return;
        busy = false;
        message = '投放设置保存失败，请重试。';
        render();
      },
    );
  }
  ctx.registerCommand('speaker.mode', ({ mode: next }) => {
    if (validMode(next) && next !== mode) return preference('deliveryMode', next);
  });
  ctx.registerCommand('speaker.standardDirect', ({ enabled }) => {
    if (typeof enabled === 'boolean' && enabled !== standardDirect)
      return preference('standardDirect', enabled);
  });
  ctx.sessionInvalidated.connect(() => {
    savedLogin = false;
    reset('');
    store = sessionStore(ctx);
  });
  // The main scope survives account switches. Wait for the host to finish
  // cancelling previous-session operations before loading the new login.
  ctx.kugou.accountChanged.connect(() => {
    void restore();
  });
  ctx.onDispose(() => {
    epoch++;
    publishing++;
    rows = [];
    image = processId = '';
  });
  if (!ctx.ui.registerSettings('Settings.qml')) throw new Error('无法注册音箱设置');
  return Promise.all([
    awaitOperation(ctx.io.readValue('deliveryMode')),
    awaitOperation(ctx.io.readValue('standardDirect')),
  ]).then(([value, standard]) => {
    standardDirect = standard === true;
    if (validMode(value)) mode = value;
    render();
  });
}
