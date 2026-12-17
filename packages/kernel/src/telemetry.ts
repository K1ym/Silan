/**
 * Synchronous shared revocation gate + double-buffered <1ms read-only hot bypass.
 */
export class HotBypassIndex {
  private epochBuf = new Int32Array(new SharedArrayBuffer(4));
  private shreddedIds = new Set<string>();
  private entries = new Map<string, { text: string; lineage: string[] }>();

  getEpoch(): number {
    return Atomics.load(this.epochBuf, 0);
  }

  bumpEpoch(): number {
    return Atomics.add(this.epochBuf, 0, 1) + 1;
  }

  markShreddedSync(recordId: string): void {
    this.shreddedIds.add(recordId);
    this.bumpEpoch();
    for (const [k, v] of this.entries) {
      if (k === recordId || v.lineage.includes(recordId)) {
        this.entries.delete(k);
      }
    }
  }

  putSnapshot(recordId: string, text: string, lineage: string[] = []): void {
    if (this.shreddedIds.has(recordId)) return;
    if (lineage.some((id) => this.shreddedIds.has(id))) return;
    this.entries.set(recordId, { text, lineage: [recordId, ...lineage] });
  }

  queryHot(prefix: string): Array<{ id: string; text: string }> {
    const out: Array<{ id: string; text: string }> = [];
    for (const [id, entry] of this.entries) {
      if (this.shreddedIds.has(id) || entry.lineage.some((x) => this.shreddedIds.has(x))) {
        continue;
      }
      if (entry.text.includes(prefix)) {
        out.push({ id, text: entry.text });
      }
    }
    return out;
  }
}

/**
 * Edge+Window coalescer isolating high-frequency telemetry pulses from SQLite WAL.
 */
export class TelemetryCoalescer {
  private readonly capacity: number;
  private ring: Array<{ portId: string; key: string; value: number; ts: number }> = [];
  private lastState = new Map<string, number>();
  private dropped = 0;
  private totalIngested = 0;
  private edgesEmitted = 0;

  constructor(capacity = 256) {
    this.capacity = capacity;
  }

  ingest(portId: string, key: string, value: number, ts: number): { isEdge: boolean } {
    this.totalIngested += 1;
    const prev = this.lastState.get(key);
    const isEdge = prev === undefined || prev !== value;
    this.lastState.set(key, value);
    if (this.ring.length >= this.capacity) {
      this.ring.shift();
      this.dropped += 1;
    }
    this.ring.push({ portId, key, value, ts });
    if (isEdge) this.edgesEmitted += 1;
    return { isEdge };
  }

  flushWindowSummary(): {
    ingested: number;
    dropped: number;
    edges: number;
    windowSize: number;
    latestByKey: Record<string, number>;
  } {
    const summary = {
      ingested: this.totalIngested,
      dropped: this.dropped,
      edges: this.edgesEmitted,
      windowSize: this.ring.length,
      latestByKey: Object.fromEntries(this.lastState.entries()),
    };
    this.ring = [];
    return summary;
  }
}
