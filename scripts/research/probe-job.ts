// One Usenet release probed ahead of Play, to learn whether `media.probe` reads an NZB's running
// time from a job and how long that takes (docs/research/release-matching.md, "How tight the
// length check can be"). Not part of the plugin: routed in `src/plugin.ts` for one run on a
// throwaway Ether, as `harvest-job.ts` says. It costs one search and one NZB.
import type { Host } from "../../src/host.ts";
import { toSource } from "../../src/playback/resolve.ts";
import { candidatesOf } from "../../src/playback/search.ts";

export const RESEARCH_ACTION = "/ether/action/research";
export const RESEARCH_JOB = "/ether/job/research";
const QUERY = "FTVGirls 25 09 20";
const WANT = /Unique\.Spreads.*2160p/i;

export async function researchStep(host: Host): Promise<{ done: true; progress: string }> {
  const out: Record<string, unknown> = { query: QUERY };
  try {
    const found = candidatesOf(await host.sources!.resolve({ kind: "indexer_search", query: QUERY, category: "adult" }));
    out.results = found.length;
    const c = found.find((x) => x.nzbRef && WANT.test(x.title ?? ""));
    out.release = c?.title ?? null;
    if (c) {
      for (const turn of ["first", "second"]) {
        const started = Date.now();
        try {
          out[turn] = { answer: await host.media!.probe(toSource(c)), ms: Date.now() - started };
        } catch (e) {
          out[turn] = { error: e instanceof Error ? e.message : String(e), ms: Date.now() - started };
        }
      }
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  await host.kv.put("research/probe", JSON.stringify(out));
  return { done: true, progress: JSON.stringify(out).slice(0, 900) };
}
