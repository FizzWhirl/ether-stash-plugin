// The host as a job may use it, for every job that is handed a host able to do more.

import type { Host, KindsService } from "./host.ts";

/** Ether's answer to `kinds.browse` and `kinds.visible` outside a frontend adapter request. */
export const ADAPTER_ONLY = "requires an authenticated frontend adapter viewer";

/**
 * The host as Ether serves it to a job: `kinds.browse` and `kinds.visible` refused, as Ether
 * refuses them without a frontend adapter viewer (`host_kinds.go` `KindBrowse`/`KindVisible`,
 * v0.3.17). Ether would refuse them anyway; refusing them here too means a test host that allows
 * them (MemoryHost with a browse attached) cannot hide a job that relies on them, as the first
 * Scene recount did (2026-11-22).
 */
export function asJobHost(host: Host): Host {
  const kinds = host.kinds;
  if (!kinds || (!kinds.browse && !kinds.visible)) return host;
  const refuse = (what: string) => () => {
    throw new Error(`${what} ${ADAPTER_ONLY}`);
  };
  const job = Object.create(host) as Host;
  Object.defineProperty(job, "kinds", { value: Object.assign(Object.create(kinds) as KindsService, { browse: refuse("kinds.browse"), visible: refuse("kinds.visible") }) });
  return job;
}
