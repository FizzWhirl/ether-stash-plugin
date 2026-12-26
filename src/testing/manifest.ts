// The plugin's `manifest.json`, read once for the test doubles that answer as Ether would from it.

import { readFileSync } from "node:fs";

/** A media kind as the manifest declares it (the parts the doubles read). */
export interface KindDecl {
  key: string;
  fields: { key: string; type: string; indexed?: boolean }[];
  browse: { sorts: string[] };
}

interface Manifest {
  ether: { contributes: { mediaKinds: KindDecl[] }; strings: { en: Record<string, string> } };
}

export const MANIFEST = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8")) as Manifest;
