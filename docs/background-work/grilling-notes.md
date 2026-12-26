# Grilling notes: background work

Settled with the Owner on 2026-12-06, from the investigation in
`docs/research/job-scheduling.md`.

1. **Fix the scheduling at its root, not with the stopgap?** Yes: the dispatcher (option E) as a
   spec and tickets. The stopgap (option C: mark only after a refusal) is not built.
2. **A Run now button for each task** (the Owner asked, 2026-12-06), on the Status page beside
   its last run.
3. **Defaults set without a question** (the Owner may overturn them):
   - **One lane.** The plugin holds one of Ether's two places; the other stays free. Most of its
     job time is waits, which the one job fills with other tasks.
   - **Three levels**, as the research recommends: the catalogue sync and Viewer-opened Scenes;
     regular upkeep; the long queues. A 2-minute slice, promotion of a queue after two periods.
   - **Moved in one batch at a time**, the forum's tasks first (its mark caused the harm), the
     catalogue last (it removes the marks). Each batch is landed and installed on live as built.
   - **Visible on the Status page:** each task's last run, and any task more than twice overdue
     under Needs attention.
   - **Tallies and closing log lines unchanged**, so `live-plog` reads as before.
4. **Run now under Ether v0.3.30** (asked 2026-12-06): Ether runs a job a button starts through
   playback and promotes a run already going. Chosen: **a separate Run now job** that runs only
   the pressed tasks, through playback, and ends; Background work is started by its schedule
   alone and always yields. Not chosen: a press that never promotes the run (the task would wait
   for playback to end), or accepting the promotion. Supersedes the Run now section of
   `docs/ether-0330/spec.md` (branch `ether-0330`); its VR part stands.
