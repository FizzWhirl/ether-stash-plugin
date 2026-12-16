// A second reporter for `npm test`: one line per failing test, appended to
// `.scratch/test-failures.log` (not committed), so a test that fails one run in ten can be named
// after the run's output is gone. On 2026-11-30 two such failures were seen and only one could be
// named: a landing shows the last lines of its check, and the next run passed.
//
// A line: time, file:line, the test's name, the first line of what it said.
//
// It writes nothing to its destination, which is stdout: `/dev/null` fails on Linux (Node fsyncs a
// file destination at exit, and /dev/null refuses fsync with EINVAL).

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOG = resolve(ROOT, ".scratch/test-failures.log");

export default async function* failures(source) {
  for await (const event of source) {
    if (event.type !== "test:fail") continue;
    const d = event.data;
    // A suite fails because a test in it did, and a file because a suite did: the test is the line.
    if (d.details?.type === "suite" || d.details?.error?.failureType === "subtestsFailed") continue;
    const cause = d.details?.error?.cause ?? d.details?.error;
    const said = String(cause?.message ?? cause ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 8).join(" ");
    const at = d.file ? `${relative(ROOT, d.file)}:${d.line ?? 0}` : "?";
    try {
      mkdirSync(dirname(LOG), { recursive: true });
      appendFileSync(LOG, `${new Date().toISOString()}\t${at}\t${d.name}\t${said.slice(0, 300)}\n`);
    } catch {
      // The log is a convenience: a run never fails for it.
    }
  }
  yield "";
}
