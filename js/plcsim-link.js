// 每次点击连接生成独立会话。PLCSIM 由通信程序按 IP 匹配。
const bridge = 'http://127.0.0.1:18117';
const sites = new Set([bridge, 'http://127.0.0.1:8000', 'http://127.0.0.1:8001',
  'http://localhost:8000', 'http://localhost:8001']);
const errors = { 409: '连接已转给其他 PLC 或已过期', 422: '地址不匹配',
  423: '未匹配到 IP，请核对 PLCSIM 的 X1 地址',
  412: '无法读取 PLCSIM 的当前地址或运行状态，请检查仿真器版本和进程访问权限',
  424: '未检测到 PLCSIM V16、V18 或 V20，请检查虚拟 CPU 电源和通信程序权限', 503: '通信中断',
  502: '当前环境限制通信程序访问仿真器，请检查运行目录与用户权限' };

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
      this.status = '请用本机联机页';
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
    const query = new URLSearchParams({ ip: p.ip, i: p.diStart, q: p.dqStart, a: p.aiStart });
    let ws;
    try {
      ws = this.#socket = new WebSocket('ws://127.0.0.1:18117/api/plcsim/ws?' + query);
    } catch { this.release('无法连接通信程序'); return; }
    this.#timeout = setTimeout(() => {
      if (ws === this.#socket && this.connecting && !globalThis.document?.hidden) this.release('连接超时');
    }, 12000);
    ws.onopen = () => { if (ws === this.#socket) this.#send(); };
    ws.onclose = event => {
      if (ws !== this.#socket) return;
      this.release(errors[event.code - 4000] || (event.code === 4008 ? '连接超时' : '通信中断'));
    };
    ws.onerror = () => { if (ws === this.#socket) this.release('请检查 PLCBridge 是否已启动并更新'); };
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
