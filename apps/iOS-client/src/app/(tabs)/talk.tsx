/**
 * Talk — text-only and voice-only layouts (mobile adaptation of desktop uplink).
 *
 * Voice: waveform of Alfred's speech (~1/3 height, shrinkable to ~10%) with a
 * scrollable response below. Text: transcript thread + composer. LiveKit
 * `alfred.control` keeps the Mac agent in sync with layout (voice vs chat).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import * as Linking from "expo-linking";
import { router, useFocusEffect } from "expo-router";
import { History, Keyboard, Plus, Radio, Send, Sunrise } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ActionSheet,
  Alert,
  AppState,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type ImageSourcePropType,
} from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AgentWaveform } from "@/components/AgentWaveform";
import { AlfredMarkdown } from "@/components/AlfredMarkdown";
import { Backdrop, BRASS, ConnectionPill, Display, Notice, Sheet } from "@/components/ui";
import { cn } from "@/lib/cn";
import { useConnection } from "@/lib/connection";
import { isRobotAudioEnabled, isRobotTalkEnabled } from "@/lib/robot-audio";
import { rediscover } from "@/lib/discovery";
import {
  classifyAsideSignoff,
  desktopErrorMessage,
  getBriefing,
  listConversations,
  prepareNewConversation,
  memorySettingsState,
  sendTurn,
  sessionStatus,
  setActiveConversation,
} from "@/lib/desktop-api";
import { contextBeforeWake, findAlfredWake, mergeHeardTranscript } from "@/lib/live-notes";
import { stripMarkdown } from "@/lib/markdown";
import { useConversationSession, useSession } from "@/lib/session";
import type { BriefingDisplaySection, ConversationSummary, ConversationTurn } from "@/lib/types";
import {
  setCallServiceHandlers,
  setCallServiceMuted,
  stopCallService,
} from "@/lib/voice/call-service";
import { abortLiveListen, beginLiveListen, waitForLiveListenIdle } from "@/lib/voice/live-listen";
import {
  useSpokenCaption,
  useVoice,
  useVoiceAvailability,
  useVoiceSession,
} from "@/lib/voice/use-voice";
import type { VoiceBlocker } from "@/lib/voice/use-voice";
import { groupSpeakerTurns } from "@/lib/nvc-live-groups";
import { speakNvcLiveHelp } from "@/lib/nvc-live-speak";
import { shareNvcFeedback } from "@/lib/nvc-export";
import type { NvcRubricDisplay, UiLayout } from "@/lib/voice/protocol";

/** Shared height for the voice control strip (mode, Shhh, mute, start/stop). */
const CONTROL_SIZE = 56;

function ActionSheetIOSSafe(
  title: string,
  options: string[],
  onPick: (index: number) => void,
): void {
  // Lazy require keeps Android bundles from needing ActionSheetIOS.
  const sheet = require("react-native").ActionSheetIOS as {
    showActionSheetWithOptions: (
      opts: { options: string[]; cancelButtonIndex: number; title?: string },
      cb: (i: number) => void,
    ) => void;
  };
  sheet.showActionSheetWithOptions(
    { title, options, cancelButtonIndex: options.length - 1 },
    onPick,
  );
}

/**
 * After hold-to-talk release (mic off), leave LiveKit once Alfred has had time
 * to finish speaking. Without this, muted peers sat in the SFU until the Talk
 * tab blurred — stacking dozens of `alfred-ios-*` identities per long session.
 */
const HOLD_IDLE_DISCONNECT_MS = 90_000;

const ICONS = {
  hold: require("../../../assets/voice-controls/hold.png") as ImageSourcePropType,
  continuous: require("../../../assets/voice-controls/continuous.png") as ImageSourcePropType,
  shhh: require("../../../assets/voice-controls/shhh.png") as ImageSourcePropType,
  micMute: require("../../../assets/voice-controls/mic-mute.png") as ImageSourcePropType,
  micStart: require("../../../assets/voice-controls/mic-start-white.png") as ImageSourcePropType,
  stop: require("../../../assets/voice-controls/stop-white.png") as ImageSourcePropType,
};

function VoiceIcon({
  source,
  size = 30,
  opacity = 1,
}: {
  source: ImageSourcePropType;
  size?: number;
  opacity?: number;
}) {
  return (
    <Image
      source={source}
      style={{ width: size, height: size, opacity }}
      resizeMode="contain"
    />
  );
}

/** Within voice layout: press-and-hold vs continuous conversation. */
type VoiceMicMode = "hold" | "continuous";

const BLOCKER_MESSAGE: Record<Exclude<VoiceBlocker, "none">, string> = {
  "no-sdk":
    "This build of Alfred doesn't include the live audio engine, so speaking out loud isn't available here. Typing reaches him exactly the same way.",
  "not-configured":
    "Your Mac isn't set up for live audio yet. Once it is, the microphone will appear here on its own.",
  "no-mic": "Microphone access is off, so I've switched to typing. Everything works the same way.",
  "desktop-too-old":
    "The Alfred app on your Mac is an older build without live audio. Typing works now; update the Mac to speak.",
  unreachable: "I couldn't reach your Mac to set up the microphone. Typing still works.",
};

