// What an error says, and whether Ether ran out of time: read from its text, which is all a host
// call that failed gives the add-on (`mapHostError`, `internal/plugins/hosted.go`, v0.4.2-beta.10).

/** What was caught, without its full stop: a sentence is built around it. */
export const reasonOf = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught)).replace(/\.+$/, "");

/**
 * One host call ran out of its own time, the request or job it was made in still going. Ether
 * v0.4.2-beta.10 says it as:
 *
 * - `host call kinds.upsert exceeded its 30 s deadline` (`dispatch`, `internal/plugins/wasm/wasm.go`),
 *   nearly always; or `host call timed out`, for a deadline met further in (`mapHostError`), which is
 *   also how PostgreSQL's own `timeout: context deadline exceeded` comes out;
 * - the database's own words for a statement stopped, when its answer arrives as the deadline does:
 *   PostgreSQL's `canceling statement due to …` (SQLSTATE 57014, or 55P03 for a lock, where the Owner's
 *   server sets such limits), SQLite's `interrupted (9)`, and Go's `sql: transaction has already been
 *   committed or rolled back` for one rolled back in between.
 *
 * Those words are the same when it is the whole request that was cancelled. Nothing is done on them
 * then: each host call after it fails with `context canceled`.
 */
const HOST_CALL_LATE = /deadline|timeout|timed out|canceling statement|\binterrupted \(9\)|transaction has already been committed or rolled back/i;

/** The whole request or job ran out of time (`timeoutMessage`, `wasm.go`): no host call answers after it, so it says nothing of the one it met. */
const WHOLE_CALL_LATE = /\bcall exceeded its (.{1,20} )?deadline/;

/** SQLite's writer, or Ether's queue for it, held by another write for 10 s (`errWriteGateTimeout`, `internal/store/write_gate.go`): what was to be written is not what was slow. */
const WRITER_HELD = /database is locked/i;

/** Whether a host call ran out of its own time: what it was asked is too slow, or Ether is. */
export function isTimeout(caught: unknown): boolean {
  const text = reasonOf(caught);
  return HOST_CALL_LATE.test(text) && !WHOLE_CALL_LATE.test(text);
}

/** Whether Ether took too long, whichever of its limits was met: for what the Owner and a Viewer read. */
export const tookTooLong = (caught: unknown): boolean => isTimeout(caught) || WHOLE_CALL_LATE.test(reasonOf(caught)) || WRITER_HELD.test(reasonOf(caught));
