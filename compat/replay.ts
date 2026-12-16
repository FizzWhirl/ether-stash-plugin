// Send a recording's GraphQL requests (compat/record.ts) again, to another server, and record its
// replies the same way: StashFlow's calls against the adapter without Flutter.
//
//   node compat/replay.ts <recording.jsonl> <server base URL> <out.jsonl>
//
// With the adapter served (compat/serve.sh), a fix can be checked against what Stash answered:
//
//   node compat/replay.ts compat/stash.jsonl http://127.0.0.1:8790/stash compat/replayed.jsonl
//   node compat/parity.ts compat/stash.jsonl compat/replayed.jsonl

import { readFileSync, writeFileSync } from "node:fs";

const [recording, base, out] = process.argv.slice(2);
if (!recording || !base || !out) {
  console.error("usage: node compat/replay.ts <recording.jsonl> <server base URL> <out.jsonl>");
  process.exit(2);
}
const target = base.replace(/\/$/, "") + "/graphql";
const lines: string[] = [];
let sent = 0;
for (const raw of readFileSync(recording, "utf8").split("\n").filter(Boolean)) {
  const { operationName, query, variables } = JSON.parse(raw) as { operationName: string | null; query: string | null; variables: unknown };
  if (!query) continue; // recorded before record.ts kept the query
  const answer = await fetch(target, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer compat" },
    body: JSON.stringify({ query, variables }),
  });
  const text = await answer.text();
  let reply: unknown;
  try {
    reply = JSON.parse(text);
  } catch {
    reply = { errors: [{ message: text.slice(0, 500) }] };
  }
  lines.push(JSON.stringify({ operationName, query, variables, status: answer.status, reply }));
  sent++;
}
writeFileSync(out, lines.length ? lines.join("\n") + "\n" : "");
console.log(`replayed ${sent} requests to ${target}`);
if (!sent) process.exit(1);
