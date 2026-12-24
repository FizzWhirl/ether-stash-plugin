// The Owner's Local library page (`/ether/view/local-library`, `contributes.pages`). It shows a panel
// only when the panel has something to say (console spec, "Pages"):
//
// - No folder picked: one panel, what the feature does and where in Ether to pick folders.
// - Folders picked: Scans (four rows and Scan now), Local Scenes, the editor (`edit.ts`: pick a
//   Scene, then its pre-filled form; search pickers, `pickers.ts`), and one form that removes or
//   restores a file (`ignored.ts`).
// - Above those, only when they hold something: a held-back scan's reasons with its confirm
//   button, and the Missing files with a button to remove them now (`missing.ts`).
// - At the foot, only when they hold something: the videos Ether could not read (`noteUnreadable`,
//   `scan.ts`), the Ignored files, and the Local Scenes folded into StashDB Scenes (`fold.ts`).
//
// So the view spec is built for each request from what was read. The scan's counting rows are not
// on this page: `localScanCountRows` hands them to the Diagnostics page.
//
// Cheap, as the Status page is (`status/page.ts`): Ether gives a view 2 s, so it reads the scan's
// one state key, the Ignored list's and the folds' keys, the settings, the Local Scenes' details and the Scene
// indexes (at most 256 keys each), and never lists the folders or the file records.

import { n } from "../numbers.ts";
import type { Host } from "../host.ts";
import { button, otherPages, PAGES_PANEL, row, table, when, type PageRow, type Row } from "../status/view.ts";
import { LOCAL_CONFIRM_LOSS_ACTION, LOCAL_MISSING_DAYS, LOCAL_REMOVE_MISSING_ACTION, missingWaitMs } from "./missing.ts";
import { filesWaiting, LOCAL_SCAN_ACTION, nextScanAt, RELOOK_DAYS, type ScanCounts, scanRunning, type ScanState, scanStateForPage, warningText } from "./scan.ts";
import { knownLocalRoots, picksChanged } from "./roots.ts";
import { GUESS_LABEL, LocalSceneDetailsStore, type LocalSceneDetails } from "./details.ts";
import { editingScene, editorValues, LOCAL_CONFIRM_ACTION, LOCAL_EDIT_ACTION, LOCAL_EDIT_CLOSE_ACTION, LOCAL_EDIT_PICK_ACTION } from "./edit.ts";
import { LOCAL_FILE_ACTION, readIgnored } from "./ignored.ts";
import { LocalFileStore, type LocalFileRecord } from "./store.ts";
import { readFolds } from "./fold.ts";

export const LOCAL_LIBRARY_PAGE = "/ether/view/local-library";

/** Rows of a table on one page: Ether draws a table's first 100 rows; its `pagination` block pages the rest. */
export const TABLE_PAGE_ROWS = 100;
/** The view parameters the two paged tables' Previous and Next set (Ether passes them as the query). */
export const SCENES_PAGE_PARAM = "scenesPage";
export const MATCHED_PAGE_PARAM = "matchedPage";

/** A paged table's Previous and Next, drawn only when it has more than one page. */
const pager = (prefix: "scenes" | "matched", param: string) =>
  ({
    kind: "pagination",
    when: { $: `${prefix}Paged` },
    basePath: LOCAL_LIBRARY_PAGE,
    total: { $: `${prefix}Total` },
    page: { $: `${prefix}Page` },
    perPage: { $: "perPage" },
    pageParamKey: param,
  }) as const;

/** The page a view parameter names, from 1 to the last; anything else is the first. */
function pageOf(query: Record<string, string | string[]>, param: string, total: number): number {
  const raw = query[param];
  const asked = Math.trunc(Number(Array.isArray(raw) ? raw[0] : raw));
  const last = Math.max(1, Math.ceil(total / TABLE_PAGE_ROWS));
  return Number.isFinite(asked) && asked >= 1 ? Math.min(asked, last) : 1;
}

interface SceneRow {
  id: string;
  title: string;
  date: string;
  studio: string;
  performers: string;
  tags: string;
  guessed: string;
}

interface FileRow {
  key: string;
  path: string;
}

interface IgnoredRow {
  key: string;
  path: string;
  scene: string;
  since: string;
}

interface MatchedRow {
  key: string;
  title: string;
  studio: string;
  date: string;
  path: string;
  by: string;
}

