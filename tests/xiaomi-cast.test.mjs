import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('../plugins/xiaomi-cast/src/entry.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  plugins: [
    {
      name: 'sdk-fixture',
      setup(b) {
        b.onResolve({ filter: /^echo:plugin-sdk$/ }, () => ({ path: 'sdk', namespace: 'fixture' }));
        b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents:
            'export function awaitOperation(op){return op && op.promise ? op.promise : Promise.resolve(op)}',
        }));
      },
    },
  ],
});
const api = await import(
  'data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64')
);

const speaker = { id: 'speaker1', model: 'L05C', address: '', title: '书房' };
test('catalog formats follow hardware independently of the direct quality preference', () => {
  for (const model of ['L05B', 'L05C', 'LX05', 'LX06', 'L16A', ' lx06 ', 'LX04']) {
    const device = { ...speaker, model, address: '192.168.0.5' };
    const formats = model === 'LX04' ? ['mp3', 'flac'] : ['mp3'];
    for (const mode of ['direct', 'relay']) {
      for (const standard of [true, false]) {
        const [row] = api.deviceRows([device], {}, mode, true, standard);
        assert.deepEqual(row.audioFormats, formats);
        assert.equal(row.maxQuality, mode === 'direct' && standard ? 0 : model === 'LX04' ? 2 : 1);
      }
    }
  }
});
test('LAN overrides take precedence over optional direct links', () => {
  assert.deepEqual(api.deviceRows([speaker], {}, 'auto', false), []);
  const [cloud] = api.deviceRows([speaker], {}, 'auto', true);
  assert.equal(cloud.direct, true);
  assert.equal(cloud.seek, 'none');
  assert.equal(cloud.maxQuality, 1);
  const [lan] = api.deviceRows(
    [{ ...speaker, model: 'other' }],
    { speaker1: '192.168.0.21' },
    'auto',
    true,
  );
  for (const device of [lan, cloud]) {
    assert.equal(device.sourceLabel, '小爱音箱');
    assert.equal(device.sourceColor, '#d97706');
  }
  assert.equal(lan.direct, false);
  assert.equal(lan.seek, 'relay');
  assert.equal(lan.maxQuality, 2);
});
test('forced direct preserves an address for local files and forced relay never shares a public URL', () => {
  const local = { ...speaker, address: '192.168.0.5' };
  assert.deepEqual(api.deviceRows([local], {}, 'direct', false), []);
  const [direct] = api.deviceRows([local], {}, 'direct', true);
  assert.equal(direct.direct, true);
  assert.equal(direct.address, local.address);
  assert.equal(direct.seek, 'relay');
  assert.deepEqual(api.deviceRows([speaker], {}, 'relay', true), []);
  assert.equal(api.deviceRows([local], {}, 'relay', false)[0].direct, false);
});
async function fixture(saved = 'auto', cache = new Map(), userId = '100', standard = false) {
  const callbacks = {},
    sent = [],
    published = [],
    stopped = [],
    launches = [],
    events = [];
  const hook = (k) => ({
    connect(fn) {
      callbacks[k] = fn;
    },
  });
  const ctx = {
    active: true,
    installationId: 'install',
    kugou: { account: { userId }, accountChanged: hook('accountChanged') },
    setTimer(id, ms, repeat, fn) {
      assert.equal(repeat, false);
      callbacks.timer = fn;
    },
    files: {
      privateDirectory(kind) {
        assert.equal(kind, 'cache');
        return { file: { grantId: 'cache' } };
      },
      listFiles() {
        return { entries: Array.from(cache.keys(), (name) => ({ name })), truncated: false };
      },
      readText(ref) {
        if (!cache.has(ref.path)) return Promise.reject({ code: 'NotFound' });
        return { text: cache.get(ref.path), truncated: false };
      },
      writeText(ref, text, options) {
        if (cache.has(ref.path) && options?.conflict !== 'replace')
          return Promise.reject({ code: 'AlreadyExists' });
        cache.set(ref.path, text);
      },
      deleteFile(ref) {
        cache.delete(ref.path);
      },
    },
    saved,
    io: {
      readValue: (key) => (key === 'standardDirect' ? standard : saved),
      writeValue(key, value) {
        if (key === 'standardDirect') {
          ctx.standard = value;
          return;
        }
        assert.equal(key, 'deliveryMode');
        ctx.saved = value;
      },
    },
    ui: {
      setState(s) {
        ctx.state = s;
      },
      registerSettings: () => true,
    },
    process: {
      launch(o) {
        launches.push(o);
        return { id: 'worker' };
      },
      message: hook('message'),
      exited: hook('exit'),
      terminate(id) {
        stopped.push(id);
      },
      send(id, data) {
        sent.push([id, data]);
        return true;
      },
    },
    player: {
      remoteCommand: hook('command'),
      setRemoteDevices(rows) {
        published.push(rows);
        return true;
      },
      reportRemoteEvent(data) {
        events.push(data);
      },
    },
    registerCommand(name, fn) {
      callbacks[name] = fn;
    },
    onDispose() {},
    sessionInvalidated: hook('reset'),
    permissions: {
      granted: () => false,
      request() {
        return Promise.reject(Error('denied'));
      },
    },
  };
  await api.activate(ctx);
  callbacks.timer();
  await new Promise(setImmediate);
  return { ctx, callbacks, sent, published, stopped, launches, events };
}
test('helper starts on demand, handles denial, withdraws on account change and ignores late replies', async () => {
  const { ctx, callbacks: c, sent, published, stopped, launches, events } = await fixture();
  assert.equal(launches.length, 0);
  await c['speaker.login']({});
  assert.equal(launches[0].messages, true);
  assert.deepEqual(sent, [['worker', { action: 'login' }]]);
  c.message('worker', { type: 'qr', image: 'qr' });
  assert.equal(ctx.state.image, 'qr');
  c.message('worker', { type: 'signedIn' });
  c.message('worker', { type: 'devices', rows: [speaker] });
  await Promise.resolve();
  assert.equal(ctx.state.image, '');
  await new Promise(setImmediate);
  assert.equal(ctx.state.needsGrant, true);
  assert.equal(ctx.state.mode, 'auto');
  assert.deepEqual(published.at(-1), []);
  await c['speaker.address']({ id: speaker.id, address: '127.0.0.1' });
  assert.deepEqual(published.at(-1), []);
  await c['speaker.address']({ id: speaker.id, address: '10.0.0.10' });
  assert.equal(published.at(-1)[0].address, '10.0.0.10');
  const cmd = { action: 'play', session: 's', generation: '2' };
  c.command(cmd);
  assert.deepEqual(sent.at(-1), ['worker', cmd]);
  const state = { type: 'output', session: 's', generation: '2', event: 'state', playing: true };
  c.message('worker', state);
  assert.deepEqual(events, [state]);
  c.reset();
  c.message('worker', { type: 'devices', rows: [speaker] });
  c.message('worker', state);
  assert.equal(events.length, 1);
  assert.equal(ctx.state.signedIn, false);
  assert.deepEqual(stopped, ['worker']);
  assert.deepEqual(published.at(-1), []);
});
test('only an accepted speaker connection prompts to disconnect Bluetooth', async () => {
  const { ctx, callbacks: c } = await fixture();
  const tips = [];
  ctx.toast = { info: (message) => tips.push(message) };
  ctx.player.reportRemoteEvent = (data) => data.session !== 'obsolete';
  await c['speaker.login']({});
  const connected = { type: 'output', session: 'current', generation: '1', event: 'connected' };
  c.message('old-worker', connected);
  c.message('worker', { ...connected, session: 'obsolete' });
  c.message('worker', { ...connected, event: 'error' });
  assert.deepEqual(tips, []);
  c.message('worker', connected);
  for (const event of ['ready', 'state', 'seeked', 'ended', 'ready', 'state', 'disconnected']) {
    c.message('worker', { ...connected, event });
  }
  assert.equal(tips.length, 1);
  assert.match(tips[0], /手动断开.*蓝牙/);
  c.message('worker', { ...connected, session: 'next' });
  assert.equal(tips.length, 2);
});
test('login states, retry after expiry and cancellation retire the old code', async () => {
  const { ctx, callbacks: c, launches, stopped } = await fixture();
  assert.equal(ctx.state.loginPhase, 'idle');
  const start = c['speaker.login']({});
  assert.equal(ctx.state.loginPhase, 'request');
  await start;
  c.message('worker', { type: 'qr', image: 'test' });
  assert.equal(ctx.state.loginPhase, 'scan');
  c.message('worker', { type: 'scanned' });
  assert.equal(ctx.state.loginPhase, 'confirm');
  c.message('worker', { type: 'loginFailed' });
  assert.equal(ctx.state.loginPhase, 'error');
  assert.equal(ctx.state.image, '');
  await c['speaker.retry']({});
  assert.equal(launches.length, 2);
  assert.equal(ctx.state.loginPhase, 'request');
  c['speaker.logout']();
  c.message('worker', { type: 'qr', image: 'late' });
  assert.equal(ctx.state.loginPhase, 'idle');
  assert.equal(ctx.state.image, '');
  assert.equal(stopped.length, 2);
});
test('cancelling during authorization retires a late helper', async () => {
  const { callbacks: c, sent, stopped } = await fixture();
  const login = c['speaker.login']({});
  c['speaker.logout']();
  await login;
  assert.deepEqual(sent, []);
  assert.deepEqual(stopped, ['worker']);
});

