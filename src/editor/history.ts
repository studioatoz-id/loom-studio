import type { Layer } from '../types/studio';

export interface HistoryEntry {
  layers: Layer[];
  baseColor: string;
  /** Only buffers modified by this snapshot are cloned to stay memory-light. */
  buffers?: Map<string, HTMLCanvasElement>;
}

const MAX_HISTORY = 40;

export class HistoryStack {
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  push(entry: HistoryEntry): void {
    this.undoStack.push({
      layers: structuredClone(entry.layers),
      baseColor: entry.baseColor,
      buffers: entry.buffers,
    });
    if (this.undoStack.length > MAX_HISTORY) {
      this.undoStack.shift();
    }
    this.redoStack = [];
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(current: HistoryEntry): HistoryEntry | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push({
      layers: structuredClone(current.layers),
      baseColor: current.baseColor,
      buffers: current.buffers,
    });
    return prev;
  }

  redo(current: HistoryEntry): HistoryEntry | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push({
      layers: structuredClone(current.layers),
      baseColor: current.baseColor,
      buffers: current.buffers,
    });
    return next;
  }

  clear(): void {
    this.undoStack = [];
    this.redoStack = [];
  }
}