interface FoldRow {
  key: string;
  from: string;
  to: string;
  at: string;
}

/** A row of `localScanCountRows`, shaped as the Status page's rows are. */
export type LocalScanCountRow = Row;

/** What the feature does and where folders are picked: the page is where the Owner meets "Your own files". */
const ABOUT = ["$t:localAboutWhat", "$t:localAboutRead", "$t:localAboutPlay", "$t:localAboutWhere"] as const;
/** Added while files are Missing and no folder is picked: a scan can then mark nothing. */
const ABOUT_MISSING = "$t:localAboutMissing";

const aboutPanel = (lines: readonly string[]) => ({ kind: "panel", title: "$t:localAboutPanel", blocks: lines.map((content) => ({ kind: "text", content })) }) as const;

const SCANS_PANEL = {
  kind: "panel",
  title: "$t:localScanPanel",
  blocks: [
    table("scan"),
    button("$t:localScanNow", LOCAL_SCAN_ACTION),
  ],
} as const;

const HELD_PANEL = {
  kind: "panel",
  title: "$t:localHeldPanel",
  blocks: [
    table("held"),
    button("$t:localConfirmLoss", LOCAL_CONFIRM_LOSS_ACTION),
  ],
} as const;

const MISSING_PANEL = {
  kind: "panel",
  title: "$t:localMissingPanel",
  blocks: [
    table("missing"),
    button("$t:localRemoveMissing", LOCAL_REMOVE_MISSING_ACTION),
  ],
} as const;

const UNREADABLE_PANEL = {
  kind: "panel",
  title: "$t:localUnreadablePanel",
  blocks: [
    { kind: "text", content: { $: "unreadableNote" } },
    {
      kind: "table",
      variant: "app",
      rows: { $: "unreadable" },
      rowKey: { $: "key" },
      columns: [{ header: "$t:localIgnoredPath", cell: { kind: "text", field: { $: "path" } } }],
    },
  ],
} as const;

const IGNORED_PANEL = {
  kind: "panel",
  title: "$t:localIgnoredPanel",
  blocks: [
    { kind: "text", content: { $: "ignoredNote" } },
    {
      kind: "table",
      variant: "app",
      rows: { $: "ignored" },
      rowKey: { $: "key" },
      columns: [
        { header: "$t:localIgnoredPath", cell: { kind: "text", field: { $: "path" } } },
        { header: "$t:localIgnoredSince", cell: { kind: "text", field: { $: "since" }, tone: "muted" } },
        { header: "$t:localSceneId", cell: { kind: "text", field: { $: "scene" }, tone: "muted" } },
      ],
    },
  ],
} as const;

const FOLDS_PANEL = {
  kind: "panel",
  title: "$t:localFoldsPanel",
  blocks: [
    { kind: "text", content: { $: "foldsNote" } },
    {
      kind: "table",
      variant: "app",
      rows: { $: "folds" },
      rowKey: { $: "key" },
      columns: [
        { header: "$t:localFoldFrom", cell: { kind: "text", field: { $: "from" } } },
        { header: "$t:localFoldTo", cell: { kind: "text", field: { $: "to" } } },
        { header: "$t:localFoldAt", cell: { kind: "text", field: { $: "at" }, tone: "muted" } },
      ],
    },
  ],
} as const;

const MATCHED_PANEL = {
  kind: "panel",
  title: "$t:localMatchedPanel",
  blocks: [
    { kind: "text", content: { $: "matchedNote" } },
    {
      kind: "table",
      variant: "app",
      rows: { $: "matched" },
      rowKey: { $: "key" },
      columns: [
        { header: "$t:localSceneTitle", cell: { kind: "text", field: { $: "title" } } },
        { header: "$t:localSceneStudio", cell: { kind: "text", field: { $: "studio" } } },
        { header: "$t:localSceneDate", cell: { kind: "text", field: { $: "date" } } },
        { header: "$t:localIgnoredPath", cell: { kind: "text", field: { $: "path" }, tone: "muted" } },
        { header: "$t:localMatchedBy", cell: { kind: "text", field: { $: "by" } } },
      ],
    },
    pager("matched", MATCHED_PAGE_PARAM),
  ],
} as const;

