// 每次点击连接生成独立会话。PLCSIM 由通信程序按 IP 匹配。
const bridge = 'http://127.0.0.1:18117';
const onlineSite = 'https://leng1990.com';
const sites = new Set([bridge, onlineSite, 'http://127.0.0.1:8000', 'http://127.0.0.1:8001',
  'http://localhost:8000', 'http://localhost:8001']);
const onlineHelp = '请启动本机 PLCBridge 1.5 或更高版本，并允许网站访问本机网络';
const errors = { 409: '连接已转给其他 PLC 或已过期', 422: '地址不匹配',
  423: '未匹配到 IP，请核对 PLCSIM 的 X1 地址',
  412: '无法读取 PLCSIM 的当前地址或运行状态，请检查仿真器版本和进程访问权限',
  424: '未检测到 PLCSIM V16、V18 或 V20，请检查虚拟 CPU 电源和通信程序权限', 503: '通信中断',
  502: '当前环境限制通信程序访问仿真器，请检查运行目录与用户权限' };

// WebSocket 出错时浏览器不透露原因。仅在权限明确为 denied 时提示解除阻止。
async function loopbackDenied() {
  const permissions = globalThis.navigator?.permissions;
  if (!permissions?.query) return false;
  for (const name of ['loopback-network', 'local-network-access']) {
    try { return (await permissions.query({name})).state === 'denied'; }
    catch { /* 旧版浏览器可能只支持合并的本地网络权限。 */ }
  }
  return false;
}

export class PlcsimLink {
  #socket = null;
  #requested = false;
  #connected = false;
  #timeout;
  #inputs = '';
  #sent = '';
  #bits = 0;
  #onLoss;
  status = '未连接';
  inputWarning = false;
  running = null;

  constructor(onLoss) { this.#onLoss = onLoss; }
  get connected() { return this.#connected; }
  get connecting() { return this.#requested && !this.#connected; }

  connect() {
    if (this.#requested) return;
    if (!sites.has(globalThis.location?.origin)) {
      this.status = '请从 https://leng1990.com 或本机联机页打开仿真系统';
      return;
    }
    this.#requested = true;
    this.status = '正在连接';
  }

  release(status = '未连接') {
    const socket = this.#socket, active = this.#requested;
    this.#socket = null;
    clearTimeout(this.#timeout);
    this.#requested = this.#connected = this.inputWarning = false;
    this.#inputs = this.#sent = '';
    this.#bits = 0;
    this.running = null;
    this.status = status;
    socket?.close();
    if (active) this.#onLoss?.();
  }

  // A new socket is created only after an explicit click. Late events from
  // a closed or superseded session must not affect the next connection.
  #open(p) {
    const online = globalThis.location.origin === onlineSite;
    const query = new URLSearchParams({ ip: p.ip, i: p.diStart, q: p.dqStart, a: p.aiStart });
    let ws;
    try {
      ws = this.#socket = new WebSocket('ws://127.0.0.1:18117/api/plcsim/ws?' + query);
    } catch { this.release(online ? onlineHelp : '无法连接通信程序'); return; }
    const timeout = () => {
      if (ws === this.#socket && this.connecting && !globalThis.document?.hidden) this.release('连接超时');
    };
    // 给首次访问的浏览器权限弹窗留出时间，握手后单独计算 PLCSIM 响应超时。
    this.#timeout = setTimeout(timeout, online ? 60000 : 12000);
    ws.onopen = () => {
      if (ws !== this.#socket) return;
      clearTimeout(this.#timeout);
      this.#timeout = setTimeout(timeout, 12000);
      this.#send();
    };
    ws.onclose = event => {
      if (ws !== this.#socket) return;
      this.release(errors[event.code - 4000] || (event.code === 4008 ? '连接超时' : '通信中断'));
    };
    ws.onerror = async () => {
      if (ws !== this.#socket) return;
      if (this.#connected) return this.release('通信中断');
      if (!online) return this.release('请检查 PLCBridge 是否已启动并更新');
      // 浏览器会紧接着发出 1006 关闭事件，避免覆盖具体的权限提示。
      ws.onclose = null;
      const denied = await loopbackDenied();
      if (ws === this.#socket) this.release(denied
        ? '浏览器已阻止访问本机，请在 leng1990.com 的网站设置中允许本地网络访问后重试'
        : onlineHelp);
    };
    ws.onmessage = event => {
      if (ws !== this.#socket) return;
      let data;
      try { data = JSON.parse(event.data); } catch { this.release('数据无效'); return; }
      if (!Number.isInteger(data?.q) || data.q < 0 || data.q > 1023) {
        this.release('数据无效');
        return;
      }
      clearTimeout(this.#timeout);
      this.#connected = true;
      this.running = typeof data.run === 'boolean' ? data.run : null;
      this.#bits = data.q;
      this.inputWarning = data.inputWarning === true;
      this.status = this.inputWarning ? '已连接 · 输入警告' : '已连接';
    };
  }

  #send() {
    const ws = this.#socket;
    if (ws?.readyState !== 1 || this.#inputs === this.#sent) return;
    if (ws.bufferedAmount > 4096) { this.release('通信拥堵'); return; }
    try {
      ws.send(this.#inputs);
      this.#sent = this.#inputs;
    } catch { this.release('通信中断'); }
  }

  // The next scan requests a fresh snapshot even if no input changed.
  resync() { this.#sent = ''; }

  update(powered, p, di, ai) {
    if (!powered && this.#requested) this.release();
    if (!this.#requested) return 0;
    this.#inputs = di + ',' + ai[0] + ',' + ai[1];
    if (!this.#socket) this.#open(p);
    else this.#send();
    return this.#bits;
  }
}
