// One `kinds.browse` run and timed on this Ether, for the owner's own measuring
// (`~/.ether-test/bin/live-browse`, docs/agents/implementer.md): what a list shape costs is found
// out before it is built on, in one request rather than a minute of measuring by hand: the count
// sorts' field sort (`stash/count-sort.ts`), say, beside a Viewer's filters.
//
// It is a route of the Stash adapter (`POST /browse-probe`, `stash/routes.ts`), not an action:
// Ether answers `kinds.browse` only inside a frontend adapter's request, for its Viewer
// (`kinds.browse requires an authenticated frontend adapter viewer`, live 2026-11-29). The Viewer
// sees what a Scene list of theirs would, which is why the route is open to every Viewer's token:
// an adapter request names its Viewer by a number and does not say who the Owner is
// (`X-Ether-Viewer`, internal/plugins/frontendadapter/headers.go, v0.4.1), and Ether applies that
// Viewer's Rules to the browse (#207).

import { KIND } from "../catalogue/kind.ts";
import type { EtherBrowseQuery, Host } from "../host.ts";

export const BROWSE_PROBE_PATH = "/browse-probe";
/** Items of the page reported, each as its id, title and the columns and fields asked for. */
const SHOWN = 8;

export async function browseProbe(host: Host, body: Record<string, unknown>, now: () => number = Date.now): Promise<Record<string, unknown>> {
  const query = (body.query ?? {}) as EtherBrowseQuery;
  const kind = typeof body.kind === "string" ? body.kind : KIND;
  const show = Array.isArray(body.show) ? body.show.filter((f): f is string => typeof f === "string") : [];
  const browse = host.kinds?.browse;
  const started = now();
  try {
    if (!browse) throw new Error("kinds.browse is unavailable");
    const page = await browse.call(host.kinds, kind, query);
    return {
      ms: now() - started,
      rows: page.items.length,
      ...(page.total !== undefined ? { total: page.total } : {}),
      more: Boolean(page.nextCursor),
      first: page.items.slice(0, SHOWN).map((i) => ({
        id: i.id,
        title: i.title,
        released: i.released,
        index: i.index,
        ...Object.fromEntries(show.map((f) => [f, (i.fields as Record<string, unknown> | undefined)?.[f]])),
      })),
    };
  } catch (caught) {
    return { ms: now() - started, error: caught instanceof Error ? caught.message : String(caught) };
  }
}
