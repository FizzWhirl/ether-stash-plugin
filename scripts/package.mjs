// The add-on package: the one list of files Ether installs, written as a `.etherpkg`, and
// Ether's own install check run over exactly those files.
//
// Ether refuses an install whose copy or settings break its rules (sentence case, one-sentence
// hints, table empty states as objects; `internal/plugins/manifest.go` LintCopy). Those
// refusals used to surface only when installing on a live Ether. `ether plugin check <dir>`
// runs the same checks offline in about a second, so `npm run check` runs it. It is given a
// folder holding only the package files: pointed at the repo it walks into `.claude/worktrees`
// and fails reading a `node_modules` there.
//
// The Ether binary is `$ETHER_BIN`, else `~/.ether-test/bin/ether` where there is one, else `ether` on the PATH. Build it from the Ether this
// add-on targets (`.github/ether-release`).
//
// Usage:
//   node scripts/package.mjs check            # Ether's install check over the package
//   node scripts/package.mjs pack <out.etherpkg>

import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Every file the installed add-on needs, relative to the repo root. */
export const PACKAGE_FILES = ["manifest.json", "settings.schema.json", "dist/plugin.js", "assets/stash.png", "assets/stash.svg", "NOTICE"];

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error?.code === "ENOENT") {
    console.error(`${cmd} not found. Set ETHER_BIN to an Ether binary built from the Ether this add-on targets.`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** `$ETHER_BIN`, else the test Ether's binary where this machine has one (`~/.ether-test/bin/ether`), else `ether` on the PATH. */
function etherBin() {
  if (process.env.ETHER_BIN) return process.env.ETHER_BIN;
  const local = join(homedir(), ".ether-test", "bin", "ether");
  return existsSync(local) ? local : "ether";
}

const [mode, out] = process.argv.slice(2);
if (mode === "check") {
  const dir = mkdtempSync(join(tmpdir(), "adult-scenes-pkg-"));
  try {
    for (const f of PACKAGE_FILES) cpSync(join(ROOT, f), join(dir, f), { recursive: true });
    run(etherBin(), ["plugin", "check", dir]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else if (mode === "pack" && out) {
  // Staged with one fixed time on every file, so the same sources pack to the same bytes and a
  // release's SHA-256 can be reproduced.
  const dir = mkdtempSync(join(tmpdir(), "adult-scenes-pack-"));
  try {
    const fixed = new Date("2000-01-01T00:00:00Z");
    for (const f of PACKAGE_FILES) {
      cpSync(join(ROOT, f), join(dir, f), { recursive: true });
      utimesSync(join(dir, f), fixed, fixed);
    }
    rmSync(resolve(out), { force: true });
    run("zip", ["-X", "-q", "-D", resolve(out), ...PACKAGE_FILES], { cwd: dir, env: { ...process.env, TZ: "UTC" } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  console.error("usage: node scripts/package.mjs check | pack <out.etherpkg>");
  process.exit(2);
}