export default function Talk() {
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const mode = useConnection((s) => s.mode);
  const discovering = useConnection((s) => s.discovering);
  const connected = useConnection((s) => Boolean(s.serverUrl && s.deviceToken));

  const [focused, setFocused] = useState(false);
  const [layout, setUiLayout] = useState<UiLayout>("voice");
  const [micMode, setMicMode] = useState<VoiceMicMode>("hold");
  /** Continuous session started via the orb (mute can leave this true with mic off). */
  const [continuousActive, setContinuousActive] = useState(false);
  /** Continuous-only: mute mic without ending the conversation. */
  const [micMuted, setMicMuted] = useState(false);
  const [memoryProjects, setMemoryProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [memoryScope, setMemoryScope] = useState<{ projectId?: string; mode?: "global" | "none" }>({
    mode: "global",
  });
  useEffect(() => {
    memorySettingsState()
      .then((state) => setMemoryProjects(state.projects ?? []))
      .catch(() => {});
  }, []);
  const [waveCollapsed, setWaveCollapsed] = useState(false);
  const [draft, setDraft] = useState("");
  const [robotAudio, setRobotAudio] = useState(false);
  const [robotTalk, setRobotTalk] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  /** Transcription-only until a wake phrase opens a GPT-Live session. */
  const [liveMode, setLiveMode] = useState(false);
  const [livePhase, setLivePhase] = useState<"off" | "listening" | "talking">("off");
  const [standbyLine, setStandbyLine] = useState("");
  const [liveError, setLiveError] = useState<string | null>(null);
  const [appActive, setAppActive] = useState(AppState.currentState === "active");

  const history = useQuery({
    queryKey: ["conversations"],
    queryFn: listConversations,
    enabled: connected && historyOpen,
  });

  const dailyBrief = useQuery({
    queryKey: ["briefing", "daily"],
    queryFn: () => getBriefing({ refresh: false }),
    enabled: connected && focused,
    staleTime: 5 * 60_000,
  });

  const resumeConversation = useMutation({
    mutationFn: (id: string) => setActiveConversation(id),
    onSuccess: (result) => {
      const sessionId = useSession.getState().token?.sessionId ?? result.conversation.id;
      const turns: ConversationTurn[] = (result.conversation.messages ?? []).map((m) => ({
        id: m.id,
        sessionId,
        role: m.role,
        text: m.text,
        ledger: "delivered",
        addendumOf: null,
        memoryIdsUsed: [],
        createdAt: m.at,
      }));
      useSession.getState().set({ turns, partial: null, error: null, state: "idle" });
      setHistoryOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      Haptics.selectionAsync();
    },
    onError: (err) => {
      useSession.getState().set({
        error: desktopErrorMessage(err, "Couldn't open that conversation."),
      });
    },
  });

  const newConversation = useMutation({
    mutationFn: () => prepareNewConversation(),
    onSuccess: () => {
      useSession.getState().set({ turns: [], partial: null, error: null, state: "idle" });
      setHistoryOpen(false);
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    },
    onError: (err) => {
      useSession.getState().set({
        error: desktopErrorMessage(err, "Couldn't start a new chat."),
      });
    },
  });

  const turns = useSession((s) => s.turns);
  const partial = useSession((s) => s.partial);
  const state = useSession((s) => s.state);
  const sessionError = useSession((s) => s.error);
  const sessionUnavailable = useSession((s) => s.unavailable);
  useConversationSession(focused);

  const { agentHint, voiceStack } = useVoiceAvailability(focused);
  const blocker = useVoice((s) => s.blocker);
  const phase = useVoice((s) => s.phase);
  const micEnabled = useVoice((s) => s.micEnabled);
  const agentPresent = useVoice((s) => s.agentPresent);
  const agentAudioTrack = useVoice((s) => s.agentAudioTrack);
  const voiceError = useVoice((s) => s.error);
  const endedByUser = useVoice((s) => s.endedByUser);
  const userPartial = useVoice((s) => s.userPartial);
  const userFinal = useVoice((s) => s.userFinal);
  const userFinalAt = useVoice((s) => s.userFinalAt);
  const captionSpeaking = useVoice((s) => s.caption.speaking);
  const caption = useSpokenCaption();
  const fullCaption = useVoice((s) => s.caption.text);
  const setVoice = useVoice((s) => s.set);
  const { start, stop, setMic, setLayout, sendVoiceText, publishControl } = useVoiceSession();
  const nvcRubric = useVoice((s) => s.nvcRubric);
  const [nvcActive, setNvcActive] = useState(false);
  const [nvcLive, setNvcLive] = useState(false);
  const nvcLiveFromRef = useRef(0);
  const [nvcHelpReply, setNvcHelpReply] = useState("");
  const [nvcHelpBusy, setNvcHelpBusy] = useState(false);
  const [nvcSheetOpen, setNvcSheetOpen] = useState(false);

  const scroller = useRef<ScrollView>(null);
  const voiceScroller = useRef<ScrollView>(null);
  const livePhaseRef = useRef(livePhase);
  livePhaseRef.current = livePhase;
  const liveModeRef = useRef(liveMode);
  liveModeRef.current = liveMode;
  const standbyTranscriptRef = useRef("");
  const standbyFromRef = useRef(0);
  const standbyLineRef = useRef("");
  const liveOpeningRef = useRef("");
  const liveRecentRef = useRef<string[]>([]);
  const seenVoiceFinalsRef = useRef(0);
  const listenWantedRef = useRef(false);
  const listenGenRef = useRef(0);
  const stopListenRef = useRef<(() => void) | null>(null);

  const voiceBlocked = blocker !== "none";
  const inVoiceLayout = layout === "voice" && !voiceBlocked;
  const robotSession = robotTalk;
  const phoneIsVoice = !robotTalk || robotAudio;

  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      setAppActive(next === "active");
    });
    return () => sub.remove();
  }, []);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      void Promise.all([isRobotAudioEnabled(), isRobotTalkEnabled()]).then(([audio, talk]) => {
        setRobotAudio(audio);
        setRobotTalk(talk);
      });
      return () => setFocused(false);
    }, [])
  );

  // Hold-to-talk ends when you leave Talk. Continuous / robot-as-voice stays
  // up across other tabs, like the desktop iframe.
  useEffect(() => {
    if (focused) return;
    if (liveModeRef.current) {
      void stopLiveModeRef.current();
      return;
    }
    const conversation =
      robotSession || (micMode === "continuous" && continuousActive);
    if (conversation && phase === "live") return;
    void stop().catch(() => {});
  }, [continuousActive, focused, micMode, phase, robotSession, stop]);

  useEffect(() => {
    if (voiceBlocked) setUiLayout("chat");
  }, [voiceBlocked]);

  useEffect(() => {
    const timer = setTimeout(() => {
      scroller.current?.scrollToEnd({ animated: true });
      voiceScroller.current?.scrollToEnd({ animated: true });
    }, 60);
    return () => clearTimeout(timer);
  }, [turns.length, partial, caption, userPartial, userFinal.length, fullCaption]);

  const sendText = useMutation({
    mutationFn: async (text: string) => {
      // Prefer the live room so typed turns join the same GPT-Live / cascade
      // session as speech. HTTP is the offline / chat-only fallback.
      if (phase === "live") {
        await publishControl({ type: "text", text, memoryScope });
        return null;
      }
      const sessionId = useSession.getState().token?.sessionId;
      return sendTurn(text, { source: "text", sessionId, memoryScope });
    },
    onMutate: (text) => {
      setDraft("");
      useSession.getState().set({ state: "thinking", error: null });
      if (phase === "live") {
        const now = new Date().toISOString();
        const sessionId = useSession.getState().token?.sessionId ?? "";
        useSession.getState().applyChatReply(
          {
            sessionId,
            userTurn: {
              id: `chat-user-${now}`,
              sessionId,
              role: "user",
              text,
              ledger: "delivered",
              addendumOf: null,
              memoryIdsUsed: [],
              createdAt: now,
            },
          },
          text
        );
      }
      return { text };
    },
    onSuccess: (reply, text) => {
      if (!reply) return;
      useSession.getState().applyChatReply(reply, text);
    },
    onError: (err, _text, ctx) => {
      if (ctx?.text) setDraft(ctx.text);
      useSession.getState().set({
        state: "idle",
        error: desktopErrorMessage(err, "Couldn't send that message."),
      });
    },
  });

  const switchLayout = useCallback(
    async (next: UiLayout) => {
      if (next === layout) return;
      Haptics.selectionAsync();
      setUiLayout(next);
      if (next === "chat") {
        // Stay in the LiveKit room so typed sends reach GPT-Live / cascade.
        setContinuousActive(false);
        if (phase === "live") {
          await setLayout("chat");
        }
        return;
      }
      // voice — continuous arms the mic (desktop); hold joins quiet until PTT.
      // Robot-audio mode is always-on: this phone *is* his ears.
      if (voiceBlocked) return;
      const armMic = robotSession || micMode === "continuous";
      const enableMic = phoneIsVoice && (robotAudio || (armMic && !micMuted) || micMode === "hold");
      const joined = await start({ mic: enableMic });
      if (!joined) {
        setUiLayout("chat");
        return;
      }
      setContinuousActive(armMic);
      await publishControl({ type: "mute", muted: phoneIsVoice ? micMuted : true });
      await setLayout("voice", { mic: enableMic });
    },
    [layout, micMode, micMuted, phase, phoneIsVoice, publishControl, robotAudio, robotSession, setLayout, start, voiceBlocked]
  );

  /** Arm the mic: PTT press, or continuous Start (desktop-style open listen). */
  const openMic = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const wantMic = phoneIsVoice && (robotAudio || (micMode === "continuous" ? !micMuted : true));
    const joined = await start({ mic: wantMic });
    if (!joined) {
      setUiLayout("chat");
      return;
    }
    if (robotSession || micMode === "continuous") setContinuousActive(true);
    await publishControl({ type: "mute", muted: phoneIsVoice ? micMuted : true });
    await setLayout("voice", { mic: wantMic });
  }, [micMode, micMuted, phoneIsVoice, publishControl, robotAudio, robotSession, setLayout, start]);

  /**
   * Release PTT, or hang up.
   * Hold-to-talk only mutes (Alfred may still be speaking). Continuous / robot
   * Stop ends GPT-Live — muting alone was leaking peers and session minutes.
   */
  const returnToListeningRef = useRef<() => Promise<void>>(async () => undefined);
  const stopLiveModeRef = useRef<() => Promise<void>>(async () => undefined);

  const closeMic = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (liveModeRef.current) {
      if (livePhaseRef.current === "talking") {
        await returnToListeningRef.current();
        return;
      }
      await stopLiveModeRef.current();
      return;
    }
    if (robotSession || micMode === "continuous") {
      setContinuousActive(false);
      await stop({ endedByUser: true }).catch(() => {});
      return;
    }
    await setMic(false);
  }, [micMode, robotSession, setMic, stop]);

  const toggleMute = useCallback(async () => {
    Haptics.selectionAsync();
    const nextMuted = !micMuted;
    setMicMuted(nextMuted);
    await publishControl({ type: "mute", muted: nextMuted });
    if (continuousActive) await setMic(!nextMuted);
  }, [continuousActive, micMuted, publishControl, setMic]);

  const stopSpeaking = useCallback(async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    await publishControl({ type: "stop" });
  }, [publishControl]);

  useEffect(() => {
    if (nvcRubric) {
      setNvcActive(false);
      setNvcLive(false);
      setNvcSheetOpen(true);
    }
  }, [nvcRubric]);

  const startNvcPractice = useCallback(
    async (
      mode: "me-practice" | "coach-demo",
      heat: "mild" | "warm" | "hot",
      beginner = mode === "me-practice",
    ) => {
      await publishControl({
        type: "nvc",
        action: "start",
        mode,
        heat,
        beginner: mode === "me-practice" ? beginner : false,
        topicSource: "alfred",
      });
      setNvcActive(true);
    },
    [publishControl],
  );

  const startNvcLive = useCallback(async () => {
    const joined = await start({ mic: true });
    if (!joined) return;
    nvcLiveFromRef.current = useVoice.getState().userFinal.length;
    await publishControl({ type: "nvc", action: "start", mode: "live" });
    setNvcActive(true);
    setNvcLive(true);
  }, [publishControl, start]);

  const endNvcPractice = useCallback(async () => {
    await publishControl({ type: "nvc", action: "end" });
    setNvcActive(false);
    setNvcLive(false);
  }, [publishControl]);

  const onNvcHelp = useCallback(async (line: string) => {
    const text = line.trim();
    if (!text || nvcHelpBusy) return;
    setNvcHelpBusy(true);
    setNvcHelpReply("");
    try {
      const spoken = await speakNvcLiveHelp(text);
      setNvcHelpReply(spoken);
    } catch (err) {
      setNvcHelpReply(err instanceof Error ? err.message : "Couldn't speak a reply.");
    } finally {
      setNvcHelpBusy(false);
    }
  }, [nvcHelpBusy]);

  const onNvcPress = useCallback(() => {
    if (nvcActive) {
      void endNvcPractice();
      return;
    }
    const pickHeat = (mode: "me-practice" | "coach-demo", beginner: boolean) => {
      const run = (heat: "mild" | "warm" | "hot") => void startNvcPractice(mode, heat, beginner);
      if (Platform.OS === "ios") {
        ActionSheetIOSSafe("Heat", ["Mild", "Warm", "Hot", "Cancel"], (i) => {
          if (i === 0) run("mild");
          if (i === 1) run("warm");
          if (i === 2) run("hot");
        });
        return;
      }
      Alert.alert("Heat", undefined, [
        { text: "Mild", onPress: () => run("mild") },
        { text: "Warm", onPress: () => run("warm") },
        { text: "Hot", onPress: () => run("hot") },
        { text: "Cancel", style: "cancel" },
      ]);
    };
    const pickMePractice = () => {
      if (Platform.OS === "ios") {
        ActionSheetIOSSafe(
          "Beginner mode?",
          ["Beginner (cue OFNR)", "Standard (no mid-scene hints)", "Cancel"],
          (i) => {
            if (i === 0) pickHeat("me-practice", true);
            if (i === 1) pickHeat("me-practice", false);
          },
        );
        return;
      }
      Alert.alert("Beginner mode?", "Cue the OFNR sequence while you practice?", [
        { text: "Beginner", onPress: () => pickHeat("me-practice", true) },
        { text: "Standard", onPress: () => pickHeat("me-practice", false) },
        { text: "Cancel", style: "cancel" },
      ]);
    };
    if (Platform.OS === "ios") {
      ActionSheetIOSSafe("NVC practice", ["Me practice", "Coach demo", "Live", "Cancel"], (i) => {
        if (i === 0) pickMePractice();
        if (i === 1) pickHeat("coach-demo", false);
        if (i === 2) void startNvcLive();
      });
      return;
    }
    Alert.alert("NVC practice", undefined, [
      { text: "Me practice", onPress: pickMePractice },
      { text: "Coach demo", onPress: () => pickHeat("coach-demo", false) },
      { text: "Live", onPress: () => void startNvcLive() },
      { text: "Cancel", style: "cancel" },
    ]);
  }, [endNvcPractice, nvcActive, startNvcLive, startNvcPractice]);

  const disarmListen = useCallback(() => {
    listenGenRef.current += 1;
    listenWantedRef.current = false;
    stopListenRef.current?.();
    stopListenRef.current = null;
    abortLiveListen();
  }, []);

  const armListen = useCallback(async () => {
    const gen = ++listenGenRef.current;
    listenWantedRef.current = true;
    stopListenRef.current?.();
    const stop = await beginLiveListen((event) => {
      if (gen !== listenGenRef.current) return;
      if (!listenWantedRef.current || livePhaseRef.current !== "listening") return;
      if (event.kind === "denied") {
        listenWantedRef.current = false;
        setLiveError("Speech recognition is off, so Live mode can't listen for a wake.");
        setLiveMode(false);
        setLivePhase("off");
        return;
      }
      if (event.kind === "unavailable") {
        listenWantedRef.current = false;
        setLiveError(event.message);
        setLiveMode(false);
        setLivePhase("off");
        return;
      }
      const preview = mergeHeardTranscript(standbyTranscriptRef.current, event.text);
      standbyLineRef.current = event.text;
      setStandbyLine(event.text);
      const wake = findAlfredWake(preview, standbyFromRef.current);
      if (wake) {
        standbyFromRef.current = wake.nextIndex;
        standbyTranscriptRef.current = preview;
        void openLiveTalkRef.current(wake.prompt);
        return;
      }
      if (event.kind === "final") standbyTranscriptRef.current = preview;
    });
    if (gen !== listenGenRef.current) {
      stop();
      return;
    }
    stopListenRef.current = stop;
  }, []);

  const returnToListening = useCallback(async () => {
    if (!liveModeRef.current || livePhaseRef.current !== "talking") return;
    setLivePhase("listening");
    livePhaseRef.current = "listening";
    await stop().catch(() => undefined);
    if (!liveModeRef.current) return;
    standbyTranscriptRef.current = "";
    standbyFromRef.current = 0;
    standbyLineRef.current = "";
    setStandbyLine("");
    await armListen();
  }, [armListen, stop]);

  const stopLiveMode = useCallback(async () => {
    setLiveMode(false);
    liveModeRef.current = false;
    setLivePhase("off");
    livePhaseRef.current = "off";
    setStandbyLine("");
    disarmListen();
    await stop().catch(() => undefined);
  }, [disarmListen, stop]);
  returnToListeningRef.current = returnToListening;
  stopLiveModeRef.current = stopLiveMode;

  const openLiveTalkRef = useRef<(prompt: string) => Promise<void>>(async () => undefined);

  const openLiveTalk = useCallback(async (prompt: string) => {
    if (livePhaseRef.current !== "listening") return;
    setLivePhase("talking");
    livePhaseRef.current = "talking";
    liveOpeningRef.current = prompt;
    liveRecentRef.current = [prompt];
    seenVoiceFinalsRef.current = useVoice.getState().userFinal.length;
    const context = contextBeforeWake(
      `${standbyTranscriptRef.current} ${standbyLineRef.current}`.trim(),
      prompt,
    );
    disarmListen();
    await waitForLiveListenIdle();
    try {
      const status = await sessionStatus();
      if (status.voiceStack !== "live") {
        setLiveError("Live conversation needs the Mac running make alfred VOICE=live.");
        setLivePhase("listening");
        livePhaseRef.current = "listening";
        if (liveModeRef.current) await armListen();
        return;
      }
      const joined = await start({ mic: true });
      if (!joined || !liveModeRef.current || livePhaseRef.current !== "talking") {
        if (liveModeRef.current) {
          setLiveError(useVoice.getState().error ?? "Couldn't open the live conversation.");
          setLivePhase("listening");
          livePhaseRef.current = "listening";
          await armListen();
        }
        return;
      }
      if (useVoice.getState().voiceStack !== "live") {
        setLiveError("Live conversation needs the Mac running make alfred VOICE=live.");
        await stop().catch(() => undefined);
        setLivePhase("listening");
        livePhaseRef.current = "listening";
        await armListen();
        return;
      }
      await publishControl({ type: "layout", layout: "voice" });
      await publishControl({
        type: "text",
        text: prompt,
        speak: true,
        ...(context ? { context } : {}),
      });
      setLiveError(null);
    } catch (err) {
      setLiveError(desktopErrorMessage(err, "Couldn't open the live conversation."));
      setLivePhase("listening");
      livePhaseRef.current = "listening";
      if (liveModeRef.current) await armListen();
    }
  }, [armListen, disarmListen, publishControl, start, stop]);
  openLiveTalkRef.current = openLiveTalk;

  const toggleLiveMode = useCallback(async () => {
    Haptics.selectionAsync();
    if (liveModeRef.current) {
      await stopLiveMode();
      return;
    }
    if (phase === "live" || phase === "connecting") {
      setLiveError("Stop the conversation before turning Live listening on.");
      return;
    }
    setLiveError(null);
    standbyTranscriptRef.current = "";
    standbyFromRef.current = 0;
    setLiveMode(true);
    liveModeRef.current = true;
    setLivePhase("listening");
    livePhaseRef.current = "listening";
    await armListen();
  }, [armListen, phase, stopLiveMode]);

  useEffect(() => {
    if (livePhase !== "talking") return;
    const fresh = userFinal.slice(seenVoiceFinalsRef.current);
    if (!fresh.length) return;
    seenVoiceFinalsRef.current = userFinal.length;
    for (const line of fresh) {
      if (line.trim() === liveOpeningRef.current.trim()) continue;
      liveRecentRef.current.push(line);
      void classifyAsideSignoff(line, liveRecentRef.current.slice(-6), "talk")
        .then((result) => {
          if (result.end && livePhaseRef.current === "talking") void returnToListening();
        })
        .catch(() => undefined);
    }
  }, [livePhase, returnToListening, userFinal]);

  useEffect(() => {
    return () => {
      disarmListen();
    };
  }, [disarmListen]);

  const setMicModeAndApply = useCallback(
    (next: VoiceMicMode) => {
      if (next === micMode) return;
      Haptics.selectionAsync();
      setMicMode(next);
      if (next === "hold") {
        setContinuousActive(false);
        setMicMuted(false);
        void publishControl({ type: "mute", muted: false });
        if (phase === "live" && layout === "voice") void setMic(false);
        return;
      }
      // Continuous: arm like desktop when already in a live voice session.
      if (phase === "live" && layout === "voice") {
        setContinuousActive(true);
        void setMic(!micMuted);
      }
    },
    [layout, micMode, micMuted, phase, publishControl, setMic]
  );

  useEffect(() => {
    if (phase !== "live") {
      setContinuousActive(false);
    }
  }, [phase]);

  // Pocket / lock-screen: keep the room up while a conversation is active.
  useEffect(() => {
    const keep =
      phase === "live" &&
      (robotSession || liveMode || (micMode === "continuous" && continuousActive));
    setVoice({ keepAliveInBackground: keep });
  }, [continuousActive, liveMode, micMode, phase, robotSession, setVoice]);

  // Hold-to-talk must not park forever in the SFU with mic off.
  useEffect(() => {
    if (phase !== "live") return;
    if (robotSession) return;
    if (micMode === "continuous" && continuousActive) return;
    if (micEnabled) return;
    const timer = setTimeout(() => {
      void stop().catch(() => {});
    }, HOLD_IDLE_DISCONNECT_MS);
    return () => clearTimeout(timer);
  }, [continuousActive, micEnabled, micMode, phase, robotSession, stop]);

  // Robot-as-voice: opening Talk starts a conversation unless they just hung up.
  useEffect(() => {
    if (!focused || !robotSession || voiceBlocked || layout !== "voice") return;
    if (endedByUser) return;
    if (phase !== "idle") return;
    void start({ mic: phoneIsVoice }).then((ok) => {
      if (ok) setContinuousActive(true);
    });
  }, [endedByUser, focused, layout, phase, phoneIsVoice, robotSession, start, voiceBlocked]);

  // CallKit arming lives in VoiceSessionHost (keeps working across tabs / lock).
  // Talk only wires End / Mute from the system call UI.
  useEffect(() => {
    setCallServiceHandlers({
      onEnd: () => {
        // CallKit "End" must leave LiveKit, not just mute — otherwise the peer
        // stays billed while the UI looks idle.
        setContinuousActive(false);
        void stop({ endedByUser: true }).catch(() => {});
        void stopCallService();
      },
      onMute: (muted) => {
        setMicMuted((prev) => (prev === muted ? prev : muted));
        void publishControl({ type: "mute", muted });
        if (continuousActive) void setMic(!muted);
      },
    });
    return () => setCallServiceHandlers({});
  }, [continuousActive, publishControl, setMic, stop]);

  useEffect(() => {
    setCallServiceMuted(micMuted);
  }, [micMuted]);

  const connecting = phase === "connecting";
  const busy = connecting || state === "thinking";
  const notice = voiceError ?? (voiceBlocked ? BLOCKER_MESSAGE[blocker] : null);

  return (
    <Backdrop>
      <View
        testID="talk-screen"
        style={{
          flex: 1,
          paddingHorizontal: 16,
          paddingTop: insets.top + 6,
          paddingBottom: 4,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <ConnectionPill
            mode={mode}
            busy={discovering}
            onPress={() => rediscover().catch(() => {})}
          />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Pressable
              testID="history-toggle"
              accessibilityLabel="Conversation history"
              disabled={!connected}
              onPress={() => {
                Haptics.selectionAsync();
                setHistoryOpen(true);
              }}
              style={{
                width: 40,
                height: 40,
                borderRadius: 20,
                borderWidth: 1,
                borderColor: "rgba(216,165,74,0.35)",
                alignItems: "center",
                justifyContent: "center",
                opacity: connected ? 1 : 0.35,
              }}
            >
              <History color={BRASS} size={18} />
            </Pressable>
            <Pressable
              testID="live-mode-toggle"
              accessibilityLabel={liveMode ? "Turn off Live conversation" : "Turn on Live conversation"}
              accessibilityState={{ selected: liveMode }}
              onPress={() => void toggleLiveMode()}
              style={{
                height: 40,
                paddingHorizontal: 12,
                borderRadius: 20,
                borderWidth: 1,
                borderColor: liveMode ? "#E2574C" : "rgba(216,165,74,0.35)",
                backgroundColor: liveMode ? "rgba(226,87,76,0.18)" : "transparent",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <Text style={{ color: liveMode ? "#E2574C" : BRASS, fontSize: 12, fontWeight: "700", letterSpacing: 0.8 }}>
                LIVE
              </Text>
            </Pressable>
            <LayoutToggle
              layout={inVoiceLayout ? "voice" : "chat"}
              disabled={sessionUnavailable}
              voiceDisabled={voiceBlocked}
              onVoice={() => void switchLayout("voice")}
              onChat={() => void switchLayout("chat")}
            />
          </View>
        </View>

        <Sheet
          visible={historyOpen}
          onClose={() => setHistoryOpen(false)}
          title="History"
          testID="history-sheet"
        >
          <HistoryPanel
            items={history.data?.conversations ?? []}
            activeId={history.data?.activeId ?? null}
            loading={history.isLoading}
            error={history.isError ? desktopErrorMessage(history.error, "Couldn't load history.") : null}
            busy={resumeConversation.isPending || newConversation.isPending}
            onNew={() => newConversation.mutate()}
            onSelect={(id) => resumeConversation.mutate(id)}
          />
        </Sheet>

        {robotSession ? (
          <View style={{ marginBottom: 8 }}>
            <Notice tone="info" testID="robot-audio-banner">
              {phoneIsVoice
                ? "This iPhone is AlfredBot's microphone and speaker."
                : "AlfredBot is listening and speaking. This phone is the remote."}
            </Notice>
          </View>
        ) : null}

        {connected && (dailyBrief.data?.display?.sections?.length ?? 0) > 0 ? (
          <Pressable
            testID="talk-brief-chip"
            onPress={() => {
              Haptics.selectionAsync();
              setBriefOpen(true);
            }}
            style={{
              marginBottom: 8,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: "rgba(216,165,74,0.35)",
              backgroundColor: "rgba(216,165,74,0.08)",
              paddingHorizontal: 12,
              paddingVertical: 10,
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
            }}
          >
            <Sunrise color={BRASS} size={16} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: "#D8A54A", fontSize: 12, letterSpacing: 0.6 }}>
                TODAY’S BRIEF
              </Text>
              <Text style={{ color: "#C7CCD6", fontSize: 13, marginTop: 2 }} numberOfLines={1}>
                {dailyBrief.data?.display?.when ||
                  dailyBrief.data?.briefing?.greeting ||
                  "Open today’s Daily Brief"}
              </Text>
            </View>
          </Pressable>
        ) : null}

        <Sheet
          visible={briefOpen}
          onClose={() => setBriefOpen(false)}
          title="Today’s brief"
          testID="talk-brief-sheet"
        >
          <TalkBriefPanel
            sections={dailyBrief.data?.display?.sections ?? []}
            onOpenBriefTab={() => {
              setBriefOpen(false);
              router.push("/(tabs)/brief");
            }}
          />
        </Sheet>

        <Sheet
          visible={nvcSheetOpen && Boolean(nvcRubric)}
          onClose={() => setNvcSheetOpen(false)}
          title="NVC feedback"
          testID="talk-nvc-sheet"
        >
          {nvcRubric ? <NvcRubricPanel display={nvcRubric} /> : null}
        </Sheet>

        {liveMode ? (
          <View style={{ marginBottom: 8 }}>
            <Text style={{ color: livePhase === "talking" ? BRASS : "#C7CCD6", fontSize: 13 }}>
              {livePhase === "talking"
                ? "Talking with Alfred. Say when you’re done and it goes back to listening."
                : standbyLine
                  ? "Listening…"
                  : "Listening. Say Hey Alfred, Hello Alfred, or Good morning Alfred."}
            </Text>
            {standbyLine ? (
              <Text style={{ color: "#8D939E", fontSize: 15, marginTop: 4 }}>{standbyLine}</Text>
            ) : null}
          </View>
        ) : null}
        {liveError ? (
          <View style={{ marginBottom: 8 }}>
            <Notice tone="error">{liveError}</Notice>
          </View>
        ) : null}

        {inVoiceLayout ? (
          <VoiceStage
            waveCollapsed={waveCollapsed}
            onToggleWave={() => setWaveCollapsed((v) => !v)}
            track={appActive ? agentAudioTrack : null}
            speaking={captionSpeaking}
            userPartial={userPartial}
            userFinal={userFinal}
            caption={caption}
            fullCaption={fullCaption}
            connecting={connecting}
            scrollerRef={voiceScroller}
            micMode={micMode}
            onSelectMicMode={setMicModeAndApply}
            conversation={liveMode || robotSession || micMode === "continuous"}
            micEnabled={micEnabled}
            continuousActive={liveMode ? livePhase !== "off" : continuousActive}
            micMuted={micMuted}
            busy={connecting}
            sessionUnavailable={sessionUnavailable}
            onStart={() => void openMic()}
            onStop={() => void closeMic()}
            onToggleMute={() => void toggleMute()}
            onStopSpeaking={() => void stopSpeaking()}
            nvcActive={nvcActive}
            nvcLive={nvcLive}
            onNvcPress={onNvcPress}
            nvcLines={groupSpeakerTurns(
              userFinal.slice(nvcLiveFromRef.current).map((text, index) => ({
                text,
                atMs: userFinalAt[nvcLiveFromRef.current + index] ?? 0,
              })),
            )}
            nvcHelpReply={nvcHelpReply}
            nvcHelpBusy={nvcHelpBusy}
            onNvcHelp={(line) => void onNvcHelp(line)}
          />
        ) : (
          <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }} keyboardVerticalOffset={8}>
            <ChatStage
              turns={turns}
              partial={partial}
              caption={caption}
              userPartial={userPartial}
              busy={busy}
              connecting={connecting}
              scrollerRef={scroller}
              draft={draft}
              setDraft={setDraft}
              sendPending={sendText.isPending}
              sessionUnavailable={sessionUnavailable}
              onSend={() => draft.trim() && sendText.mutate(draft.trim())}
            />
          </KeyboardAvoidingView>
        )}

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: 8, paddingVertical: 8 }}
          testID="memory-scope-bar"
        >
          {[
            { label: "Global", scope: { mode: "global" as const } },
            { label: "None", scope: { mode: "none" as const } },
            ...memoryProjects.map((project) => ({
              label: project.name,
              scope: { projectId: project.id },
            })),
          ].map((choice) => {
            const selected = choice.scope.projectId
              ? memoryScope.projectId === choice.scope.projectId
              : !memoryScope.projectId && memoryScope.mode === choice.scope.mode;
            return (
              <Pressable
                key={choice.label}
                onPress={() => {
                  setMemoryScope(choice.scope);
                  void publishControl({ type: "memory-scope", memoryScope: choice.scope });
                }}
                style={{
                  borderWidth: 1,
                  borderColor: selected ? BRASS : "#2A2E36",
                  borderRadius: 999,
                  paddingHorizontal: 12,
                  paddingVertical: 6,
                }}
              >
                <Text style={{ color: selected ? BRASS : "#8D939E", fontSize: 13 }}>{choice.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {sessionError ? (
          <Notice tone={sessionUnavailable ? "info" : "error"} testID="session-error">
            {sessionError}
          </Notice>
        ) : null}
        {notice ? (
          <Notice tone={voiceError ? "error" : "info"} testID="voice-notice">
            {notice}
          </Notice>
        ) : null}
        {phase === "live" && !agentPresent ? (
          <Notice tone="info" testID="agent-hint">
            {voiceStack === "live"
              ? "Waiting for Alfred to join…"
              : agentHint ?? "Waiting for Alfred…"}
          </Notice>
        ) : null}
      </View>
    </Backdrop>
  );
}

function LayoutToggle({
  layout,
  disabled,
  voiceDisabled,
  onVoice,
  onChat,
}: {
  layout: UiLayout;
  disabled: boolean;
  voiceDisabled: boolean;
  onVoice: () => void;
  onChat: () => void;
}) {
  return (
    <View
      testID="layout-toggle"
      className="flex-row overflow-hidden rounded-full border border-line bg-ink-700"
    >
      <Pressable
        testID="layout-voice"
        disabled={disabled || voiceDisabled}
        onPress={onVoice}
        className={cn(
          "flex-row items-center space-x-1.5 px-3 py-1.5",
          layout === "voice" ? "bg-ink-500" : "active:opacity-70",
          (disabled || voiceDisabled) && "opacity-40"
        )}
      >
        <Radio color={layout === "voice" ? BRASS : "#8D939E"} size={13} />
        <Text className={cn("text-xs", layout === "voice" ? "text-bone" : "text-muted")}>
          Voice
        </Text>
      </Pressable>
      <Pressable
        testID="layout-chat"
        disabled={disabled}
        onPress={onChat}
        className={cn(
          "flex-row items-center space-x-1.5 px-3 py-1.5",
          layout === "chat" ? "bg-ink-500" : "active:opacity-70",
          disabled && "opacity-40"
        )}
      >
        <Keyboard color={layout === "chat" ? BRASS : "#8D939E"} size={13} />
        <Text className={cn("text-xs", layout === "chat" ? "text-bone" : "text-muted")}>
          Text
        </Text>
      </Pressable>
    </View>
  );
}

function VoiceStage({
  waveCollapsed,
  onToggleWave,
  track,
  speaking,
  userPartial,
  userFinal,
  nvcLines,
  caption,
  fullCaption,
  connecting,
  scrollerRef,
  micMode,
  onSelectMicMode,
  conversation,
  micEnabled,
  continuousActive,
  micMuted,
  busy,
  sessionUnavailable,
  onStart,
  onStop,
  onToggleMute,
  onStopSpeaking,
  nvcActive,
  nvcLive,
  nvcHelpReply,
  nvcHelpBusy,
  onNvcPress,
  onNvcHelp,
}: {
  waveCollapsed: boolean;
  onToggleWave: () => void;
  track: ReturnType<typeof useVoice.getState>["agentAudioTrack"];
  speaking: boolean;
  userPartial: string | null;
  userFinal: string[];
  nvcLines: string[];
  caption: string;
  fullCaption: string;
  connecting: boolean;
  scrollerRef: RefObject<ScrollView | null>;
  micMode: VoiceMicMode;
  onSelectMicMode: (mode: VoiceMicMode) => void;
  conversation: boolean;
  micEnabled: boolean;
  continuousActive: boolean;
  micMuted: boolean;
  busy: boolean;
  sessionUnavailable: boolean;
  onStart: () => void;
  onStop: () => void;
  onToggleMute: () => void;
  onStopSpeaking: () => void;
  nvcActive: boolean;
  nvcLive: boolean;
  nvcHelpReply: string;
  nvcHelpBusy: boolean;
  onNvcPress: () => void;
  onNvcHelp: (line: string) => void;
}) {
  const ghost = fullCaption.length > caption.length ? fullCaption.slice(caption.length) : "";
  const hasTranscript = nvcLive
    ? Boolean(nvcLines.length || userPartial || caption || ghost)
    : Boolean(caption || ghost || userFinal.length || userPartial);
  const latestUser = userPartial ?? (userFinal.length ? userFinal[userFinal.length - 1] : null);
  const orbListening = conversation ? continuousActive : micEnabled;

  return (
    <View style={{ flex: 1 }} testID="voice-stage">
      {nvcLive ? null : (
      <AgentWaveform
        track={track}
        collapsed={waveCollapsed}
        onToggleCollapsed={onToggleWave}
      />
      )}

      <View
        style={{
          marginTop: 8,
          flex: 1,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: "#2E343D",
          backgroundColor: "#111317",
          overflow: "hidden",
        }}
      >
        <ScrollView
          ref={scrollerRef}
          testID="voice-response-scroll"
          style={{ flex: 1 }}
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: hasTranscript ? "flex-end" : "flex-start",
            paddingHorizontal: 14,
            paddingTop: 12,
            paddingBottom: nvcLive ? 108 : 80,
          }}
          showsVerticalScrollIndicator
        >
          {!hasTranscript ? (
            <Text
              style={{
                fontFamily: "InstrumentSerif_400Regular",
                fontSize: 26,
                lineHeight: 34,
                color: "#F4F1EA",
              }}
            >
              {nvcLive
                ? "Listening. Tap Help beside the line you want an answer for."
                : "I'm listening, whenever you are."}
            </Text>
          ) : null}

          {nvcLive && nvcLines.length ? (
            <View testID="nvc-live-transcript" style={{ gap: 16, marginBottom: 16 }}>
              {nvcLines.map((line, index) => (
                <View
                  key={`${index}-${line.slice(0, 32)}`}
                  style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}
                >
                  <Text
                    style={{
                      flex: 1,
                      fontSize: 20,
                      lineHeight: 28,
                      color: "#F4F1EA",
                    }}
                  >
                    {line}
                  </Text>
                  <Pressable
                    testID={`nvc-help-${index}`}
                    onPress={() => onNvcHelp(line)}
                    accessibilityLabel={`Help with: ${line}`}
                    hitSlop={6}
                    disabled={nvcHelpBusy}
                    style={{
                      marginTop: 2,
                      paddingHorizontal: 12,
                      paddingVertical: 8,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: BRASS,
                      backgroundColor: "rgba(216,165,74,0.16)",
                      opacity: nvcHelpBusy ? 0.45 : 1,
                    }}
                  >
                    <Text style={{ color: BRASS, fontSize: 13, fontWeight: "700" }}>Help</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}

          {nvcLive && (nvcHelpBusy || nvcHelpReply) ? (
            <Text
              testID="nvc-help-reply"
              style={{
                marginBottom: 16,
                fontSize: 18,
                lineHeight: 26,
                color: BRASS,
              }}
            >
              {nvcHelpBusy ? "Writing a reply…" : nvcHelpReply}
            </Text>
          ) : null}

          {nvcLive && userPartial ? (
            <Text
              testID="voice-user-partial"
              style={{
                marginBottom: 12,
                textAlign: "right",
                fontSize: 16,
                lineHeight: 24,
                color: "#8D939E",
              }}
            >
              {userPartial}
            </Text>
          ) : null}

          {!nvcLive && latestUser ? (
            <Text
              testID="voice-user-partial"
              style={{
                marginBottom: 12,
                textAlign: "right",
                fontSize: 16,
                lineHeight: 24,
                color: "#D8A54A",
              }}
            >
              {latestUser}
            </Text>
          ) : null}

          {caption || ghost ? (
            <View testID="voice-caption">
              {caption ? <AlfredMarkdown>{caption}</AlfredMarkdown> : null}
              {ghost ? (
                <Text
                  style={{
                    fontFamily: "InstrumentSerif_400Regular",
                    fontSize: 20,
                    lineHeight: 30,
                    color: "#8D939E",
                  }}
                >
                  {stripMarkdown(ghost)}
                </Text>
              ) : null}
              {speaking ? <Text style={{ color: BRASS }}>▍</Text> : null}
            </View>
          ) : null}

          {connecting ? (
            <Text style={{ marginTop: 12, fontSize: 15, fontStyle: "italic", color: "#8D939E" }}>
              Opening the line…
            </Text>
          ) : null}
        </ScrollView>

        {sessionUnavailable ? null : (
          <View
            pointerEvents="box-none"
            style={{
              position: "absolute",
              left: 12,
              right: 12,
              bottom: 10,
              height: CONTROL_SIZE,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <MicModeToggle mode={micMode} onSelect={onSelectMicMode} />

            <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}>
              <ControlChip
                testID="stop-speaking"
                active={speaking}
                onPress={onStopSpeaking}
                accessibilityLabel="Shhh — stop Alfred speaking"
                icon={<VoiceIcon source={ICONS.shhh} size={40} opacity={speaking ? 1 : 0.9} />}
              />
              {conversation && continuousActive ? (
                <ControlChip
                  testID="mute-mic"
                  active={micMuted}
                  onPress={onToggleMute}
                  accessibilityLabel={micMuted ? "Unmute microphone" : "Mute microphone"}
                  icon={<VoiceIcon source={ICONS.micMute} size={40} opacity={micMuted ? 1 : 0.9} />}
                />
              ) : null}
              <ControlChip
                testID="nvc-practice"
                active={nvcActive}
                onPress={onNvcPress}
                accessibilityLabel={nvcActive ? "End NVC practice" : "Start NVC practice"}
                icon={
                  <Text style={{ color: nvcActive ? BRASS : "#C7CCD6", fontSize: 11, fontWeight: "700" }}>
                    NVC
                  </Text>
                }
              />
            </View>

            <MicOrb
              listening={orbListening}
              busy={busy}
              continuous={conversation}
              onStart={onStart}
              onStop={onStop}
            />
          </View>
        )}
      </View>
    </View>
  );
}

function ChatStage({
  turns,
  partial,
  caption,
  userPartial,
  busy,
  connecting,
  scrollerRef,
  draft,
  setDraft,
  sendPending,
  sessionUnavailable,
  onSend,
}: {
  turns: ConversationTurn[];
  partial: string | null;
  caption: string;
  userPartial: string | null;
  busy: boolean;
  connecting: boolean;
  scrollerRef: RefObject<ScrollView | null>;
  draft: string;
  setDraft: (v: string) => void;
  sendPending: boolean;
  sessionUnavailable: boolean;
  onSend: () => void;
}) {
  return (
    <View className="mt-4 flex-1" testID="chat-stage">
      <ScrollView
        ref={scrollerRef}
        testID="captions-scroll"
        className="flex-1"
        contentContainerStyle={{ paddingBottom: 24 }}
        showsVerticalScrollIndicator={false}
      >
        {turns.length === 0 && !partial && !caption && !userPartial ? (
          <Animated.View entering={FadeIn.delay(200)} className="mt-16">
            <Display className="text-5xl">
              I'm listening,{"\n"}whenever you are.
            </Display>
            <Text className="mt-4 text-base leading-[22px] text-faint">
              Tell me something to remember, or ask what I already know.
            </Text>
          </Animated.View>
        ) : null}

        {turns.map((turn) => (
          <Caption key={turn.id} turn={turn} />
        ))}

        {partial ? (
          <Animated.View entering={FadeIn} className="mt-4 self-end" testID="partial-caption">
            <Text className="text-right text-lg leading-6 text-muted">{partial}</Text>
          </Animated.View>
        ) : null}

        {userPartial ? (
          <Animated.View entering={FadeIn} className="mt-4 self-end" testID="voice-user-partial">
            <Text className="text-right text-lg leading-6 text-muted">{userPartial}</Text>
          </Animated.View>
        ) : null}

        {caption ? (
          <Animated.View entering={FadeIn} className="mt-5" testID="voice-caption">
            <AlfredMarkdown large>{caption}</AlfredMarkdown>
          </Animated.View>
        ) : null}

        {busy ? (
          <Animated.View entering={FadeIn} className="mt-4" testID="thinking-indicator">
            <Text className="text-sm italic text-faint">
              {connecting ? "Opening the line…" : "Alfred is thinking…"}
            </Text>
          </Animated.View>
        ) : null}
      </ScrollView>

      {sessionUnavailable ? null : (
        <View className="mt-3 flex-row items-end space-x-2" testID="text-input-row">
          <TextInput
            testID="talk-text-input"
            value={draft}
            onChangeText={setDraft}
            placeholder="Say something to Alfred"
            placeholderTextColor="#5F656F"
            multiline
            className="max-h-32 min-h-[52px] flex-1 rounded-2xl border border-line bg-ink-700 px-4 py-3.5 text-base text-bone"
            onSubmitEditing={onSend}
          />
          <Pressable
            testID="send-text"
            disabled={!draft.trim() || sendPending}
            onPress={onSend}
            className={cn(
              "h-[52px] w-[52px] items-center justify-center rounded-2xl active:opacity-70",
              draft.trim() ? "bg-brass" : "bg-ink-600"
            )}
          >
            <Send color={draft.trim() ? "#0A0B0D" : "#5F656F"} size={19} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

function Caption({ turn }: { turn: ConversationTurn }) {
  const isUser = turn.role === "user";
  const superseded = turn.ledger === "superseded";
  const cancelled = turn.ledger === "cancelled";

  return (
    <Animated.View
      entering={FadeInDown.duration(220)}
      testID={`caption-${turn.role}-${turn.ledger}`}
      className={cn("mt-5", isUser ? "items-end" : "items-start")}
    >
      {isUser ? (
        <Text
          className={cn(
            "text-right text-lg leading-6 text-bone",
            (superseded || cancelled) && "text-faint line-through"
          )}
        >
          {turn.text}
        </Text>
      ) : (
        <View className={cn((superseded || cancelled) && "opacity-50")}>
          <AlfredMarkdown large incomplete={false}>
            {turn.text}
          </AlfredMarkdown>
        </View>
      )}
      {superseded ? (
        <Text className="mt-1 text-xs text-warn">Replaced by a later answer</Text>
      ) : null}
      {turn.addendumOf ? (
        <Text className="mt-1 text-xs text-brass">Following up on the previous answer</Text>
      ) : null}
      {turn.memoryIdsUsed.length > 0 ? (
        <Text className="mt-1 text-xs text-faint">
          From {turn.memoryIdsUsed.length} thing{turn.memoryIdsUsed.length === 1 ? "" : "s"} I
          remember
        </Text>
      ) : null}
    </Animated.View>
  );
}

function NvcRubricPanel({ display }: { display: NvcRubricDisplay }) {
  return (
    <View testID="talk-nvc-panel" className="pb-4">
      <Text className="text-xs uppercase text-faint" style={{ letterSpacing: 1.2 }}>
        {display.when.slice(0, 10)} · {display.mode} · {display.heat}
      </Text>
      <Text className="mt-2 text-sm leading-5 text-bone">{display.summary}</Text>
      <Text className="mt-3 text-xs uppercase text-faint">Overall {display.overall}/5</Text>
      <View className="mt-3 space-y-3">
        {display.scores
          .filter((score) => score.id !== "overall")
          .map((score) => (
            <View key={score.id}>
              <Text className="text-sm text-brass">
                {score.label} — {score.score}/5
              </Text>
              <Text className="mt-1 text-sm leading-5 text-bone">{score.note}</Text>
            </View>
          ))}
      </View>
      <Pressable
        className="mt-5 items-center rounded-xl border border-brass/40 px-4 py-3 active:opacity-70"
        onPress={() => void shareNvcFeedback(display)}
      >
        <Text className="text-sm text-brass">Download / Share</Text>
      </Pressable>
    </View>
  );
}

function TalkBriefPanel({
  sections,
  onOpenBriefTab,
}: {
  sections: BriefingDisplaySection[];
  onOpenBriefTab: () => void;
}) {
  return (
    <View testID="talk-brief-panel" className="pb-4">
      {sections.map((section) => (
        <View key={section.id} className="mb-4">
          <Text className="text-xs uppercase text-faint" style={{ letterSpacing: 1.2 }}>
            {section.title || section.id}
          </Text>
          <View className="mt-2 space-y-1.5">
            {section.lines.map((line, i) =>
              line.newsUrl ? (
                <Pressable
                  key={`${section.id}-${i}`}
                  onPress={() => Linking.openURL(line.newsUrl!)}
                  className="active:opacity-70"
                >
                  <Text className="text-sm leading-5 text-brass">{line.text}</Text>
                </Pressable>
              ) : (
                <Text key={`${section.id}-${i}`} className="text-sm leading-5 text-bone">
                  {line.text}
                </Text>
              )
            )}
          </View>
        </View>
      ))}
      <Pressable
        testID="talk-open-brief-tab"
        onPress={onOpenBriefTab}
        className="mt-2 items-center rounded-full border border-brass/40 bg-brass/10 px-4 py-3 active:opacity-70"
      >
        <Text className="text-sm text-brass">Open Brief tab</Text>
      </Pressable>
    </View>
  );
}

function HistoryPanel({
  items,
  activeId,
  loading,
  error,
  busy,
  onNew,
  onSelect,
}: {
  items: ConversationSummary[];
  activeId: string | null;
  loading: boolean;
  error: string | null;
  busy: boolean;
  onNew: () => void;
  onSelect: (id: string) => void;
}) {
  return (
    <View testID="history-panel">
      <Pressable
        testID="history-new"
        disabled={busy}
        onPress={onNew}
        className="mb-4 flex-row items-center justify-center space-x-2 rounded-full border border-brass/40 bg-brass/10 px-4 py-3 active:opacity-70"
      >
        <Plus color={BRASS} size={16} />
        <Text className="text-sm text-brass">New chat</Text>
      </Pressable>

      {loading ? <Text className="text-sm text-muted">Loading…</Text> : null}
      {error ? (
        <Text className="text-sm text-warn" testID="history-error">
          {error}
        </Text>
      ) : null}
      {!loading && !error && items.length === 0 ? (
        <Text className="text-sm text-muted" testID="history-empty">
          No conversations yet. Talk or type and they’ll show up here.
        </Text>
      ) : null}

      <View className="space-y-2">
        {items.map((item) => {
          const active = item.id === activeId;
          return (
            <Pressable
              key={item.id}
              testID={`history-item-${item.id}`}
              disabled={busy}
              onPress={() => onSelect(item.id)}
              className={cn(
                "rounded-2xl border px-4 py-3 active:opacity-70",
                active ? "border-brass/50 bg-brass/10" : "border-line bg-ink-700"
              )}
            >
              <Text className="text-base text-bone" numberOfLines={1}>
                {item.title || "Conversation"}
              </Text>
              <Text className="mt-1 text-xs text-faint">
                {item.modality}
                {item.messageCount ? ` · ${item.messageCount} messages` : ""}
                {item.updatedAt
                  ? ` · ${new Date(item.updatedAt).toLocaleString(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}`
                  : ""}
              </Text>
              {item.preview ? (
                <Text className="mt-1.5 text-sm text-muted" numberOfLines={2}>
                  {item.preview}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function ControlChip({
  testID,
  active,
  onPress,
  icon,
  accessibilityLabel,
}: {
  testID: string;
  active?: boolean;
  onPress: () => void;
  icon: ReactNode;
  accessibilityLabel: string;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      hitSlop={6}
      style={{
        height: CONTROL_SIZE,
        width: CONTROL_SIZE,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 14,
        borderWidth: 1,
        borderColor: active ? "#E2574C" : "#2A2E36",
        backgroundColor: active ? "rgba(226,87,76,0.14)" : "#14161A",
      }}
    >
      {icon}
    </Pressable>
  );
}

function MicModeToggle({
  mode,
  onSelect,
}: {
  mode: VoiceMicMode;
  onSelect: (mode: VoiceMicMode) => void;
}) {
  return (
    <View
      testID="toggle-mic-mode"
      style={{
        height: CONTROL_SIZE,
        borderWidth: 1,
        borderColor: "#2A2E36",
        borderRadius: 14,
        backgroundColor: "#14161A",
        padding: 4,
        flexDirection: "row",
        alignItems: "center",
        gap: 2,
      }}
    >
      {(["hold", "continuous"] as const).map((option) => {
        const active = mode === option;
        return (
          <Pressable
            key={option}
            testID={`mic-mode-${option}`}
            onPress={() => onSelect(option)}
            accessibilityLabel={option === "hold" ? "Hold to talk" : "Continuous conversation"}
            hitSlop={4}
            style={{
              height: CONTROL_SIZE - 8,
              width: CONTROL_SIZE - 8,
              borderRadius: 10,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: active ? "#1F232B" : "transparent",
            }}
          >
            <VoiceIcon
              source={option === "hold" ? ICONS.hold : ICONS.continuous}
              size={30}
              opacity={active ? 1 : 0.55}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

function MicOrb({
  listening,
  busy,
  continuous,
  onStart,
  onStop,
}: {
  listening: boolean;
  busy: boolean;
  continuous: boolean;
  onStart: () => void;
  onStop: () => void;
}) {
  const pulse = useSharedValue(1);

  useEffect(() => {
    pulse.value = listening
      ? withRepeat(withTiming(1.08, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true)
      : withTiming(1, { duration: 250 });
  }, [listening, pulse]);

  const halo = useAnimatedStyle(() => ({
    transform: [{ scale: pulse.value }],
    opacity: listening ? 0.35 : 0.15,
  }));

  return (
    <View style={{ height: CONTROL_SIZE, width: CONTROL_SIZE, alignItems: "center", justifyContent: "center" }}>
      <Animated.View
        style={[
          halo,
          {
            position: "absolute",
            height: CONTROL_SIZE,
            width: CONTROL_SIZE,
            borderRadius: CONTROL_SIZE / 2,
            backgroundColor: listening ? "#E2574C" : BRASS,
          },
        ]}
      />
      <Pressable
        testID="mic-orb"
        accessibilityLabel={listening ? "End conversation" : "Start conversation"}
        disabled={busy}
        onPressIn={continuous ? undefined : onStart}
        onPressOut={continuous ? undefined : onStop}
        onPress={continuous ? (listening ? onStop : onStart) : undefined}
        style={{
          height: CONTROL_SIZE,
          width: CONTROL_SIZE,
          borderRadius: CONTROL_SIZE / 2,
          borderWidth: 2,
          borderColor: listening ? "#E2574C" : BRASS,
          backgroundColor: listening ? "rgba(226,87,76,0.22)" : "rgba(216,165,74,0.2)",
          alignItems: "center",
          justifyContent: "center",
          opacity: busy ? 0.4 : 1,
        }}
      >
        <VoiceIcon
          source={listening ? ICONS.stop : ICONS.micStart}
          size={40}
          opacity={1}
        />
      </Pressable>
    </View>
  );
}
