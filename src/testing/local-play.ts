// What Play answers from the picked folder, for the tests of Local files.

import type { KindItemInput } from "../host.ts";
import { resolve } from "../playback/resolve.ts";
import type { MemoryHost } from "./memory-host.ts";

/** The Local files Play would play for the Scene, as paths inside the picked folder `root`. */
export async function localFilesPlayed(host: MemoryHost, root: string, id: string): Promise<string[]> {
  const item = (host.storedItems("scene").find((i) => i.id === id) ?? { id, title: "", level: "scene", playable: true, fields: { stashId: id } }) as KindItemInput;
  const answered = (await resolve(host, { item })) as { sources?: { pattern: string; path?: string }[] };
  return (answered.sources ?? []).filter((s) => s.pattern === "file").map((s) => s.path!.slice(root.length + 1));
}
