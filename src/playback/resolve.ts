// Pressing Play (plan §5.3).
//
// `resolve` never searches itself: it has about 5 s, and a search can take longer. It answers
// from the stored Releases, or answers `pending` and names the prepare job (`prepare.ts`), which
// searches over several short calls. Ether keeps asking for up to 25 s (`retryInMs`), then tells
// the client "preparing, try again shortly" (503, #580) while the job carries on.
//
// The 15-minute rule (§5.2): Ether remembers a working source for 15 minutes and does not ask
// again while it does. So if it asks for the same Scene within 15 minutes of the add-on handing
// it Releases, those Releases failed to play. They are dropped and a fresh search runs; each is put
// aside but a torrent nobody holds (`putAsideWhenFailed`).
//
// Ether v0.3.16 says so outright: when every source it was given has failed, it asks again with
// `client.exclude`, the failed releases' ids. Those are used whenever they come; the 15-minute
// guess remains for a request without them (a fresh open after a failed one). Since Ether v0.3.30
// they come from StashFlow too: Direct's ticket plays through Ether's shared playback (ether#1069),
// which, when a Release fails to open or fails mid-play, tries the rest of this resolver's answer
// and then asks again with `exclude`; and every open adds, for 10 minutes, the Releases Ether
// refused at open (`client.host_refused`, its subset of `exclude`), with one re-ask in the same
// press that has at most 3 s (`kindresolver_refused.go`). `exclude` also carries each failed
// Release's source id (`r-<token>`), which is left alone: its `kind:` id says the same. A menu
// pick (the route's `media`, a strict source) still sends none: Ether drops what failed from the
// answer it keeps 15 minutes, so the add-on learns of those through the job's Usenet checks
// (`usenet.ts`).
//
// **Everything at once, in tiers** (ADR 0007): a Play of the whole Scene, a retry after Ether names
// failed Releases, and a part request hand Ether every stored Release not put aside, in Play's
// tiers (`inTiers`, `readiness.ts`): cached torrents, good NZBs and NZBs a pass couldn't reach;
// NZBs never checked; torrents no debrid service holds, which Ether may queue for download when
// the rest failed and the owner turned "Cached torrents only" off (#708). Ether moves down the list
// itself when one fails to open, so Play never waits for a Usenet check: it answers `pending` only
// when nothing stored can be handed over and the Scene must be searched, or beside a Scene's only
// Releases when all are torrents nobody holds (#853): the job searches only if none can be fetched.
//
// The Hint provider comes first (plan D6): when no Releases are stored, `resolve` asks the TPB
// addon for the Scene (about 0.1 s) and hands Ether a matching hinted torrent a debrid service
// holds straight away, with no search. If it fails to play, the 15-minute rule drops it and the
// search runs, trying the hint's exact release name on the owner's indexers first.
//
// A Release chosen in StashFlow's stream menu (§5.5) arrives as `source`, the id of one of the
// sources this resolver returns (`r-<token>`, Ether v0.3.17, #661; `choice.ts`): the answer is that
// Release alone. A choice no longer stored is "no source" with a reason; with nothing stored at
// all, the prepare job runs as without a choice.

import { heldSceneItem } from "../catalogue/held-item.ts";
import { keptThePornDBItem } from "../theporndb/keep.ts";
import { redirected } from "../theporndb/merged.ts";
import { awayCap, capFirst, ownerAwayCap } from "./away.ts";
import { isLocalSceneId, sourceOfId } from "../catalogue/scene-id.ts";
import type { Host, KindItemInput } from "../host.ts";
import { tpbAddonBase, tpbHints } from "../hints/tpb.ts";
import { releaseDescription, releaseToken, sourceIdOf, tokenOfSource } from "./choice.ts";
import { PackRunStore } from "./prepare.ts";
import { writeReleases } from "./availability.ts";
import { PutAside } from "./put-aside.ts";
import { factsFromItem, markCached, rank, refreshCached, releaseKey, sceneSeconds, type Candidate } from "./search.ts";
import { handTier, inTiers, type Tiered, withoutState } from "./readiness.ts";
import { isVrScene } from "../catalogue/vr.ts";
import { sha256Hex } from "./sha256.ts";
import { ReleaseStore, type SceneReleases } from "./store.ts";
import { localFileSources } from "../local/sources.ts";
import { isPictureSourceId, localPicture } from "../local/pictures.ts";
import { pendingMerges } from "../local/fold-merges.ts";

