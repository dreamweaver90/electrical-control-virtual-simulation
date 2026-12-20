/**
 * 虚拟接线仿真系统 — 撤回/重做（undo.js）
 *
 * 快照式撤回：每次"结构编辑操作"（接线/删线/线标/器件放置删除拖动/清除/导入）前
 * 由 app._pushUndo() 记录 collectSnapshot 快照（空盘时快照为 null）。
 * 撤回 = 恢复快照（app._restoreSnapshot）：存活实例保持当前 params（参数不撤回），
 * 被删器件按快照恢复，导线/线标全量恢复。
 *
 * 栈管理：新操作清空 redo；容量 maxSteps（主配置 undo.maxSteps，缺省 50）。
 */

export class UndoManager {
  constructor(maxSteps = 50) {
    this.maxSteps = maxSteps;
    this.undoStack = [];   // 旧 → 新（栈顶为最近一次操作前的状态）
    this.redoStack = [];
  }

  push(snap) {
    this.undoStack.push(snap);
    if (this.undoStack.length > this.maxSteps) this.undoStack.shift();   // 超容量丢最旧
    this.redoStack.length = 0;   // 新操作清空重做栈
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  /** 撤回：返回目标快照；current 压入 redo 栈（供重做） */
  undo(current) {
    const t = this.undoStack.pop();
    if (t === undefined) return null;
    this.redoStack.push(current);
    return t;
  }

  /** 重做：返回目标快照；重做前的当前状态放回 undo 栈（恢复历史，供再次撤回） */
  redo(current) {
    const t = this.redoStack.pop();
    if (t === undefined) return null;
    this.undoStack.push(current);
    return t;
  }
}
