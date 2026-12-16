// What an Ether instance keeps in memory between requests (#161): caches of storage and StashDB
// reads, and what it has learned of Ether. Ether runs several instances over one storage, each
// answering requests in turn, and builds a new host object for every request, so a module cannot
// key its memory on the host: it is held here per instance, on the one service object an instance
// keeps for its life (`kinds`, the held library's anchor since 2026-11-22). A test's new host is a
// new instance with nothing in memory; `restartInstanceForTest` is the same instance started again
// over the storage it had.

import type { Host } from "./host.ts";

const held = new WeakMap<object, Map<symbol, unknown>>();

const instanceOf = (host: Host): object => (host.kinds ?? host) as object;

/**
 * A slot of instance memory: call it with a host for this instance's value, made by `make` the
 * first time. Declared once at a module's top level.
 */
export function instanceMemory<T>(make: () => T): (host: Host) => T {
  const slot = Symbol();
  return (host) => {
    const at = instanceOf(host);
    let memory = held.get(at);
    if (!memory) held.set(at, (memory = new Map()));
    if (!memory.has(slot)) memory.set(slot, make());
    return memory.get(slot) as T;
  };
}

/** This host's instance forgets everything it held, as another instance over the same storage would start (tests). */
export function restartInstanceForTest(host: Host): void {
  held.delete(instanceOf(host));
}