const SCENES_PANEL = {
  kind: "panel",
  title: "$t:localScenesPanel",
  blocks: [
    { kind: "text", content: { $: "scenesNote" } },
    {
      kind: "table",
      variant: "app",
      rows: { $: "scenes" },
      rowKey: { $: "id" },
      empty: { title: "$t:localScenesEmpty" },
      columns: [
        { header: "$t:localSceneTitle", cell: { kind: "text", field: { $: "title" } } },
        { header: "$t:localSceneDate", cell: { kind: "text", field: { $: "date" } } },
        { header: "$t:localSceneStudio", cell: { kind: "text", field: { $: "studio" } } },
        { header: "$t:localScenePerformers", cell: { kind: "text", field: { $: "performers" } } },
        { header: "$t:localSceneTags", cell: { kind: "text", field: { $: "tags" } } },
        { header: "$t:localSceneGuessed", cell: { kind: "text", field: { $: "guessed" }, tone: "warning" } },
        { header: "$t:localSceneId", cell: { kind: "text", field: { $: "id" }, tone: "muted" } },
        {
          header: "$t:localSceneEdit",
          srOnlyHeader: true,
          cell: { kind: "widget", widget: "ether.actionButton", props: { label: "$t:localSceneEdit", action: LOCAL_EDIT_PICK_ACTION, params: { scene: { $: "id" } }, variant: "outline" } },
        },
      ],
    },
    pager("scenes", SCENES_PAGE_PARAM),
  ],
} as const;

const EDIT_PANEL = {
  kind: "panel",
  title: "$t:localEditPanel",
  blocks: [
    { kind: "text", content: { $: "editNote" } },
    // The picked Scene's form, filled with its details. Ether's form keeps the values it
    // started from while it stays mounted, so the row's key names the Scene and its stored
    // details: another Scene, or a save, draws a fresh form.
    {
      kind: "repeat",
      items: { $: "editing" },
      itemKey: { $: "key" },
      blocks: [
        {
          kind: "widget",
          widget: "ether.settingsForm",
          props: {
            action: LOCAL_EDIT_ACTION,
            submitLabel: "$t:localEditSubmit",
            values: { $: "values" },
            groups: [
              {
                fields: [
                  { key: "title", label: "$t:localSceneTitle", kind: "text" },
                  { key: "date", label: "$t:localSceneDate", kind: "text", placeholder: "$t:localEditDateHint" },
                  { key: "details", label: "$t:localEditDetails", kind: "text" },
                  { key: "studio", label: "$t:localSceneStudio", kind: "select", search: true, placeholder: "$t:localEditStudioHint" },
                  { key: "performers", label: "$t:localScenePerformers", kind: "multiSelect", search: true, placeholder: "$t:localEditNamesHint" },
                  { key: "tags", label: "$t:localSceneTags", kind: "multiSelect", search: true, placeholder: "$t:localEditNamesHint" },
                ],
              },
            ],
          },
        },
        {
          kind: "widget",
          widget: "ether.actionButton",
          props: { label: "$t:localConfirmSubmit", action: LOCAL_CONFIRM_ACTION, variant: "outline", params: { scene: { $: "scene" } } },
        },
        {
          kind: "widget",
          widget: "ether.actionButton",
          props: { label: "$t:localEditClose", action: LOCAL_EDIT_CLOSE_ACTION, variant: "ghost", params: { scene: { $: "scene" } } },
        },
      ],
    },
  ],
} as const;

/**
 * One form removes a file from the library or restores it. Ether's page form posts the values it
 * started from with the Owner's changes on top (`SettingsFormWidget`, `web/src/viewspec/widgets.tsx`),
 * so the choice starts at Remove and is always sent; a `select` with static options asks no route.
 */
const FILE_PANEL = {
  kind: "panel",
  title: "$t:localFilePanel",
  blocks: [
    { kind: "text", content: { $: "fileNote" } },
    {
      kind: "widget",
      widget: "ether.settingsForm",
      props: {
        action: LOCAL_FILE_ACTION,
        submitLabel: "$t:localFileSubmit",
        values: { change: "remove" },
        groups: [
          {
            fields: [
              { key: "file", label: "$t:localIgnoredFile", kind: "text", placeholder: "$t:localIgnoredFileHint" },
              {
                key: "change",
                label: "$t:localFileChange",
                kind: "select",
                options: [
                  { value: "remove", label: "$t:localRemoveSubmit" },
                  { value: "restore", label: "$t:localRestoreSubmit" },
                ],
              },
            ],
          },
        ],
      },
    },
  ],
} as const;

