import { describe, expect, it } from "vite-plus/test";

import { rewriteMachOUuids } from "./mach-o-uuid.ts";

const stockUuid = Uint8Array.from({ length: 16 }, (_, index) => index + 1);

/** A 64-bit Mach-O header with one unrelated load command before LC_UUID. */
function thinBinary(): Uint8Array {
  const bytes = new Uint8Array(80);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0xfeedfacf, true);
  view.setUint32(16, 2, true);
  view.setUint32(32, 0x32, true);
  view.setUint32(36, 16, true);
  view.setUint32(48, 0x1b, true);
  view.setUint32(52, 24, true);
  bytes.set(stockUuid, 56);
  return bytes;
}

function fatBinary(): Uint8Array {
  const bytes = new Uint8Array(256);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0xcafebabe);
  view.setUint32(4, 2);
  view.setUint32(8 + 8, 64);
  view.setUint32(28 + 8, 160);
  bytes.set(thinBinary(), 64);
  bytes.set(thinBinary(), 160);
  return bytes;
}

describe("rewriteMachOUuids", () => {
  it("changes only the UUID, the same way for the same app and differently for another", () => {
    const first = thinBinary();
    const again = thinBinary();
    const other = thinBinary();
    expect(rewriteMachOUuids(first, "app.one")).toBe(1);
    rewriteMachOUuids(again, "app.one");
    rewriteMachOUuids(other, "app.two");
    expect(first).toEqual(again);
    expect(first.subarray(56, 72)).not.toEqual(stockUuid);
    expect(first.subarray(56, 72)).not.toEqual(other.subarray(56, 72));
    first.set(stockUuid, 56);
    expect(first).toEqual(thinBinary());
  });

  it("changes every slice of a universal binary", () => {
    const bytes = fatBinary();
    expect(rewriteMachOUuids(bytes, "app.one")).toBe(2);
    expect(bytes.subarray(64 + 56, 64 + 72)).not.toEqual(stockUuid);
    expect(bytes.subarray(160 + 56, 160 + 72)).not.toEqual(stockUuid);
  });

  it("leaves other files alone", () => {
    const script = new TextEncoder().encode("#!/bin/sh\necho this is not a Mach-O binary\n");
    const before = script.slice();
    expect(rewriteMachOUuids(script, "app.one")).toBe(0);
    expect(script).toEqual(before);
  });
});