export { PACK_BUSY_MS, PACK_CONTINUE_MS, PACK_WAIT_MS, prepare, REPEAT_WINDOW_MS, type PrepareStep } from "./prepare.ts";

export const PREPARE_JOB = "/ether/job/prepare";
/** Ether's longest memory of a working source (`ResolutionCacheMaxTTL`). */
export const RESOLUTION_MEMORY_MS = 15 * 60 * 1000;
/** After this long without being asked about, a Scene's torrents are checked against the debrid cache again before a Play. */
export const REVISIT_CHECK_MS = 24 * 60 * 60 * 1000;
/** After a search finds nothing, answer "no source" without searching again for this long. */
export const NOTHING_FOUND_TTL_MS = 60 * 60 * 1000;
/** After a search fails (indexers down), wait this long before trying again. */
export const SEARCH_FAILED_TTL_MS = 2 * 60 * 1000;
/** After the Hint provider had nothing usable for a Scene, ask it again after this long. */
export const HINT_RECHECK_MS = 60 * 60 * 1000;

/** The reason given when the Release chosen in StashFlow's menu failed to play (§5.5). */
export const CHOSEN_FAILED = "The chosen release failed to play. Choose another, or Direct.";
/** The reason given when the Release chosen in the menu is no longer stored (dropped, or searched again since). */
export const CHOSEN_GONE = "The chosen release is no longer offered. Choose another, or Direct.";
/** The reason given for a Local Scene whose file is Missing (or removed): nothing to play. */
export const LOCAL_FILE_MISSING = "This Scene's file is not in your folders just now.";
/** The reason given when a Local Scene's picture is no longer beside its file. */
export const PICTURE_MISSING = "This Scene's picture is not in your folders just now.";
/** The reason given when only torrents no debrid service holds were found lately. */
/** What Ether sends to `resolve`, and to the prepare job it names. */
export interface ResolveRequest {
  libraryKey?: string;
  item?: KindItemInput & { unavailable?: unknown };
  /** The stream ticket's part. A Scene declares none, so Ether v0.3.17 never sends one. */
  partIndex?: number;
  /** Ether v0.3.17 (#661): the source id a source-scoped ticket names, `r-<token>` for a chosen Release. */
  source?: string;
  /** Ether v0.3.16: `exclude` lists releases that failed to play (`kind:<hash|NZB URL|magnet>`). */
  client?: { exclude?: unknown; accept?: unknown };
}

/** Ether's link for an NZB it holds by reference (`PluginNZBRefPrefix`, `internal/core/kinditem.go` at 9e06f652a). */
const NZB_MIRROR = "ether-nzb:";


/**
 * Ether's failed-release ids as `releaseKey`s. Ether names a release `kind:` + its info hash, else
 * NZB link (an `ether-nzb:<nzbRef>` mirror counts), else magnet, else the sha256 of its `nzbRef`,
 * else of its `torrentRef` (the add-on hands no `torrentUrl` mirror: `compact` keeps none),
 * with `:file:<sha256>` when a file inside it was chosen (`assignKindReleaseID`,
 * `internal/plugins/adapters/kindresolver.go` at b6a22ac22). A sha256 is read back against the
 * Releases the Scene was handed (`held`); one naming none of them is left out.
 */
export const failedReleaseKeys = (request: ResolveRequest, held: readonly Candidate[] = []): string[] => failedReleases(request, held).map(releaseKey);

