import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import * as Sharing from "expo-sharing";
import { ChevronLeft, Pause, Play } from "lucide-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Backdrop,
  BONE,
  BRASS,
  Card,
  FAINT,
  Label,
  LINE,
  Loading,
  MUTED,
  Notice,
} from "@/components/ui";
import {
  createNoteBrief,
  desktopErrorMessage,
  expandAudioNoteDetails,
  getAudioNote,
  getNoteReport,
  retryAudioNoteDetails,
  retryAudioNoteTranscript,
  updateAudioNoteDetails,
} from "@/lib/desktop-api";
import { prepareNotePlaybackSession } from "@/lib/audio";
import { playableNoteAudio } from "@/lib/note-audio";
import { playableNoteBrief } from "@/lib/note-brief";
import { visibleNotePhoto } from "@/lib/note-photo";
import { playableNoteVideo } from "@/lib/note-video";
import type { AudioNotePhoto, AudioNoteVideo } from "@/lib/types";
import { useVideoPlayer, VideoView } from "expo-video";
import type { AudioNote } from "@/lib/types";

function actionLines(items: AudioNote["nextSteps"]): string {
  return (items || [])
    .map((step) => [step.text, step.assignee, step.dueDate].filter(Boolean).join(" | "))
    .join("\n");
}

function parseActionLines(text: string): AudioNote["nextSteps"] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [item, assignee, dueDate] = line.split("|").map((part) => part.trim());
      return { text: item || "", assignee: assignee || undefined, dueDate: dueDate || undefined };
    })
    .filter((step) => step.text);
}

function parseLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export default function NoteDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const player = useAudioPlayer(null);
  const playback = useAudioPlayerStatus(player);
  const briefPlayer = useAudioPlayer(null);
  const briefPlayback = useAudioPlayerStatus(briefPlayer);
  const [playBusy, setPlayBusy] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [loadedUri, setLoadedUri] = useState<string | null>(null);
  const [summaryView, setSummaryView] = useState<"brief" | "expanded">("brief");
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftSummary, setDraftSummary] = useState("");
  const [draftTakeaways, setDraftTakeaways] = useState("");
  const [draftActions, setDraftActions] = useState("");
  const [draftQuestions, setDraftQuestions] = useState("");
  const [draftAttendees, setDraftAttendees] = useState("");
  const [draftLocation, setDraftLocation] = useState("");

  useEffect(() => {
    setSummaryView("brief");
    setEditing(false);
  }, [id]);

  const note = useQuery({
    queryKey: ["notes", id],
    queryFn: () => getAudioNote(id!),
    enabled: Boolean(id),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      if (data.processingStatus === "processing") return 4000;
      if (data.photos?.some((photo) => photo.analysisStatus === "pending")) return 4000;
      if ((data.expectedVideos ?? 0) > (data.videos?.length ?? 0)) return 4000;
      return false;
    },
  });

  useEffect(() => {
    if (note.data?.processingStatus && note.data.processingStatus !== "processing") {
      queryClient.invalidateQueries({ queryKey: ["notes", "list"] });
    }
  }, [note.data?.processingStatus, queryClient]);

  const retryDetails = useMutation({
    mutationFn: () => retryAudioNoteDetails(id!),
    onSuccess: (next) => {
      queryClient.setQueryData(["notes", id], next);
      queryClient.invalidateQueries({ queryKey: ["notes", "list"] });
    },
  });

  const retryTranscript = useMutation({
    mutationFn: () => retryAudioNoteTranscript(id!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notes", id] });
      queryClient.invalidateQueries({ queryKey: ["notes", "list"] });
    },
  });

  const expandDetails = useMutation({
    mutationFn: () => expandAudioNoteDetails(id!),
    onSuccess: (next) => {
      queryClient.setQueryData(["notes", id], next);
      queryClient.invalidateQueries({ queryKey: ["notes", "list"] });
      setSummaryView("expanded");
    },
  });

  const saveDetails = useMutation({
    mutationFn: () => {
      const current = note.data;
      const expanded = Boolean(
        (current?.expandedSummary || "").trim() || (current?.expandedTakeaways || []).length,
      );
      const showExpanded = expanded && summaryView === "expanded";
      return updateAudioNoteDetails(id!, {
        title: draftTitle,
        nextSteps: parseActionLines(draftActions),
        openQuestions: parseLines(draftQuestions),
        attendees: draftAttendees
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean),
        location: draftLocation.trim() || "",
        ...(showExpanded
          ? { expandedSummary: draftSummary, expandedTakeaways: parseLines(draftTakeaways) }
          : { summary: draftSummary, takeaways: parseLines(draftTakeaways) }),
      });
    },
    onSuccess: (next) => {
      queryClient.setQueryData(["notes", id], next);
      queryClient.invalidateQueries({ queryKey: ["notes", "list"] });
      setEditing(false);
    },
  });

  const briefMe = useMutation({
    mutationFn: async () => {
      if (playback.playing) player.pause();
      const brief = await createNoteBrief(id!, summaryView);
      const source = await playableNoteBrief(id!, brief.hash);
      await prepareNotePlaybackSession();
      briefPlayer.replace({ uri: source.uri });
      briefPlayer.play();
      return brief;
    },
  });

  const downloadReport = useMutation({
    mutationFn: async () => {
      const markdown = await getNoteReport(id!, summaryView);
      const filename = reportFilename(note.data?.title);
      const file = new File(Paths.cache, filename);
      if (file.exists) file.delete();
      file.create();
      file.write(new TextEncoder().encode(markdown));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(file.uri, {
          mimeType: "text/markdown",
          UTI: "public.plain-text",
          dialogTitle: filename,
        });
        return;
      }
      await Share.share({ title: filename, message: markdown });
    },
  });

  const togglePlayback = async () => {
    if (!id || playBusy) return;
    try {
      setPlayError(null);
      if (playback.playing) {
        player.pause();
        return;
      }
      if (loadedUri) {
        await prepareNotePlaybackSession();
        player.play();
        return;
      }
      setPlayBusy(true);
      const source = await playableNoteAudio(id);
      await prepareNotePlaybackSession();
      player.replace({ uri: source.uri });
      setLoadedUri(source.uri);
      player.play();
    } catch (err) {
      setPlayError(err instanceof Error ? err.message : "Couldn't play that recording.");
    } finally {
      setPlayBusy(false);
    }
  };

  const data = note.data;
  const hasExpanded = Boolean(
    (data?.expandedSummary || "").trim() || (data?.expandedTakeaways || []).length,
  );
  const canExpand = Boolean(
    data?.transcript.trim() && (data.summary.trim() || data.takeaways.length),
  );
  const showExpanded = hasExpanded && summaryView === "expanded";
  const summaryText = showExpanded ? data?.expandedSummary : data?.summary;
  const takeaways = showExpanded ? data?.expandedTakeaways || [] : data?.takeaways || [];
  const finished = data?.processingStatus === "completed";
  const canBrief = Boolean(finished && ((data.summary || "").trim() || data.takeaways.length));

  const startEditing = () => {
    if (!data) return;
    setDraftTitle(data.title);
    setDraftSummary(summaryText || "");
    setDraftTakeaways(takeaways.join("\n"));
    setDraftActions(actionLines(data.nextSteps));
    setDraftQuestions(data.openQuestions.join("\n"));
    setDraftAttendees(data.attendees.map((item) => item.name).join(", "));
    setDraftLocation(data.location || "");
    setEditing(true);
  };

  return (
    <Backdrop>
      <View style={[styles.screen, { paddingTop: insets.top + 8 }]}>
        <View style={styles.topBar}>
          <Pressable onPress={() => router.back()} hitSlop={12} style={styles.back}>
            <ChevronLeft color={BRASS} size={22} />
            <Text style={styles.backText}>Notes</Text>
          </Pressable>
        </View>

        {note.isLoading ? (
          <Loading />
        ) : note.isError ? (
          <Notice>{desktopErrorMessage(note.error, "Couldn't load that note.")}</Notice>
        ) : !data ? (
          <Notice>That note is not on this Mac.</Notice>
        ) : (
          <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
            <Animated.View entering={FadeIn} style={styles.body}>
              <Label>{data.template}</Label>
              <Text style={styles.title}>{data.title}</Text>
              <Text style={styles.meta}>{data.processingStatus}</Text>
              {data.processingStatus === "processing" ? (
                <Notice>
                  {data.job
                    ? `${data.job.message} · ${data.job.progress}%`
                    : "Your Mac is transcribing this in the background. You can leave — the recording is already saved."}
                </Notice>
              ) : null}
              {data.processingStatus === "failed" ? (
                <Notice>
                  {data.job?.error || "Transcription failed. Retry transcript to try again."}
                </Notice>
              ) : null}

              <Pressable onPress={togglePlayback} style={styles.play} disabled={playBusy}>
                {playback.playing ? <Pause color={BONE} size={18} /> : <Play color={BONE} size={18} />}
                <Text style={styles.playText}>
                  {playBusy ? "Loading recording…" : playback.playing ? "Pause recording" : "Play recording"}
                </Text>
              </Pressable>
              {playError ? <Notice>{playError}</Notice> : null}

              {data.videos?.length ? (
                <Box title="Videos" wide>
                  <NoteVideos noteId={data.id} videos={data.videos} />
                </Box>
              ) : null}

              {data.photos?.length ? (
                <Box title="Stills" wide>
                  <NoteStills
                    noteId={data.id}
                    photos={data.photos}
                    onSeek={async (offset) => {
                      try {
                        if (!loadedUri) {
                          setPlayBusy(true);
                          const source = await playableNoteAudio(data.id);
                          await prepareNotePlaybackSession();
                          player.replace({ uri: source.uri });
                          setLoadedUri(source.uri);
                        }
                        await player.seekTo(offset);
                        player.play();
                      } catch (err) {
                        setPlayError(err instanceof Error ? err.message : "Couldn't play that recording.");
                      } finally {
                        setPlayBusy(false);
                      }
                    }}
                  />
                </Box>
              ) : null}

              <View style={styles.grid}>
                {hasExpanded ? (
                  <View style={styles.tabs}>
                    <Pressable
                      onPress={() => !editing && setSummaryView("brief")}
                      style={[styles.tab, summaryView === "brief" ? styles.tabActive : null]}
                    >
                      <Text style={[styles.tabText, summaryView === "brief" ? styles.tabTextActive : null]}>
                        Brief
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => !editing && setSummaryView("expanded")}
                      style={[styles.tab, summaryView === "expanded" ? styles.tabActive : null]}
                    >
                      <Text style={[styles.tabText, summaryView === "expanded" ? styles.tabTextActive : null]}>
                        Expanded
                      </Text>
                    </Pressable>
                  </View>
                ) : null}
                {editing ? (
                  <>
                    <Box title="Title" wide>
                      <TextInput
                        value={draftTitle}
                        onChangeText={setDraftTitle}
                        style={styles.input}
                        placeholderTextColor={MUTED}
                      />
                    </Box>
                    <Box title="Summary" wide>
                      <TextInput
                        value={draftSummary}
                        onChangeText={setDraftSummary}
                        style={[styles.input, styles.inputTall]}
                        multiline
                        textAlignVertical="top"
                        placeholderTextColor={MUTED}
                      />
                    </Box>
                    <Box title="Key Takeaways" wide>
                      <TextInput
                        value={draftTakeaways}
                        onChangeText={setDraftTakeaways}
                        style={[styles.input, styles.inputTall]}
                        multiline
                        textAlignVertical="top"
                        placeholder="One takeaway per line"
                        placeholderTextColor={MUTED}
                      />
                    </Box>
                    <Box title="Action Items" wide>
                      <TextInput
                        value={draftActions}
                        onChangeText={setDraftActions}
                        style={[styles.input, styles.inputTall]}
                        multiline
                        textAlignVertical="top"
                        placeholder="task | name | YYYY-MM-DD"
                        placeholderTextColor={MUTED}
                      />
                    </Box>
                    <Box title="Open Questions" wide>
                      <TextInput
                        value={draftQuestions}
                        onChangeText={setDraftQuestions}
                        style={[styles.input, styles.inputTall]}
                        multiline
                        textAlignVertical="top"
                        placeholder="One question per line"
                        placeholderTextColor={MUTED}
                      />
                    </Box>
                    <Box title="Place">
                      <TextInput
                        value={draftLocation}
                        onChangeText={setDraftLocation}
                        style={styles.input}
                        placeholderTextColor={MUTED}
                      />
                    </Box>
                    <Box title="Attendees" wide>
                      <TextInput
                        value={draftAttendees}
                        onChangeText={setDraftAttendees}
                        style={styles.input}
                        placeholder="Comma-separated names"
                        placeholderTextColor={MUTED}
                      />
                      <Text style={styles.faint}>Remove anyone the transcript guessed wrong.</Text>
                    </Box>
                  </>
                ) : (
                  <>
                    <Box title="Summary" wide>
                      <Text style={styles.copy}>{summaryText || "No summary yet."}</Text>
                    </Box>
                    <Box title="Key Takeaways">
                      <Bullets items={takeaways} empty="None" />
                    </Box>
                    <Box title="Action Items">
                      <Bullets
                        items={data.nextSteps.map((step) => {
                          const extra = [step.assignee && `→ ${step.assignee}`, step.dueDate]
                            .filter(Boolean)
                            .join("  ");
                          return extra ? `${step.text}  ${extra}` : step.text;
                        })}
                        empty="None"
                      />
                    </Box>
                    <Box title="Open Questions">
                      <Bullets items={data.openQuestions} empty="None" />
                    </Box>
                    {data.location ? (
                      <Box title="Place">
                        <Text style={styles.copy}>{data.location}</Text>
                      </Box>
                    ) : null}
                    <Box title="Attendees">
                      <Bullets items={data.attendees.map((a) => a.name)} empty="None" />
                    </Box>
                  </>
                )}
                <Box title="Transcript" wide>
                  <Text style={styles.copy}>{data.transcript || "No transcript yet."}</Text>
                </Box>
              </View>

              {expandDetails.isError ? (
                <Notice>
                  {desktopErrorMessage(expandDetails.error, "Couldn't expand that note.")}
                </Notice>
              ) : null}
              {saveDetails.isError ? (
                <Notice>{desktopErrorMessage(saveDetails.error, "Couldn't save those details.")}</Notice>
              ) : null}
              {briefMe.isError ? (
                <Notice>{desktopErrorMessage(briefMe.error, "Couldn't brief that note.")}</Notice>
              ) : null}
              {downloadReport.isError ? (
                <Notice>
                  {desktopErrorMessage(downloadReport.error, "Couldn't download that report.")}
                </Notice>
              ) : null}

              <View style={styles.actions}>
                {finished && !editing ? (
                  <Pressable
                    onPress={() => briefMe.mutate()}
                    disabled={!canBrief || briefMe.isPending}
                    style={[styles.action, !canBrief || briefMe.isPending ? styles.actionDisabled : null]}
                  >
                    <Text style={styles.actionText}>
                      {briefMe.isPending
                        ? "Writing spoken briefing…"
                        : briefPlayback.playing
                          ? "Playing briefing"
                          : "Brief Me"}
                    </Text>
                  </Pressable>
                ) : null}
                {finished && !editing ? (
                  <Pressable
                    onPress={() => downloadReport.mutate()}
                    disabled={downloadReport.isPending}
                    style={[styles.action, downloadReport.isPending ? styles.actionDisabled : null]}
                  >
                    <Text style={styles.actionText}>
                      {downloadReport.isPending ? "Preparing report…" : "Download report"}
                    </Text>
                  </Pressable>
                ) : null}
                {finished && !editing ? (
                  <Pressable onPress={startEditing} style={styles.action}>
                    <Text style={styles.actionText}>Edit details</Text>
                  </Pressable>
                ) : null}
                {editing ? (
                  <Pressable
                    onPress={() => saveDetails.mutate()}
                    disabled={saveDetails.isPending}
                    style={styles.action}
                  >
                    <Text style={styles.actionText}>{saveDetails.isPending ? "Saving…" : "Save details"}</Text>
                  </Pressable>
                ) : null}
                {editing ? (
                  <Pressable onPress={() => setEditing(false)} style={styles.action}>
                    <Text style={styles.actionText}>Cancel</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => expandDetails.mutate()}
                  disabled={!canExpand || expandDetails.isPending || editing}
                  style={[styles.action, !canExpand || expandDetails.isPending || editing ? styles.actionDisabled : null]}
                >
                  <Text style={styles.actionText}>
                    {expandDetails.isPending
                      ? "Writing longer summary…"
                      : hasExpanded
                        ? "Regenerate expanded summary"
                        : "Expand on summary and takeaways"}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => retryDetails.mutate()}
                  disabled={retryDetails.isPending || editing}
                  style={[styles.action, editing ? styles.actionDisabled : null]}
                >
                  <Text style={styles.actionText}>
                    {retryDetails.isPending ? "Working…" : "Retry details"}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => retryTranscript.mutate()}
                  disabled={retryTranscript.isPending || editing}
                  style={[styles.action, editing ? styles.actionDisabled : null]}
                >
                  <Text style={styles.actionText}>
                    {retryTranscript.isPending ? "Working…" : "Retry transcript"}
                  </Text>
                </Pressable>
              </View>
            </Animated.View>
          </ScrollView>
        )}
      </View>
    </Backdrop>
  );
}