test('mode is persisted, published per speaker and permission is requested only when needed', async () => {
  const { ctx, callbacks: c, published } = await fixture('relay');
  let requests = 0,
    granted = false;
  ctx.permissions.granted = () => granted;
  ctx.permissions.request = (cap) => {
    assert.equal(cap, 'remoteDirect');
    requests++;
    granted = true;
    return true;
  };
  await c['speaker.login']({});
  c.message('worker', { type: 'signedIn' });
  c.message('worker', {
    type: 'devices',
    rows: [speaker, { ...speaker, id: 'local', address: '10.0.0.42' }],
  });
  await new Promise(setImmediate);
  assert.equal(requests, 0);
  assert.equal(published.at(-1).length, 1);
  await c['speaker.mode']({ mode: 'auto' });
  assert.equal(requests, 1);
  assert.deepEqual(
    published.at(-1).map((x) => x.direct),
    [true, false],
  );
  await c['speaker.mode']({ mode: 'direct' });
  assert.equal(ctx.saved, 'direct');
  assert.deepEqual(
    published.at(-1).map((x) => x.direct),
    [true, true],
  );
  await c['speaker.mode']({ mode: 'relay' });
  assert.equal(published.at(-1).length, 1);
  assert.equal(requests, 1);
  await c['speaker.address']({ id: speaker.id, address: '10.0.0.64' });
  assert.equal(published.at(-1).length, 2);
  await c['speaker.address']({ id: speaker.id, address: '' });
  assert.equal(published.at(-1).length, 1);
  await c['speaker.mode']({ mode: 'bogus' });
  assert.equal(ctx.saved, 'relay');
});
test('late grant after logout cannot republish a device', async () => {
  const { ctx, callbacks: c, published } = await fixture();
  let approve;
  ctx.permissions.request = () =>
    new Promise((resolve) => {
      approve = resolve;
    });
  await c['speaker.login']({});
  c.message('worker', { type: 'signedIn' });
  c.message('worker', { type: 'devices', rows: [speaker] });
  c['speaker.logout']();
  ctx.permissions.granted = () => true;
  approve(true);
  await new Promise(setImmediate);
  assert.deepEqual(published, [[]]);
});

