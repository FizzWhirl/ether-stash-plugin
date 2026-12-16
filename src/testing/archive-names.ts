// Copied from ether-romm-plugin `hosted/src/sources/blob.ts` at 80d73db (see docs/provenance.md).
//
// Ether refuses a whole ZIP when any member name is unsafe (`internal/plugins/host_data.go`): a
// colon, a backslash, a leading `/`, or a `..` segment. The test host applies the same rule so a
// test cannot pass on an archive Ether would refuse.

/** Whether Ether would refuse an archive containing a member with this name. */
export function unsafeMemberName(name: string): boolean {
  return /[\\:]/.test(name) || name.startsWith("/") || name.split("/").includes("..");
}
