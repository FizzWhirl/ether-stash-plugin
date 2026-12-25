// What a Viewer's search spends its time on, measured on a real Ether (v0.4.2-beta.10, SQLite, both
// keys, five new searches, 2026-12-25). The tests that say how soon an answer comes go by these.
export const REAL_COSTS = {
  /** StashDB's search of 100 Scenes (1.4 to 2.3 s), and the add-on reading them in Ether's engine (0.6 s). */
  searchMs: 2_500,
  /** The same with names and dates alone (`searchedScenes`), about a fifth of the answer: 0.9 to 2.0 s a call of three to six pages (2026-12-26). */
  lightSearchMs: 1_500,
  /**
   * Any other round of StashDB's, derived from the same searches' traces, Studios asked five a request: their
   * round takes 0.63 to 0.82 s, Performers' 0.37 to 0.68 s, a Studio's days and logos 0.3 to 0.39 s. A check
   * has one of each.
   */
  roundMs: 500,
  /** A ThePornDB search. */
  thePornDbMs: 600,
  /** Ether writing one Scene. */
  writeMs: 30,
};
