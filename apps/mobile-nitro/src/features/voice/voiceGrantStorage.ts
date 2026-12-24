import { VoiceTranscriptionDestination } from "@linecamp/contracts/settings";
import * as Schema from "effect/Schema";

import { lcPlatform } from "../../platform/native.ts";

const KEY = "linecamp.voice.audio-grant.v1";
// Both Keychain and cache marker must name the same grant; clearing either revokes it on relaunch.
const MARKER_FILE = "voice-audio-grant-id";

const Grant = Schema.Struct({
  id: Schema.NonEmptyString,
  destination: VoiceTranscriptionDestination,
});
export type VoiceGrant = typeof Grant.Type;
const decodeGrant = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NullOr(Grant)));

export async function readVoiceGrant(): Promise<VoiceGrant | null> {
  try {
    const raw = lcPlatform().getSecureItem(KEY);
    if (!raw) return null;
    const grant = decodeGrant(raw);
    if (!grant) return null;
    const marker = await lcPlatform().readCacheFile(MARKER_FILE);
    return marker === grant.id ? grant : null;
  } catch {
    return null;
  }
}

export async function writeVoiceGrant(grant: VoiceGrant | null): Promise<void> {
  try {
    await lcPlatform().writeCacheFile(MARKER_FILE, grant?.id ?? "");
  } catch (cause) {
    try {
      lcPlatform().setSecureItem(KEY, "null");
    } catch {}
    if (grant) throw cause;
    return;
  }
  try {
    lcPlatform().setSecureItem(KEY, JSON.stringify(grant));
  } catch (cause) {
    if (grant) throw cause;
  }
}
