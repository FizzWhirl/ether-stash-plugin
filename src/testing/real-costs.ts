// What a Viewer's search spends its time on, measured on a real Ether (v0.4.2-beta.10, SQLite, both
// keys, five new searches, 2026-12-25). The tests that say how soon an answer comes go by these.
export const REAL_COSTS = {
  /** StashDB's search of 100 Scenes (1.4 to 2.3 s), and the add-on reading them in Ether's engine (0.6 s). */
  searchMs: 2_500,
  /** Any other round of StashDB's, up to six requests at once (0.3 to 0.65 s). */
  roundMs: 450,
  /** A ThePornDB search. */
  thePornDbMs: 600,
  /** Ether writing one Scene. */
  writeMs: 30,
};
