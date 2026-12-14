import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { router, type Href } from "expo-router";
import { ImagePlus, Upload, X } from "lucide-react-native";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Backdrop,
  BONE,
  Button,
  Chip,
  FAINT,
  Field,
  Label,
  LINE,
  MUTED,
  Notice,
} from "@/components/ui";
import { useConnection } from "@/lib/connection";
import { desktopErrorMessage } from "@/lib/desktop-api";
import {
  pickNoteAudioFile,
  pickNoteImportPhotos,
  shouldUseLongImport,
  titleFromFilename,
  type ImportedAudio,
} from "@/lib/note-import";
import { useNoteUpload, type NoteStillInput } from "@/lib/note-upload";
import type { AudioNoteTemplate } from "@/lib/types";

const TEMPLATES: { key: AudioNoteTemplate; label: string }[] = [
  { key: "meeting", label: "Meeting" },
  { key: "brainstorm", label: "Brainstorm" },
  { key: "checkin", label: "Check-in" },
  { key: "freeform", label: "Freeform" },
];

export default function UploadNote() {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const connected = useConnection((s) => Boolean(s.serverUrl));
  const [durationMode, setDurationMode] = useState<"short" | "long">("short");
  const [template, setTemplate] = useState<AudioNoteTemplate>("meeting");
  const [title, setTitle] = useState("");
  const [titleTouched, setTitleTouched] = useState(false);
  const [attendees, setAttendees] = useState("");
  const [audio, setAudio] = useState<ImportedAudio | null>(null);
  const [stills, setStills] = useState<NoteStillInput[]>([]);
  const [error, setError] = useState<string | null>(null);

  const pickAudio = useMutation({
    mutationFn: pickNoteAudioFile,
    onSuccess: (picked) => {
      if (!picked) return;
      setAudio(picked);
      setError(null);
      if (!titleTouched) setTitle(titleFromFilename(picked.filename));
      if (shouldUseLongImport(picked.byteLength)) setDurationMode("long");
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Couldn't open that audio file.");
    },
  });

  const pickPhotos = useMutation({
    mutationFn: () => pickNoteImportPhotos(stills.length),
    onSuccess: (picked) => {
      if (!picked.length) return;
      setStills((current) => [...current, ...picked]);
      setError(null);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Couldn't attach those photos.");
    },
  });

  const send = useMutation({
    mutationFn: async () => {
      if (!audio) throw new Error("Choose an audio recording first.");
      const names = attendees
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);
      const result = await useNoteUpload.getState().begin({
        uri: audio.uri,
        filename: audio.filename,
        mimeType: audio.mimeType,
        title,
        template,
        attendees: names,
        durationMode: shouldUseLongImport(audio.byteLength) ? "long" : durationMode,
        stills,
      });
      if (result.noteId) return { noteId: result.noteId, deferred: false };
      if (result.deferred) return { deferred: true };
      throw new Error("The Mac did not return a note.");
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ["notes"] });
      if (result.noteId) {
        router.replace({ pathname: "/notes/[id]", params: { id: result.noteId } } as unknown as Href);
        return;
      }
      router.replace("/(tabs)/notes" as Href);
    },
    onError: (err) => {
      setError(desktopErrorMessage(err, "Couldn't send that recording to your Mac."));
    },
  });

  const busy = send.isPending;

  return (
    <Backdrop>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View style={[styles.screen, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.top}>
            <Label>Upload recording</Label>
            <Pressable onPress={() => router.back()} hitSlop={12}>
              <X color={MUTED} size={18} />
            </Pressable>
          </View>

          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={styles.hint}>
              Choose an existing recording from Files or Voice Memos. Photos attach at the start of
              the note — they are not timed to the audio.
            </Text>

            <View style={styles.chips}>
              <Chip label="Short (<60 min)" active={durationMode === "short"} onPress={() => setDurationMode("short")} />
              <Chip label="Long (tours / 60+ min)" active={durationMode === "long"} onPress={() => setDurationMode("long")} />
            </View>
            {durationMode === "long" ? (
              <Text style={styles.hint}>
                Long notes upload in small pieces so they work from work or cellular, then your Mac
                transcribes in the background.
              </Text>
            ) : null}

            <View style={styles.chips}>
              {TEMPLATES.map((item) => (
                <Chip
                  key={item.key}
                  label={item.label}
                  active={template === item.key}
                  onPress={() => setTemplate(item.key)}
                />
              ))}
            </View>

            <Field
              label="Title"
              value={title}
              onChangeText={(value) => {
                setTitleTouched(true);
                setTitle(value);
              }}
              placeholder="Optional title"
            />
            <Field
              label="Attendees"
              value={attendees}
              onChangeText={setAttendees}
              placeholder="Comma-separated names"
            />

            <Pressable
              onPress={() => pickAudio.mutate()}
              disabled={busy || pickAudio.isPending}
              style={styles.pick}
            >
              <Upload color={BONE} size={18} />
              <View style={{ flex: 1 }}>
                <Text style={styles.pickTitle}>{audio ? audio.filename : "Choose audio"}</Text>
                <Text style={styles.pickMeta}>
                  {audio
                    ? `${(audio.byteLength / (1024 * 1024)).toFixed(1)} MB`
                    : "Voice Memos, Files, or a recording on this phone"}
                </Text>
              </View>
            </Pressable>

            <Pressable
              onPress={() => pickPhotos.mutate()}
              disabled={busy || pickPhotos.isPending}
              style={styles.pick}
            >
              <ImagePlus color={BONE} size={18} />
              <View style={{ flex: 1 }}>
                <Text style={styles.pickTitle}>{stills.length ? "Add more photos" : "Add photos"}</Text>
                <Text style={styles.pickMeta}>Attached at the start · optional</Text>
              </View>
            </Pressable>

            {stills.length ? (
              <ScrollView horizontal contentContainerStyle={styles.stillStrip}>
                {stills.map((still) => (
                  <View key={still.uri} style={styles.stillThumbWrap}>
                    <Image source={{ uri: still.uri }} style={styles.stillThumb} />
                    <Pressable
                      onPress={() => setStills((current) => current.filter((item) => item.uri !== still.uri))}
                      style={styles.removeStill}
                      hitSlop={8}
                    >
                      <X color={BONE} size={12} />
                    </Pressable>
                    <Text style={styles.stillStamp}>Start</Text>
                  </View>
                ))}
              </ScrollView>
            ) : null}

            {!connected ? <Notice tone="info">Find your Mac before sending this note.</Notice> : null}
            {error ? <Notice>{error}</Notice> : null}
          </ScrollView>

          <View style={styles.actions}>
            {busy ? (
              <Button label="Sending to your Mac…" onPress={() => undefined} disabled loading />
            ) : (
              <Button
                label="Send to your Mac"
                onPress={() => send.mutate()}
                disabled={!connected || !audio}
              />
            )}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Backdrop>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20 },
  top: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  body: { gap: 14, paddingTop: 18, paddingBottom: 24 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  hint: { color: MUTED, fontSize: 12, lineHeight: 18 },
  pick: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderWidth: 1,
    borderColor: LINE,
    minHeight: 64,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  pickTitle: { color: BONE, fontSize: 15, fontWeight: "600" },
  pickMeta: { color: FAINT, fontSize: 12, marginTop: 2 },
  stillStrip: { gap: 10, paddingRight: 8 },
  stillThumbWrap: { width: 88, gap: 6 },
  stillThumb: { width: 88, height: 88, backgroundColor: "#111317" },
  stillStamp: { color: FAINT, fontSize: 11, letterSpacing: 0.4, textTransform: "uppercase" },
  removeStill: {
    position: "absolute",
    top: 4,
    right: 4,
    width: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(10,11,13,0.7)",
  },
  actions: { gap: 10 },
});