test('private login survives reactivation and renewal, isolated per account, removed on logout', async () => {
  const cache = new Map();
  const first = await fixture('auto', cache);
  await first.callbacks['speaker.login']({});
  first.callbacks.message('worker', { type: 'saveSession', text: 'private-first' });
  first.callbacks.message('worker', { type: 'signedIn' });
  first.callbacks.message('worker', { type: 'saveSession', text: 'private-renewed' });
  await new Promise(setImmediate);
  assert.equal(cache.size, 1);
  assert.equal(first.ctx.saved, 'auto');
  assert.doesNotMatch(JSON.stringify(first.ctx.state), /private-/);
  first.callbacks.reset();
  const other = await fixture('auto', cache, '101');
  assert.equal(other.launches.length, 0);
  const restored = await fixture('auto', cache);
  assert.equal(restored.launches[0].executable, 'xiaomi-cast-helper');
  assert.equal(restored.launches[0].platformSpecific, true);
  assert.deepEqual(restored.sent, [['worker', { action: 'restore', text: 'private-renewed' }]]);
  assert.equal(restored.ctx.state.signedIn, false);
  restored.callbacks.message('worker', { type: 'devices', rows: [] });
  await new Promise(setImmediate);
  assert.equal(restored.ctx.state.signedIn, true);
  restored.callbacks.message('worker', { type: 'saveSession', text: 'private-late' });
  await restored.callbacks['speaker.logout']();
  assert.equal(cache.size, 0);
  const fresh = await fixture('auto', cache);
  assert.equal(fresh.launches.length, 0);
});
test('temporary restore failure keeps the session for retry without displaying credentials', async () => {
  const cache = new Map([
    ['login-install-100.json', JSON.stringify({ windows: false, text: 'secret' })],
  ]);
  const f = await fixture('auto', cache);
  f.callbacks.message('worker', { type: 'listFailed' });
  assert.equal(f.ctx.state.savedLogin, true);
  assert.doesNotMatch(JSON.stringify(f.ctx.state), /secret/);
  await f.callbacks['speaker.restore']();
  assert.equal(f.sent.at(-1)[1].action, 'restore');
  f.callbacks.message('worker', { type: 'invalidSession' });
  assert.equal(f.ctx.state.loginPhase, 'error');
  await f.callbacks['speaker.logout']();
  assert.equal(cache.size, 0);
});
test('poll diagnostics never forward untrusted errors, identifiers or URLs', async (t) => {
  const f = await fixture();
  await f.callbacks['speaker.login']({});
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.join(' ')));
  const m = { type: 'poll', kind: 'timeout', failures: 1, elapsedMs: 7200, raw: 'secret' };
  f.callbacks.message('worker', m);
  f.callbacks.message('worker', { ...m, kind: 'secret' });
  f.callbacks.message('worker', { ...m, elapsedMs: 'secret' });
  assert.deepEqual(warnings, ['[xiaomi-cast] status=timeout failures=1 elapsedMs=7200']);
  assert.deepEqual(f.events, []);
});

