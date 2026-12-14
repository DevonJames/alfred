/**
 * Live notes — record a meeting, transcribe as it happens, and let "Hey Alfred"
 * (or a bare "Alfred" at the start of a clause) pause the file, open a voice
 * session, then resume. The aside is stitched back into the note on the Mac.
 */
import { useMutation } from "@tanstack/react-query";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  useAudioRecorder,
  useAudioRecorderState,
} from "expo-audio";
import { useKeepAwake } from "expo-keep-awake";
import { router, type Href } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Backdrop, BONE, BRASS, Button, FAINT, Field, Label, LINE, LIVE, MUTED, Notice } from "@/components/ui";
import { prepareNoteRecordingSession, releaseAudioSession } from "@/lib/audio";
import { classifyAsideSignoff, desktopErrorMessage } from "@/lib/desktop-api";
import { findAlfredWake, formatAsideTranscript, meetingContextBeforeWake, type LiveNoteAside } from "@/lib/live-notes";
import { useNoteUpload, type NoteAsideInput } from "@/lib/note-upload";
import { useVoice, useVoiceSession } from "@/lib/voice/use-voice";
import { revealedText } from "@/lib/voice/protocol";

const RECORD_OPTIONS = {
  ...RecordingPresets.HIGH_QUALITY,
  isMeteringEnabled: true,
};

function KeepAwake() {
  useKeepAwake();
  return null;
}

type SpeechApi = typeof import("expo-speech-recognition");

function loadSpeech(): SpeechApi | null {
  try {
    return require("expo-speech-recognition") as SpeechApi;
  } catch {
    return null;
  }
}

