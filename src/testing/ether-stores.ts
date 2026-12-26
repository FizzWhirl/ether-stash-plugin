// Each Viewer's plays, ratings, favourites and playlists in Ether's own stores (`kinds.state`,
// `played`, `rate`, `favorite`, `playlists`, `playlistUpdate`), as Ether
// keeps them for every app: only for items that exist, for the Viewer of the request being answered.
// Shared by every test that folds or moves Watch history, so they agree on how Ether behaves.

import type { KindFavorite, KindItemState, KindPlaylist, KindPlaylistUpdate } from "../host.ts";
import type { MemoryHost } from "./memory-host.ts";

/**
 * How much later Ether stamps a play the plugin reported than the plugin stamped it: Ether's
 * `Scrobble` stamps `s.now()` when the report arrives (`internal/state/state.go` at 9e06f652a), a
 * round trip after the plugin's own `Date.now()`. Within `OWN_REPORT_MS` (`src/local/fold.ts`).
 */
export const REPORT_TRIP_MS = 1_500;

export class EtherStores {
  /** The Viewer of the request being answered; Ether keeps state for adapter requests only. */
  viewer: string | null = null;
  /** The time Ether stamps on a play it is told of: the test's clock when it sets one. */
  clock: () => number = Date.now;
  readonly byViewer = new Map<string, Map<string, KindItemState>>();
  /** Each Viewer's playlists, every entry in order. */
  private readonly lists = new Map<string, { id: string; title: string; entries: string[] }[]>();
  private readonly host: MemoryHost;
  constructor(host: MemoryHost) {
    this.host = host;
    host.onKindsDelete.push((kind, ids) => kind === "scene" && this.forget(ids));
  }
  /**
   * A deleted item's state is never seen again, even when its id is written again: Ether keys every
   * Viewer's plays, ratings, favourites and playlist entries by the item's rating key, a sequence
   * number a re-written id never gets back (`allocateSeqRangeTx`, `internal/pluginitems/store.go`,
   * v0.4.1; measured on a throwaway Ether 2026-12-19, #66: the old rows stay, keyed by the old
   * number, and a playlist keeps its entry, counted in its length but shown to no app).
   */
  private forget(ids: string[]) {
    const gone = new Set(ids);
    for (const m of this.byViewer.values()) for (const id of gone) m.delete(id);
    for (const lists of this.lists.values()) for (const p of lists) p.entries = p.entries.map((e) => (gone.has(e) ? `elsewhere:deleted-${e}` : e));
  }
  private of(viewer: string | null): Map<string, KindItemState> {
    if (!viewer) throw new Error("kinds.state: adapter requests only");
    let m = this.byViewer.get(viewer);
    if (!m) this.byViewer.set(viewer, (m = new Map()));
    return m;
  }
  private exists = (id: string) => this.host.storedItems("scene").some((i) => i.id === id);
  private one = (id: string): KindItemState => this.of(this.viewer).get(id) ?? { id, playCount: 0, favorite: false };
  /** What a Viewer did in Ether's own apps. */
  set(viewer: string, id: string, st: Partial<KindItemState>) {
    const m = this.of(viewer);
    m.set(id, { id, playCount: 0, favorite: false, ...m.get(id), ...st });
  }
  state = (_kind: string, ids: string[]) => ids.filter(this.exists).map(this.one);
  played = (_kind: string, id: string) => {
    if (!this.exists(id)) throw new Error("not found");
    const st = this.one(id);
    this.of(this.viewer).set(id, { ...st, playCount: st.playCount + 1, lastPlayedAt: this.clock() + REPORT_TRIP_MS });
  };
  rate = (_kind: string, id: string, rating: number) => {
    if (!this.exists(id)) throw new Error("not found");
    const { rating: _r, ...st } = this.one(id);
    this.of(this.viewer).set(id, rating === 0 ? st : { ...st, rating });
  };
  /** The Viewer's starred items of the kind that exist, newest first as Ether lists them (here: as starred). */
  favorites = (_kind: string, query: { limit?: number } = {}): KindFavorite[] =>
    [...this.of(this.viewer).values()].filter((st) => st.favorite && this.exists(st.id)).slice(0, query.limit ?? 1000).map((st) => ({ id: st.id, level: "scene", addedAt: 0 }));
  favorite = (_kind: string, ids: string[], on: boolean) => {
    for (const id of ids.filter(this.exists)) this.of(this.viewer).set(id, { ...this.one(id), favorite: on });
  };
  /**
   * A playlist a Viewer made in Ether's apps: `entries` in order, this plugin's item ids and, for
   * anything else in Ether (another plugin's, a film), any id starting `elsewhere:`.
   */
  addPlaylist(viewer: string, title: string, entries: string[]) {
    const mine = this.lists.get(viewer) ?? [];
    mine.push({ id: `pl${mine.length + 1}`, title, entries: [...entries] });
    this.lists.set(viewer, mine);
  }
  /** A Viewer's playlists as Ether keeps them, every entry. */
  playlistsOf = (viewer: string) => this.lists.get(viewer) ?? [];
  /** One as Ether hands it to the plugin: its own items, and their positions in the whole playlist. */
  private shown(p: { id: string; title: string; entries: string[] }): KindPlaylist {
    const at = p.entries.flatMap((id, i) => (id.startsWith("elsewhere:") ? [] : [i]));
    return { id: p.id, title: p.title, createdAt: 0, updatedAt: 0, total: p.entries.length, items: at.map((i) => p.entries[i]!), indexes: at };
  }
  playlists = (_kind: string): KindPlaylist[] => {
    this.of(this.viewer);
    return this.playlistsOf(this.viewer!).map((p) => this.shown(p));
  };
  playlist = (_kind: string, id: string): KindPlaylist => {
    this.of(this.viewer);
    const p = this.playlistsOf(this.viewer!).find((x) => x.id === id);
    if (!p) throw new Error("not found");
    return this.shown(p);
  };
  /** Ether's `UpdatePlaylist`: the positions removed first, then `add` appended. */
  playlistUpdate = (_kind: string, id: string, update: KindPlaylistUpdate) => {
    const p = this.playlistsOf(this.viewer!).find((x) => x.id === id);
    if (!p) throw new Error("not found");
    const gone = new Set(update.remove ?? []);
    p.entries = [...p.entries.filter((_, i) => !gone.has(i)), ...(update.add ?? []).filter(this.exists)];
  };
}