type Panel = { readonly kind: "panel"; readonly title: string; readonly blocks: readonly unknown[] };

/** The page's document: these panels, then the add-on's other pages. */
const specOf = (body: readonly Panel[]) =>
  ({
    specVersion: 1,
    layout: "detail",
    header: [{ kind: "page-header", title: "$t:localTitle", description: "$t:localDescription" }],
    body: [...body, PAGES_PANEL],
  }) as const;

/** What decides the page's panels. */
interface Shown {
  /** A folder is picked for the add-on in Ether. */
  picked: boolean;
  held: boolean;
  missing: boolean;
  /** A Local Scene is open in the editor. */
  editing: boolean;
  /** A Local file is a StashDB Scene's. */
  matched: boolean;
  unreadable: boolean;
  ignored: boolean;
  folds: boolean;
}

/** The page's panels for a state: what needs the Owner first, the lists that are only a record last. */
function specFor(shown: Shown) {
  const first: Panel[] = [...(shown.held ? [HELD_PANEL] : []), ...(shown.missing ? [MISSING_PANEL] : [])];
  if (!shown.picked) return specOf([...first, aboutPanel(shown.missing ? [...ABOUT, ABOUT_MISSING] : ABOUT)]);
  const foot: Panel[] = [...(shown.unreadable ? [UNREADABLE_PANEL] : []), ...(shown.ignored ? [IGNORED_PANEL] : []), ...(shown.folds ? [FOLDS_PANEL] : [])];
  // The editor opens above the Local Scenes, where the Edit button that opened it is.
  return specOf([...first, SCANS_PANEL, ...(shown.editing ? [EDIT_PANEL] : []), SCENES_PANEL, ...(shown.matched ? [MATCHED_PANEL] : []), FILE_PANEL, ...foot]);
}

/** The page with every panel a library can show, for checking what Ether would accept of it. */
export const LOCAL_LIBRARY_SPEC = specFor({ picked: true, held: true, missing: true, editing: true, matched: true, unreadable: true, ignored: true, folds: true });

export interface LocalLibraryPage {
  spec: ReturnType<typeof specFor>;
  data: {
    scan: Row[];
    /** A held-back scan's rows, or none. */
    held: Row[];
    /** The Missing files, or none. */
    missing: Row[];
    unreadable: FileRow[];
    unreadableNote: string;
    ignored: IgnoredRow[];
    ignoredNote: string;
    matched: MatchedRow[];
    matchedNote: string;
    matchedTotal: number;
    matchedPage: number;
    matchedPaged: boolean;
    folds: FoldRow[];
    foldsNote: string;
    scenes: SceneRow[];
    scenesNote: string;
    scenesTotal: number;
    scenesPage: number;
    scenesPaged: boolean;
    perPage: number;
    editNote: string;
    /** The picked Local Scene's form, or none before one is picked. */
    editing: EditingRow[];
    /** The add-on's other pages. */
    pages: PageRow[];
    fileNote: string;
  };
}

interface EditingRow {
  key: string;
  scene: string;
  values: ReturnType<typeof editorValues>;
}

/** A short, stable digest of a string, for a row key. */
function digest(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 33) ^ s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

const names = (list: { name: string }[] | undefined) => (list ?? []).map((x) => x.name).join(", ");

function sceneRow(id: string, d: LocalSceneDetails): SceneRow {
  return {
    id,
    title: d.title,
    date: d.date ?? "",
    studio: d.studio?.name ?? "",
    performers: names(d.performers),
    tags: names(d.tags),
    guessed: d.guessed.map((g) => GUESS_LABEL[g]).join(", "),
  };
}

/**
 * The Local Scenes in the library, those with Guessed details first, then by title. A Local Scene
 * removed (its files Ignored, or Missing past the wait) keeps its details, so the same file found
 * again comes back with the owner's edits, but is not listed.
 */