function formatElapsed(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export default function LiveNotes() {
  const insets = useSafeAreaInsets();
  const recorder = useAudioRecorder(RECORD_OPTIONS);
  const recState = useAudioRecorderState(recorder, 250);
  const { start, stop, publishControl } = useVoiceSession();
  const setVoice = useVoice((s) => s.set);
  const userFinal = useVoice((s) => s.userFinal);
  const caption = useVoice((s) => s.caption);

  const [phase, setPhase] = useState<"setup" | "recording" | "aside" | "uploading">("setup");
  const [title, setTitle] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [liveLine, setLiveLine] = useState("");
  const [committed, setCommitted] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [speechNote, setSpeechNote] = useState<string | null>(null);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const startedAtRef = useRef<number | null>(null);
  const elapsedBeforePauseRef = useRef(0);
  const transcriptRef = useRef("");
  const liveLineRef = useRef("");
  const wakeFromRef = useRef(0);
  const asidesRef = useRef<NoteAsideInput[]>([]);
  const asideLinesRef = useRef<Array<{ role: "you" | "alfred"; text: string }>>([]);
  const asideStartedRef = useRef(0);
  const asideOffsetRef = useRef(0);
  const asideFileOffsetRef = useRef(0);
  const seenUserFinalsRef = useRef(0);
  const lastAlfredRef = useRef("");
  const openingPromptRef = useRef("");
  const speechOnRef = useRef(false);
  const beginAsideRef = useRef<(prompt: string) => Promise<void>>(async () => undefined);

  const wallElapsed = () => {
    const extra = startedAtRef.current ? Math.floor((Date.now() - startedAtRef.current) / 1000) : 0;
    return elapsedBeforePauseRef.current + extra;
  };

  useEffect(() => {
    if (phase !== "recording") return;
    const tick = setInterval(() => setElapsed(wallElapsed()), 1000);
    return () => clearInterval(tick);
  }, [phase]);

  useEffect(() => {
    return () => {
      speechOnRef.current = false;
      try {
        loadSpeech()?.ExpoSpeechRecognitionModule.abort();
      } catch {
        /* recognizer was never started */
      }
      void releaseAudioSession().catch(() => undefined);
    };
  }, []);

  const stopSpeech = () => {
    speechOnRef.current = false;
    try {
      loadSpeech()?.ExpoSpeechRecognitionModule.abort();
    } catch {
      /* not started */
    }
  };

  const startSpeech = async () => {
    const speech = loadSpeech();
    if (!speech) {
      setSpeechNote("This install can't transcribe live yet. Use Ask Alfred when you want him in the meeting, then rebuild to get wake phrases.");
      return;
    }
    try {
      const permission = await speech.ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!permission.granted) {
        setSpeechNote("Speech recognition is off. Use Ask Alfred when you want him in the meeting.");
        return;
      }
      speech.ExpoSpeechRecognitionModule.start({
        lang: "en-US",
        interimResults: true,
        continuous: true,
        addsPunctuation: true,
        contextualStrings: ["Alfred", "Hey Alfred"],
        iosCategory: {
          category: "playAndRecord",
          categoryOptions: ["defaultToSpeaker", "allowBluetooth"],
          mode: "measurement",
        },
      });
      speechOnRef.current = true;
      setSpeechNote(null);
    } catch (err) {
      setSpeechNote(
        err instanceof Error
          ? err.message
          : "Live captions aren't available in this build. Use Ask Alfred to pull him in.",
      );
    }
  };

  const beginAside = async (prompt: string) => {
    if (phaseRef.current !== "recording") return;
    const fileOffset = wallElapsed();
    elapsedBeforePauseRef.current = fileOffset;
    startedAtRef.current = null;
    setPhase("aside");
    phaseRef.current = "aside";
    stopSpeech();
    try {
      recorder.pause();
    } catch {
      /* already paused */
    }
    asideStartedRef.current = Date.now();
    asideOffsetRef.current = fileOffset;
    asideFileOffsetRef.current = fileOffset;
    asideLinesRef.current = [{ role: "you", text: prompt }];
    openingPromptRef.current = prompt;
    seenUserFinalsRef.current = useVoice.getState().userFinal.length;
    lastAlfredRef.current = "";
    setVoice({ keepAliveInBackground: true });
    await releaseAudioSession().catch(() => undefined);
    const ok = await start({ mic: true });
    if (!ok) {
      setError("Couldn't open a voice session. The recording is still paused.");
      return;
    }
    await publishControl({ type: "layout", layout: "voice" });
    const context = meetingContextBeforeWake(
      `${transcriptRef.current} ${liveLineRef.current}`.trim(),
      prompt,
    );
    await publishControl({
      type: "text",
      text: prompt,
      speak: true,
      ...(context ? { context } : {}),
    });
  };
  beginAsideRef.current = beginAside;

  const finishAside = async () => {
    if (phaseRef.current !== "aside") return;
    const transcript = formatAsideTranscript(asideLinesRef.current);
    const durationSeconds = Math.max(1, Math.round((Date.now() - asideStartedRef.current) / 1000));
    if (transcript.trim()) {
      asidesRef.current.push({
        offsetSeconds: asideOffsetRef.current,
        audioFileOffsetSeconds: asideFileOffsetRef.current,
        durationSeconds,
        transcript,
      });
      setCommitted((lines) => [...lines, transcript]);
    }
    setVoice({ keepAliveInBackground: false });
    await stop().catch(() => undefined);
    await prepareNoteRecordingSession();
    recorder.record();
    startedAtRef.current = Date.now();
    setPhase("recording");
    phaseRef.current = "recording";
    setElapsed(wallElapsed());
    await startSpeech();
  };

  useEffect(() => {
    const speech = loadSpeech();
    if (!speech) return;
    const resultSub = speech.addSpeechRecognitionListener("result", (event) => {
      if (phaseRef.current !== "recording") return;
      const text = event.results[0]?.transcript?.trim() ?? "";
      if (!text) return;
      if (event.isFinal) {
        transcriptRef.current = `${transcriptRef.current} ${text}`.trim();
        liveLineRef.current = "";
        setLiveLine("");
        setCommitted((lines) => [...lines, text]);
        const wake = findAlfredWake(transcriptRef.current, wakeFromRef.current);
        if (wake) {
          wakeFromRef.current = wake.nextIndex;
          void beginAsideRef.current(wake.prompt);
        }
      } else {
        liveLineRef.current = text;
        setLiveLine(text);
        const preview = `${transcriptRef.current} ${text}`.trim();
        const wake = findAlfredWake(preview, wakeFromRef.current);
        if (wake) {
          wakeFromRef.current = wake.nextIndex;
          transcriptRef.current = preview;
          void beginAsideRef.current(wake.prompt);
        }
      }
    });
    const errorSub = speech.addSpeechRecognitionListener("error", (event) => {
      if (event.error === "aborted" || event.error === "no-speech") return;
      if (phaseRef.current === "recording") {
        setSpeechNote("Live captions stopped. The recording is still going — tap Ask Alfred when you need him.");
      }
    });
    return () => {
      resultSub.remove();
      errorSub.remove();
    };
  }, []);

  useEffect(() => {
    if (phase !== "aside") return;
    const fresh = userFinal.slice(seenUserFinalsRef.current);
    if (!fresh.length) return;
    seenUserFinalsRef.current = userFinal.length;
    for (const line of fresh) {
      if (line.trim() === openingPromptRef.current.trim()) continue;
      asideLinesRef.current.push({ role: "you", text: line });
      void classifyAsideSignoff(line, asideLinesRef.current.map((item) => item.text))
        .then((result) => {
          if (result.end && phaseRef.current === "aside") void finishAside();
        })
        .catch(() => undefined);
    }
  }, [phase, userFinal]);

  useEffect(() => {
    if (phase !== "aside" || caption.speaking) return;
    const spoken = revealedText(caption).trim();
    if (!spoken || spoken === lastAlfredRef.current) return;
    lastAlfredRef.current = spoken;
    asideLinesRef.current.push({ role: "alfred", text: spoken });
  }, [caption, phase]);

  const startRecording = async () => {
    setError(null);
    const permission = await requestRecordingPermissionsAsync();
    if (!permission.granted) {
      setError("Microphone permission is required to record.");
      return;
    }
    await prepareNoteRecordingSession();
    await recorder.prepareToRecordAsync();
    recorder.record();
    elapsedBeforePauseRef.current = 0;
    startedAtRef.current = Date.now();
    transcriptRef.current = "";
    wakeFromRef.current = 0;
    asidesRef.current = [];
    setCommitted([]);
    setLiveLine("");
    setElapsed(0);
    setPhase("recording");
    await startSpeech();
  };

  const upload = useMutation({
    mutationFn: async () => {
      if (phaseRef.current === "aside") await finishAside();
      stopSpeech();
      await recorder.stop();
      const uri = recorder.uri;
      await releaseAudioSession().catch(() => undefined);
      if (!uri) throw new Error("Recording produced no file.");
      setPhase("uploading");
      const asides: LiveNoteAside[] = asidesRef.current;
      const result = await useNoteUpload.getState().begin({
        uri,
        title: title.trim() || undefined,
        template: "meeting",
        durationSeconds: wallElapsed(),
        durationMode: "long",
        asides,
      });
      return result;
    },
    onSuccess: (result) => {
      if (result.noteId) {
        router.replace({ pathname: "/notes/[id]", params: { id: result.noteId } } as unknown as Href);
        return;
      }
      router.replace("/(tabs)/notes" as Href);
    },
    onError: (err) => {
      setError(desktopErrorMessage(err, "Couldn't send that recording to your Mac."));
      setPhase("setup");
    },
  });

  return (
    <Backdrop>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 16, paddingBottom: 32, paddingHorizontal: 20, gap: 16 }}
      >
        {phase === "recording" || phase === "aside" ? <KeepAwake /> : null}
        <Label>Live notes</Label>
        <Text style={styles.title}>{title.trim() || "Meeting"}</Text>
        <Text style={styles.copy}>
          Records like a normal note and shows a rough transcript as you go. Say “Hey Alfred” or start a sentence with
          “Alfred” to pause, ask him something, then dismiss him in your own words. The finished note uses the Mac’s
          transcription and includes that conversation.
        </Text>
        {phase === "setup" ? (
          <Field label="Title" value={title} onChangeText={setTitle} placeholder="Weekly sync" />
        ) : (
          <Text style={styles.clock}>
            {phase === "aside" ? "Talking with Alfred" : "Recording"} · {formatElapsed(elapsed)}
            {recState.isRecording ? "" : ""}
          </Text>
        )}
        {speechNote ? <Notice>{speechNote}</Notice> : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        <View style={styles.transcript}>
          {committed.length === 0 && !liveLine ? (
            <Text style={styles.faint}>Live transcript shows up here.</Text>
          ) : (
            committed.slice(-8).map((line, index) => (
              <Text key={`${index}-${line.slice(0, 24)}`} style={styles.line}>
                {line}
              </Text>
            ))
          )}
          {liveLine ? <Text style={styles.live}>{liveLine}</Text> : null}
        </View>
        {phase === "setup" ? (
          <Button label="Start live note" onPress={() => startRecording().catch((err) => setError(String(err)))} />
        ) : null}
        {phase === "recording" ? (
          <View style={styles.row}>
            <Pressable onPress={() => void beginAsideRef.current("Hey Alfred")} style={styles.side}>
              <Text style={styles.sideText}>Ask Alfred</Text>
            </Pressable>
            <Pressable
              onPress={() => upload.mutate()}
              style={[styles.side, styles.stop]}
              disabled={upload.isPending}
            >
              <Text style={styles.stopText}>End note</Text>
            </Pressable>
          </View>
        ) : null}
        {phase === "aside" ? (
          <Button label="Back to the meeting" onPress={() => finishAside().catch((err) => setError(String(err)))} />
        ) : null}
        {phase === "uploading" ? <Text style={styles.faint}>Sending the recording to your Mac…</Text> : null}
      </ScrollView>
    </Backdrop>
  );
}

const styles = StyleSheet.create({
  title: { color: BONE, fontSize: 28, fontWeight: "700" },
  copy: { color: MUTED, fontSize: 14, lineHeight: 20 },
  clock: { color: BRASS, fontSize: 16 },
  transcript: {
    minHeight: 160,
    borderWidth: 1,
    borderColor: LINE,
    padding: 12,
    gap: 8,
  },
  line: { color: BONE, fontSize: 15, lineHeight: 21 },
  live: { color: FAINT, fontSize: 15, lineHeight: 21 },
  faint: { color: FAINT, fontSize: 14 },
  row: { flexDirection: "row", gap: 10 },
  side: {
    flex: 1,
    borderWidth: 1,
    borderColor: LINE,
    paddingVertical: 14,
    alignItems: "center",
  },
  sideText: { color: BONE, fontSize: 15 },
  stop: { backgroundColor: LIVE, borderColor: LIVE },
  stopText: { color: BONE, fontSize: 15, fontWeight: "600" },
});
