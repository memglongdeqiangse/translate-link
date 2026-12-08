/**
 * 翻译结果缓存：LRU 淘汰 + 单飞（single-flight）。
 *
 * - 单飞：同 key 的并发请求合并为一次底层调用，后来者共享同一个 Promise
 *   （in-flight 期间以首个请求的 signal 为准，首个被取消则共享者一起收到错误，
 *   失败不进缓存，下次触发会重新发起）。
 * - LRU：仅缓存成功结果；命中会刷新热度，容量满时淘汰最久未使用的条目。
 * 纯逻辑、不依赖 vscode，便于单测。hover 高频触发下省钱的关键。
 */
export class SingleFlightCache<T> {
  private readonly inflight = new Map<string, Promise<T>>();
  private readonly done = new Map<string, T>();

  constructor(private readonly maxEntries: number) {}

  async getOrLoad(key: string, load: () => Promise<T>): Promise<T> {
    const inFlight = this.inflight.get(key);
    if (inFlight !== undefined) {
      return inFlight;
    }
    const cached = this.done.get(key);
    if (cached !== undefined) {
      // 命中即刷新为最新使用，Map 迭代序 = 插入序，首项即最久未使用
      this.done.delete(key);
      this.done.set(key, cached);
      return cached;
    }
    const settled = load().then((value) => {
      this.done.set(key, value);
      while (this.done.size > this.maxEntries) {
        const oldest = this.done.keys().next().value;
        if (oldest === undefined) break;
        this.done.delete(oldest);
      }
      return value;
    });
    const tracked = settled.finally(() => {
      // 只在仍是本轮 promise 时清理，避免误删后续新一轮的 in-flight
      if (this.inflight.get(key) === tracked) {
        this.inflight.delete(key);
      }
    });
    this.inflight.set(key, tracked);
    return tracked;
  }
}
