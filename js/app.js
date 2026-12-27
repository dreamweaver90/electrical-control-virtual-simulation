/**
 * 虚拟接线仿真系统 — 主控入口
 */
import { G } from './globals.js';
import { ConfigLoader, ComponentDefinition } from './config.js';
import { PanelManager } from './panel-manager.js';
import { WiringManager } from './wiring-manager.js';
import { SimulationEngine } from './engine.js';
import { LibraryPanel } from './library-panel.js';
import { FaultManager } from './fault-manager.js';
import { Multimeter, initMeterPanelDrag, makeDraggable } from './multimeter.js';
import { exportProject, importProject, resolveParamsForImport, collectSnapshot } from './project-io.js';
import { UndoManager } from './undo.js';
import { connectionLimit } from './terminal.js';
import { hexToRgba } from './utils.js';

export class App {
  static instance = null;
  constructor() {
    App.instance = this; G.app = this;
    this.config = null; this.definitions = new Map();
    this.panel = null; this.library = null; this.wiring = null;
    this.engine = null; this.faultMgr = null; this.multimeter = null;
    this._wireLabelPanel = null;   // 线标配置面板（全局唯一）
    this._pickedWireId = null; this._pickedTermId = null;
    this._faultLevelIndex = null; this._faultLevelName = null;   // 当前排故难度（用于排故记录）
    this.undoMgr = null;           // 撤回/重做栈（init 按主配置 undo.maxSteps 创建）
    this._restoring = false;       // 撤回恢复中：抑制埋点（导线创建/放置不重复记快照）
    this._termTipEl = null;        // 端子提示浮层（懒创建；悬停 / 万用表笔尖共用）
    this._termTipSource = null;    // 当前浮层来源：'hover' | 'probe'（避免两个来源互相误关）
    this.scenes = [];   // 场景组合配置（system_config_v3.json 顶层 scenes）
  }

  async init() {
    this.setStatus('加载配置...'); this.config = await ConfigLoader.load(); G.config = this.config;
    this._applyTheme();   // 主题 CSS 变量：面板背景/端子悬停选中色（配置驱动，缺省 = CSS 默认）
    this.undoMgr = new UndoManager((this.config.undo || {}).maxSteps || 50);   // 撤回栈（快照式）
    this.setStatus('解析元器件...');
    for (const raw of this.config.components) { const def = new ComponentDefinition(raw); this.definitions.set(def.id, def); }
    this.panel = new PanelManager(document.getElementById('panelWrapper'), this.config);
    this.wiring = new WiringManager(); G.wiring = this.wiring;
    // 有线槽行数：初始值/上限取自配置 canvas.ductRows（同步输入框 value/max，缺省 3/10）
    const dr = (this.config.canvas && this.config.canvas.ductRows) || {};
    const rcMax  = (dr.max     !== undefined) ? dr.max     : 10;
    const rcInit = Math.min((dr.initial !== undefined) ? dr.initial : 3, rcMax);   // 初始不超过上限
    const rcInput = document.getElementById('rowCount');
    if (rcInput) { rcInput.value = rcInit; rcInput.max = rcMax; }
    this.panel.init(rcInput ? (parseInt(rcInput.value, 10) || rcInit) : rcInit, true);
    this.engine = new SimulationEngine();
    this.faultMgr = new FaultManager(); G.faultManager = this.faultMgr; this.multimeter = null;
    this._probeImages = null;
    const mc = this.config.multimeter || {};
    if (mc.redProbe) { const ri = await this._loadImage(mc.redProbe.fileName); const bi = await this._loadImage(mc.blackProbe.fileName);
      const scaleR = mc.redProbe.height / ri.naturalHeight, scaleB = mc.blackProbe.height / bi.naturalHeight;
      this._probeImages = { red:ri, redH:mc.redProbe.height, redW:Math.round(ri.naturalWidth*scaleR), redTipX:mc.redProbe.tipX||0, redTipY:mc.redProbe.tipY||0, black:bi, blackH:mc.blackProbe.height, blackW:Math.round(bi.naturalWidth*scaleB), blackTipX:mc.blackProbe.tipX||0, blackTipY:mc.blackProbe.tipY||0 }; }
    initMeterPanelDrag();
    makeDraggable(document.getElementById('faultPanel'), 'button');   // 排故面板可拖动（按钮除外）
    makeDraggable(document.getElementById('faultRecordsPanel'), 'button, #faultRecordsList');   // 排故记录面板可拖动
    this.library = new LibraryPanel(document.getElementById('libraryContent'), Array.from(this.definitions.values()));
    this.library.render();
    this.scenes = Array.isArray(this.config.scenes) ? this.config.scenes : [];
    this.library.renderScenes(document.getElementById('libraryScenes'), this.scenes);
    this._bind(); this._buildColorPicker(); this.engine.start(); this.setStatus('就绪');
  }

  /** 主题注入：把主配置里的颜色写到 CSS 变量（画布背景 / 端子悬停 / 端子选中）。
   *  只覆盖配了的键；缺失时 CSS :root 默认值兜底（=原视觉）。 */
  _applyTheme() {
    const st = document.documentElement.style;
    const set = (name, val) => { if (val) st.setProperty(name, val); };
    const cv = (this.config.canvas || {}).backgroundColor;
    const rd = this.config.render || {};
    set('--panel-bg', cv);
    if (rd.terminalHoverColor) {
      const h = rd.terminalHoverColor;
      set('--term-hover-fill', hexToRgba(h, 0.4));
      set('--term-hover-ring', hexToRgba(h, 0.4));
      set('--term-hover-probe', hexToRgba(h, 0.15));
      set('--term-hover-probed', hexToRgba(h, 0.45));
    }
    if (rd.terminalSelectedColor) {
      const s = rd.terminalSelectedColor;
      set('--term-selected-fill', hexToRgba(s, 0.55));
      set('--term-selected-ring', hexToRgba(s, 0.4));
    }
  }

