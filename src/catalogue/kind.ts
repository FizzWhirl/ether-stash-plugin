// The kind every Scene item is stored as (manifest `kinds`). A leaf module, so the catalogue job and
// the modules it calls (`local/deleted.ts`, `local/scenes.ts`) never import each other for it.

import type { Host, KindsService } from "../host.ts";

export const KIND = "scene";

/** Ether's kinds service, which the manifest's `scene` kind brings: missing, it fails loudly (`host.ts`). */
export function kindsOf(host: Pick<Host, "kinds">): KindsService {
  if (!host.kinds) throw new Error("kinds service missing: the manifest must declare the scene kind");
  return host.kinds;
}