/** Ether's failed releases (`failedReleaseKeys`): as the Scene holds them, or as Ether names them (the info hash, link or magnet alone). */
export function failedReleases(request: ResolveRequest, held: readonly Candidate[] = []): Candidate[] {
  const ids = request.client?.exclude;
  if (!Array.isArray(ids)) return [];
  const named: Candidate[] = [];
  for (const id of new Set(ids)) {
    if (typeof id !== "string" || !id.startsWith("kind:")) continue;
    const ref = id.slice("kind:".length).replace(/:file:[0-9a-f]{64}$/i, "");
    if (/^[0-9a-f]{40}$/i.test(ref)) named.push({ infoHash: ref.toLowerCase() });
    else if (/^magnet:/i.test(ref)) named.push({ magnet: ref });
    else if (/^https?:\/\//i.test(ref)) named.push({ nzbRef: ref });
    else if (ref.startsWith(NZB_MIRROR)) named.push({ nzbRef: ref.slice(NZB_MIRROR.length) });
    else if (/^[0-9a-f]{64}$/i.test(ref)) {
      // The sha256 of an `nzbRef`, else of a `torrentRef` (`firstNonEmpty(rel.NZBRef, rel.TorrentRef)`).
      const by = (c: Candidate) => (c.nzbRef ? c.nzbRef.trim() : (c.torrentRef?.trim() ?? ""));
      const found = held.find((c) => (c.nzbRef || c.torrentRef) && sha256Hex(by(c)) === ref.toLowerCase());
      if (found) named.push(found);
    }
  }
  return named;
}

/**
 * A Release that failed at open is put aside, unless it is a torrent nobody holds (tier 3): it
 * failed for not being held, which its tier already says, and Ether remembers "not cached" 30
 * minutes (play-tiers decision 32). A later search keeps it again for a debrid service to fetch.
 */
const putAsideWhenFailed = (c: Candidate) => handTier(c) !== 3;

/**
 * A Release that failed at open is a new playback failure (`putAsideWhenFailed`) unless the Scene
 * already has the whole of it put aside for a while: then the add-on itself knew it would fail
 * until then, and that is what Ether met when it named the Release in `client.exclude` or asked again within its
 * memory (`assignKindReleaseID`, `ResolutionCacheMaxTTL`, above), so it stays put aside only as long as that says. Putting it aside for
 * good would lose a good Release to an outage.
 */
const newlyFailed = (aside: PutAside, now: number) => (c: Candidate) => putAsideWhenFailed(c) && !aside.hasForAWhile(c, now);

/**
 * What the Releases Ether names as failed put aside for a Scene holding `held`: each it holds as
 * failed to play (`newlyFailed`), each it holds none of as failed and not held (`PutAside`).
 * Ether names one id per failed file, the file only by a hash of its own target encoding, which is
 * not rebuilt here: where the Scene holds more files of an NZB than Ether named, or has put aside
 * another file of it since handing it over (a wrong length replaced in place), the file Ether meant
 * is unknown and each is put aside as `mayHaveFailed` (play-tiers decision 37).
 */
function putAsideFailed(putAside: PutAside, failed: readonly Candidate[], held: readonly Candidate[], now: number): PutAside {
  const count = (list: readonly Candidate[]) => {
    const by = new Map<string, number>();
    for (const c of list) by.set(releaseKey(c), (by.get(releaseKey(c)) ?? 0) + 1);
    return by;
  };
  const named = count(failed);
  const mine = held.filter((c) => named.has(releaseKey(c)));
  const heldCount = count(mine);
  let out = putAside;
  for (const c of mine.filter(newlyFailed(putAside, now))) {
    const key = releaseKey(c);
    const unsure = heldCount.get(key)! > named.get(key)! || putAside.hasOtherFileOf(c, now);
    out = out.add(c, unsure ? "mayHaveFailed" : "failedToPlay", now);
  }
  for (const c of failed) if (!heldCount.has(releaseKey(c))) out = out.add(c, "failedNotHeld", now);
  return out;
}

/** `c` with what the debrid service answered of `asked`, the same torrent (`refreshCached`): whether it holds it, by whom, and whether it may be downloaded. */
function withDebridAnswer(c: Candidate, asked: Candidate | undefined): Candidate {
  if (!asked || !c.infoHash) return c;
  const { cached: _c, cachedBy: _by, downloadRefused: _r, ...rest } = c;
  return {
    ...rest,
    cached: asked.cached,
    ...(asked.cachedBy !== undefined ? { cachedBy: asked.cachedBy } : {}),
    ...(asked.downloadRefused !== undefined ? { downloadRefused: asked.downloadRefused } : {}),
  };
}

/**
 * One stored Release as an Ether `release` source. Its `id` is stable (`r-<token>`, `choice.ts`)
 * and its label reads like the menu's (`2160p · 4.2 GB · Debrid`), for Ether's own version lists.
 */
/**
 * How far a file's running time may be from the Scene's before Ether refuses it as another video
 * (Ether v0.3.19, #712: `durationSec` with `durationToleranceSec`, checked from the file's headers,
 * then the next source): 2% of the Scene, at least 30 seconds.
 *
 * Measured on live 2026-11-29 (docs/research/release-matching.md, "How tight the length check can
 * be"): of 686 stored releases Ether had read the length of, 680 are within it, the same 680 as
 * within 5%; and of 71,890 Scenes with another Scene of the same Studio, day and performer, 70%
 * have none within it.
 */
export const lengthTolerance = (sceneSec: number) => Math.max(30, Math.round(sceneSec * 0.02));

export function toSource(c: Candidate, sceneSec?: number) {
  // A file inside a pack is named by its own name; the pack's name says little.
  const name = c.file ? c.file.split(/[\\/]/).pop()! : (c.title ?? "");
  // The Release's state (`readiness.ts`) is the add-on's own.
  const { file: _file, fileSize: _fileSize, insideArchive: _inside, ...candidate } = withoutState(c);
  const release: Record<string, unknown> = { candidate };
  if (c.infoHash) release.infoHash = c.infoHash;
  else if (c.magnet) release.magnet = c.magnet;
  // A torrent known by Ether's descriptor alone: Ether fetches it through its indexer (`releaseFromHint`,
  // `internal/plugins/adapters/kindresolver.go` at 9e06f652a).
  else if (c.torrentRef) release.torrentRef = c.torrentRef;
  if (c.nzbRef) release.nzbRef = c.nzbRef;
  // Ether v0.3.17 (#644) honours both on debrid and on Usenet. Both together: the index picks the
  // file, and the path makes a list in another order fail over instead of playing another Scene.
  if (c.file && c.insideArchive) {
    // A file inside an archive set: its first volume, and its exact path inside the set.
    release.fileIndex = c.fileIndex;
    release.fileHint = c.file;
  } else if (c.file) {
    release.file = c.file;
    if (c.fileIndex !== undefined) release.fileIndex = c.fileIndex;
  }
  const size = c.file ? c.fileSize : c.size;
  return {
    id: sourceIdOf(c),
    label: releaseDescription(c),
    pattern: "release" as const,
    mime: /\.mkv\b|\bmkv\b/i.test(name) ? "video/x-matroska" : "video/mp4",
    ...(size ? { size } : {}),
    ...(sceneSec && sceneSec > 0 ? { durationSec: sceneSec, durationToleranceSec: lengthTolerance(sceneSec) } : {}),
    release,
  };
}

/** Releases in Play's order as Ether's sources, each with its `tier`. */
const sourcesOf = (order: Tiered<Candidate>[], sceneSec?: number) => order.map(({ release, tier }) => ({ ...toSource(release, sceneSec), tier }));

/**
 * The stored Releases a Play hands Ether, in the order it hands them: every one not put aside, in
 * Play's tiers, the owner's away-from-home cap first inside each (`inTiers`). Empty when none can be
 * handed over. The Scene's file details show the first (`withReleaseFile`), so they name what Play
 * tries first.
 */
export function handOrder(record: SceneReleases, now: number, cap = 0): Tiered<Candidate>[] {
  const aside = (record.putAside ?? PutAside.none).at(now);
  return inTiers(record.releases.filter((c) => !aside.has(c)), cap);
}

/**
 * The Release a Play of the Scene would try first now (`handOrder`), for its file details; null
 * when nothing stored can be handed over. `away`: the app asked from away from home.
 */
export async function defaultRelease(host: Host, sceneId: string, away: boolean, now = Date.now()): Promise<Candidate | null> {
  const record = await new ReleaseStore(host).get(sceneId).catch(() => null);
  if (!record) return null;
  const cap = away ? await ownerAwayCap(host).catch(() => 0) : 0;
  return handOrder(record, now, cap)[0]?.release ?? null;
}

/**
 * A Play of a Merged ThePornDB Scene (`theporndb/merge.ts`; Ether's own apps may still hold its
 * hidden item) plays its StashDB twin: its Local files and Releases are the twin's now.
 */
async function onMergedTwin(host: Host, request: ResolveRequest): Promise<ResolveRequest> {
  const twin = await redirected(host.kv, request.item!.id);
  if (twin === request.item!.id) return request;
  const item = await keptThePornDBItem(host, twin).catch(() => null);
  return item ? { ...request, item } : request;
}

/**
 * Ether's Play or menu pick of a Scene: the sources to open (`answer`). A VR Scene's carry
 * `allowStereo` (ether#1803): without it Ether leaves a source it reads as 3D out of an automatic Play.
 */
export async function resolve(host: Host, given: ResolveRequest, now = Date.now()): Promise<object> {
  if (!given.item?.id) return { sources: [], reasons: ["No Scene in the request."] };
  const request = await onMergedTwin(host, given);
  const item = request.item!;
  const reply = await answer(host, request, item, now);
  return isVrScene(item) ? { ...reply, allowStereo: true } : reply;
}

async function answer(host: Host, request: ResolveRequest, item: KindItemInput & { unavailable?: unknown }, now: number): Promise<object> {
  const store = new ReleaseStore(host);
  let record = await store.get(item.id);

  // A Local Scene's picture, asked for by its screenshot route (`local/pictures.ts`): that image
  // alone. It is never among a Play's sources, so an automatic open cannot take it.
  if (isPictureSourceId(request.source)) {
    const picture = await localPicture(host, item.id);
    return picture && picture.id === request.source ? { sources: [picture] } : { sources: [], reasons: [PICTURE_MISSING] };
  }
  // A Local file plays first, from disk, with no search (local library ticket 03): Ether's `file`
  // pattern, its path inside a picked folder. The stored Releases follow it, in tiers. A Release
  // chosen in the menu (`r-<token>`) goes the Release way below.
  if (!tokenOfSource(request.source)) {
    const local = await localFileSources(host, item.id);
    if (local.length > 0) {
      const chosen = request.source ? local.filter((l) => l.id === request.source) : local;
      if (request.source) return chosen.length > 0 ? { sources: chosen } : { sources: [], reasons: [CHOSEN_GONE] };
      const releases = record ? sourcesOf(handOrder(record, now), sceneSeconds(item)) : [];
      return { sources: [...local, ...releases] };
    }
  }
  // A Local Scene has only its Local files: StashDB does not know it, so nothing searches for it.
  // A hidden folded Local Scene (`localFile: "no"`, kept 30 days for Viewer history) redirects to
  // its target Scene so apps like Vela can still play it.
  if (isLocalSceneId(item.id)) {
    if ((item.fields as { localFile?: string } | undefined)?.localFile === "no") {
      const fold = (await pendingMerges(host.kv).catch(() => []))
        .filter((m) => m.from === item.id && !m.deleted)
        .sort((a, b) => b.at - a.at)[0];
      if (fold) {
        const target = await heldSceneItem(host, fold.to).catch(() => null);
        if (target) return resolve(host, { ...request, item: target }, now);
      }
    }
    return { sources: [], reasons: [LOCAL_FILE_MISSING] };
  }
  // Asked for from away from home lately: the owner's cap first (`away.ts`).
  const cap = await awayCap(host, item.id, now).catch(() => 0);

  const failedNamed = failedReleases(request, record?.releases ?? []);
  const failed = failedNamed.map(releaseKey);

  // A Release chosen in StashFlow's menu (§5.5) arrives as `source`. Ether opens a chosen source
  // alone and keeps its candidates apart (per item, part and source), so such a request says
  // nothing about the ranked list it was given for the whole Scene: the 15-minute rule and
  // `servedAt` belong to requests with neither a source nor a part.
  const whole = typeof request.partIndex !== "number" && !request.source;
  const token = tokenOfSource(request.source);
  const chosenAt = token && record ? record.releases.findIndex((c) => releaseToken(c) === token) : -1;
  const chosen = chosenAt >= 0 ? record!.releases[chosenAt]! : null;
  const chosenFailed = chosen !== null && failed.includes(releaseKey(chosen));
  // The person chose this one: hand Ether only it, so a failure is not hidden by another version.
  // Its running time is checked as an automatic Play's is: a pick that is another video fails.
  if (chosen && !chosenFailed) return { sources: [toSource(chosen, sceneSeconds(item))] };

  if (failed.length > 0) {
    // Ether says which releases failed: drop exactly those, keep the rest. They are put aside
    // (`PutAside`, `putAsideFailed`): of a Pack only the Scene's file.
    // Worked out from the latest record, as it is written.
    const gone = new Set(failed);
    const putAsideOf = (latest: SceneReleases | null) => putAsideFailed((latest?.putAside ?? PutAside.none).current(now), failedNamed, latest?.releases ?? [], now);
    let rest: Tiered<Candidate>[] = [];
    // What is left may hold nothing that starts at once (play-tiers decision 30).
    const played = { cause: "play", scene: { item } } as const;
    const kept = record
      ? (
          await writeReleases(host, item.id, played, () =>
            store.update(item.id, (latest) => {
              const left = { releases: latest.releases.filter((c) => !gone.has(releaseKey(c))), putAside: putAsideOf(latest) };
              rest = handOrder({ ...latest, ...left }, now, cap);
              return rest.length > 0 ? { ...latest, ...left, servedAt: whole ? now : latest.servedAt } : null;
            }),
          )
        ).record
      : null;
    if (kept) {
      if (chosenFailed) return { sources: [], reasons: [CHOSEN_FAILED] };
      return { sources: sourcesOf(rest, sceneSeconds(item)) };
    }
    // Nothing left: search again (a new search can reach past the 5 kept). The Hint provider's
    // torrents nobody holds wait for that search to rank them (play-tiers decision 5).
    record = (await writeReleases(host, item.id, played, () => store.searched(item.id, (latest) => ({ releases: [], checkedAt: 0, putAside: putAsideOf(latest) })))).record;
    if (chosenFailed) return { sources: [], reasons: [CHOSEN_FAILED] };
  } else if (record && record.releases.length > 0 && !whole) {
    // A chosen Release no longer stored (dropped as bad, or searched again since): Ether would find
    // no source with its id in the ranked list, so say why instead.
    if (request.source) return { sources: [], reasons: [CHOSEN_GONE] };
    return { sources: sourcesOf(handOrder(record, now, cap), sceneSeconds(item)) };
  } else if (record && record.releases.length > 0) {
    if (record.servedAt !== undefined && now - record.servedAt < RESOLUTION_MEMORY_MS) {
      // Ether is asking again within its memory window: the Releases it was given failed.
      // Remember them (`newlyFailed`), so the fresh search does not hand them back; the
      // Hint provider's torrents nobody holds wait for it to rank them. Ether named none, so a
      // Pack's NZB file is put aside for its 30 minutes only (`mayHaveFailed`).
      const before = (record.putAside ?? PutAside.none).current(now);
      const putAside = record.releases.filter(newlyFailed(before, now)).reduce((aside, c) => aside.add(c, "mayHaveFailed", now), before);
      await writeReleases(host, item.id, { cause: "play", scene: { item } }, () => store.searched(item.id, { releases: [], checkedAt: 0, putAside, hintedAt: now }));
      return { pending: true, retryInMs: 1000, job: PREPARE_JOB };
    }
    // A revisit (last asked about more than a day ago): ask the debrid service which torrents it
    // still holds, one quick call, so one it has dropped goes to the last tier and a cached one
    // leads. Usenet verdicts are trusted.
    const lastAsked = Math.max(record.cacheCheckedAt ?? 0, record.servedAt ?? 0, record.checkedAt);
    if (now - lastAsked >= REVISIT_CHECK_MS && record.releases.some((c) => c.infoHash)) {
      const asked = record.releases.map((c) => ({ ...c }));
      if (await refreshCached(host, asked)) {
        // The debrid service's answer, laid on the latest record's torrents by `releaseKey`.
        const answer = new Map(asked.map((c) => [releaseKey(c), c]));
        // A torrent dropped may have been all that started at once (play-tiers decision 30).
        const revisited = await writeReleases(host, item.id, { cause: "play", scene: { item } }, () =>
          store.update(item.id, (latest) => ({ ...latest, releases: rank(latest.releases.map((c) => withDebridAnswer(c, answer.get(releaseKey(c))))), cacheCheckedAt: now })),
        );
        record = revisited.record ?? record;
      }
    }
    // Everything not put aside, at once: Ether moves down the list itself. A check before Play only
    // made the Viewer wait (it cost a Play 10 s live on 2026-11-22, and StashFlow's player gave up).
    const order = handOrder(record, now, cap);
    if (order.length > 0) {
      await store.update(item.id, (latest) => ({ ...latest, servedAt: now }));
      // Only torrents nobody holds: `pending` beside them (#853). Ether tries them first and starts
      // the prepare job only if every one failed as not cached under "Cached torrents only"
      // (`tryPendingFallback`, `internal/plugins/adapters/kindresolver.go:3233` at 9e06f652a); the
      // job then searches afresh. With the setting off, Ether downloads one instead (#708).
      if (order.every((t) => handTier(t.release) === 3)) return { sources: sourcesOf(order, sceneSeconds(item)), pending: true, retryInMs: 1000, job: PREPARE_JOB };
      return { sources: sourcesOf(order, sceneSeconds(item)) };
    }
    // Nothing stored can be handed over (all of it put aside): search again.
    return { pending: true, retryInMs: 1000, job: PREPARE_JOB };
  }
  // The prepare job is still going (searching, looking inside packs, checking): it answers when it ends.
  if (await new PackRunStore(host).active(item.id, now)) return { pending: true, retryInMs: 1000, job: PREPARE_JOB };
  const hinted = await fromHint(host, item, record, now, whole);
  if (hinted) return hinted;
  // Only a search says nothing was found (`searchedAt`): not the feed's Release or a saved result
  // (`SearchState.savedOnly`) that a check has since put aside.
  if (record && record.checkedAt > 0 && record.searchedAt !== undefined) {
    const ttl = record.failed ? SEARCH_FAILED_TTL_MS : NOTHING_FOUND_TTL_MS;
    if (now - record.searchedAt < ttl) {
      return {
        sources: [],
        reasons: [record.failed ? "The indexers could not be searched just now." : "No release matching this Scene that can play now was found."],
      };
    }
  }
  return { pending: true, retryInMs: 1000, job: PREPARE_JOB };
}

/**
 * Ask the Hint provider, when the owner has set one up and it was not asked lately. Answers
 * Ether's sources when a hinted torrent Matches the Scene and a debrid service holds it; null
 * otherwise. `whole` (a Play of the whole Scene) records the hand-over in `servedAt`; the prewarm
 * job (`prewarm.ts`) hands nothing over and passes false. The addon knows StashDB ids only, so a
 * ThePornDB or Local Scene's id is never sent to it.
 */
export async function fromHint(host: Host, item: KindItemInput, record: SceneReleases | null, now: number, whole: boolean): Promise<unknown | null> {
  if (sourceOfId(item.id) !== "stashdb") return null;
  const base = await tpbAddonBase(host);
  if (!base) return null;
  if (record?.hintedAt !== undefined && now - record.hintedAt < HINT_RECHECK_MS) return null;
  const store = new ReleaseStore(host);
  const aside = (record?.putAside ?? PutAside.none).at(now);
  const hint = await tpbHints(host, base, item.id, factsFromItem(item));
  const fresh = hint.releases.filter((c) => !aside.has(c));
  // Names that Matched first: they are the ones worth an exact-name search later.
  const matched = hint.releases.flatMap((c) => (c.title ? [c.title] : []));
  const hintNames = [...new Set([...matched, ...hint.names, ...(record?.hintNames ?? [])])];
  if (fresh.length === 0) {
    await store.update(item.id, (latest) => ({ ...latest, hintedAt: now, hintNames }));
    return null;
  }
  await markCached(host, fresh);
  // The hint is the quick path only when the debrid service can stream it now. Measured on
  // Ether v0.3.16 with a cached-only debrid service (2026-11-20): an uncached hint torrent was the
  // only source handed over, Ether answered 503 at once, and the search that would have found
  // Usenet releases never ran. So an uncached one is kept for the search to rank with what it finds.
  const ready = fresh.filter((c) => c.cached);
  if (ready.length === 0) {
    await store.update(item.id, (latest) => ({ ...latest, hintedAt: now, hintNames, hintReleases: fresh }));
    return null;
  }
  const releases = rank(ready);
  // Those a debrid service does not hold wait, with any kept before, for a search to rank them
  // should the held ones fail (play-tiers decision 5).
  const waiting = fresh.filter((c) => !c.cached);
  const hintReleases = [...waiting, ...(record?.hintReleases ?? []).filter((c) => !waiting.some((w) => releaseKey(w) === releaseKey(c)))];
  // Not a search: when the Releases were refreshed and searched for stays as it was.
  await writeReleases(host, item.id, { cause: "hint", scene: { item } }, () =>
    store.searched(item.id, (latest) => ({
      releases,
      checkedAt: latest?.checkedAt ?? 0,
      searchedAt: latest?.searchedAt,
      servedAt: whole ? now : latest?.servedAt,
      hintedAt: now,
      hintNames,
      hintReleases,
    })),
  );
  const cap = await awayCap(host, item.id, now).catch(() => 0);
  return { sources: capFirst(releases, cap).map((c) => toSource(c, sceneSeconds(item))) };
}
