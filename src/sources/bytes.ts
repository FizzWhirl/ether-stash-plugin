// UTF-8 and base64 in the hosted runtime: QuickJS in a wazero sandbox with its std modules
// disabled. It has native `TextEncoder` (ether#556, `internal/plugins/wasm/js.go`); base64 is
// written here, using the runtime's `btoa` when it has one.

type GlobalCodec = {
  TextEncoder: new () => { encode(input: string): Uint8Array };
  atob?: (input: string) => string;
  btoa?: (input: string) => string;
  /**
   * Ether's own base64 decoder, defined by the guest prelude on the wasm runtime.
   *
   * **This is the difference between 200 ms and 0.2 ms per call.** `internal/plugins/wasm/js.go`
   * installs `__ether_b64_decode` (Go decoding into an `ArrayBuffer`) and the comment there says
   * why: it exists to "avoid multi-megabyte JSON.parse + base64 copies inside QuickJS on wazero".
   * A JavaScript loop over a 49 KiB string costs ~100 ms in that engine, which is what made a
   * batched dump read still cost 200 ms per member.
   */
  __ether_b64_decode?: (input: string) => ArrayBuffer;
  /**
   * A host call that hands binary back **without** going through JSON.
   *
   * `archive.read` through this returns `{metaJson, buffer}`: one contiguous `ArrayBuffer` with
   * every member concatenated plus a small offsets array. The alternative — the JSON envelope —
   * base64-encodes megabytes and then re-parses them in the guest, which is the cost this avoids.
   */
  __ether_host_binary?: (name: string, argsJson: string) => unknown;
};

const globalCodec = globalThis as unknown as GlobalCodec;

/**
 * Coerce whatever a host data service handed back into bytes.
 *
 * **The guest prelude does not return byte arrays.** `servicePrelude`
 * (`internal/plugins/wasm/js.go`) defines `cache.open`, `cache.read` and `archive.open` as thin
 * `call(...)` wrappers, and the Go side answers a data range with
 * `{bodyBase64, size}` — deliberately, because base64 has a predictable JSON envelope below the
 * 4 MiB host-result limit. So the value that arrives is an **object**, while this plugin's
 * `Host` interface promises a `Uint8Array`.
 *
 * Treating that object as a byte array is silent: `value.length` is `undefined`, `undefined === 0`
 * is false, and the decoder then produces the empty string — so a 410 KB DAT parsed as
 * "the file is empty" on a real Ether instance while every test passed under Node, where the
 * memory host really does return bytes.
 *
 * Everything that reads a blob therefore goes through here, and an unrecognised shape is an
 * error rather than an empty result: an empty answer from a byte service is the failure mode
 * that looks like "no data" instead of "we could not read it".
 */
export function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (value !== null && typeof value === "object") {
    const shaped = value as { bodyBase64?: unknown; body?: unknown; size?: unknown };
    if (typeof shaped.bodyBase64 === "string") return base64Decode(shaped.bodyBase64);
    // A text body from `http.fetch`; `cache.*` never uses this, but the same envelope appears
    // there and coercing it is better than throwing on a shape the host legitimately sends.
    if (typeof shaped.body === "string") return utf8Encode(shaped.body);
  }
  throw new Error(
    `a host data call returned ${value === null ? "null" : typeof value}, which is not bytes; ` +
      "the guest envelope is {bodyBase64, size} and this caller did not convert it",
  );
}

export function utf8Encode(text: string): Uint8Array {
  return new globalCodec.TextEncoder().encode(text);
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_INDEX = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_ALPHABET.length; i += 1) table[B64_ALPHABET.charCodeAt(i)] = i;
  return table;
})();

/**
 * Base64 to bytes, in one linear pass.
 *
 * **The obvious implementation is the slow one inside QuickJS, and it dominated a whole dump
 * ingest.** `for (const char of text)` allocates a string per character, and Ether's own SDK was
 * measured at **157.9 ms per 37 KiB member** for exactly that reason before they replaced it with
 * an indexed loop. Our copy had the same shape, so a batched `archive.read` was still reporting
 * ~212 ms per member on a live install — the host was fast and this function was not.
 *
 * Two changes: `charCodeAt(i)` by index instead of a string iterator, and no `replace()` copy of
 * the input (the lookup table already answers -1 for `=`, whitespace and anything else). Padding is
 * handled by producing no byte for a 6-bit group that never completes, which is what the bit
 * counter already does.
 */
export function base64Decode(text: string): Uint8Array {
  const native = globalCodec.__ether_b64_decode;
  if (typeof native === "function") {
    try {
      return new Uint8Array(native(text));
    } catch {
      // A host that refuses the input still has to produce an answer, and the loop below is a
      // correct one.
    }
  }
  const length = text.length;
  // Four characters per three bytes, and `+3` so a partial final group cannot overrun.
  const out = new Uint8Array(((length * 3) >> 2) + 3);
  let outIndex = 0;
  let buffer = 0;
  let bits = 0;
  for (let at = 0; at < length; at += 1) {
    const code = text.charCodeAt(at);
    // Anything outside ASCII cannot be a base64 digit; skipping avoids an out-of-range table read.
    if (code > 127) continue;
    const value = B64_INDEX[code]!;
    if (value < 0) continue;
    buffer = ((buffer << 6) | value) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[outIndex] = (buffer >> bits) & 0xff;
      outIndex += 1;
    }
  }
  return out.subarray(0, outIndex);
}

/**
 * Bytes to base64, in chunks so the string is not rebuilt once per byte.
 *
 * `binary += String.fromCharCode(byte)` in a loop is quadratic-ish string building, and this runs
 * over a 287 KiB platform blob and any `cache.put`. `String.fromCharCode.apply` over 8 KiB pieces
 * is the same output with a sane cost.
 *
 * The runtime's own `btoa` is used when it exists, because it is faster still.
 */
export function base64Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  if (globalCodec.btoa) {
    let binary = "";
    const CHUNK = 8192;
    for (let at = 0; at < bytes.length; at += CHUNK) {
      binary += String.fromCharCode.apply(
        null,
        bytes.subarray(at, at + CHUNK) as unknown as number[],
      );
    }
    try {
      return globalCodec.btoa(binary);
    } catch {
      // Fall through to the table implementation.
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    out += B64_ALPHABET[a >> 2];
    out += B64_ALPHABET[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? "=" : B64_ALPHABET[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? "=" : B64_ALPHABET[c & 63];
  }
  return out;
}
