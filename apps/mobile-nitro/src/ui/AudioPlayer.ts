import { AudioPlayer, type AudioPlayerStatus } from "app-lcuikit";

export type { AudioPlayerStatus };

export function createAudioPlayer(): AudioPlayer {
  return new AudioPlayer();
}