test('switching accounts in one activation reloads only the new login', async () => {
  const cache = new Map();
  const f = await fixture('auto', cache);
  async function switchTo(userId) {
    f.ctx.kugou.account = { userId };
    f.callbacks.reset();
    f.callbacks.accountChanged();
    await new Promise(setImmediate);
  }
  await f.callbacks['speaker.login']({});
  f.callbacks.message('worker', { type: 'saveSession', text: 'login-A' });
  await new Promise(setImmediate);
  await switchTo('102');
  assert.equal(f.launches.length, 1);
  assert.equal(f.ctx.state.savedLogin, false);
  await f.callbacks['speaker.login']({});
  f.callbacks.message('worker', { type: 'saveSession', text: 'login-B' });
  await new Promise(setImmediate);
  await switchTo('100');
  assert.deepEqual(f.sent.at(-1)[1], { action: 'restore', text: 'login-A' });
  await f.callbacks['speaker.logout']();
  await switchTo('102');
  assert.deepEqual(f.sent.at(-1)[1], { action: 'restore', text: 'login-B' });
});

test('standard quality is opt-in and applies to direct delivery only', async () => {
  const lan = { ...speaker, id: 'lan', address: '192.168.0.12', model: 'other' };
  const f = await fixture();
  f.ctx.permissions.granted = () => true;
  await f.callbacks['speaker.login']({});
  f.callbacks.message('worker', { type: 'signedIn' });
  f.callbacks.message('worker', { type: 'devices', rows: [speaker, lan] });
  await new Promise(setImmediate);
  assert.deepEqual(
    f.published.at(-1).map((row) => row.maxQuality),
    [1, 2],
  );
  await f.callbacks['speaker.standardDirect']({ enabled: true });
  assert.equal(f.ctx.standard, true);
  assert.deepEqual(
    f.published.at(-1).map((row) => row.maxQuality),
    [0, 2],
  );
  await f.callbacks['speaker.mode']({ mode: 'direct' });
  assert.deepEqual(
    f.published.at(-1).map((row) => row.maxQuality),
    [0, 0],
  );
  await f.callbacks['speaker.standardDirect']({ enabled: false });
  assert.deepEqual(
    f.published.at(-1).map((row) => row.maxQuality),
    [1, 2],
  );
  const restored = await fixture('auto', new Map(), '100', true);
  assert.equal(restored.ctx.state.standardDirect, true);
});
