/**
 * Keep a voice conversation alive across the lock screen the same way a note
 * recording does: the shared audio session stays play-and-record, and the
 * LiveKit microphone is the audio iOS sees still running.
 *
 * Do not start a second player here. A silent expo-audio loop activates the
 * session outside WebRTC. A short reply can finish on the audio unit that was
 * already running. A slower tool (headlines after "one sec") starts playback
 * again, and that second client crashes the audio unit.
 *
 * CallKit is not used. Starting a system call when the screen locks takes the
 * microphone away from the LiveKit session.
 */
import { setAudioModeAsync } from "expo-audio";
import { reactivateLiveKitAudio, rearmLiveKitAudio } from "./livekit-transport";

let armed = false;
let starting: Promise<void> | null = null;

/**
 * Same background flags as a note that keeps recording on the lock screen,
 * then hand the category back to LiveKit so echo cancellation and the speaker
 * route stay put. Call this while the app is active.
 */
export async function startVoiceBackgroundHold(): Promise<void> {
  if (armed || starting) return starting ?? Promise.resolve();
  starting = (async () => {
    await setAudioModeAsync({
      allowsRecording: true,
      allowsBackgroundRecording: true,
      playsInSilentMode: true,
      interruptionMode: "doNotMix",
      shouldPlayInBackground: true,
      shouldRouteThroughEarpiece: false,
    });
    await rearmLiveKitAudio();
    armed = true;
  })().finally(() => {
    starting = null;
  });
  return starting;
}

/**
 * The lock chime interrupts the session. Turn the same WebRTC session back on.
 *
 * `setActive(true)` only. Do not change the category, do not play a file, and
 * do not call `audioSessionDidActivate`. That last one belongs to CallKit.
 */
export async function resumeVoiceBackgroundHold(): Promise<void> {
  await reactivateLiveKitAudio();
}

export function stopVoiceBackgroundHold(): void {
  armed = false;
}
