/** A bounded decoded-URL cache. In-flight work is shared separately; rejected reads never poison it. */
export class ImageUrlCache {
  private entries = new Map<string, { url: string; bytes: number }>();
  private inflight = new Map<string, Promise<string>>();
  private bytes = 0;
  constructor(private readonly budget: number, private readonly maxEntries = 128) {}
  get retainedBytes() { return this.bytes; }
  get size() { return this.entries.size; }
  read(key: string, load: () => Promise<string>): Promise<string> {
    const hit = this.entries.get(key);
    if (hit) {
      this.entries.delete(key); this.entries.set(key, hit);
      return Promise.resolve(hit.url);
    }
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const pending = Promise.resolve().then(load).then(url => {
      const bytes = (key.length + url.length) * 2; // conservative UTF-16 bound
      if (bytes <= this.budget) {
        this.entries.set(key,{url,bytes}); this.bytes += bytes;
        while (this.bytes > this.budget || this.entries.size > this.maxEntries) {
          const oldest = this.entries.keys().next().value;
          if (oldest === undefined) break;
          this.bytes -= this.entries.get(oldest)!.bytes; this.entries.delete(oldest);
        }
      }
      return url;
    }).finally(() => { this.inflight.delete(key); });
    this.inflight.set(key,pending); return pending;
  }
}
