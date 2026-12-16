// A prepared Scene's first ready release checked for its running time ahead of Play (2026-11-24).
//
// At Play, Ether checks each source's running time against the Scene's (`durationSec` with
// `durationToleranceSec`, `resolve.ts`, Ether v0.3.19, #712) and moves on from a trailer or another
// Scene. Prewarming can do the same before anyone presses Play: `media.probe` reads the file's
// headers from a job (10 s at most, cached per file, cached-only: a torrent no debrid service holds
// is not started). The first release that plays now, a debrid-cached torrent, is probed once; one
// outside the Scene's length (`lengthTolerance`) is put aside as a failed one is (`PutAside`), and
// a Scene left with nothing that starts at once is no longer Available (`settle`). A probe Ether cannot make
// (no grant, a limit, a file it cannot read) changes nothing.
//
// Torrents only here: `media.probe` from a job refuses a Usenet Release. A Usenet Release's running
// time is read with its availability check (`usenet_check` with `probe: true`, Ether v0.3.28,
// #926, `usenet.ts`) and held to the Scene's length by the same `fitsScene`; its facts are kept
// by the same `withProbe`.
//
// A Pack's file of the wrong length puts aside that file alone, and the Pack's next file the
// in-pack rule Matches is probed instead (`applyVerdict`), up to `MAX_PACK_FILES_TRIED` in one
// check; only when none fits is the Pack put aside for the Scene. The in-pack rule is loose
// (date with Studio or title), so a wrong pick is most often a Same-day Scene in the same Pack.

import type { Host, KindItemInput } from "../host.ts";
import { MAX_PACK_FILES_TRIED } from "./verdict.ts";
import { writeReleases } from "./availability.ts";
import { lengthTolerance, toSource } from "./resolve.ts";
import { debridTorrent, factsFromItem, sameFile, sceneSeconds, type Candidate } from "./search.ts";
import { playsNow } from "./readiness.ts";
import { ReleaseStore, type SceneReleases } from "./store.ts";
import { applyVerdict, WRONG_LENGTH } from "./verdict.ts";

export type LengthVerdict = "fits" | "wrong" | "unknown";

/** The key a Release's running-time check is remembered by (`SceneReleases.lengthChecked`). */
export const lengthKey = (c: Pick<Candidate, "infoHash" | "torrentRef" | "fileIndex" | "file" | "insideArchive">) =>
  // Files inside one archive set share its first volume's index: the path tells them apart.
  `${c.infoHash ?? c.torrentRef ?? ""}:${c.insideArchive ? `${c.fileIndex}/${c.file}` : (c.fileIndex ?? c.file ?? "")}`;

/** Whether this Release's running time was checked, with its probe's facts kept. */
export const lengthDone = (checked: string | undefined, c: Candidate) => checked === lengthKey(c) && c.probe !== undefined;

/** What a probe read (`media.probe`, or a Usenet check's `probe`): the running time and the file's facts. */
export function probedFacts(got: unknown): { seconds?: number; facts: NonNullable<Candidate["probe"]> } {
  const g = (got ?? {}) as { durationSec?: unknown; width?: unknown; height?: unknown; sizeBytes?: unknown; container?: unknown };
  const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
  const facts = Object.fromEntries(
    Object.entries({ width: n(g.width), height: n(g.height), sizeBytes: n(g.sizeBytes), container: typeof g.container === "string" && g.container ? g.container : undefined }).filter(([, v]) => v !== undefined),
  );
  return { seconds: n(g.durationSec), facts };
}

/** Whether a running time is the Scene's, within Ether's own tolerance at Play (`lengthTolerance`). */
export const fitsScene = (seconds: number, sceneSec: number) => Math.abs(seconds - sceneSec) <= lengthTolerance(sceneSec);

/** The file's facts kept on the Release; its height also places it for the away-from-home cap. */
export const withProbe = <C extends Candidate>(c: C, facts: NonNullable<Candidate["probe"]>): C => ({
  ...c,
  probe: facts,
  ...(!c.resolution && facts.height ? { resolution: facts.height } : {}),
});

/** What one probe read: the running time, and the file's facts. Undefined when Ether could not read it. */
async function probeOf(host: Host, c: Candidate): Promise<ReturnType<typeof probedFacts> | undefined> {
  try {
    const read = probedFacts(await host.media!.probe.call(host.media, toSource(c)));
    return read.seconds === undefined ? undefined : read;
  } catch {
    return undefined;
  }
}

/**
 * Probe the Scene's first ready torrent; answers what was found (the verdict and running time of
 * that first file). A Pack's file of the wrong length gives way to the Pack's next Matching file,
 * probed in turn (`MAX_PACK_FILES_TRIED`, each up to 10 s). Never throws.
 */
export async function checkLength(host: Host, item: KindItemInput, now = Date.now()): Promise<{ verdict: LengthVerdict; seconds?: number }> {
  const sceneSec = sceneSeconds(item);
  if (!sceneSec || !host.media?.probe) return { verdict: "unknown" };
  const store = new ReleaseStore(host);
  const stored = await store.get(item.id).catch(() => null);
  let current = stored?.releases.find((r) => playsNow(r) && debridTorrent(r));
  if (!stored || !current) return { verdict: "unknown" };
  // Checked before and the right length: a file's length does not change. One checked before its
  // probe was kept (2026-11-27) is probed once more for it.
  if (lengthDone(stored.lengthChecked, current)) return { verdict: "fits" };
  let firstSeconds: number | undefined;
  for (let probes = 0; current && probes < MAX_PACK_FILES_TRIED; probes++) {
    const read = await probeOf(host, current);
    if (!read) break;
    firstSeconds ??= read.seconds;
    const checked = current;
    if (fitsScene(read.seconds!, sceneSec)) {
      const probed = withProbe(current, read.facts);
      await store.update(item.id, (latest) => ({ ...latest, releases: latest.releases.map((r) => (sameFile(r, checked) ? probed : r)), lengthChecked: lengthKey(checked) })).catch(() => undefined);
      return probes === 0 ? { verdict: "fits", seconds: read.seconds } : { verdict: "wrong", seconds: firstSeconds };
    }
    let next = null as Candidate | null;
    // The torrent put aside may have been all that started at once (play-tiers decision 30). A
    // failed settle is left to the next write; a failed write throws.
    let wrote = false;
    await writeReleases(host, item.id, { cause: "lengthProbe", scene: { item } }, async () => {
      const record = await store.update(item.id, async (latest) => {
        const out: { record: SceneReleases; next: Candidate | null } = await applyVerdict(host, latest, checked, WRONG_LENGTH, { facts: factsFromItem(item), sceneId: item.id, now });
        next = out.next;
        return out.record;
      });
      wrote = true;
      return record;
    }).catch((caught: unknown) => {
      if (!wrote) throw caught;
    });
    current = next && playsNow(next) ? next : undefined;
  }
  if (firstSeconds === undefined) return { verdict: "unknown" };
  return { verdict: "wrong", seconds: firstSeconds };
}
