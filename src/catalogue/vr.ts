// A VR Scene (ether-0330 spec, "A VR Scene"): one carrying any of StashDB's VR Tags. Ether
// leaves a Release it reads as 3D out of an automatic Play unless the resolve reply allows it
// (`allowStereo`, `playback/resolve.ts`), which Ether v0.4.1 ignores: so Direct also names a VR
// Scene's first choice (`directVersion`, `stash/versions.ts`).
//
// The Tags, confirmed by the Owner on 2026-12-06 after a count of live's Catalogue (995,987 Scenes):
// Virtual Reality is on 37,584 Scenes; the others add 1,913 more, nearly all from VR Studios. Share
// of each Tag's Scenes also tagged Virtual Reality: 180° 95%, 190° 96%, 200° 97%, 220° 86%,
// 360° 81%, Fisheye 96%, 3D Available 90% (the rest mostly a Studio's 3D versions, which Ether
// reads as 3D too), Augmented Reality 93%. Not VR: Reality Porn (0.1%), Virtual Sex (0.4%),
// Virtual Date, Side-by-Side (a position), Spatial Audio (sound). No Studio or title words.

const VR_TAGS: ReadonlySet<string> = new Set(["Virtual Reality", "180°", "190°", "200°", "220°", "360°", "Fisheye", "3D Available", "Augmented Reality"]);

/** Whether a Scene item's Tags (its `tags` field, as the Catalogue stores them) make it a VR Scene. */
export function isVrScene(item: { fields?: Record<string, unknown> | null }): boolean {
  const tags = item.fields?.tags;
  return Array.isArray(tags) && tags.some((t) => typeof t === "string" && VR_TAGS.has(t));
}
