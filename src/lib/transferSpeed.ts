export type TransferProgress = {
  id: string;
  downloadedBytes: number;
  totalBytes: number;
  phase?: string;
};
export type TransferRate = { bytesPerSecond: number; secondsRemaining: number | null };
type Sample = { at: number; bytes: number };

/** Recent transfer throughput, excluding cached bytes and time spent installing. */
export class TransferSpeedTracker {
  private samples = new Map<string, { total: number; points: Sample[] }>();

  update(transfers: TransferProgress[], now: number): Record<string, TransferRate> {
    const active = new Set(transfers.map((item) => item.id));
    for (const id of this.samples.keys()) if (!active.has(id)) this.samples.delete(id);
    const rates: Record<string, TransferRate> = {};
    for (const item of transfers) {
      if (item.phase !== "downloading" || !Number.isFinite(item.downloadedBytes) || item.downloadedBytes < 0) {
        this.samples.delete(item.id);
        continue;
      }
      let track = this.samples.get(item.id);
      const last = track ? track.points[track.points.length - 1] : undefined;
      if (!track || !last || now <= last.at || item.totalBytes !== track.total || item.downloadedBytes < last.bytes) {
        track = { total: item.totalBytes, points: [{ at: now, bytes: item.downloadedBytes }] };
        this.samples.set(item.id, track);
        continue;
      }
      track.points.push({ at: now, bytes: item.downloadedBytes });
      // Keep about eight seconds, including one sample before the cutoff.
      while (track.points.length > 2 && track.points[1].at < now - 8000) track.points.shift();
      const first = track.points[0];
      const seconds = (now - first.at) / 1000;
      if (seconds < 1) continue;
      const bytesPerSecond = (item.downloadedBytes - first.bytes) / seconds;
      const remaining = item.totalBytes - item.downloadedBytes;
      rates[item.id] = {
        bytesPerSecond,
        secondsRemaining: bytesPerSecond > 0 && item.totalBytes > 0 && remaining > 0
          ? remaining / bytesPerSecond : null,
      };
    }
    return rates;
  }
}
