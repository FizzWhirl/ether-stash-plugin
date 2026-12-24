// The research build's entry (`live-harvest install --research`, `node scripts/build.mjs --entry
// scripts/research/entry.ts --out <file>`): the add-on as it is, with the harvest job routed beside
// it, the Usenet file-check job (`file-check-job.ts`) and the evaluation of the language-model
// tie-breaker (`src/eval/ai-tiebreak.ts`). It never ships: `src/entry.ts` is the add-on's entry, and nothing in `src/` imports this.
import { AI_EVAL_PATH, aiEvalStep } from "../../src/eval/ai-tiebreak.ts";
import { etherHost } from "../../src/host.ts";
import { handle, routeOf, type EtherAnswer, type RawRequest } from "../../src/plugin.ts";
import { FILE_CHECK_ACTION, FILE_CHECK_JOB, fileCheckStep } from "./file-check-job.ts";
import { RESEARCH_ACTION, RESEARCH_JOB, researchStep } from "./harvest-job.ts";

const answer = (body: unknown): EtherAnswer => ({ status: 200, headers: { "Content-Type": "application/json" }, body });

async function research(request: RawRequest): Promise<EtherAnswer> {
  const { path, adapter } = routeOf(request.path ?? "/");
  const method = (request.method ?? "GET").toUpperCase();
  if (!adapter && path === RESEARCH_ACTION) return answer({ job: RESEARCH_JOB });
  if (!adapter && path === RESEARCH_JOB && method === "POST") return answer(await researchStep(etherHost()));
  if (!adapter && path === FILE_CHECK_ACTION) return answer({ job: FILE_CHECK_JOB });
  if (!adapter && path === FILE_CHECK_JOB && method === "POST") return answer(await fileCheckStep(etherHost()));
  if (!adapter && path === AI_EVAL_PATH && method === "POST") {
    const asked: unknown = typeof request.body === "string" ? JSON.parse(request.body || "{}") : request.body;
    const { status, body } = await aiEvalStep(etherHost(), (asked ?? {}) as { reset?: unknown });
    return { ...answer(body), status };
  }
  return handle(request);
}

(globalThis as unknown as { handle: typeof research }).handle = research;