function Box({
  title,
  children,
  wide,
}: {
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <Card style={wide ? styles.wide : undefined}>
      <Text style={styles.boxTitle}>{title}</Text>
      {children}
    </Card>
  );
}

function reportFilename(title?: string | null): string {
  const base = (title?.trim() || "meeting")
    .replace(/[<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${base || "meeting"} report.md`;
}

function formatOffset(seconds: number): string {
  const total = Math.max(0, Math.round(seconds || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function NoteStills({
  noteId,
  photos,
  onSeek,
}: {
  noteId: string;
  photos: AudioNotePhoto[];
  onSeek: (offsetSeconds: number) => Promise<void>;
}) {
  const [uris, setUris] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const photo of photos) {
        try {
          const next = await visibleNotePhoto(noteId, photo.id);
          if (!cancelled) setUris((current) => ({ ...current, [photo.id]: next.uri }));
        } catch {
          // stills still show analysis even if the image can't download yet
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [noteId, photos]);

  return (
    <View style={styles.stills}>
      {photos.map((photo) => {
        const status =
          photo.analysisStatus === "completed"
            ? photo.analysis?.summary || "Analyzed"
            : photo.analysisStatus === "failed"
              ? photo.analysisError || "Analysis failed"
              : "Analyzing…";
        return (
          <Pressable key={photo.id} onPress={() => onSeek(photo.offsetSeconds)} style={styles.still}>
            {uris[photo.id] ? <Image source={{ uri: uris[photo.id] }} style={styles.stillImage} /> : null}
            <Text style={styles.stillMeta}>
              {formatOffset(photo.offsetSeconds)} · {status}
            </Text>
            {photo.analysis?.fullText ? <Text style={styles.copy}>{photo.analysis.fullText}</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function NoteVideoPlayer({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
  });
  return <VideoView player={player} style={styles.video} nativeControls contentFit="contain" />;
}

function NoteVideos({ noteId, videos }: { noteId: string; videos: AudioNoteVideo[] }) {
  const [uris, setUris] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      for (const video of videos) {
        try {
          const next = await playableNoteVideo(noteId, video.id);
          if (!cancelled) setUris((current) => ({ ...current, [video.id]: next.uri }));
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : "Couldn't download that video.");
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [noteId, videos]);

  return (
    <View style={styles.stills}>
      {videos.map((video) => (
        <View key={video.id} style={styles.still}>
          {uris[video.id] ? <NoteVideoPlayer uri={uris[video.id]!} /> : <Text style={styles.faint}>Loading video…</Text>}
          <Text style={styles.stillMeta}>
            {formatOffset(video.offsetSeconds)}
            {video.durationSeconds ? ` · ${formatOffset(video.durationSeconds)}` : ""}
          </Text>
        </View>
      ))}
      {error ? <Text style={styles.faint}>{error}</Text> : null}
    </View>
  );
}

function Bullets({ items, empty }: { items: string[]; empty: string }) {
  if (!items.length) return <Text style={styles.faint}>{empty}</Text>;
  return (
    <View style={styles.bullets}>
      {items.map((item) => (
        <Text key={item} style={styles.copy}>
          • {item}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingHorizontal: 20 },
  topBar: { marginBottom: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 2 },
  backText: { color: BRASS, fontSize: 16 },
  body: { gap: 12 },
  title: { color: BONE, fontSize: 32, lineHeight: 38, fontWeight: "600" },
  meta: { color: FAINT, fontSize: 12, letterSpacing: 0.5, textTransform: "uppercase" },
  play: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    alignSelf: "flex-start",
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  playText: { color: BONE, fontSize: 14 },
  grid: { gap: 10 },
  tabs: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tab: { borderWidth: 1, borderColor: LINE, paddingHorizontal: 12, paddingVertical: 8 },
  tabActive: { borderColor: BRASS },
  tabText: { color: MUTED, fontSize: 13, letterSpacing: 0.4, textTransform: "uppercase" },
  tabTextActive: { color: BRASS },
  wide: {},
  boxTitle: {
    color: BRASS,
    fontSize: 11,
    letterSpacing: 1.2,
    textTransform: "uppercase",
    marginBottom: 8,
  },
  copy: { color: BONE, fontSize: 15, lineHeight: 22 },
  input: {
    color: BONE,
    fontSize: 15,
    lineHeight: 22,
    borderWidth: 1,
    borderColor: LINE,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 44,
  },
  inputTall: { minHeight: 110 },
  faint: { color: MUTED, fontSize: 14 },
  bullets: { gap: 6 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 8 },
  action: { borderWidth: 1, borderColor: LINE, paddingHorizontal: 12, paddingVertical: 8 },
  actionDisabled: { opacity: 0.45 },
  actionText: { color: BRASS, fontSize: 13, letterSpacing: 0.4, textTransform: "uppercase" },
  stills: { gap: 12 },
  still: { gap: 8 },
  stillImage: { width: "100%", height: 220, backgroundColor: "#111317" },
  video: { width: "100%", height: 220, backgroundColor: "#111317" },
  stillMeta: { color: FAINT, fontSize: 12, letterSpacing: 0.4, textTransform: "uppercase" },
});
