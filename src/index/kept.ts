// What an instance keeps in memory of the index's parts between requests, of a bounded size: a part
// does not change, so what was read or worked out of it stays true. Reading costs about 0.2 ms a time
// and 10 µs a KB, and a list is asked of every part.

import type { Host } from "../host.ts";
import { instanceMemory } from "../instance-memory.ts";
import { ALL, type Counted } from "./rows.ts";

/** The most lately asked, at most so many bytes. */
export class Kept<V> {
  private readonly kept = new Map<string, V>();
  private bytes = 0;
  private readonly most: number;
  private readonly sizeOf: (value: V) => number;
  constructor(most: number, sizeOf: (value: V) => number) {
    this.most = most;
    this.sizeOf = sizeOf;
  }
  get(key: string): V | undefined {
    const value = this.kept.get(key);
    if (value !== undefined) {
      this.kept.delete(key);
      this.kept.set(key, value);
    }
    return value;
  }
  set(key: string, value: V): void {
    const had = this.kept.get(key);
    if (had !== undefined) this.drop(key, had);
    this.kept.set(key, value);
    this.bytes += this.cost(key, value);
    for (const [oldest, was] of this.kept) {
      if (this.bytes <= this.most) break;
      this.drop(oldest, was);
    }
  }
  private drop(key: string, was: V): void {
    this.kept.delete(key);
    this.bytes -= this.cost(key, was);
  }
  private cost(key: string, value: V): number {
    return key.length * 2 + 100 + this.sizeOf(value);
  }
}

/** Whole columns of parts, those lists are sorted by most: the ids and dates of 4 million rows are 30 MB of it. */
export const keptColumns: (host: Host) => Kept<ArrayBufferView> = instanceMemory(() => new Kept<ArrayBufferView>(64 << 20, (v) => v.byteLength));

/** The rows a part gives for a question. */
export const keptAnswers: (host: Host) => Kept<Counted> = instanceMemory(() => new Kept<Counted>(24 << 20, ({ rows }) => (rows === ALL ? 0 : rows.byteLength)));