async function sceneRows(host: Host, query: Record<string, string | string[]>): Promise<{ scenes: SceneRow[]; total: number; page: number; live: Map<string, LocalSceneDetails> }> {
  const [all, inLibrary] = await Promise.all([
    new LocalSceneDetailsStore(host.kv).all().catch(() => [] as [string, LocalSceneDetails][]),
    new LocalFileStore(host.kv).scenesInLibrary().catch(() => new Set<string>()),
  ]);
  const live = new Map(all.filter(([id]) => inLibrary.has(id)));
  const rows = [...live].map(([id, d]) => sceneRow(id, d));
  rows.sort((a, b) => Number(b.guessed !== "") - Number(a.guessed !== "") || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const page = pageOf(query, SCENES_PAGE_PARAM, rows.length);
  return { scenes: rows.slice((page - 1) * TABLE_PAGE_ROWS, page * TABLE_PAGE_ROWS), total: rows.length, page, live };
}

/** The Local files Matched to a StashDB Scene, newest first, one page of `TABLE_PAGE_ROWS`. */
async function matchedRows(host: Host, several: boolean, query: Record<string, string | string[]>): Promise<{ rows: MatchedRow[]; total: number; page: number }> {
  const files = (await new LocalFileStore(host.kv).all().catch(() => [] as LocalFileRecord[])).filter((r) => r.state === "identified");
  files.sort((a, b) => b.seenAt - a.seenAt || a.path.localeCompare(b.path));
  const page = pageOf(query, MATCHED_PAGE_PARAM, files.length);
  const rows = files.slice((page - 1) * TABLE_PAGE_ROWS, page * TABLE_PAGE_ROWS).map((r) => ({
    key: `${r.root}\u0000${r.path}`,
    // A file matched before titles were kept shows its Scene's id until a scan reads the title.
    title: r.matched?.title ?? r.sceneId ?? "",
    studio: r.matched?.studio ?? "",
    date: r.matched?.date ?? "",
    path: several ? `${r.root}/${r.path}` : r.path,
    by: r.matchedBy === "fingerprint" ? "Fingerprint match" : "Name",
  }));
  return { rows, total: files.length, page };
}

const editNote = (title: string) =>
  `Editing "${title}". Change what is wrong and save: fields you leave stay as they are, and stay Guessed. ` +
  "Empty a field to clear it; the title cannot be empty. To clear the Studio, search any name and pick \"Choose a result\". " +
  "Confirm keeps the Guessed details and clears their mark.";

const FILE_NOTE =
  "Remove a file by its path, or all of a Scene's files by its id: it is Ignored, and scans skip it wherever it moves. " +
  "Restore takes the same path or id. Deleting an Ignored file from disk drops it.";

/** A scan's counts: the four every scan has, then each other count that is not 0. */
function countRows(c: ScanCounts, waiting: number): Row[] {
  const rows = [
    row("changed", "New or changed", n(c.changed)),
    row("waiting", "Waiting to be identified", n(waiting)),
    row("identified", "Identified as Scenes", n(c.identified)),
    row("unmatched", "Not matched", n(c.unmatched)),
  ];
  if ((c.byFingerprint ?? 0) > 0) rows.push(row("byFingerprint", "Of those, by fingerprint", n(c.byFingerprint!)));
  if ((c.folded ?? 0) > 0) rows.push(row("folded", "Local Scenes folded into StashDB Scenes", n(c.folded!)));
  if (c.retry > 0) rows.push(row("retry", "To try again next scan", n(c.retry), "warning"));
  if ((c.missing ?? 0) > 0) rows.push(row("missing", "Missing now", n(c.missing!), "warning"));
  if ((c.returned ?? 0) > 0) rows.push(row("returned", "Missing files found again", n(c.returned!)));
  if ((c.removed ?? 0) > 0) rows.push(row("removed", "Missing past the wait: removed", n(c.removed!)));
  if ((c.moved ?? 0) > 0) rows.push(row("moved", "Moved or renamed", n(c.moved!)));
  if ((c.split ?? 0) > 0) rows.push(row("split", "Taken for moved, then told apart by their contents", n(c.split!)));
  if ((c.ignored ?? 0) > 0) rows.push(row("ignored", "Ignored files found moved or copied", n(c.ignored!), "muted"));
  if ((c.dropped ?? 0) > 0) rows.push(row("dropped", "Ignored files no longer on disk: dropped", n(c.dropped!), "muted"));
  return rows;
}

/**
 * The counting rows of the scan running now, else of the last one, for the Diagnostics page: none
 * before the first scan. One stored read (the scan's state key).
 */
export async function localScanCountRows(host: Host): Promise<LocalScanCountRow[]> {
  const s = await scanStateForPage(host);
  if (s.run) return countRows(s.run.counts, filesWaiting(s.run));
  return s.last ? countRows(s.last, 0) : [];
}

/** The page: built from the scan state, the saved picks and the lists' summaries. */
export async function localLibraryPage(host: Host, query: Record<string, string | string[]> = {}, now = Date.now()): Promise<LocalLibraryPage> {
  // The picks as a background route last saw them: a page may not call `folders.roots()`.
  const [s, roots] = await Promise.all([scanStateForPage(host), knownLocalRoots(host)]);
  const picked = roots.length > 0;

  const held: Row[] = [];
  if (s.held) {
    held.push(row("reason", "Held back", `Scan ${when(s.held.at, now)} changed nothing: ${s.held.reasons.join("; ")}. Confirm to mark these files Missing.`, "warning"));
    const more = s.held.files - s.held.sample.length;
    held.push(row("files", "Files that would go", `${s.held.sample.join(", ")}${more > 0 ? ` and ${n(more)} more` : ""}`));
  }

  const missing: Row[] = [];
  const list = s.missing?.files ?? [];
  if (list.length > 0) {
    const wait = await missingWaitMs(host).catch(() => LOCAL_MISSING_DAYS * 86_400_000);
    const healthy = s.healthyMs ?? 0;
    for (const f of list) {
      const days = Math.max(0, Math.ceil((wait - (healthy - f.missingAt)) / 86_400_000));
      missing.push(row(f.path, f.path, `Missing since ${when(f.since, now)}; removed in ${days} ${days === 1 ? "day" : "days"} of healthy scans`, "warning"));
    }
    const more = (s.missing?.count ?? 0) - list.length;
    if (more > 0) missing.push(row("more", "And more", `${n(more)} more Missing files`, "warning"));
  }

  const data: LocalLibraryPage["data"] = { scan: [], held, missing, unreadable: [], unreadableNote: "", ignored: [], ignoredNote: "", matched: [], matchedNote: "", matchedTotal: 0, matchedPage: 1, matchedPaged: false, folds: [], foldsNote: "", scenes: [], scenesNote: "", scenesTotal: 0, scenesPage: 1, scenesPaged: false, perPage: TABLE_PAGE_ROWS, editNote: "", editing: [], fileNote: FILE_NOTE, pages: otherPages("local") };
  const shown: Shown = { picked, held: held.length > 0, missing: missing.length > 0, editing: false, matched: false, unreadable: false, ignored: false, folds: false };
  if (!picked) return { spec: specFor(shown), data };

  const several = roots.length > 1;
  data.unreadable = (s.unreadable?.files ?? []).map((f) => ({ key: `${f.root}\u0000${f.path}`, path: several ? `${f.root}/${f.path}` : f.path }));
  const unreadableCount = s.unreadable?.count ?? 0;
  shown.unreadable = unreadableCount > 0;
  data.unreadableNote =
    `${n(unreadableCount)} ${unreadableCount === 1 ? "video" : "videos"} Ether could not read${unreadableCount > data.unreadable.length ? `, the first ${n(data.unreadable.length)} shown` : ""}. ` +
    "A video here is damaged, or in a format Ether cannot read: check it in another player, then replace it or convert it to MP4 or MKV. Each is read again when its file changes.";

  const ignoredList = await readIgnored(host.kv);
  data.ignored = ignoredList.files.map((f) => ({ key: `${f.root}\u0000${f.path}`, path: f.path, scene: f.sceneId ?? "", since: `Ignored ${when(f.at, now)}` }));
  shown.ignored = ignoredList.count > 0;
  data.ignoredNote =
    `${n(ignoredList.count)} Ignored ${ignoredList.count === 1 ? "file" : "files"}${ignoredList.count > data.ignored.length ? `, the latest ${n(data.ignored.length)} shown` : ""}. ` +
    "Scans skip them. Restore one with the form above, by its path or its Scene's id.";

  const matched = await matchedRows(host, several, query);
  data.matched = matched.rows;
  data.matchedTotal = matched.total;
  data.matchedPage = matched.page;
  data.matchedPaged = matched.total > TABLE_PAGE_ROWS;
  shown.matched = matched.total > 0;
  data.matchedNote =
    `${n(matched.total)} ${matched.total === 1 ? "file" : "files"} Matched to Catalogue Scenes, newest first. ` +
    "A Fingerprint match is StashDB's own record of the file. A name Match is read from the file and folder names: if one is wrong, remove the file below.";

  const foldList = await readFolds(host.kv);
  data.folds = foldList.folds.map((f) => ({ key: `${f.from}\u0000${f.at}`, from: f.fromTitle, to: f.toTitle, at: `Folded ${when(f.at, now)}` }));
  shown.folds = foldList.count > 0;
  data.foldsNote =
    (foldList.count > data.folds.length ? `${n(foldList.count)} folds, the latest ${n(data.folds.length)} shown. ` : "") +
    "When StashDB recognises a Local Scene's file by its fingerprint, the Local Scene folds into StashDB's Scene: files and Watch history move across, and StashDB's details replace your edits. " +
    `Local Scenes are checked again every ${RELOOK_DAYS} days; a name alone never folds one.`;

  const [{ scenes, total, page, live }, chosenId] = await Promise.all([sceneRows(host, query), editingScene(host)]);
  const chosen = chosenId ? live.get(chosenId) : undefined;
  data.scenes = scenes;
  data.scenesTotal = total;
  data.scenesPage = page;
  data.scenesPaged = total > TABLE_PAGE_ROWS;
  // A Scene picked before it left the library (its files removed, or folded) shows no editor.
  if (chosenId && chosen) {
    const values = editorValues(chosenId, chosen);
    data.editing.push({ key: `${chosenId}:${digest(JSON.stringify(values))}`, scene: chosenId, values });
    data.editNote = editNote(chosen.title);
    shown.editing = true;
  }
  data.scenesNote =
    total === 0
      ? "Videos StashDB does not know become Local Scenes, listed here."
      : `${n(total)} Local ${total === 1 ? "Scene" : "Scenes"}, Guessed details first. Guessed details came from file and folder names: check them with Edit. Scenes from StashDB cannot be edited.`;

  data.scan = await scanRows(host, s, roots, { scenes: total, unreadable: unreadableCount }, now);
  return { spec: specFor(shown), data };
}

/** The Scans panel's four rows: Folders, Last scan, Files, Next scan. */
async function scanRows(host: Host, s: ScanState, roots: string[], library: { scenes: number; unreadable: number }, now: number): Promise<Row[]> {
  const run = s.run;
  const rows = [row("folders", "Folders", roots.join(", "))];

  // A scan that changed nothing says why, until the next one starts.
  const warning = run ? undefined : s.last?.warning;
  if (!s.last) rows.push(row("last", "Last scan", "Not scanned yet", "muted"));
  else if (warning) {
    const why =
      warning.reason === "not-picked"
        ? "Pick it again in Ether to keep its files. The next scan tries again."
        : warning.reason === "none-picked"
          ? "Missing files wait until a folder is picked again, or until you remove them."
          : "A dropped share or unmounted disk looks like this. The next scan tries again.";
    rows.push(row("last", "Last scan", `Finished ${when(s.last.at, now)} and changed nothing: ${warningText(warning)}, so nothing was marked Missing or added. ${why}`, "warning"));
  } else rows.push(row("last", "Last scan", `Finished ${when(s.last.at, now)}`));

  // The files of the last finished scan; during the first one, those listed so far.
  const listed = s.last?.listed ?? run?.counts.listed;
  if (listed === undefined) rows.push(row("files", "Files", "Nothing listed yet", "muted"));
  else rows.push(row("files", "Files", `${n(listed)} listed, ${n(library.scenes)} Local ${library.scenes === 1 ? "Scene" : "Scenes"}, ${n(library.unreadable)} unreadable ${library.unreadable === 1 ? "video" : "videos"}`));

  if (run) {
    const started = `started ${when(run.startedAt, now)}`;
    if (!scanRunning(s, now)) rows.push(row("next", "Next scan", `The scan ${started} stopped. It is taken up again within 15 minutes.`, "warning"));
    else rows.push(row("next", "Next scan", `Scanning now${run.folders.length > 0 ? ", listing folders" : ""}: ${started}`));
  } else {
    const next = (await picksChanged(host)) ? null : await nextScanAt(host, s);
    rows.push(row("next", "Next scan", next === null || next <= now ? "Within 15 minutes" : when(next, now)));
  }
  return rows;
}
