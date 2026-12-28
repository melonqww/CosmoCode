import { t } from "../../i18n";
import { stopLocalChat } from "../localInference";
const MAX_PARALLEL_API_SUBAGENTS = 4;

class AsyncSemaphore {
  private active = 0;
  private waiters: Array<() => void> = [];
  constructor(private readonly max: number) {}

  async acquire(canceled: () => boolean): Promise<() => void> {
    if (canceled()) throw new Error(t("Генерация остановлена"));
    if (this.active < this.max) {
      this.active += 1;
      return this.releaseOnce();
    }
    await new Promise<void>((resolve, reject) => {
      let done = false;
      const timer = setInterval(() => {
        if (!done && canceled()) {
          done = true;
          clearInterval(timer);
          this.waiters = this.waiters.filter((w) => w !== wake);
          reject(new Error(t("Генерация остановлена")));
        }
      }, 150);
      const wake = () => {
        if (done) return;
        done = true;
        clearInterval(timer);
        if (canceled()) {
          this.active -= 1;
          this.pump();
          reject(new Error(t("Генерация остановлена")));
          return;
        }
        resolve();
      };
      this.waiters.push(wake);
    });
    return this.releaseOnce();
  }

  private releaseOnce(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.pump();
    };
  }

  private pump() {
    while (this.active < this.max && this.waiters.length > 0) {
      this.active += 1;
      const next = this.waiters.shift()!;
      next();
    }
  }
}

const activeSubagentQueues = new Map<string, SubagentExecutionQueue>();

export function stopSubagentById(subagentId: string): boolean {
  const queue = activeSubagentQueues.get(subagentId);
  if (!queue) return false;
  queue.stop(subagentId);
  return true;
}

export class SubagentExecutionQueue {
  private readonly localQueue = new AsyncSemaphore(1);
  private readonly apiPool = new AsyncSemaphore(MAX_PARALLEL_API_SUBAGENTS);
  private readonly controllers = new Map<string, { canceled: boolean; requestId: string }>();
  private seq = 0;

  nextSequence(): number {
    this.seq += 1;
    return this.seq;
  }

  register(subagentId: string, requestId: string) {
    if (this.controllers.has(subagentId) || activeSubagentQueues.has(subagentId)) throw new Error('This subagent is already running.');
    const ctrl = { canceled: false, requestId };
    this.controllers.set(subagentId, ctrl);
    return ctrl;
  }

  unregister(subagentId: string) {
    this.controllers.delete(subagentId);
  }

  stop(subagentId: string) {
    const ctrl = this.controllers.get(subagentId);
    if (!ctrl) return;
    ctrl.canceled = true;
    void stopLocalChat(ctrl.requestId).catch(() => {});
  }

  stopAll() {
    for (const ctrl of this.controllers.values()) {
      ctrl.canceled = true;
      void stopLocalChat(ctrl.requestId).catch(() => {});
    }
  }

  acquire(kind: "local" | "api", canceled: () => boolean) {
    return kind === "local" ? this.localQueue.acquire(canceled) : this.apiPool.acquire(canceled);
  }
}

export const globalSubagentQueue = new SubagentExecutionQueue();


export function registerActiveQueue(id: string, queue: SubagentExecutionQueue) { activeSubagentQueues.set(id, queue); }
export function unregisterActiveQueue(id: string) { activeSubagentQueues.delete(id); }
