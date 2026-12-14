/**
 * On-device speech recognizer for Talk Live mode. It only feeds wake detection.
 * It is not a note recording.
 *
 * iOS ends the recognition task after each phrase, even when continuous is set.
 * Restart with start() only when the task is actually idle. Calling start()
 * while a task is still coming up cancels it, so a wake phrase never lands.
 */
import { loadLiveKitNative } from "./optional-module";
import type { LiveKitNativeModule } from "./livekit-types";

type SpeechApi = typeof import("expo-speech-recognition");

export type LiveListenEvent =
  | { kind: "final"; text: string }
  | { kind: "partial"; text: string }
  | { kind: "denied" }
  | { kind: "unavailable"; message: string };

function loadSpeech(): SpeechApi | null {
  try {
    return require("expo-speech-recognition") as SpeechApi;
  } catch {
    return null;
  }
}

export function abortLiveListen(): void {
  try {
    loadSpeech()?.ExpoSpeechRecognitionModule.abort();
  } catch {
    /* not started */
  }
}

/** Wait until the recognizer has released the microphone. */
export async function waitForLiveListenIdle(): Promise<void> {
  const speech = loadSpeech();
  if (!speech) return;
  const started = Date.now();
  while (Date.now() - started < 900) {
    const state = await speech.ExpoSpeechRecognitionModule.getStateAsync().catch(() => "inactive");
    if (state === "inactive") return;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
}

function transcriptOf(results: Array<{ transcript?: string }> | undefined): string {
  if (!results?.length) return "";
  return (results[0]?.transcript ?? "").replace(/\s+/g, " ").trim();
}

/** LiveKit holds the mic after a Talk session. The recognizer cannot start until that session stops. */
async function releaseLiveKitMic(): Promise<void> {
  const native = loadLiveKitNative<LiveKitNativeModule>();
  await native?.AudioSession?.stopAudioSession?.().catch(() => undefined);
}

function startOptions(speech: SpeechApi) {
  const onDevice = speech.ExpoSpeechRecognitionModule.supportsOnDeviceRecognition();
  return {
    lang: "en-US",
    interimResults: true,
    continuous: true,
    addsPunctuation: true,
    requiresOnDeviceRecognition: onDevice,
    iosTaskHint: "dictation" as const,
    contextualStrings: [
      "Alfred",
      "Hey Alfred",
      "Hello Alfred",
      "Good morning Alfred",
      "Good afternoon Alfred",
      "Good evening Alfred",
    ],
    iosCategory: {
      category: "playAndRecord" as const,
      categoryOptions: ["defaultToSpeaker" as const, "allowBluetooth" as const],
      mode: "measurement" as const,
    },
  };
}

export async function beginLiveListen(
  onEvent: (event: LiveListenEvent) => void,
): Promise<() => void> {
  const speech = loadSpeech();
  if (!speech) {
    onEvent({
      kind: "unavailable",
      message: "This install can't transcribe on the phone, so Live mode can't listen for a wake.",
    });
    return () => undefined;
  }

  let alive = true;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let failures = 0;
  const options = startOptions(speech);

  const stopRestart = () => {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
  };

  const kick = async () => {
    if (!alive) return;
    try {
      const state = await speech.ExpoSpeechRecognitionModule.getStateAsync();
      if (!alive) return;
      if (state === "recognizing" || state === "starting") return;
      speech.ExpoSpeechRecognitionModule.start(options);
    } catch (err) {
      if (!alive) return;
      alive = false;
      onEvent({
        kind: "unavailable",
        message: err instanceof Error ? err.message : "Live captions aren't available.",
      });
    }
  };

  const scheduleRestart = () => {
    if (!alive) return;
    stopRestart();
    restartTimer = setTimeout(() => {
      restartTimer = null;
      void kick();
    }, 350);
  };

  const resultSub = speech.addSpeechRecognitionListener("result", (event) => {
    if (!alive) return;
    const text = transcriptOf(event.results);
    if (!text) return;
    failures = 0;
    onEvent(event.isFinal ? { kind: "final", text } : { kind: "partial", text });
  });
  const errorSub = speech.addSpeechRecognitionListener("error", (event) => {
    if (!alive) return;
    if (event.error === "aborted" || event.error === "no-speech") return;
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      alive = false;
      stopRestart();
      onEvent(
        event.error === "not-allowed"
          ? { kind: "denied" }
          : { kind: "unavailable", message: event.message || "Speech recognition isn't available." },
      );
      return;
    }
    failures += 1;
    if (failures < 3 && (event.error === "network" || event.error === "busy" || event.error === "audio-capture")) {
      return;
    }
    alive = false;
    stopRestart();
    onEvent({
      kind: "unavailable",
      message:
        event.error === "audio-capture" || event.error === "busy"
          ? "The microphone is still in use. Stop any conversation, then turn Live on again."
          : event.message || "Live listening lost the microphone.",
    });
  });
  const endSub = speech.addSpeechRecognitionListener("end", () => {
    if (!alive) return;
    scheduleRestart();
  });

  try {
    const [speechPerm, micPerm] = await Promise.all([
      speech.ExpoSpeechRecognitionModule.requestPermissionsAsync(),
      speech.ExpoSpeechRecognitionModule.requestMicrophonePermissionsAsync(),
    ]);
    if (!speechPerm.granted || !micPerm.granted) {
      alive = false;
      onEvent({ kind: "denied" });
      resultSub.remove();
      errorSub.remove();
      endSub.remove();
      return () => undefined;
    }
    await releaseLiveKitMic();
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (!alive) {
      resultSub.remove();
      errorSub.remove();
      endSub.remove();
      return () => undefined;
    }
    await kick();
  } catch (err) {
    alive = false;
    onEvent({
      kind: "unavailable",
      message: err instanceof Error ? err.message : "Live captions aren't available.",
    });
  }

  return () => {
    alive = false;
    stopRestart();
    resultSub.remove();
    errorSub.remove();
    endSub.remove();
    abortLiveListen();
  };
}
