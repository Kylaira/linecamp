// oxlint-disable-next-line effecttsgo/node-builtin-import -- A synchronous digest inside a pure byte transform.
import * as NodeCrypto from "node:crypto";

const MACH_O_64 = 0xfeedfacf;
const FAT = 0xcafebabe;
const LC_UUID = 0x1b;
const MACH_HEADER_64_SIZE = 32;

/** Rewrites the UUID of every 64-bit slice in place and returns how many it changed. */
export function rewriteMachOUuids(bytes: Uint8Array, seed: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < MACH_HEADER_64_SIZE) return 0;
  const slices: number[] = [];
  if (view.getUint32(0) === FAT) {
    const count = view.getUint32(4);
    for (let index = 0; index < count; index++) slices.push(view.getUint32(8 + index * 20 + 8));
  } else {
    slices.push(0);
  }
  let changed = 0;
  for (const slice of slices) {
    if (view.getUint32(slice, true) !== MACH_O_64) continue;
    const commandCount = view.getUint32(slice + 16, true);
    let command = slice + MACH_HEADER_64_SIZE;
    for (let index = 0; index < commandCount; index++) {
      if (view.getUint32(command, true) === LC_UUID) {
        const uuid = bytes.subarray(command + 8, command + 24);
        const digest = NodeCrypto.createHash("sha256")
          .update(seed)
          .update("\0")
          .update(uuid)
          .digest();
        // UUID version 8 (custom) with the standard variant bits.
        digest[6] = (digest[6]! & 0x0f) | 0x80;
        digest[8] = (digest[8]! & 0x3f) | 0x80;
        uuid.set(digest.subarray(0, 16));
        changed++;
        break;
      }
      command += view.getUint32(command + 4, true);
    }
  }
  return changed;
}
