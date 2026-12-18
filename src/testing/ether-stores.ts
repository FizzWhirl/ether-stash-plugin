// Each Viewer's plays, ratings, favourites and playlists in Ether's own stores (`kinds.state`,
// `played`, `rate`, `favorite`, `playlists`, `playlistUpdate`), as Ether
// keeps them for every app: only for items that exist, for the Viewer of the request being answered.
// Shared by every test that folds or moves Watch history, so they agree on how Ether behaves.

import type { KindItemState, KindPlaylist, KindPlaylistUpdate } from "../host.ts";
import type { MemoryHost } from "./memory-host.ts";

/**
 * How much later Ether stamps a play the add-on reported than the add-on stamped it: Ether's
 * `Scrobble` stamps `s.now()` when the report arrives (`internal/state/state.go` at 9e06f652a), a
 * round trip after the add-on's own `Date.now()`. Within `OWN_REPORT_MS` (`src/local/fold.ts`).
 */
export const REPORT_TRIP_MS = 1_500;

export class EtherStores {
  /** The Viewer of the request being answered; Ether keeps state for adapter requests only. */
  viewer: string | null = null;
  /** The time Ether stamps on a play it is told of: the test's clock when it sets one. */
  clock: () => number = Date.now;
  readonly byViewer = new Map<string, Map<string, KindItemState>>();
  /** Each Viewer's playlists: the add-on's items in each, in order (Ether's `KindPlaylist.items`). */
  private readonly lists = new Map<string, { id: string; title: string; items: string[] }[]>();
  private readonly host: MemoryHost;
  constructor(host: MemoryHost) {
    this.host = host;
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
  favorite = (_kind: string, ids: string[], on: boolean) => {
    for (const id of ids.filter(this.exists)) this.of(this.viewer).set(id, { ...this.one(id), favorite: on });
  };
  /** A playlist a Viewer made in Ether's apps. */
  addPlaylist(viewer: string, title: string, items: string[]) {
    const mine = this.lists.get(viewer) ?? [];
    mine.push({ id: `pl${mine.length + 1}`, title, items: [...items] });
    this.lists.set(viewer, mine);
  }
  playlistsOf = (viewer: string) => this.lists.get(viewer) ?? [];
  playlists = (_kind: string): KindPlaylist[] => {
    this.of(this.viewer);
    return this.playlistsOf(this.viewer!).map((p) => ({ id: p.id, title: p.title, createdAt: 0, updatedAt: 0, total: p.items.length, items: [...p.items], indexes: p.items.map((_, i) => i) }));
  };
  playlistUpdate = (_kind: string, id: string, update: KindPlaylistUpdate) => {
    const p = this.playlistsOf(this.viewer!).find((x) => x.id === id);
    if (!p) throw new Error("not found");
    const gone = new Set(update.remove ?? []);
    p.items = [...p.items.filter((_, i) => !gone.has(i)), ...(update.add ?? []).filter(this.exists)];
  };
}
