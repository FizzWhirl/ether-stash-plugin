// The folders the owner picked for the local library in Ether, and paths inside them.

import type { FoldersService, Host } from "../host.ts";

/** Ether's folders service, which the manifest's `folders: "read"` brings: missing, it fails loudly (as `kindsOf`). */
export function foldersOf(host: Host): FoldersService {
  if (!host.folders) throw new Error('folders service missing: the manifest must ask for folders "read"');
  return host.folders;
}

/**
 * The last picks seen, for client routes (the page, the adapter), where `folders.roots()` is
 * refused. `due`: the picks changed since the last scan started, so a scan is due at once.
 */
const PICKED_KEY = "local/picked";

interface Picked {
  roots: string[];
  due?: true;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((r, i) => r === b[i]);

async function readPicked(host: Host): Promise<Picked | null> {
  try {
    const raw = await host.kv.get(PICKED_KEY);
    const p = raw ? (JSON.parse(raw) as Picked) : null;
    return p && Array.isArray(p.roots) ? p : null;
  } catch {
    return null;
  }
}

/**
 * The folders picked for the add-on now (`folders.roots()`, Ether 0.3.25, #883), each once. Only on
 * background routes (jobs, schedules, actions, events). A change from the last picks seen makes a
 * scan due, un-picking the last folder included (its stored files are then held back).
 */
export function readLocalRoots(host: Host): Promise<string[]> {
  return readAndSave(host, false);
}

/** The picks a scan starts with: read live as `readLocalRoots`, and no scan is due any more. */
export function rootsForScanStart(host: Host): Promise<string[]> {
  return readAndSave(host, true);
}

async function readAndSave(host: Host, starting: boolean): Promise<string[]> {
  const answer = await foldersOf(host).roots();
  const roots = [...new Set((Array.isArray(answer) ? answer : []).filter((r): r is string => typeof r === "string" && r !== ""))];
  const seen = await readPicked(host);
  const changed = !seen || !same(seen.roots, roots);
  const due = !starting && (changed || !!seen?.due);
  if (changed || !!seen?.due !== due) await host.kv.put(PICKED_KEY, JSON.stringify(due ? { roots, due } : { roots }));
  return roots;
}

/** The last picks seen by a background route: what the page and the adapter go by. */
export async function knownLocalRoots(host: Host): Promise<string[]> {
  return (await readPicked(host))?.roots ?? [];
}

/** Whether the picks changed since the last scan started (read live first with `readLocalRoots`). */
export async function picksChanged(host: Host): Promise<boolean> {
  return !!(await readPicked(host))?.due;
}

/**
 * Ether's `plugin.folders.changed` events (`POST /ether/event`, `{events: [{id, name, payload:
 * {roots}}]}`): the picks are read again, live, which makes a scan due at the next schedule when
 * they changed. Every event is acknowledged (`{ack}`), or none when the picks cannot be read, so
 * Ether delivers them again.
 */
export async function foldersChangedEvent(host: Host, body: Record<string, unknown>): Promise<{ ack: string[] }> {
  const events = Array.isArray(body.events) ? (body.events as { id?: unknown; name?: unknown }[]) : [];
  const ids = events.map((e) => e?.id).filter((id): id is string => typeof id === "string");
  if (events.some((e) => e?.name === "plugin.folders.changed")) {
    try {
      await readLocalRoots(host);
    } catch {
      return { ack: [] };
    }
  }
  return { ack: ids };
}

/**
 * A Local file's path as Ether's `file` sources and `media.probe` take it: absolute inside its
 * picked folder, so it is never read against another picked folder.
 */
export function absolutePath(root: string, path: string): string {
  const sep = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  return `${root.replace(/[\\/]+$/, "")}${sep}${sep === "\\" ? path.replace(/\//g, "\\") : path}`;
}
