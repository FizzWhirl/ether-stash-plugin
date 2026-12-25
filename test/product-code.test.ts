// The product codes read from ThePornDB's JAV titles and from release names (#204), by shape. The
// labels are made up; the shapes are those of 200 titles listed on 2026-12-25.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { productCode, sameProductCode, titleCode } from "../src/matching/product-code.ts";
import { codeSearches, releaseProductCodes } from "../src/theporndb/jav-movies.ts";

const readsAs = (cases: Record<string, string | null>, read: (s: string) => string | null) => {
  for (const [given, code] of Object.entries(cases)) assert.equal(read(given), code, given);
};

describe("the product code of a JAV title", () => {
  it("is read from its external_id", () => {
    readsAs({
      "qxzv-01242": "QXZV-1242",
      "qxzv00242": "QXZV-242",
      "qxzvabc-04535": "QXZVABC-4535", // a label of seven letters
      "qxzv-633ai": "QXZV-633AI",
      "qxzv-104a": "QXZV-104A",
      "qxzv751-06": "QXZV751-06",
      "qxzv-751-06": "QXZV751-06",
      "q28-123": "Q28-123",
      "3qxzv-2038": "3QXZV-2038",
      "qx2-abc-1234567": "QX2-ABC-1234567",
      "qx-01-078": "QX-1078",
      "qxzv-012-02": "QXZV-1202",
      "qxzv-0124-0": "QXZV-1240",
    }, (s) => productCode(s, null));
  });

  it("is not read where the shape may be a shop's own number, or a part of another", () => {
    const unread = ["h_-5qxz-164ai", "h-113qx00013ai", "h113qx-014ai", "15qxzv-00031ai", "15qxzv-01ai", "q99p-138", "q99-p137", "q-457",
      "qxzv12-2", "qxzv07-5", "qxzv-104c", "qxzv-751-06-01", "1234567", "harbour-lights"];
    readsAs(Object.fromEntries(unread.map((s) => [s, null])), (s) => productCode(s, null));
  });

  it("is read from the title when there is no external_id, a split number joined", () => {
    readsAs({ "QXZV-012-02: Harbour": "QXZV-1202", "QX-01-078: Harbour": "QX-1078", "QXZV751-06: Harbour": "QXZV751-06" }, (s) => productCode(null, s));
  });

  it("at a title's start is read whole or not at all", () => {
    readsAs({
      "QXZV-00751: Harbour": "QXZV-00751",
      "Qxzv-633Ai - Harbour": "Qxzv-633Ai",
      "QXZV751-06: Harbour": "QXZV751-06",
      "QXZV-012-02: Harbour": "QXZV-012-02", // StashDB's title as likely as ThePornDB's
      "QX-01-078: Harbour": null,
      "QXZV-2023-01-10 Harbour": null,
      "QXZV-1080p Harbour": null,
      "Harbour-101: Lights": null, // seven letters: a word as likely as a label
    }, titleCode);
  });

  it("is the same code however it is padded or dashed, never another part or letter", () => {
    assert.ok(sameProductCode("QXZV-0751", "qxzv-00751"));
    assert.ok(sameProductCode("QXZV751-06", "qxzv-00751-06"));
    assert.ok(sameProductCode("QXZV-1202", "qxzv-012-02"));
    for (const other of ["QXZV-751", "QXZV751-05", "QXZV-751A"]) assert.ok(!sameProductCode("QXZV751-06", other), other);
    assert.ok(!sameProductCode("QXZV-633AI", "QXZV-633"));
  });
});

describe("the product code a release name starts with", () => {
  it("is read in the same shapes, a dashed part always a part", () => {
    readsAs({
      "[FHD] QXZV-633AI x": "QXZV-633AI",
      "QXZV-633 Ai Kawa x": "QXZV-633",
      "QXZV-0751 x": "QXZV-751",
      "QXZV-012-02 x": "QXZV012-02",
      "QXZVABC-4535 x": "QXZVABC-4535",
      "QX2-ABC-1234567 x": "QX2-ABC-1234567",
      "QXZV-1080p x": null,
      "QXZV-2025 01 10 x": null,
    }, (s) => releaseProductCodes(s)[0] ?? null);
  });

  it("is the plain one, then the AI one, when AI stands apart", () => {
    for (const name of ["QXZV-633 AI KAWA x", "[FHD] QXZV-633-AI x", "QXZV-0633 AI"]) assert.deepEqual(releaseProductCodes(name), ["QXZV-633", "QXZV-633AI"], name);
    for (const name of ["QXZV-633 Ai Kawa x", "QXZV-633 AIM x"]) assert.deepEqual(releaseProductCodes(name), ["QXZV-633"], name);
    assert.deepEqual(releaseProductCodes("QXZV-633AI x"), ["QXZV-633AI"]);
  });

  it("is searched padded to five digits too, unless it has a part, letters or a grouped label", () => {
    assert.deepEqual(codeSearches("QXZV-751"), ["QXZV-751", "QXZV-00751"]);
    for (const code of ["QXZV751-06", "QXZV-633AI", "QX2-ABC-1234567"]) assert.deepEqual(codeSearches(code), [code]);
  });
});