  _bind() {
    const pw = document.getElementById('panelWrapper');
    // 行数 & 线槽开关（iOS 风格单开关）& 敷设开关 & 清除
    document.getElementById('rowCount').addEventListener('change', () => { const n = parseInt(document.getElementById('rowCount').value, 10) || this.panel.initialRows; this.panel.setRowCount(n); });
    this._syncLayoutUI();
    document.getElementById('switchDuct').addEventListener('click', () => {
      if (this.panel.instances.size > 0) { this.showToast('请先清除元件再切换线槽', 'warn'); return; }
      this._prepareForCleanup();   // 排故中先退出、万用表先关闭（面板重建，测量状态失效）
      this.panel.setUseDuct(!this.panel.useDuct);
      this._syncLayoutUI();
    });
    document.getElementById('switchMode').addEventListener('click', () => {
      this.wiring.setMode(this.wiring.connectMode === 'auto' ? 'manual' : 'auto');
      this._syncLayoutUI();
    });
    // 显示/隐藏连线开关（纯视图状态：只影响 canvas 绘制与悬停交互，连接关系/仿真照常；
    // 不持久化——刷新页面恢复显示；排故模式强制显示，退出后回到开关设置）
    this._hideWires = false;
    const switchWires = document.getElementById('switchWires');
    switchWires?.addEventListener('click', () => {
      this._hideWires = !this._hideWires;
      this._applyWireVisibility();
      this.setStatus(this._hideWires ? '连线已隐藏（排故模式自动恢复显示）' : '连线已显示');
    });
    // 清除/切换等破坏性操作前：主动退出排故 + 关闭万用表（避免测量/诊断状态残留）
    document.getElementById('btnClearWires').addEventListener('click', () => {
      if (this.wiring.wires.size === 0) return;
      this._prepareForCleanup();
      this._pushUndo();   // 撤回：清线前记快照
      this.wiring.clearAllWires(); this.setStatus('已清除所有连线');
    });
    document.getElementById('btnClearAll').addEventListener('click', () => {
      if (this.panel.instances.size === 0) return;
      this._prepareForCleanup();
      this._pushUndo();   // 撤回：清空前记快照
      this.wiring.clearAllWires(); this.panel.clearAll(); this.setStatus('已清除所有元件和连线');
    });

    // 撤回/重做（快照式：接线/删线/线标/器件增删拖动/清除/导入；参数与运行状态不撤回）
    document.getElementById('btnUndo')?.addEventListener('click', () => this.undo());
    document.getElementById('btnRedo')?.addEventListener('click', () => this.redo());
    this._syncUndoUI();   // 初始禁用（栈空）
    document.addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;   // 输入框内不拦截
      e.preventDefault();
      // 撤回 = Ctrl+Z；恢复（取消撤回）= Ctrl+Y（Ctrl+Shift+Z 保留为恢复的兼容别名）
      if (k === 'y' || e.shiftKey) this.redo(); else this.undo();
    });

    // 工程导出/导入（project-io：快照下载 / 文件上传 → 统一布局引擎）
    const teachingMode = this.config.teachingMode === true;
    document.getElementById('teachingBadge').hidden = !teachingMode;
    const importButton = document.getElementById('btnImport');
    importButton.hidden = teachingMode;
    const fileInput = document.getElementById('fileImport');
    fileInput.disabled = teachingMode;
    document.getElementById('btnExport')?.addEventListener('click', () => {
      if (!exportProject()) this.showToast('配电盘为空，无可导出工程', 'warn');
      else this.setStatus('已导出工程文件');
    });
    if (!teachingMode) {
      importButton.addEventListener('click', () => fileInput.click());
      fileInput.addEventListener('change', e => {
        const f = e.target.files && e.target.files[0];
        e.target.value = '';   // 清空以允许重复选择同一文件
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => importProject(String(reader.result));
        reader.readAsText(f, 'utf-8');
      });
    }

    // ESC 取消 & 空白左键：手动敷设时 = 落下一个拐点；否则 = 取消选中（自由布局平移后的 click 忽略）
    pw.addEventListener('click', e => {
      if (G.panel && G.panel._panMoved) return;
      if (e.target.closest('.component-card')) return;
      if (this.wiring.onPanelClick(e)) return;   // ★ 手动敷设拐点布线：空白处左键 = 落拐点
      if (e.target === pw || e.target.closest('.panel, .panel-row')) this.wiring.cancelSelection();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { this.wiring.cancelSelection(); return; }
      // 手动敷设中：Backspace / Delete = 撤销上一个拐点（输入框内不拦截）
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey && this.wiring.isManualPlacing) {
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        if (this.wiring.undoWaypoint()) e.preventDefault();
      }
    });

    // 导线悬停 & 双击删除（万用表/排故模式禁止）
    pw.addEventListener('mousemove', e => {
      if (document.body.classList.contains('panel-dragging')) {   // 拖动悬浮面板（万用表/排故）：禁用导线悬停光标
        if (this._wireHoverCard) { this._wireHoverCard.style.cursor = ''; this._wireHoverCard = null; }
        pw.style.cursor = '';
        this.hideTermTip('hover');
        return;
      }
      // 手动敷设布线中：不做导线悬停高亮（否则其它导线被淡化、端子提示被导线抢占 → 难找第二个端子）
      const placing = this.wiring.isManualPlacing;
      const r = placing ? null : this.wiring.checkWireHover(e.clientX, e.clientY);
      pw.style.cursor = placing ? 'crosshair' : (r ? 'pointer' : '');
      // ★ 导线/气管浮于器件上：抑制器件的拖动手光标（内联覆盖 .wired 的 grab），未命中恢复
      const card = e.target.closest('.component-card');
      if (this._wireHoverCard && (placing || this._wireHoverCard !== card)) { this._wireHoverCard.style.cursor = ''; this._wireHoverCard = null; }
      if (card && r && card.classList.contains('wired')) { card.style.cursor = 'pointer'; this._wireHoverCard = card; }

      // ★ 端子提示：连线优先（命中导线/气管时不显示端子 tip）；万用表打开时由笔尖驱动，悬停不抢占
      if (this.multimeter && this.multimeter.active) return;
      if (r) { this.hideTermTip('hover'); return; }
      const t = this.panel.termAtClient(e.clientX, e.clientY);   // 几何命中（含接线已满端子）
      if (t) this.showTermTip(t, e.clientX, e.clientY, 'hover');
      else this.hideTermTip('hover');
    });
    pw.addEventListener('mouseleave', () => {
      pw.style.cursor = '';
      if (this._wireHoverCard) { this._wireHoverCard.style.cursor = ''; this._wireHoverCard = null; }
      this.hideTermTip('hover');
    });
    pw.addEventListener('scroll', () => this.hideTermTip(), { passive: true });   // 滚动后浮层位置失效
    pw.addEventListener('wheel',  () => this.hideTermTip(), { passive: true });   // 缩放后浮层位置失效
    pw.addEventListener('dblclick', e => {
      if (this._isLocked()) return;
      // ① 导线/气管上双击 → 优先删除导线（浮于器件上也删线）
      const wid = this.wiring.checkWireHover(e.clientX, e.clientY);
      if (wid) {
        const w = this.wiring.wires.get(wid);
        this._pushUndo();
        this.wiring.removeOneWire(wid);
        this.setStatus(w && w.media === 'pneumatic' ? '已删除气管' : '已删除导线');
        return;
      }
      // ② 器件卡片上双击（未接线）→ 删除器件，等价右上角 ×
      const card = e.target.closest('.component-card');
      if (!card) return;
      // 避开交互热区/端子/删除钮/可编辑文字：这些有自己的单击语义，双击不应误删
      if (e.target.closest('.term-dot, .comp-zone, .del-btn, .comp-label[contenteditable="true"]')) return;
      const iid = card.dataset.instanceId;
      if (iid) this.removeComponent(iid, true);
    });
    // 导线右键 → 配置线标（自定义浮层面板，类似器件参数面板；器件卡片上的右键由组件自身处理）
    pw.addEventListener('contextmenu', e => {
      if (this._isLocked()) return;
      if (e.target.closest('.component-card')) return;
      // 手动敷设布线中：右键 = 撤销上一个拐点（不弹线标面板；点第二个端子即完成布线）
      if (this.wiring.isManualPlacing) { e.preventDefault(); this.wiring.undoWaypoint(); return; }
      const wid = this.wiring.checkWireHover(e.clientX, e.clientY);
      if (!wid) return;
      e.preventDefault();
      this._openWireLabelPanel(this.wiring.wires.get(wid), e.clientX, e.clientY);
    });

    // ★ 万用表
    document.getElementById('btnMeter').addEventListener('click', () => {
      if (this.multimeter && this.multimeter.active) {
        this._closeMeter();
      } else if (this._probeImages) {
        this.multimeter = new Multimeter(this._probeImages);
        const mp = document.getElementById('meterPanel');
        mp.style.display = ''; mp.style.left = 'auto'; mp.style.top = '60px'; mp.style.right = '240px';
      }
    });
    document.getElementById('meterClose').addEventListener('click', () => this._closeMeter());
    document.querySelectorAll('.meter-mode').forEach(btn => {
      btn.addEventListener('click', () => this.multimeter.setMode(btn.dataset.mode));
    });

    // ★ 排故模式：难度按钮按主配置 faultLevels 动态生成（数组下标 = 难度等级阈值，level ≤ 下标才候选）
    this._pickedWireId = null; this._pickedTermId = null;
    const levels = (this.config.rules && this.config.rules.faultLevels) || ['简单', '困难'];
    const menu = document.getElementById('faultMenu');
    menu.innerHTML = '';
    levels.forEach((name, idx) => {
      const b = document.createElement('button');
      b.className = 'btn-sm';
      b.textContent = name + '排故';
      b.addEventListener('click', () => this._enterFault(idx, name));
      menu.appendChild(b);
    });
    // 下拉菜单最下方：排故记录（悬浮面板展示已完成排故）
    const recBtn = document.createElement('button');
    recBtn.className = 'btn-sm';
    recBtn.id = 'btnFaultRecords';
    recBtn.textContent = '排故记录';
    recBtn.addEventListener('click', () => this._toggleFaultRecords());
    menu.appendChild(recBtn);
    document.getElementById('btnFaultRecordsClose')?.addEventListener('click', () => this._toggleFaultRecords(false));
    // 窗口右上角 ×：唯一退出排故入口（效果与"退出排故"一致）
    document.getElementById('btnFaultClose').addEventListener('click', () => this._exitFault());

    // 排故诊断: 单击导线（气路不设故障，忽略气管）
    pw.addEventListener('click', e => {
      if (!this.faultMgr.mode) return;
      const wid = this.wiring.checkWireHover(e.clientX, e.clientY);
      if (wid) { const w = this.wiring.wires.get(wid); if (w && w.media === 'pneumatic') return; this._pickedWireId = wid; this._pickedTermId = null; const label = w ? w.t1.parentInst.displayName() + '.' + (w.t1.tip || w.t1.id) + ' — ' + w.t2.parentInst.displayName() + '.' + (w.t2.tip || w.t2.id) : wid; document.getElementById('faultPick').textContent = '已选导线: ' + label; }
    });
    // 排故诊断: 点击端子
    pw.addEventListener('fault-diagnose', e => {
      if (!this.faultMgr.mode) return;
      const t = e.detail.terminal;
      this._pickedWireId = null; this._pickedTermId = t.parentInst.instanceId + '.' + t.id;
      document.getElementById('faultPick').textContent = '已选端子: ' + t.parentInst.displayName() + '.' + (t.tip || t.id);
    });
    // 排故确定按钮
    document.getElementById('btnFaultConfirm').addEventListener('click', () => {
      if (!this.faultMgr.mode) return;
      const r = this.faultMgr.checkDiagnosis(this._pickedWireId, this._pickedTermId);
      document.getElementById('faultResult').textContent = r.msg;
      this.showToast(r.msg, r.correct ? 'info' : 'warn');
      if (r.correct) {
        this._recordFaultCompletion();  // 记录已完成排故（等级/次数/最终故障点）
        this.faultMgr.resolveFault();   // 清故障注入（电路恢复）但保持模式：窗口不自动关闭
        this._renderFaultRecords();     // 已完成排故 → 刷新记录面板
        document.getElementById('btnFaultConfirm').disabled = true;   // 已排除，禁止重复确定
        this.setStatus('✅ 故障排除成功！点击“退出排故”或 × 结束');
      } else {
        // 记录错误选项（第N次 + 所选导线/端子），窗口随记录增多自动变高
        const pickEl = document.getElementById('faultPick');
        const desc = (pickEl.textContent || '').replace(/^已选(导线|端子): /, '') || '未选择';
        const row = document.createElement('div');
        row.textContent = '第' + this.faultMgr.attempts + '次 ✗ ' + desc;
        document.getElementById('faultLog').prepend(row);   // 倒序：最新记录在最上，第一次在最下
      }
    });

    // 窗口缩放
    let t; window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => { this.panel._resizePanel(); }, 200); });
  }

  /** 关闭万用表（关闭按钮 / 破坏性操作前自动关闭共用） */
  _closeMeter() {
    if (this.multimeter) { this.multimeter.destroy(); this.multimeter = null; }
    document.getElementById('meterPanel').style.display = 'none';
    this.hideTermTip();
  }

  /** 退出排故模式（清除故障 + 恢复按钮/面板/锁定态） */
  _exitFault() {
    if (this.faultMgr && this.faultMgr.mode) {
      if (this.faultMgr.activeFault) {
        // 故障还没排出来就关闭排故模式 → 也记录一条，标记"故障未排出"
        this._recordFaultOutcome('故障未排出', false);
        this._renderFaultRecords();
      }
      this.faultMgr.clearFault();
      this._faultUI();
      this.setStatus('已退出排故');
    }
    this._applyWireVisibility();   // 退出排故 → 回到隐藏连线开关的设置
  }

  _toggleFaultRecords(force) {
    const panel = document.getElementById('faultRecordsPanel');
    if (!panel) return;
    const show = force === undefined ? panel.style.display === 'none' : !!force;
    panel.style.display = show ? '' : 'none';
    if (show) this._renderFaultRecords();
  }

  /** 渲染排故记录列表（新的在最上）：排故等级 / 排故次数 / 最终故障点 */
  _renderFaultRecords() {
    const list = document.getElementById('faultRecordsList');
    if (!list) return;
    list.textContent = '';
    const records = (this.faultMgr && this.faultMgr.records) || [];
    if (!records.length) {
      const empty = document.createElement('div');
      empty.className = 'fault-records-empty';
      empty.textContent = '暂无排故记录';
      list.appendChild(empty);
      return;
    }
    records.slice().reverse().forEach((r, i) => {
      const item = document.createElement('div');
      const failed = r.resolved === false;
      item.className = 'fault-record' + (failed ? ' fault-record-unresolved' : '');
      const title = document.createElement('div');
      title.className = 'fault-record-title';
      const no = document.createElement('span');
      no.textContent = '第 ' + (records.length - i) + ' 次排故';
      const time = document.createElement('span');
      time.className = 'fault-record-time';
      time.textContent = r.time ? new Date(r.time).toLocaleString('zh-CN', { hour12: false }) : '';
      title.append(no, time);
      item.appendChild(title);
      const addRow = (label, value, valueCls) => {
        const row = document.createElement('div');
        row.className = 'fault-record-row';
        const l = document.createElement('span');
        l.className = 'fault-record-label';
        l.textContent = label;
        const v = document.createElement('span');
        v.className = 'fault-record-value' + (valueCls ? ' ' + valueCls : '');
        v.textContent = value;
        row.append(l, v);
        item.appendChild(row);
      };
      addRow('排故等级：', r.level || '—');
      addRow('排故次数：', (r.attempts ?? 0) + ' 次');
      if (failed) addRow('排故结果：', r.faultPoint || '故障未排出', 'fault-record-failed');
      else addRow('最终故障点：', r.faultPoint || '—', 'fault-record-fault');
      list.appendChild(item);
    });
  }

  /** 线路结构变化（接线/删线/清除/导入/撤回/恢复/器件增删拖动等）→ 清空排故记录 */
  _clearFaultRecords() {
    const fm = this.faultMgr;
    if (fm) {
      // 兼容浏览器缓存了旧版 fault-manager.js（无 clearRecords）的情况，避免拖入场景/撤回时报错
      if (typeof fm.clearRecords === 'function') fm.clearRecords();
      else fm.records = [];
    }
    this._renderFaultRecords();
  }

  /** 记录一条已完成排故（须在 FaultManager.resolveFault 清掉 activeFault 之前调用） */
  _recordFaultCompletion() {
    const fm = this.faultMgr;
    if (!fm || !fm.activeFault) return;
    this._recordFaultOutcome(fm.activeFault.label, true);
  }

  /** 追加一条排故记录（resolved=false 表示故障未排出；须在 activeFault 清除前调用） */
  _recordFaultOutcome(faultPoint, resolved) {
    const fm = this.faultMgr;
    if (!fm || !fm.activeFault) return;
    if (!Array.isArray(fm.records)) fm.records = [];
    fm.records.push({
      level: this._faultLevelName != null ? this._faultLevelName : (fm.levelName || String(this._faultLevelIndex ?? '')),
      levelIndex: this._faultLevelIndex,
      attempts: fm.attempts,                    // 含成功那一次（成功记录），与面板"排查N次"一致
      faultPoint,
      resolved: resolved !== false,
      time: Date.now(),
    });
  }

  /** 连线可见性：开关状态为主，排故模式强制显示（诊断要点击导线） */
  _applyWireVisibility() {
    const hidden = this._hideWires && !(this.faultMgr && this.faultMgr.mode);
    if (G.panel) {
      G.panel.hideWires = !!hidden;
      if (G.panel._redrawWires) G.panel._redrawWires();
    }
    const sw = document.getElementById('switchWires');
    if (sw) sw.classList.toggle('on', !this._hideWires);
    const lbl = document.getElementById('wiresLabel');
    if (lbl) lbl.textContent = this._hideWires ? '隐藏连线' : '显示连线';
  }

  /**
   * 线标配置面板（自定义浮层，替代系统 prompt；全局唯一，风格同 ParamPanel）。
   * 输入框 + 确定/清除/取消；Enter 确定、Esc 取消、点击面板外关闭。
   */
  _openWireLabelPanel(w, x, y) {
    if (this._wireLabelPanel) this._wireLabelPanel._close();   // 关闭旧面板（内部清理监听）
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;z-index:160;width:240px;background:#fff;border:1px solid #ccc;border-radius:10px;box-shadow:0 6px 24px rgba(0,0,0,0.2);padding:12px;font-size:13px;';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:bold;font-size:14px;margin-bottom:8px;';
    title.textContent = '✏ 线标 — ' + w.t1.id + ' → ' + w.t2.id;
    const input = document.createElement('input');
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:5px 8px;border:1px solid #ccc;border-radius:6px;font-size:13px;';
    input.value = w.label || '';
    input.placeholder = '输入线标（如 L1-1）';
    // 显示位置：两端 / 仅起点侧 / 仅终点侧（labelSide 持久化进工程快照）
    const sideRow = document.createElement('div');
    sideRow.style.cssText = 'display:flex;align-items:center;gap:6px;margin-top:8px;';
    const sideLbl = document.createElement('span');
    sideLbl.textContent = '显示位置';
    sideLbl.style.cssText = 'color:#555;white-space:nowrap;';
    const sideSel = document.createElement('select');
    sideSel.style.cssText = 'flex:1;padding:4px 6px;border:1px solid #ccc;border-radius:6px;';
    for (const [v, t] of [['both', '两端'], ['start', '仅起点侧'], ['end', '仅终点侧']]) {
      const o = document.createElement('option');
      o.value = v; o.textContent = t;
      if (w.labelSide === v) o.selected = true;
      sideSel.appendChild(o);
    }
    sideRow.append(sideLbl, sideSel);
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:6px;margin-top:10px;';
    const mkBtn = (txt, css, fn) => {
      const b = document.createElement('button');
      b.textContent = txt;
      b.style.cssText = css;
      b.addEventListener('click', fn);
      return b;
    };
    btns.append(
      mkBtn('确定', 'flex:1;padding:5px;border:none;border-radius:6px;background:#4a90d9;color:#fff;cursor:pointer;', () => close(true)),
      mkBtn('清除', 'flex:1;padding:5px;border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer;', () => { input.value = ''; close(true); }),
      mkBtn('取消', 'flex:1;padding:5px;border:1px solid #ccc;border-radius:6px;background:#fff;cursor:pointer;', () => close(false))
    );
    el.append(title, input, sideRow, btns);
    document.body.appendChild(el);
    // 定位在鼠标附近（append 后测量，clamp 防超视口）
    const ww = el.offsetWidth, wh = el.offsetHeight;
    el.style.left = Math.max(8, Math.min((x !== undefined ? x : window.innerWidth - ww - 24) - 8, window.innerWidth - ww - 8)) + 'px';
    el.style.top  = Math.max(8, Math.min((y !== undefined ? y : 70) - 8, window.innerHeight - wh - 8)) + 'px';

    const onOut = e => { if (!el.contains(e.target)) close(false); };
    const onKey = e => { if (e.key === 'Enter') close(true); else if (e.key === 'Escape') close(false); };
    const close = save => {
      document.removeEventListener('mousedown', onOut, true);
      document.removeEventListener('keydown', onKey);
      el.remove();
      if (this._wireLabelPanel === el) this._wireLabelPanel = null;
      if (save && (w.label !== (input.value.trim() || null) || w.labelSide !== sideSel.value)) {
        this._pushUndo();
        w.label = input.value.trim() || null;
        w.labelSide = sideSel.value;
        this.panel._redrawWires();
      }
    };
    el._close = close;
    document.addEventListener('mousedown', onOut, true);
    document.addEventListener('keydown', onKey);
    this._wireLabelPanel = el;
    input.focus();
    input.select();
  }

  /* ---- 撤回/重做（快照式：结构操作可撤回，参数与运行状态不撤回） ---- */

  _historySnapshot() {
    return collectSnapshot({ history: true });
  }

  _pushUndo(snapshot = this._historySnapshot()) {
    if (!this.undoMgr || this._restoring) return;
    this.undoMgr.push(snapshot);
    this._clearFaultRecords();   // 结构操作（接线/删线/清除/导入/器件增删拖动/线标）→ 当前线路已变，清空排故记录
    this._syncUndoUI();
  }

  _syncUndoUI() {
    const bu = document.getElementById('btnUndo'), br = document.getElementById('btnRedo');
    if (bu) bu.disabled = !(this.undoMgr && this.undoMgr.canUndo());
    if (br) br.disabled = !(this.undoMgr && this.undoMgr.canRedo());
  }

  undo() { this._navigateHistory(false); }
  redo() { this._navigateHistory(true); }

  _navigateHistory(redo) {
    // 拖动尚未提交，避免快捷键在鼠标松开前替换盘面。
    if (this.panel.panelEl.querySelector('.dragging-in-row')) return;
    const history = this.undoMgr;
    const action = redo ? '重做' : '撤回';
    const stack = redo ? history.redoStack : history.undoStack;
    if (!stack.length) { this.setStatus('没有可' + action + '的操作'); return; }
    const target = stack[stack.length - 1];
    const error = target && this._validateLayoutDef(target);
    if (error) { this.showToast(action + '失败: ' + error, 'warn'); return; }
    const current = this._historySnapshot();
    this._restoring = true;
    try {
      this._prepareForCleanup();
      this._restoreSnapshot(target);
      this._clearFaultRecords();   // 撤回/恢复改变了线路 → 清空排故记录
      if (redo) history.redo(current);
      else history.undo(current);
      this.setStatus('已' + action);
    } catch (err) {
      console.error(action + '失败', err);
      this._restoreSnapshot(current);
      this.showToast(action + '失败: ' + err.message, 'warn');
    } finally {
      this._restoring = false;
      this._syncUndoUI();
    }
  }

  _restoreSnapshot(snapshot) {
    this.wiring.clearAllWires();
    if (!snapshot) { this.panel.clearAll(); return; }
    const previous = this.panel.instances;
    const placed = this.panel.restoreInstances(snapshot, this.definitions);
    this._syncLayoutUI();
    this._restoreConnections(snapshot.components, snapshot.wires, placed, previous);
  }

  _syncLayoutUI() {
    const duct = this.panel.useDuct;
    document.getElementById('switchDuct').classList.toggle('on', duct);
    document.getElementById('ductLabel').textContent = duct ? '有线槽' : '无线槽';
    const mode = document.getElementById('switchMode');
    const auto = this.wiring.connectMode === 'auto';
    mode.classList.toggle('on', auto);
    document.getElementById('modeLabel').textContent = auto ? '自动敷设' : '手动敷设';
    this._syncRowInputVisible();
  }

  /** 存活实例不重置参数和定时器。只修复因删除或恢复目标而改变的绑定。 */
  _restoreConnections(comps, wires, placed, previous = new Map()) {
    for (const [i, inst] of placed.entries()) {
      const params = resolveParamsForImport(comps[i], i, placed);
      if (previous.has(inst.instanceId)) {
        for (const p of inst.definition.params) {
          if (p.type !== 'bind') continue;
          const target = inst.params[p.id];
          const saved = params?.[p.id];
          if (target && !this.panel.instances.has(target)) inst.params[p.id] = null;
          if (!target && saved && !previous.has(saved)) inst.params[p.id] = saved;
        }
      } else if (params) {
        Object.assign(inst.params, params);
        inst.onParamsChanged();
      }
      inst.refreshDisplay();
    }
    this.wiring.cancelSelection();
    let pneumatic = 0;
    for (const w of wires) {
      const a = placed[w.from[0]].terminals.find(t => t.id === w.from[1]);
      const b = placed[w.to[0]].terminals.find(t => t.id === w.to[1]);
      if (!this.panel.useDuct && w.waypoints) {
        for (const p of w.waypoints) this.panel._ensureFreeArea(p.x + 10, p.y + 10);
      }
      const wire = this.wiring._createWire(a, b, {
        batch: true, color: w.color, mode: w.mode || 'auto',
        waypoints: w.waypoints, widthAtDraw: w.widthAtDraw,
      });
      if (wire.media === 'pneumatic') pneumatic++;
      if (w.label) {
        wire.label = String(w.label);
        wire.labelSide = w.labelSide || 'both';
      }
    }
    this.panel._redrawWires();
    return pneumatic;
  }

  /**
   * 破坏性操作前的统一清理：主动退出排故 + 关闭万用表。
   * 用于切换线槽、导入工程/场景、清除导线、清除元件——避免诊断/测量状态残留。
   */
  _prepareForCleanup() {
    this._wireLabelPanel?._close(false);
    this._exitFault();
    this._closeMeter();
  }

  /** 排故模式激活时锁定接线/删除/移动。万用表不限制 */
  _isLocked() { return this.faultMgr && this.faultMgr.mode; }

  async _loadImage(fileName) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片加载失败: ' + fileName));
      img.src = './' + fileName;
    });
  }

  /** 无线槽模式下行数输入不可调节（始终显示，禁用态） */
  _syncRowInputVisible() {
    const lbl = document.getElementById('rowCountLabel');
    const input = document.getElementById('rowCount');
    if (!lbl || !input) return;
    const on = this.panel.useDuct;
    input.disabled = !on;
    lbl.style.opacity = on ? '' : '0.5';
    lbl.style.cursor = on ? '' : 'not-allowed';
  }

  /** 进入排故模式（maxLevel = faultLevels 数组下标；name = 难度按钮名） */
  _enterFault(maxLevel, name) {
    const desc = this.faultMgr.setRandomFault(maxLevel, name);
    if (!desc) { this.showToast('无候选故障点（请先接线）', 'warn'); return; }
    this._faultLevelIndex = maxLevel; this._faultLevelName = name;
    document.getElementById('faultTitle').textContent = '排故模式（' + name + '）';
    document.getElementById('faultPick').textContent = '';
    document.getElementById('faultResult').textContent = '';
    document.getElementById('faultLog').innerHTML = '';   // 新一轮排故清空错误记录
    document.getElementById('btnFaultConfirm').disabled = false;   // 新一轮排故恢复确定按钮
    this._pickedWireId = null; this._pickedTermId = null;
    this._faultUI(); this.setStatus('排故: 单击导线或点击端子标记故障点');
    this._applyWireVisibility();   // 排故模式强制显示连线（诊断要点击导线）
  }

  _faultUI() {
    const m = this.faultMgr.mode;
    document.getElementById('faultPanel').style.display = m ? '' : 'none';
    document.getElementById('panelWrapper').classList.toggle('fault-active', m);
  }

  _buildColorPicker() {
    // 电路导线颜色
    const colors = this.config.wiring.electrical.colors; let h = '';
    for (const c of colors) h += '<span class="color-swatch' + (c === this.wiring.currentColor ? ' active' : '') + '" style="background:' + c + '" data-color="' + c + '" title="导线颜色"></span>';
    document.getElementById('colorPicker').innerHTML = h;
    document.getElementById('colorPicker').addEventListener('click', e => { const sw = e.target.closest('.color-swatch'); if (!sw) return; document.getElementById('colorPicker').querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active')); sw.classList.add('active'); this.wiring.setColor(sw.dataset.color); });
    // 气管颜色（气路独立选色：黑/蓝）
    const pcfg = this.config.wiring.pneumatic || { colors: ['#2f6fd0', '#1f2c34'] };
    const pcolors = pcfg.colors || ['#2f6fd0', '#1f2c34'];
    let ph = '';
    for (const c of pcolors) ph += '<span class="color-swatch' + (c === this.wiring.currentPneuColor ? ' active' : '') + '" style="background:' + c + '" data-color="' + c + '" title="气管颜色"></span>';
    document.getElementById('colorPickerPneu').innerHTML = ph;
    document.getElementById('colorPickerPneu').addEventListener('click', e => { const sw = e.target.closest('.color-swatch'); if (!sw) return; document.getElementById('colorPickerPneu').querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active')); sw.classList.add('active'); this.wiring.setPneuColor(sw.dataset.color); });
  }

  handleLibraryDrop(defId, rowIndex) {
    if (String(defId).startsWith('scene:')) { this._placeScene(String(defId).slice(6), rowIndex); return; }
    this._placeComponent(defId, def => this.panel.addInstance(def, rowIndex));
  }
  handleLibraryDropAt(defId, x, y) {
    if (String(defId).startsWith('scene:')) { this._placeScene(String(defId).slice(6)); return; }
    this._placeComponent(defId, def => this.panel.addFreeInstance(def, x, y));
  }

  _placeComponent(defId, place) {
    const def = this.definitions.get(defId);
    if (!def) return;
    const before = this._historySnapshot();
    const inst = place(def);
    if (!inst) return;
    this._pushUndo(before);
    inst.open3D?.();
    this.setStatus('已放置: ' + def.name + (this.panel.useDuct ? ' → 第' + (inst.rowIndex + 1) + '行' : ''));
  }

  /**
   * 放置场景组合：场景定义 = 配置文件里的"布局定义"，与工程导入共用统一引擎 applyLayout。
   * @param {string} sceneId 场景 id
   * @param {number} [startRow] 有线槽模式的起始行（行拖放时传入，缺省 0）
   */
  _placeScene(sceneId, startRow = 0) {
    const scene = this.scenes.find(s => s.id === sceneId);
    if (!scene) { this.showToast('场景不存在: ' + sceneId, 'warn'); return; }
    const layoutDef = {
      name: scene.name,
      fitRows: scene.fitRows === true,
      layout: scene.layout || null,
      components: scene.components || [],
      wires: scene.wires || [],
    };
    // 有线槽拖到指定行：仅对"无显式 row"的组件做起始行偏移（有显式 row 的按配置）
    if (startRow > 0 && this.panel.useDuct && Array.isArray(layoutDef.components)) {
      layoutDef.components = layoutDef.components.map(c =>
        (c?.row !== undefined ? c : { ...c, row: startRow }));
    }
    return this.applyLayout(layoutDef, { replace: true });
  }

  /**
   * 布局定义预检（导入/撤回恢复前调用，先于任何破坏性动作）：
   * 组件 id 已定义、导线组件索引/端子 id 存在、两端介质一致。
   * @returns {string|null} 错误信息（null = 通过）
   */
  _validateLayoutDef({ components, wires = [] }) {
    if (!Array.isArray(wires)) return 'wires 必须是数组';
    const terminals = [];
    const singletons = new Set();
    for (const c of components) {
      const def = c && this.definitions.get(c.id);
      if (!def) return '器件未定义: ' + c?.id;
      if (def.isSingleton()) {
        if (singletons.has(c.id)) return def.name + ' 只能放置一个';
        singletons.add(c.id);
      }
      if (['x', 'y', 'left', 'row'].some(k => c[k] !== undefined && !Number.isFinite(c[k])) ||
          (c.row !== undefined && (!Number.isInteger(c.row) || c.row < 0))) return '器件位置无效: ' + c.id;
      terminals.push(new Map(def.flattenTerminals().map(t => [t.id, t])));
    }
    const used = new Map(), pairs = new Set();
    const endpoint = p => Array.isArray(p) && p.length === 2 && Number.isInteger(p[0])
      && p[0] >= 0 && p[0] < terminals.length && typeof p[1] === 'string';
    for (const [i, w] of wires.entries()) {
      const prefix = '第' + (i + 1) + '条连线：';
      if (!w || !endpoint(w.from) || !endpoint(w.to)) return prefix + '端点格式错误或索引越界';
      const a = terminals[w.from[0]].get(w.from[1]);
      const b = terminals[w.to[0]].get(w.to[1]);
      if (!a || !b) return prefix + '端子未找到';
      if (a === b) return prefix + '不能连接端子自身';
      if (a.type !== b.type) return prefix + '电路与气路端子不能混接';
      const key = JSON.stringify([w.from, w.to]);
      if (pairs.has(key)) return prefix + '重复接线';
      pairs.add(key);
      pairs.add(JSON.stringify([w.to, w.from]));
      for (const t of [a, b]) {
        const count = (used.get(t) || 0) + 1;
        if (t.isHidden || connectionLimit(t) === 0) return prefix + t.id + ' 不可接线';
        if (count > connectionLimit(t)) return prefix + t.id + ' 超出接线容量';
        used.set(t, count);
      }
      if (w.mode != null && !['manual', 'auto'].includes(w.mode)) return prefix + '敷设方式无效';
      if ((w.mode === 'manual' || w.waypoints != null) && (!Array.isArray(w.waypoints) ||
          w.waypoints.some(p => !Number.isFinite(p?.x) || !Number.isFinite(p?.y)) ||
          (w.widthAtDraw != null && (!Number.isFinite(w.widthAtDraw) || w.widthAtDraw <= 0)))) {
        return prefix + '手动布线数据无效';
      }
    }
    return null;
  }

  /**
   * 统一布局引擎（场景组合 + 工程导入共用）。
   * layoutDef = {
   *   name?, layout?: 'duct'|'free',          // 显式布局优先；缺省由组件位置决定/沿用当前模式
   *   components: [{ id, row?, left?, x?, y?, params?, label? }],
   *   wires:      [{ from:[组件索引,端子id], to:[...], color?, media? }]
   * }
   * 规则：
   *   - 组件只提供 row/left → 自动切有线槽；只提供 x/y → 自动切无线槽；两者都提供 → 用当前模式；
   *   - 有线槽：row/left 精确放置（冲突→向右→向下→自动加行 fallback）；无线槽：防重叠最近空位 + 操作区不足自动扩充；
   *   - 自动导线按布局走线槽或首尾悬链线，手动导线恢复圆角折线，气管始终下垂；
   *   - 恢复 params/label；bind 参数持久化值 "@组件索引" 在全部放置完成后解析为新 instanceId；
   *   - 拖入场景允许替换现有盘面，工程导入仍要求空盘。放置失败时恢复原盘面。
   * @returns {boolean} 是否成功
   */
  applyLayout(layoutDef, { replace = false } = {}) {
    const occupied = this.panel.instances.size > 0 || this.wiring.wires.size > 0;
    if (occupied && !replace) {
      this.showToast('配电盘非空，请先清除元件和连线再导入工程', 'warn'); return false;
    }
    const comps = Array.isArray(layoutDef.components) ? layoutDef.components : [];
    const wires = Array.isArray(layoutDef.wires) ? layoutDef.wires : [];
    if (!comps.length) { this.showToast('布局定义为空', 'warn'); return false; }
    // 预检（器件定义/导线索引/端子存在/介质一致）——先于记快照与任何破坏性动作，
    // 避免失败操作留下多余撤回步、也避免"撤回恢复时先清盘再重建失败"
    const verr = this._validateLayoutDef(layoutDef);
    if (verr) { this.showToast('布局校验失败: ' + verr, 'warn'); return false; }
    this._prepareForCleanup();
    const before = this._historySnapshot();

    // ① 目标布局模式：显式 layout 优先；否则按首个组件提供的位置类型；都无 → 沿用当前模式
    const c0 = comps[0];
    const hasRow = c0.row !== undefined && c0.left !== undefined;
    const hasXY  = c0.x !== undefined && c0.y !== undefined;
    let target;
    if (layoutDef.layout === 'duct' || layoutDef.layout === 'free') target = layoutDef.layout;
    else if (hasRow && !hasXY) target = 'duct';
    else if (!hasRow && hasXY) target = 'free';
    else target = this.panel.useDuct ? 'duct' : 'free';
    const targetDuct = target === 'duct';

    const placed = [];
    try {
      // 清盘和放置合为一次操作，切换线槽模式前必须先清空。
      if (occupied) {
        this.wiring.clearAllWires();
        this.panel.clearAll();
      }
      if (this.panel.useDuct !== targetDuct) {
        this.panel.setUseDuct(targetDuct);
        this._syncLayoutUI();
      }
      // 成组教学场景可指定各行保持原位，窄窗口优先缩放而非拆散上下对应的器件。
      const fit = replace && targetDuct && layoutDef.fitRows && this.panel.wrapperEl.clientWidth;
      if (fit) {
        const width = Math.max(...comps.map(c => c.left + this.definitions.get(c.id).dispW() + 12));
        this.panel.rowCount = Math.max(...comps.map(c => c.row)) + 1;
        this.panel._syncRowInput();
        this.panel._build(width - this.panel.pad);
      }
      // 全部器件放置完成后才能解析 bind 引用 "@组件索引"。
      let cursorRow = 0;
      for (const c of comps) {
        const def = this.definitions.get(c.id);
        if (!def) throw new Error('器件未定义: ' + c.id);
        let inst;
        if (this.panel.useDuct) {
          if (c.row !== undefined && c.left !== undefined) {
            inst = this.panel.addInstanceAt(def, c.row, c.left);        // 精确 + fallback
          } else if (c.row !== undefined) {
            inst = this.panel.addInstance(def, c.row);                  // 指定行 first-fit
          } else {
            inst = this.panel.addInstance(def, cursorRow);              // 顺序排（旧场景行为）
          }
          if (inst) cursorRow = inst.rowIndex;
        } else {
          const s = def.size || { width: def.dispW() + 12, height: def.dispH() + 10 };
          const px = c.x !== undefined ? c.x : 10, py = c.y !== undefined ? c.y : 10;
          this.panel._ensureFreeArea(px + s.width + 10, py + s.height + 10);      // 操作区不足自动扩充
          inst = this.panel.addFreeInstance(def, px + s.width / 2, py + s.height / 2);
        }
        if (!inst) throw new Error('器件放置失败: ' + c.id);
        placed.push(inst);
      }
      const nPneu = this._restoreConnections(comps, wires, placed);
      if (fit) {
        const panel = this.panel;
        const scale = Math.min(1, panel.wrapperEl.clientWidth / panel._pw,
          panel.wrapperEl.clientHeight / (panel.panelEl.scrollHeight || 1));
        panel._zoomAt(0, 0, scale / panel.zoom);
        panel.wrapperEl.scrollTop = panel.wrapperEl.scrollLeft = 0;
      }
      const nElec = wires.length - nPneu;
      const name = layoutDef.name || '布局';
      this._pushUndo(before);
      this.setStatus((replace ? '已加载场景「' : '已导入「') + name + '」: ' + placed.length + ' 器件 / ' + nElec + ' 导线'
        + (nPneu ? ' / ' + nPneu + ' 气管' : ''));
      return true;
    } catch (err) {
      console.error('布局放置失败:', err);
      this._restoreSnapshot(before);
      this.showToast('布局放置失败: ' + err.message, 'warn');
      return false;
    }
  }
  onInstanceAdded(i) { if (i.definition.isSingleton()) this.library.updateSingleton(i.definition.id, true); this._sum(); }
  onInstanceRemoved(i) { if (i.definition.isSingleton()) this.library.updateSingleton(i.definition.id, false); this._sum(); }
  onAllCleared() { for (const d of this.definitions.values()) { if (d.isSingleton()) this.library.updateSingleton(d.id, false); } this._sum(); this.hideTermTip(); }

  removeComponent(iid, skipConfirm) {
    if (this._isLocked()) { this.showToast('当前模式下禁止删除器件', 'warn'); return; }
    const inst = this.panel.instances.get(iid); if (!inst) return;
    if (inst.hasWires) { this.showToast('已接线器件不可删除', 'warn'); return; }
    if (!skipConfirm && !confirm('确定删除「' + inst.displayName() + '」？')) return;
    this._pushUndo();   // 撤回：删除前记快照
    this.hideTermTip();   // 提示指向的器件即将消失
    this.panel.removeInstance(iid);
  }

  _sum() { const c = this.panel.instances.size; const t = {}; for (const i of this.panel.instances.values()) t[i.definition.name] = (t[i.definition.name] || 0) + 1; const p = Object.entries(t).map(([k, v]) => k + '×' + v).join(', '); document.getElementById('statusText').textContent = c > 0 ? '已放置 ' + c + ' 个: ' + p : '就绪'; }
  setStatus(m) { document.getElementById('statusText').textContent = m; }
  showToast(m, type) { const el = document.createElement('div'); el.className = 'toast ' + (type || 'info'); el.textContent = m; document.body.appendChild(el); setTimeout(() => el.remove(), 2200); }

  /* ---- 端子提示浮层（鼠标悬停 / 万用表笔尖共用；fixed 定位，不随面板缩放） ---- */

  _ensureTermTip() {
    if (this._termTipEl && this._termTipEl.isConnected) return this._termTipEl;
    const el = document.createElement('div');
    el.id = 'termTip';
    document.body.appendChild(el);
    this._termTipEl = el;
    return el;
  }

  /**
   * 显示端子提示：文本 = 器件名.端子提示（tip 缺省用端子 id，与排故/告警文案一致）。
   * source：'hover'（鼠标悬停，跟随鼠标）| 'probe'（万用表笔尖处）。
   * 定位在光标右下 + 越界翻转（右/下边不够时翻到左/上）。
   */
  showTermTip(term, clientX, clientY, source) {
    if (!term) { this.hideTermTip(source); return; }
    const el = this._ensureTermTip();
    const text = term.parentInst.displayName() + '.' + (term.tip || term.id);
    // 尺寸只在文本变化时量一次（mousemove 高频路径避免每帧强制布局）
    let w = this._termTipW || 0, h = this._termTipH || 0;
    if (el.textContent !== text || !w || !h) {
      el.textContent = text;
      el.style.display = 'block';
      w = this._termTipW = el.offsetWidth;
      h = this._termTipH = el.offsetHeight;
    } else if (el.style.display !== 'block') {
      el.style.display = 'block';
    }
    let x = clientX + 12, y = clientY + 16;
    if (x + w > window.innerWidth  - 8) x = clientX - w - 12;
    if (y + h > window.innerHeight - 8) y = clientY - h - 16;
    el.style.left = Math.max(4, x) + 'px';
    el.style.top  = Math.max(4, y) + 'px';
    this._termTipSource = source || null;
  }

  /** 隐藏端子提示；传 source 时只隐藏该来源的浮层（另一来源正在显示则不误关） */
  hideTermTip(source) {
    if (source && this._termTipSource && this._termTipSource !== source) return;
    if (this._termTipEl) this._termTipEl.style.display = 'none';
    this._termTipSource = null;
  }
}
