import {
  Room,
  RoomEvent,
  Track,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RemoteParticipant,
} from "livekit-client";
import { BriefingHud, parseBriefingDisplay } from "./briefing-hud.js";
import { CaptionHud, parseCaptionPayload } from "./captions.js";
import { NvcHud, parseNvcRubricDisplay } from "./nvc-hud.js";
import { UserTranscriptHud, parseUserTranscriptPayload } from "./user-transcript.js";
import { LiveWaveform } from "./waveform.js";
import { fillChatModelSelect, persistChatModel } from "./chat-model-select.js";
import { publishControl, type UiLayout } from "./control.js";
import { filesFromDataTransfer, ingestModeForFilename } from "./ingest-drop.js";
import { contextBeforeWake, findAlfredWake } from "./live-standby.js";
import { TranscriptThread } from "./transcript.js";
import { Composer } from "./composer.js";
import { HistoryDrawer } from "./history-drawer.js";
import { ProjectSidebar } from "./project-sidebar.js";
import { groupSpeakerTurns, nvcLiveHelpPrompt } from "./nvc-live-groups.js";
import { isEmbedded, navigateShell, postShellState, SHELL_CHANNEL } from "./shell-bridge.js";
import {
  ensureSpeechEngineAudible,
  forceSpeechEngineEchoMute,
  hushSpeechEngine,
  interruptSpeechEnginePlayback,
  noteSpeechEngineStillTalking,
  noteSpeechEngineUserTurn,
  releaseSpeechEngineHush,
  speechEngineNextReply,
  setSpeechEngineMicMuted,
  setSpeechEngineUserMuted,
  speechEngineHushed,
  speechEngineOutputTrack,
  speechEngineRunning,
  startSpeechEngineSession,
  stopSpeechEngineSession,
  submitSpeechEngineText,
} from "./speech-engine-session.js";

const statusEl = document.querySelector<HTMLElement>("#status")!;
const linkDot = document.querySelector<HTMLElement>("#link-dot")!;
const metaEl = document.querySelector<HTMLElement>("#meta")!;
const levelTag = document.querySelector<HTMLElement>("#level-tag")!;
const remoteAudioEl = document.querySelector<HTMLElement>("#remote-audio")!;
const connectBtn = document.querySelector<HTMLButtonElement>("#connect")!;
const shhhBtn = document.querySelector<HTMLButtonElement>("#shhh")!;
const muteBtn = document.querySelector<HTMLButtonElement>("#mute")!;
const nvcBtn = document.querySelector<HTMLButtonElement>("#nvc-practice")!;
const nvcDialog = document.querySelector<HTMLDialogElement>("#nvc-dialog")!;
const nvcForm = document.querySelector<HTMLFormElement>("#nvc-form")!;
const nvcMode = document.querySelector<HTMLSelectElement>("#nvc-mode")!;
const nvcHeat = document.querySelector<HTMLSelectElement>("#nvc-heat")!;
const nvcBeginner = document.querySelector<HTMLInputElement>("#nvc-beginner")!;
const nvcTopic = document.querySelector<HTMLInputElement>("#nvc-topic")!;
const layoutToggle = document.querySelector<HTMLButtonElement>("#layout-toggle")!;
const liveModeBtn = document.querySelector<HTMLButtonElement>("#live-mode")!;
const researchLight = document.querySelector<HTMLElement>("#research-light")!;
const ingestNotice = document.querySelector<HTMLElement>("#ingest-notice")!;
const ingestNoticeStatus = document.querySelector<HTMLElement>("#ingest-notice-status")!;
const ingestNoticeResult = document.querySelector<HTMLElement>("#ingest-notice-result")!;
const waveCanvas = document.querySelector<HTMLCanvasElement>("#wave")!;

const INTERFACE_KEY = "alfred.interface";
const APPEARANCE_KEY = "alfred.appearance";
const activityFeed = document.querySelector<HTMLOListElement>("#activity-feed");
const memoryGraphFrame = document.querySelector<HTMLIFrameElement>("#memory-graph-frame");

function pushActivity(text: string, memory?: { label: string; kind: "search" | "add" }): void {
  if (!activityFeed) return;
  const line = text.trim();
  if (!line) return;
  for (const item of activityFeed.querySelectorAll(".current")) item.classList.remove("current");
  const li = document.createElement("li");
  li.className = "current";
  li.textContent = line;
  activityFeed.prepend(li);
  while (activityFeed.children.length > 12) activityFeed.lastElementChild?.remove();
  if (!memoryGraphFrame?.contentWindow) return;
  if (memory?.label) {
    memoryGraphFrame.contentWindow.postMessage(
      { type: "alfred.memory-focus", label: memory.label },
      "*",
    );
    return;
  }
  // The reply starting ("Thinking") arrives just after the memory result and
  // was cancelling the camera move on every question after the first.
  if (/^(thinking|searching)$/i.test(line) || /memory/i.test(line)) return;
  memoryGraphFrame.contentWindow.postMessage({ type: "alfred.memory-clear" }, "*");
}

function applyInterface(mode: string | null): void {
  const advanced = mode === "advanced";
  document.body.dataset.interface = advanced ? "advanced" : "simple";
  const controls = document.querySelector<HTMLElement>(".header-controls");
  const slot = document.querySelector<HTMLElement>("#advanced-controls");
  const header = document.querySelector<HTMLElement>(".top");
  const linkState = document.querySelector<HTMLElement>(".link-state");
  const nowBox = document.querySelector<HTMLElement>(".activity-box");
  if (controls && slot && header) {
    if (advanced) slot.append(controls);
    else header.append(controls);
  }
  if (linkState && controls && nowBox) {
    if (advanced) nowBox.insertBefore(linkState, nowBox.querySelector("#activity-feed"));
    else controls.append(linkState);
  }
  if (memoryGraphFrame) {
    const proxy = location.pathname.match(/^(\/proxy\/[^/]+)/);
    const graphSrc = `${proxy?.[1] ?? ""}/memory/graph-beta?embed=1`;
    const showing = memoryGraphFrame.src.includes("graph-beta");
    if (advanced && !showing) memoryGraphFrame.src = graphSrc;
    if (!advanced && showing) memoryGraphFrame.removeAttribute("src");
  }
}

function applyAppearance(value: string | null): void {
  document.body.dataset.appearance = value === "dark-basic" ? "dark-basic" : "dark-tech";
}

applyInterface(localStorage.getItem(INTERFACE_KEY));
applyAppearance(localStorage.getItem(APPEARANCE_KEY));
window.addEventListener("storage", (event) => {
  if (event.key === INTERFACE_KEY) applyInterface(event.newValue);
  if (event.key === APPEARANCE_KEY) applyAppearance(event.newValue);
});
{
  const proxy = location.pathname.match(/^(\/proxy\/[^/]+)/);
  const modeUrl = `${proxy?.[1] ?? ""}/settings/interface/mode`;
  void fetch(modeUrl)
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { mode?: string } | null) => {
      if (data?.mode !== "advanced" && data?.mode !== "simple") return;
      localStorage.setItem(INTERFACE_KEY, data.mode);
      applyInterface(data.mode);
    })
    .catch(() => {});
  const lookUrl = `${proxy?.[1] ?? ""}/settings/interface/appearance`;
  void fetch(lookUrl)
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { appearance?: string } | null) => {
      if (data?.appearance !== "dark-basic" && data?.appearance !== "dark-tech") return;
      localStorage.setItem(APPEARANCE_KEY, data.appearance);
      applyAppearance(data.appearance);
    })
    .catch(() => {});
}

const captions = new CaptionHud({
  live: document.querySelector<HTMLElement>("#caption-live")!,
  rest: document.querySelector<HTMLElement>("#caption-rest")!,
  cursor: document.querySelector<HTMLElement>("#cursor")!,
  mode: document.querySelector<HTMLElement>("#mode-tag")!,
});

const briefingHud = new BriefingHud(
  document.querySelector<HTMLElement>("#briefing-panel")!,
  document.querySelector<HTMLElement>("#caption")!,
);
const nvcHud = new NvcHud(
  document.querySelector<HTMLElement>("#nvc-panel")!,
  document.querySelector<HTMLElement>("#caption")!,
);

let nvcPracticeActive = false;

briefingHud.onSectionNavigate((screen) => {
  navigateShell(screen);
});

briefingHud.onHeadlineClick((hit) => {
  const ask = `Tell me more about headline number ${hit.index}`;
  briefingHud.clear();
  // Soft interrupt only — full Shhh latches mute through research/reconnect and
  // the next dig shows captions/waveform with no sound.
  interruptSpeechEnginePlayback();
  userTranscript.handle({ type: "final", text: ask });
  thread.handleUserFinal(ask);
  postAgendaTurn("user", ask, true);
  setStatus("Online // researching headline");
  void (async () => {
    try {
      // Prime the spoken summary on the desktop first. A bare sendUserMessage during
      // briefing playback is treated as echo and never answered out loud.
      const res = await fetch(alfredApiPath("/api/speech/news-dig"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          index: hit.index,
          title: hit.title,
          url: hit.url,
        }),
      });
      const data = (await res.json()) as { speech?: string; error?: string };
      if (!res.ok) throw new Error(data.error || `News dig failed (${res.status})`);
      if (!speechEngineRunning()) await ensureSpeechEngine();
      ensureSpeechEngineAudible();
      if (!submitSpeechEngineText(ask)) {
        throw new Error("Alfred's voice isn't connected. Press Start on Talk.");
      }
      setStatus("Online // digging in");
    } catch (err) {
      console.error("[voice-client] headline dig", err);
      setStatus(err instanceof Error ? err.message : "Couldn’t dig into that headline");
    }
  })();
});

let briefingHudFetch: Promise<void> | null = null;

async function refreshBriefingHud(): Promise<void> {
  if (briefingHud.isActive || briefingHudFetch) return briefingHudFetch ?? undefined;
  briefingHudFetch = (async () => {
    try {
      const res = await fetch(alfredApiPath("/briefing/hud"));
      if (!res.ok) return;
      const data = (await res.json()) as {
        active?: boolean;
        display?: unknown;
        spokenAt?: number | null;
      };
      const fresh =
        typeof data.spokenAt === "number" && Date.now() - data.spokenAt < 45_000;
      const display = data.active && fresh ? parseBriefingDisplay(data.display) : null;
      if (display) {
        // Swap layout only — do not captions.reset() (that clears speaking state
        // and races the shell). Spoken text stays hidden under the panel.
        briefingHud.show(display);
      }
    } catch (err) {
      console.warn("[voice-client] briefing hud", err);
    } finally {
      briefingHudFetch = null;
    }
  })();
  return briefingHudFetch;
}

const userTranscript = new UserTranscriptHud({
  root: document.querySelector<HTMLElement>("#user-panel")!,
  text: document.querySelector<HTMLElement>("#user-text")!,
  mode: document.querySelector<HTMLElement>("#user-mode")!,
  cursor: document.querySelector<HTMLElement>("#user-cursor")!,
});

const nvcLiveEl = document.querySelector<HTMLElement>("#nvc-live")!;
const nvcLiveList = document.querySelector<HTMLElement>("#nvc-live-list")!;
const nvcLivePartial = document.querySelector<HTMLElement>("#nvc-live-partial")!;
let nvcLive = false;
let nvcLiveHelping = false;
const nvcLiveLines: { text: string; atMs: number }[] = [];

function renderNvcLive(): void {
  const groups = groupSpeakerTurns(nvcLiveLines);
  nvcLiveList.replaceChildren();
  if (!groups.length) {
    const empty = document.createElement("p");
    empty.className = "nvc-live-empty";
    empty.textContent = "Listening. Tap Help beside the turn you want an answer for.";
    nvcLiveList.append(empty);
    return;
  }
  for (const group of groups) {
    const row = document.createElement("div");
    row.className = "nvc-live-row";
    const text = document.createElement("p");
    text.textContent = group;
    const help = document.createElement("button");
    help.type = "button";
    help.className = "nvc-live-help";
    help.textContent = "Help";
    help.addEventListener("click", () => {
      void sendNvcHelp(group);
    });
    row.append(text, help);
    nvcLiveList.append(row);
  }
  nvcLiveList.scrollTop = nvcLiveList.scrollHeight;
}

function setNvcLive(on: boolean): void {
  nvcLive = on;
  nvcLiveHelping = false;
  nvcLiveLines.length = 0;
  nvcLivePartial.hidden = true;
  nvcLivePartial.textContent = "";
  if (on) {
    document.body.dataset.nvcLive = "1";
    nvcLiveEl.hidden = false;
    renderNvcLive();
    return;
  }
  delete document.body.dataset.nvcLive;
  nvcLiveEl.hidden = true;
  nvcLiveList.replaceChildren();
}

function noteNvcLiveTranscript(kind: "partial" | "final", text: string): void {
  if (!nvcLive) return;
  const trimmed = text.trim();
  if (kind === "partial") {
    nvcLivePartial.hidden = !trimmed;
    nvcLivePartial.textContent = trimmed;
    return;
  }
  nvcLivePartial.hidden = true;
  nvcLivePartial.textContent = "";
  if (!trimmed) return;
  nvcLiveLines.push({ text: trimmed, atMs: Date.now() });
  renderNvcLive();
}

async function sendNvcHelp(line: string): Promise<void> {
  const topic = line.trim();
  if (!topic) return;
  nvcLiveHelping = true;
  try {
    await sendNvcCommand({ action: "help", topic, topicSource: "user" });
    setStatus("Online // NVC help");
  } catch (err) {
    console.error(err);
    setStatus(err instanceof Error ? err.message : String(err));
  }
}

const thread = new TranscriptThread(document.querySelector<HTMLElement>("#thread")!);
const composer = new Composer(
  document.querySelector<HTMLFormElement>("#composer")!,
  document.querySelector<HTMLTextAreaElement>("#composer-input")!,
  document.querySelector<HTMLButtonElement>("#dictate")!,
);
fillChatModelSelect(document.querySelector<HTMLSelectElement>("#chat-model")!);

function alfredApiPath(path: string): string {
  const match = location.pathname.match(/^(\/proxy\/[^/]+)/);
  const prefix = match?.[1] ?? "";
  return `${prefix}${path.startsWith("/") ? path : `/${path}`}`;
}

const memoryScopeSelect = document.querySelector<HTMLSelectElement>("#memory-scope")!;
const MEMORY_SCOPE_KEY = "alfred.memoryScope";

function currentMemoryScope(): { projectId?: string; mode?: "global" | "none" } {
  const value = memoryScopeSelect?.value ?? "global";
  if (value === "none") return { mode: "none" };
  if (value === "global") return { mode: "global" };
  return { projectId: value };
}

function setMemoryScopeValue(projectId: string | null): void {
  if (!memoryScopeSelect) return;
  const match =
    projectId && [...memoryScopeSelect.options].some((option) => option.value === projectId)
      ? projectId
      : "global";
  memoryScopeSelect.value = match;
  void publishMemoryScope();
}

async function publishMemoryScope(): Promise<void> {
  const memoryScope = currentMemoryScope();
  localStorage.setItem(MEMORY_SCOPE_KEY, memoryScopeSelect.value);
  void fetch(alfredApiPath("/settings/memory/chat-scope"), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ memoryScope }),
  }).catch(() => {});
  if (room) {
    await publishControl(room, { type: "memory-scope", memoryScope });
  }
}

async function loadMemoryScopeOptions(): Promise<void> {
  if (!memoryScopeSelect) return;
  try {
    const res = await fetch(alfredApiPath("/settings/memory/state"));
    if (!res.ok) return;
    const data = (await res.json()) as {
      projects?: Array<{ id: string; name: string }>;
      chatMemoryScope?: { projectId?: string; mode?: string };
    };
    for (const project of data.projects ?? []) {
      const option = document.createElement("option");
      option.value = project.id;
      option.textContent = project.name;
      memoryScopeSelect.append(option);
    }
    const saved = localStorage.getItem(MEMORY_SCOPE_KEY);
    const remote = data.chatMemoryScope;
    const value =
      saved || remote?.projectId || (remote?.mode === "none" ? "none" : "global");
    if ([...memoryScopeSelect.options].some((option) => option.value === value)) {
      memoryScopeSelect.value = value;
    }
  } catch {
    /* Global remains available */
  }
}

memoryScopeSelect?.addEventListener("change", () => {
  void publishMemoryScope();
  const active = historyDrawer.getActiveId();
  if (!active) return;
  const scope = currentMemoryScope();
  void historyDrawer.assignProject(active, scope.projectId ?? null);
});

const historyDrawer = new HistoryDrawer(
  document.querySelector<HTMLElement>("#history-drawer")!,
  document.querySelector<HTMLElement>("#history-list")!,
  alfredApiPath,
  (_id, messages) => {
    thread.load(messages);
    if (layout !== "chat") setLayout("chat");
    setStatus("Conversation resumed — Start or Send to continue");
  },
  () => {
    thread.reset();
    setStatus("New conversation — Start or Send when ready");
  },
);

document.querySelector<HTMLButtonElement>("#history-toggle")!.addEventListener("click", () => {
  historyDrawer.toggle();
  document
    .querySelector<HTMLButtonElement>("#history-toggle")!
    .setAttribute("aria-pressed", String(historyDrawer.isOpen));
});
document.querySelector<HTMLButtonElement>("#history-close")!.addEventListener("click", () => {
  historyDrawer.setOpen(false);
  document.querySelector<HTMLButtonElement>("#history-toggle")!.setAttribute("aria-pressed", "false");
});
const projectSidebar = new ProjectSidebar(
  document.querySelector<HTMLElement>("#project-sidebar-list")!,
  alfredApiPath,
  historyDrawer,
  (projectId) => setMemoryScopeValue(projectId),
);
historyDrawer.setListListener(() => projectSidebar.render());
void loadMemoryScopeOptions().then(() => projectSidebar.load());

function startChatInFolder(): void {
  const projectId = projectSidebar.selectedProjectId();
  setMemoryScopeValue(projectId);
  void historyDrawer.startNew(projectId);
}

document.querySelector<HTMLButtonElement>("#project-new-chat")!.addEventListener("click", () => {
  startChatInFolder();
});
document.querySelector<HTMLButtonElement>("#new-chat")!.addEventListener("click", () => {
  if (document.body.dataset.appearance === "dark-basic" && document.body.dataset.layout === "chat") {
    startChatInFolder();
    return;
  }
  void historyDrawer.prepareNew(projectSidebar.selectedProjectId());
});

const waveform = new LiveWaveform(waveCanvas);
waveform.setLevelHandler((rms) => {
  captions.onLevel(rms);
  const db = rms < 0.001 ? "--" : String(Math.min(99, Math.round(rms * 120))).padStart(2, "0");
  levelTag.textContent = `LVL ${db}`;
  if (captions.isSpeaking) {
    linkDot.classList.add("speaking");
    linkDot.classList.remove("live");
    shhhBtn.classList.add("active");
  } else if (document.body.classList.contains("linked")) {
    linkDot.classList.add("live");
    linkDot.classList.remove("speaking");
    shhhBtn.classList.remove("active");
  } else {
    shhhBtn.classList.remove("active");
  }
  publishShell(rms);
});

let room: Room | undefined;
let layout: UiLayout = "voice";
/** Voice-layout mic mute — conversation stays open; unmute resumes listening. */
let micMuted = false;
let lastCaption = "";
/** Prevents Start/Stop races from leaving a LiveKit participant orphaned. */
let sessionOp: "idle" | "connecting" | "disconnecting" = "idle";
/** LiveKit room from the last mint — used to delete ephemeral GPT-Live rooms on Stop. */
let activeSessionId: string | undefined;

let waveTrackId = "";

function syncSpeechEngineWave(): void {
  const track = speechEngineOutputTrack();
  if (!track || track.id === waveTrackId) return;
  waveTrackId = track.id;
  void waveform.attach(track).catch((err) => {
    waveTrackId = "";
    console.warn("waveform attach failed", err);
  });
}

/** True while Speech Engine reports Alfred is talking (not caption HUD state). */
let engineSpeaking = false;

/** True when heard is speaker-bleed of Alfred's current / recent reply. */
function looksLikeAssistantEcho(heard: string, spoken: string): boolean {
  const ref = spoken.trim() || lastCaption.trim();
  if (!ref || !heard.trim()) return false;
  const h = heard.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  const s = ref.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!h || !s) return false;
  if (s.includes(h) || h.includes(s.slice(0, Math.min(48, s.length)))) return true;
  const hWords = h.split(" ").filter((w) => w.length >= 4);
  if (
    hWords.length >= 2 &&
    hWords.filter((w) => s.includes(w)).length >= Math.ceil(hWords.length * 0.6)
  ) {
    return true;
  }
  return false;
}

/** Drop speaker-bleed so Alfred's words do not paint into YOU // MIC. */
function suppressUserHud(heard: string, spoken: string): boolean {
  // While he is talking, keep YOU // MIC idle (server still handles real barge-in).
  if (engineSpeaking) return true;
  return looksLikeAssistantEcho(heard, spoken);
}

function publishShell(rms = 0): void {
  postShellState({
    linked: Boolean(room) || speechEngineRunning(),
    speaking: engineSpeaking || captions.isSpeaking || briefingHud.isActive,
    muted: micMuted,
    rms,
    caption: lastCaption,
  });
}

function setStatus(text: string): void {
  statusEl.textContent = text.toUpperCase();
}

function setSessionToggle(running: boolean): void {
  connectBtn.textContent = running ? "Stop" : "Start";
  connectBtn.classList.toggle("stop", running);
  connectBtn.setAttribute("aria-pressed", String(running));
}

function updateSessionControls(linked: boolean): void {
  shhhBtn.disabled = !linked;
  muteBtn.disabled = !linked || layout !== "voice";
  muteBtn.classList.toggle("muted", micMuted);
  muteBtn.textContent = micMuted ? "Unmute" : "Mute";
  muteBtn.setAttribute("aria-pressed", String(micMuted));
  nvcBtn.disabled = !linked;
  nvcBtn.classList.toggle("active", nvcPracticeActive);
  nvcBtn.textContent = nvcPracticeActive ? "End NVC" : "NVC";
  nvcBtn.setAttribute("aria-pressed", String(nvcPracticeActive));
}

function applyLayoutDom(next: UiLayout): void {
  layout = next;
  document.body.dataset.layout = next;
  layoutToggle.textContent = next === "voice" ? "CHAT" : "VOICE";
  layoutToggle.setAttribute("aria-pressed", String(next === "chat"));
  updateSessionControls(Boolean(room) || speechEngineRunning());
}

function setLayout(next: UiLayout): void {
  if (next === layout) return;
  const apply = () => {
    if (composer.dictationActive) {
      composer.stopDictate();
      void publishControl(room, { type: "dictate", active: false });
    }
    applyLayoutDom(next);
    void syncMicForLayout();
    void publishControl(room, { type: "layout", layout: next });
  };
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };
  if (typeof doc.startViewTransition === "function") {
    doc.startViewTransition(apply);
  } else {
    apply();
  }
}

async function syncMicForLayout(): Promise<void> {
  if (speechEngineRunning()) {
    if (layout === "chat") {
      // Text chat: keep the session up but don't treat ambient audio as turns.
      setSpeechEngineUserMuted(true);
      setStatus("Online // text");
      return;
    }
    setSpeechEngineUserMuted(micMuted);
    setStatus(micMuted ? "Online // mic muted" : "Online // mic armed");
    return;
  }
  if (!room) return;
  if (layout === "chat") {
    // Keep a published (muted) mic so GPT-Live can bind; unpublishing leaves
    // the worker waiting for audio and the typed send has no agent.
    await room.localParticipant.setMicrophoneEnabled(true);
    const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone);
    if (composer.dictationActive) {
      if (mic?.isMuted) await mic.unmute();
      return;
    }
    if (mic && !mic.isMuted) await mic.mute();
    setStatus("Online // text");
    return;
  }
  await publishControl(room, { type: "mute", muted: micMuted });
  await room.localParticipant.setMicrophoneEnabled(!micMuted);
  const mic = room.localParticipant.getTrackPublication(Track.Source.Microphone);
  if (mic && !micMuted && mic.isMuted) await mic.unmute();
  setStatus(micMuted ? "Online // mic muted" : "Online // mic armed");
}

async function shhh(): Promise<void> {
  if (speechEngineRunning()) {
    hushSpeechEngine();
    captions.handle({ type: "end", reason: "ui_stop" });
    shhhBtn.classList.remove("active");
    linkDot.classList.add("live");
    linkDot.classList.remove("speaking");
    setStatus(micMuted ? "Online // mic muted" : "Online // mic armed");
    updateSessionControls(true);
    return;
  }
  if (!room) return;
  await publishControl(room, { type: "stop" });
  shhhBtn.classList.remove("active");
  setStatus("Online // hushed");
}

async function toggleMute(): Promise<void> {
  if (layout !== "voice") return;
  if (speechEngineRunning()) {
    micMuted = !micMuted;
    setSpeechEngineUserMuted(micMuted);
    updateSessionControls(true);
    setStatus(micMuted ? "Online // mic muted" : "Online // mic armed");
    return;
  }
  if (!room) return;
  micMuted = !micMuted;
  // Tell the agent first so STT stops even if WebRTC mute is flaky.
  await publishControl(room, { type: "mute", muted: micMuted });
  await room.localParticipant.setMicrophoneEnabled(!micMuted);
  updateSessionControls(true);
  setStatus(micMuted ? "Online // mic muted" : "Online // mic armed");
}

function attachRemoteAudio(track: RemoteTrack): void {
  const el = track.attach();
  el.autoplay = true;
  el.setAttribute("playsinline", "true");
  remoteAudioEl.appendChild(el);
  void el.play().catch(() => {
    /* Connect click counts as gesture */
  });

  const mst = track.mediaStreamTrack;
  if (mst) {
    void waveform.attach(mst).catch((err) => {
      console.warn("waveform attach failed", err);
    });
  }
}

/** Best-effort: delete ephemeral live room so LiveKit does not keep billing the job. */
async function endLiveSession(sessionId?: string): Promise<void> {
  const id = (sessionId ?? activeSessionId)?.trim();
  activeSessionId = undefined;
  if (!id) return;
  try {
    await fetch(alfredApiPath("/api/token/end"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: id }),
      keepalive: true,
    });
  } catch (err) {
    console.warn("[voice-client] session end failed", err);
  }
}

async function connect(opts?: { liveOnly?: boolean }): Promise<void> {
  if (sessionOp !== "idle" || room || speechEngineRunning()) return;
  sessionOp = "connecting";
  connectBtn.disabled = true;
  setStatus("Minting token…");

  let next: Room | undefined;
  try {
    const res = await fetch(
      alfredApiPath(opts?.liveOnly ? "/api/token?stack=live" : "/api/token"),
    );
    const payload = (await res.json()) as {
      url?: string;
      room?: string;
      identity?: string;
      token?: string;
      voiceStack?: string;
      conversationToken?: string;
      scribeToken?: string;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(payload.error ?? `Token request failed (${res.status})`);
    }
    if (opts?.liveOnly && payload.voiceStack !== "live") {
      throw new Error("Choose Realtime GPT-Live in Settings → Voice.");
    }
    if (payload.voiceStack === "live2") {
      if (!payload.conversationToken) throw new Error("Speech Engine token missing");
      await historyDrawer.ensureActive({ stack: "live2" });
      await connectSpeechEngine(payload.conversationToken, payload.scribeToken);
      return;
    }
    await historyDrawer.ensureActive({
      stack: payload.voiceStack === "live" ? "live" : "cascade",
    });
    if (!payload.url || !payload.token) {
      throw new Error(payload.error ?? `Token request failed (${res.status})`);
    }
    if (payload.room) activeSessionId = payload.room;

    setStatus("Connecting…");
    next = new Room({
      adaptiveStream: true,
      dynacast: true,
      disconnectOnPageLeave: true,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    next
      .on(
        RoomEvent.TrackSubscribed,
        (track: RemoteTrack, _pub: RemoteTrackPublication, participant: RemoteParticipant) => {
          if (track.kind === Track.Kind.Audio) {
            attachRemoteAudio(track);
            setStatus(`Linked // ${participant.identity}`);
          }
        },
      )
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((el) => el.remove());
        if (track.kind === Track.Kind.Audio) {
          waveform.detach();
        }
      })
      .on(RoomEvent.DataReceived, (payload, _participant, _kind, topic) => {
        if (!topic || topic === "alfred.caption") {
          const msg = parseCaptionPayload(payload);
          if (msg) {
            if (msg.type === "start" && msg.nvcDisplay) {
              const rubric = parseNvcRubricDisplay(msg.nvcDisplay) ?? msg.nvcDisplay;
              briefingHud.clear();
              nvcHud.show(rubric);
              nvcPracticeActive = false;
              setNvcLive(false);
              updateSessionControls(Boolean(room) || speechEngineRunning());
              captions.reset();
              thread.handleCaption({
                type: "start",
                text: rubric.markdown || rubric.summary,
              });
              thread.handleCaption({ type: "end", reason: "complete" });
            } else if (msg.type === "start" && msg.display) {
              nvcHud.clear();
              briefingHud.show(msg.display);
              pushActivity("Showing the briefing");
              captions.reset();
              thread.handleCaption(msg);
            } else if (briefingHud.isActive || nvcHud.isActive) {
              // Structured brief / NVC rubric stays until the user speaks.
            } else if (msg.type === "start") {
              briefingHud.clear();
              nvcHud.clear();
              pushActivity("Thinking");
              captions.handle(msg);
              thread.handleCaption(msg);
            } else {
              captions.handle(msg);
              thread.handleCaption(msg);
            }
            if (
              !briefingHud.isActive &&
              !nvcHud.isActive &&
              (msg.type === "start" || msg.type === "reveal") &&
              msg.text
            ) {
              lastCaption = msg.text;
            }
            if (msg.type === "end") setRemoteAudioMuted(false);
            publishShell();
          }
        }
        if (!topic || topic === "alfred.user") {
          const msg = parseUserTranscriptPayload(payload);
          if (!msg) return;
          if (layout === "chat" && composer.dictationActive) {
            composer.applyDictation(msg.text);
            return;
          }
          userTranscript.handle(msg);
          noteNvcLiveTranscript(msg.type, msg.text);
          if (msg.type === "final") {
            briefingHud.clear();
            // Keep the NVC rubric up after feedback until the next practice.
            thread.handleUserFinal(msg.text);
            if (livePhase === "talking") noteLiveUserFinal(msg.text);
          }
        }
        if (topic === "alfred.research") {
          try {
            const raw = JSON.parse(new TextDecoder().decode(payload)) as { active?: boolean };
            researchLight.hidden = raw.active !== true;
            if (raw.active) pushActivity("Searching");
          } catch {
            /* ignore malformed research signal */
          }
        }
        if (topic === "alfred.activity") {
          try {
            const raw = JSON.parse(new TextDecoder().decode(payload)) as {
              text?: string;
              memory?: { label?: string; kind?: "search" | "add" };
            };
            if (raw.text) {
              const memory =
                raw.memory?.label && (raw.memory.kind === "search" || raw.memory.kind === "add")
                  ? { label: raw.memory.label, kind: raw.memory.kind }
                  : undefined;
              pushActivity(raw.text, memory);
            }
          } catch {
            /* ignore malformed activity */
          }
        }
      })
      .on(RoomEvent.Disconnected, () => {
        // Only tear down if this is still the active room — a superseded
        // connect/disconnect race must not clear a newer session.
        if (room === next) teardownUi("Offline");
      });

    await next.connect(payload.url, payload.token);
    // Stop clicked while connect was in flight — leave immediately.
    if (sessionOp !== "connecting") {
      await forceLeave(next);
      await endLiveSession(payload.room);
      teardownUi("Offline");
      sessionOp = "idle";
      return;
    }
    room = next;
    micMuted = false;
    await publishControl(next, { type: "layout", layout });
    await publishControl(next, { type: "model", modelId: composer.modelId });
    await publishControl(next, { type: "memory-scope", memoryScope: currentMemoryScope() });
    await publishControl(next, { type: "mute", muted: false });
    await syncMicForLayout();

    for (const participant of next.remoteParticipants.values()) {
      for (const pub of participant.trackPublications.values()) {
        if (pub.track && pub.kind === Track.Kind.Audio) {
          attachRemoteAudio(pub.track);
        }
      }
    }

    connectBtn.disabled = false;
    setSessionToggle(true);
    document.body.classList.add("linked");
    linkDot.classList.add("live");
    metaEl.textContent = `${payload.identity} @ ${payload.room}`;
    updateSessionControls(true);
    publishShell();
    sessionOp = "idle";
  } catch (err) {
    // Joined LiveKit or Speech Engine but a later step failed — do not leave a ghost session.
    if (speechEngineRunning()) await stopSpeechEngineSession();
    if (next) await forceLeave(next);
    await endLiveSession(activeSessionId);
    if (room === next) room = undefined;
    sessionOp = "idle";
    throw err;
  }
}

function teardownUi(status: string): void {
  waveTrackId = "";
  engineSpeaking = false;
  setStatus(status);
  connectBtn.disabled = false;
  setSessionToggle(false);
  metaEl.textContent = "";
  remoteAudioEl.replaceChildren();
  waveform.detach();
  briefingHud.clear();
  nvcHud.clear();
  nvcPracticeActive = false;
  setNvcLive(false);
  captions.reset();
  userTranscript.reset();
  thread.endStreaming();
  composer.reset();
  document.body.classList.remove("linked");
  linkDot.classList.remove("live", "speaking");
  levelTag.textContent = "LVL --";
  room = undefined;
  micMuted = false;
  shhhBtn.classList.remove("active");
  lastCaption = "";
  updateSessionControls(false);
  publishShell();
}

async function sendNvcCommand(command: {
  action: "start" | "end" | "configure" | "help";
  mode?: "coach-demo" | "me-practice" | "live";
  heat?: "mild" | "warm" | "hot";
  beginner?: boolean;
  topic?: string;
  topicSource?: "user" | "alfred";
}): Promise<void> {
  if (speechEngineRunning()) {
    const res = await fetch(alfredApiPath("/api/speech/nvc"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || `NVC command failed (${res.status})`);
    }
    if (command.action === "help" && command.topic?.trim()) {
      releaseSpeechEngineHush();
      submitSpeechEngineText(nvcLiveHelpPrompt(command.topic));
    }
    return;
  }
  await publishControl(room, { type: "nvc", ...command });
}

/** Best-effort leave: mute, stop tracks, send Leave even if something throws. */
async function forceLeave(target: Room): Promise<void> {
  try {
    await target.localParticipant.setMicrophoneEnabled(false);
  } catch {
    /* ignore */
  }
  try {
    await target.disconnect(true);
  } catch (err) {
    console.error("[voice-client] room.disconnect failed", err);
  }
}

async function connectSpeechEngine(conversationToken: string, scribeToken?: string): Promise<void> {
  let agentText = "";
  let userText = "";
  setStatus("Connecting…");

  const recoverFromDrop = async (reason: string) => {
    if (sessionOp === "disconnecting") return;
    console.warn("[voice-client] speech engine dropped:", reason);
    await stopSpeechEngineSession();
    sessionOp = "idle";
    teardownUi("Offline // session dropped — press Start");
  };

  await startSpeechEngineSession(conversationToken, {
    onUser: (text, kind) => {
      if (suppressUserHud(text, agentText)) {
        forceSpeechEngineEchoMute();
        return;
      }
      userText = text;
      userTranscript.handle({ type: kind, text });
      noteNvcLiveTranscript(kind, text);
      if (kind === "final") {
        briefingHud.clear();
        if (nvcLive && !nvcLiveHelping) hushSpeechEngine();
        else noteSpeechEngineUserTurn();
        thread.handleUserFinal(text);
      }
      postAgendaTurn("user", text, kind === "final");
      publishShell();
    },
    onAgent: (text) => {
      if (speechEngineHushed()) {
        const continuation =
          agentText.length > 0 && (text.startsWith(agentText) || agentText.startsWith(text));
        if (continuation || !speechEngineNextReply()) return;
        releaseSpeechEngineHush();
      }
      // Mute before playback lands in the mic. A transcript of his own voice
      // aborts the in-flight reply on the Speech Engine socket.
      engineSpeaking = true;
      forceSpeechEngineEchoMute();
      agentText = text;
      lastCaption = text;
      void refreshBriefingHud().then(() => {
        if (!briefingHud.isActive) captions.setUpcoming(text);
      });
      if (!briefingHud.isActive) postAgendaTurn("assistant", text, false);
      publishShell();
    },
    onSpoken: (text) => {
      if (speechEngineHushed()) return;
      engineSpeaking = true;
      forceSpeechEngineEchoMute();
      if (!briefingHud.isActive) {
        captions.revealSpoken(text);
        postAgendaTurn("assistant", text, false);
      }
      publishShell();
    },
    onMode: (mode) => {
      if (mode === "speaking") {
        engineSpeaking = true;
        syncSpeechEngineWave();
        if (speechEngineHushed()) {
          noteSpeechEngineStillTalking();
          return;
        }
        // Dig/reconnect can leave volume at 0 while captions still update.
        ensureSpeechEngineAudible();
        forceSpeechEngineEchoMute();
        shhhBtn.classList.add("active");
        linkDot.classList.add("speaking");
        linkDot.classList.remove("live");
        if (agentText && !briefingHud.isActive) captions.setUpcoming(agentText);
        void refreshBriefingHud();
        publishShell();
        return;
      }
      engineSpeaking = false;
      nvcLiveHelping = false;
      linkDot.classList.add("live");
      linkDot.classList.remove("speaking");
      shhhBtn.classList.remove("active");
      if (!speechEngineHushed()) setSpeechEngineMicMuted(false);
      // Don't lock YOU // MIC on speaker-bleed that arrived as the turn ended.
      if (userText && looksLikeAssistantEcho(userText, agentText)) userText = "";
      if (userText) {
        userTranscript.handle({ type: "final", text: userText });
        thread.handleUserFinal(userText);
        userText = "";
      }
      if (agentText) {
        const hushed = speechEngineHushed();
        if (!briefingHud.isActive) {
          captions.handle({ type: "end", reason: hushed ? "ui_stop" : undefined });
        }
        const shown = hushed ? captions.spokenText() : agentText;
        if (shown) {
          thread.handleCaption({ type: "reveal", text: shown });
          thread.handleCaption({ type: "end" });
          if (!hushed) postAgendaTurn("assistant", shown, true);
        }
        agentText = "";
      }
      if (!speechEngineHushed()) releaseSpeechEngineHush();
      publishShell();
    },
    onStatus: (status) => {
      if (status === "connected") setStatus("Linked // speech engine");
      else if (status === "connecting") setStatus("Connecting…");
    },
    onDropped: () => {
      void recoverFromDrop("disconnected");
    },
    onError: (message) => {
      console.error("[voice-client] speech engine", message);
      void recoverFromDrop(message || "error");
    },
    onUserPartial: (text) => {
      if (suppressUserHud(text, agentText)) {
        forceSpeechEngineEchoMute();
        return;
      }
      userTranscript.handle({ type: "partial", text });
      postAgendaTurn("user", text, false);
      publishShell();
    },
  }, scribeToken);
  if (sessionOp !== "connecting") {
    await stopSpeechEngineSession();
    teardownUi("Offline");
    sessionOp = "idle";
    return;
  }
  connectBtn.disabled = false;
  setSessionToggle(true);
  document.body.classList.add("linked");
  linkDot.classList.add("live");
  metaEl.textContent = "elevenlabs speech engine";
  updateSessionControls(true);
  publishShell();
  sessionOp = "idle";
  setStatus(layout === "chat" ? "Online // text" : "Online // speech engine");
  void syncMicForLayout();
  syncSpeechEngineWave();
  window.setTimeout(syncSpeechEngineWave, 400);
  window.setTimeout(syncSpeechEngineWave, 1200);
}

async function disconnect(): Promise<void> {
  if (sessionOp === "disconnecting") return;
  // Connecting: flip the op so connect()'s post-join check leaves immediately.
  if (sessionOp === "connecting") {
    sessionOp = "disconnecting";
    connectBtn.disabled = true;
    setStatus("Canceling…");
    return;
  }
  const active = room;
  const sessionId = activeSessionId;
  if (speechEngineRunning()) {
    sessionOp = "disconnecting";
    connectBtn.disabled = true;
    setStatus("Leaving…");
    try {
      await stopSpeechEngineSession();
    } finally {
      teardownUi("Offline");
      sessionOp = "idle";
    }
    return;
  }
  if (!active) {
    await endLiveSession(sessionId);
    teardownUi("Offline");
    sessionOp = "idle";
    return;
  }
  sessionOp = "disconnecting";
  connectBtn.disabled = true;
  setStatus("Leaving…");
  // Clear the handle first so a late Disconnected event is harmless, but keep
  // `active` so we always call disconnect on the real Room instance.
  room = undefined;
  try {
    await forceLeave(active);
  } finally {
    await endLiveSession(sessionId);
    teardownUi("Offline");
    sessionOp = "idle";
  }
}

async function toggleDictate(): Promise<void> {
  if (layout !== "chat" || !room) return;
  if (composer.dictationActive) {
    composer.stopDictate();
    await publishControl(room, { type: "dictate", active: false });
    await syncMicForLayout();
    return;
  }
  composer.startDictate();
  await publishControl(room, { type: "dictate", active: true });
  await room.localParticipant.setMicrophoneEnabled(true);
}

async function lightMemory(question: string): Promise<void> {
  let label = question.trim();
  if (!label) return;
  pushActivity("Searching memory");
  try {
    const res = await fetch(`/memory/graph/recall?q=${encodeURIComponent(label)}`);
    if (res.ok) {
      const data = (await res.json()) as { label?: string };
      if (data.label?.trim()) label = data.label.trim();
    }
  } catch {
    /* the graph can still try the question text */
  }
  pushActivity("Searching memory", { label, kind: "search" });
}

async function sendComposer(): Promise<void> {
  const wasDictating = composer.dictationActive;
  const text = composer.consume();
  if (!text) return;
  void lightMemory(text);
  thread.addLocalUser(text);
  void historyDrawer.appendLocalTurn({ role: "user", text, source: "text" });

  // Typed SEND never speaks. live2 (and offline typed) use the desktop text brain;
  // LiveKit stacks publish a text control turn (cascade is caption-only; GPT-Live audio is muted).
  if (!room) {
    await runSilentTypedTurn(text);
    return;
  }

  if (wasDictating && layout === "chat") {
    await publishControl(room, { type: "dictate", active: false });
    await syncMicForLayout();
  }
  try {
    setRemoteAudioMuted(true);
    await publishControl(room, {
      type: "text",
      text,
      modelId: composer.modelId,
      memoryScope: currentMemoryScope(),
    });
    userTranscript.handle({ type: "final", text });
    thread.handleUserFinal(text);
    postAgendaTurn("user", text, true);
    setStatus(layout === "chat" ? "Online // text" : "Online // mic armed");
    publishShell();
  } catch (err) {
    setRemoteAudioMuted(false);
    console.error("[voice-client] send failed", err);
    setStatus(err instanceof Error ? err.message : "Send failed");
  }
}

function setRemoteAudioMuted(muted: boolean): void {
  for (const el of remoteAudioEl.querySelectorAll("audio")) {
    el.muted = muted;
  }
}

async function runSilentTypedTurn(text: string): Promise<void> {
  setStatus("Thinking…");
  userTranscript.handle({ type: "final", text });
  thread.handleUserFinal(text);
  postAgendaTurn("user", text, true);
  try {
    const res = await fetch(alfredApiPath("/api/speech/text-turn"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, modelId: composer.modelId, memoryScope: currentMemoryScope() }),
    });
    const data = (await res.json()) as { assistantText?: string; error?: string };
    if (!res.ok) throw new Error(data.error ?? `Text turn failed (${res.status})`);
    const reply = (data.assistantText ?? "").trim();
    if (reply) {
      thread.handleCaption({ type: "start", text: "" });
      thread.handleCaption({ type: "reveal", text: reply });
      thread.handleCaption({ type: "end", reason: "complete" });
      captions.setUpcoming(reply);
      captions.revealSpoken(reply);
      captions.handle({ type: "end", reason: "complete" });
      postAgendaTurn("assistant", reply, true);
      void historyDrawer.appendLocalTurn({ role: "assistant", text: reply, source: "text" });
    }
    setStatus(
      speechEngineRunning() || room
        ? layout === "chat"
          ? "Online // text"
          : "Online // mic armed"
        : "Online // text",
    );
    publishShell();
  } catch (err) {
    console.error("[voice-client] silent typed turn failed", err);
    setStatus(err instanceof Error ? err.message : "Send failed");
  }
}

layoutToggle.addEventListener("click", () => {
  setLayout(layout === "voice" ? "chat" : "voice");
});

document.querySelector<HTMLButtonElement>("#dictate")!.addEventListener("click", () => {
  void toggleDictate();
});

function postAgendaTurn(role: "user" | "assistant", text: string, final: boolean): void {
  const trimmed = text.trim();
  if (!trimmed || !isEmbedded()) return;
  window.parent.postMessage(
    { channel: SHELL_CHANNEL, type: "turn", role, text: trimmed, final },
    location.origin,
  );
}

async function startTalkAboutMemory(name: string): Promise<void> {
  const label = name.trim() || "this memory";
  const ask = `I have "${label}" open on the memory graph. Let's talk about it.`;
  setStatus("Opening that memory…");
  try {
    if (room) {
      await disconnect();
      await connect();
    } else if (!speechEngineRunning()) {
      await connect();
    }
    ensureSpeechEngineAudible();
    userTranscript.handle({ type: "final", text: ask });
    thread.handleUserFinal(ask);
    postAgendaTurn("user", ask, true);
    if (speechEngineRunning()) {
      if (!submitSpeechEngineText(ask)) {
        throw new Error("Alfred's voice isn't connected. Press Start on Talk.");
      }
    } else if (room) {
      await publishControl(room, { type: "text", text: ask, modelId: composer.modelId });
    } else {
      throw new Error("Alfred's voice isn't connected. Press Start on Talk.");
    }
    setStatus("Online // talking about memory");
  } catch (err) {
    console.error("[voice-client] talk-focus", err);
    setStatus(err instanceof Error ? err.message : "Couldn’t open that memory");
  }
}

async function ensureSpeechEngine(): Promise<void> {
  if (speechEngineRunning() || sessionOp === "connecting") return;
  await connect();
  if (!speechEngineRunning()) {
    throw new Error("Alfred's voice isn't connected. Press Start on Talk.");
  }
}

async function speakAgendaReply(text: string): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  await ensureSpeechEngine();
  if (!submitSpeechEngineText(trimmed)) {
    throw new Error("Alfred's voice isn't connected. Press Start on Talk.");
  }
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  const data = event.data as {
    channel?: string;
    type?: string;
    text?: string;
    name?: string;
    cmd?: string;
    id?: string;
    canvas?: OffscreenCanvas;
    width?: number;
    height?: number;
  } | null;
  if (!data || data.channel !== SHELL_CHANNEL) return;
  if (data.type === "wave-surface" && data.canvas && data.id) {
    const width = Math.max(1, Math.floor(data.width ?? data.canvas.width));
    const height = Math.max(1, Math.floor(data.height ?? data.canvas.height));
    data.canvas.width = width;
    data.canvas.height = height;
    waveform.setMirror(data.id, data.canvas);
    return;
  }
  if (data.type === "wave-size" && data.id && data.width && data.height) {
    waveform.resizeMirror(data.id, Math.floor(data.width), Math.floor(data.height));
    return;
  }
  if (data.type === "voice-cmd") {
    if (data.cmd === "toggle") {
      if (room || sessionOp === "connecting" || speechEngineRunning()) {
        void disconnect().catch((err) => console.error(err));
      } else {
        void connect().catch((err) => {
          console.error(err);
          setStatus(err instanceof Error ? err.message : String(err));
          connectBtn.disabled = false;
          setSessionToggle(false);
          sessionOp = "idle";
        });
      }
    } else if (data.cmd === "shhh") {
      void shhh().catch((err) => console.error(err));
    } else if (data.cmd === "mute") {
      void toggleMute().catch((err) => console.error(err));
    }
    return;
  }
  if (data.type === "listen") {
    void ensureSpeechEngine().catch((err) => {
      const message = err instanceof Error ? err.message : "Alfred's voice didn't start.";
      window.parent.postMessage({ channel: SHELL_CHANNEL, type: "listen-failed", error: message }, location.origin);
    });
    return;
  }
  if (data.type === "talk-focus") {
    void startTalkAboutMemory(typeof data.name === "string" ? data.name : "this memory");
    return;
  }
  if (data.type !== "ask") return;
  void speakAgendaReply(data.text ?? "").catch((err) => {
    const message = err instanceof Error ? err.message : "Alfred's voice didn't start.";
    window.parent.postMessage({ channel: SHELL_CHANNEL, type: "ask-failed", error: message }, location.origin);
  });
});

document.querySelector<HTMLFormElement>("#composer")!.addEventListener("submit", (event) => {
  event.preventDefault();
  void sendComposer();
});

const modelSelect = document.querySelector<HTMLSelectElement>("#chat-model")!;
modelSelect.addEventListener("pointerdown", () => {
  void fillChatModelSelect(modelSelect);
});
modelSelect.addEventListener("keydown", (event) => {
  if (event.key === "Enter") event.preventDefault();
});
modelSelect.addEventListener("change", () => {
  persistChatModel(modelSelect.value);
  void publishControl(room, { type: "model", modelId: modelSelect.value });
});

const attachBtn = document.querySelector<HTMLButtonElement>("#attach")!;
const attachInput = document.querySelector<HTMLInputElement>("#attach-file")!;
const stageEl = document.querySelector<HTMLElement>(".stage")!;
const composerEl = document.querySelector<HTMLFormElement>("#composer")!;

attachBtn.addEventListener("click", () => {
  attachInput.click();
});
attachInput.addEventListener("change", () => {
  const files = Array.from(attachInput.files ?? []);
  attachInput.value = "";
  void ingestTalkFiles(files);
});

function dragHasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

function bindDropZone(el: HTMLElement, active: () => boolean): void {
  let depth = 0;
  el.addEventListener("dragenter", (event) => {
    if (!active() || !dragHasFiles(event)) return;
    event.preventDefault();
    depth += 1;
    el.classList.add("drop-hot");
  });
  el.addEventListener("dragover", (event) => {
    if (!active() || !dragHasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  el.addEventListener("dragleave", () => {
    depth = Math.max(0, depth - 1);
    if (depth === 0) el.classList.remove("drop-hot");
  });
  el.addEventListener("drop", (event) => {
    if (!active()) return;
    event.preventDefault();
    depth = 0;
    el.classList.remove("drop-hot");
    void ingestTalkFiles(filesFromDataTransfer(event.dataTransfer));
  });
}

bindDropZone(composerEl, () => layout === "chat");
bindDropZone(stageEl, () => layout === "voice");

function escapeNotice(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

type IngestNoticeResult = {
  filename?: string;
  mode?: string;
  label?: string;
  filenames?: string[];
  created?: { entities?: number; observations?: number; assertions?: number };
  message?: string;
  error?: string;
};

function showIngestNotice(status: string, resultHtml = "", isError = false): void {
  ingestNotice.hidden = false;
  ingestNotice.classList.toggle("is-error", isError);
  ingestNoticeStatus.textContent = status;
  ingestNoticeResult.innerHTML = resultHtml;
}

function ingestResultHtml(data: IngestNoticeResult): string {
  const bits: string[] = [];
  bits.push(
    `<p><strong>${escapeNotice(data.filename || "upload")}</strong> stored as <code>${escapeNotice(data.mode || "")}</code>.</p>`,
  );
  if (data.label) bits.push(`<p>Label hub: <strong>${escapeNotice(data.label)}</strong></p>`);
  if (Array.isArray(data.filenames) && data.filenames.length > 1) {
    bits.push(`<p>${data.filenames.length} photos: ${escapeNotice(data.filenames.join(", "))}</p>`);
  }
  if (data.created) {
    bits.push(
      `<p>Created records — entities ${data.created.entities ?? 0}, observations ${data.created.observations ?? 0}, assertions ${data.created.assertions ?? 0}</p>`,
    );
  }
  bits.push(`<p><a href="${alfredApiPath("/memory/graph")}">Browse graph</a></p>`);
  return bits.join("");
}

async function ingestTalkFiles(files: File[]): Promise<void> {
  const chosen = files.filter((file) => file.name);
  if (!chosen.length) return;
  const unsupported = chosen.filter((file) => !ingestModeForFilename(file.name));
  if (unsupported.length) {
    showIngestNotice(`Can't ingest ${unsupported.map((file) => file.name).join(", ")}`, "", true);
    if (unsupported.length === chosen.length) return;
  }
  const accepted = chosen.filter((file) => ingestModeForFilename(file.name));
  attachBtn.disabled = true;
  const results: string[] = [];
  try {
    for (const file of accepted) {
      const mode = ingestModeForFilename(file.name);
      if (!mode) continue;
      const photo = mode === "photo";
      showIngestNotice(
        photo ? "Analyzing photo — vision can take a minute. Stay on this page." : "Ingesting…",
      );
      const form = new FormData();
      form.append("mode", mode);
      form.append("file", file, file.name);
      const scope = currentMemoryScope();
      if (scope.projectId) form.append("projectId", scope.projectId);
      const res = await fetch(alfredApiPath("/memory/ingest"), {
        method: "POST",
        headers: { accept: "application/json" },
        body: form,
      });
      const data = (await res.json().catch(() => ({}))) as IngestNoticeResult;
      if (!res.ok) throw new Error(data.message || data.error || `Ingest failed (${res.status})`);
      results.push(ingestResultHtml(data));
    }
    showIngestNotice("Ingested.", results.join(""));
  } catch (err) {
    console.error("[voice-client] ingest", err);
    showIngestNotice(err instanceof Error ? err.message : "Ingest failed", "", true);
  } finally {
    attachBtn.disabled = false;
  }
}

function formatConnectError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    /NotAllowedError|Permission denied|permission denied|Microphone permission|getUserMedia/i.test(
      raw,
    ) ||
    (err instanceof DOMException && err.name === "NotAllowedError")
  ) {
    return "Mic blocked — allow Microphone for Alfred in System Settings → Privacy & Security → Microphone, then press Start";
  }
  return raw;
}

type StandbyRecognizer = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0?: { transcript?: string } }> }) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
  stop: () => void;
};

let liveMode = false;
let livePhase: "off" | "listening" | "talking" = "off";
let standbyRec: StandbyRecognizer | null = null;
let standbyWanted = false;
let standbyTranscript = "";
let standbyFrom = 0;
let liveOpening = "";
const liveRecent: string[] = [];

function setLiveButton(on: boolean): void {
  liveModeBtn.setAttribute("aria-pressed", String(on));
  liveModeBtn.textContent = on ? "LIVE" : "LIVE";
}

function stopStandby(): void {
  standbyWanted = false;
  if (!standbyRec) return;
  try {
    standbyRec.abort();
  } catch {
    try {
      standbyRec.stop();
    } catch {
      /* not started */
    }
  }
}

function startStandby(): void {
  const Ctor = (
    window as unknown as {
      SpeechRecognition?: new () => StandbyRecognizer;
      webkitSpeechRecognition?: new () => StandbyRecognizer;
    }
  ).SpeechRecognition ??
    (window as unknown as { webkitSpeechRecognition?: new () => StandbyRecognizer }).webkitSpeechRecognition;
  if (!Ctor) {
    setStatus("This browser can't transcribe live");
    return;
  }
  if (!standbyRec) {
    standbyRec = new Ctor();
    standbyRec.continuous = true;
    standbyRec.interimResults = true;
    standbyRec.lang = "en-US";
    standbyRec.onresult = (event) => {
      if (livePhase !== "listening") return;
      let finalChunk = "";
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const piece = event.results[i]?.[0]?.transcript ?? "";
        if (event.results[i]?.isFinal) finalChunk += piece;
        else interim += piece;
      }
      if (finalChunk.trim()) {
        standbyTranscript = `${standbyTranscript} ${finalChunk}`.replace(/\s+/g, " ").trim();
        userTranscript.handle({ type: "final", text: finalChunk.trim() });
        const wake = findAlfredWake(standbyTranscript, standbyFrom);
        if (wake) {
          standbyFrom = wake.nextIndex;
          void openLiveTalk(wake.prompt);
          return;
        }
      }
      const preview = `${standbyTranscript} ${interim}`.replace(/\s+/g, " ").trim();
      if (interim.trim()) userTranscript.handle({ type: "partial", text: interim.trim() });
      const wake = findAlfredWake(preview, standbyFrom);
      if (wake) {
        standbyFrom = wake.nextIndex;
        standbyTranscript = preview;
        void openLiveTalk(wake.prompt);
      }
    };
    standbyRec.onerror = (event) => {
      if (event.error === "aborted" || event.error === "no-speech") return;
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        standbyWanted = false;
        setStatus("Speech recognition is off");
      }
    };
    standbyRec.onend = () => {
      if (!standbyWanted || livePhase !== "listening") return;
      try {
        standbyRec?.start();
      } catch {
        /* restarting */
      }
    };
  }
  standbyWanted = true;
  livePhase = "listening";
  try {
    standbyRec.start();
    setStatus("Listening // say Hey Alfred");
    setSessionToggle(true);
  } catch (err) {
    if (!/already started/i.test(String(err instanceof Error ? err.message : err))) {
      setStatus("Live captions aren't available");
    }
  }
}

async function publishSpokenTurn(text: string, context?: string): Promise<void> {
  if (!room) return;
  const body: Record<string, unknown> = {
    v: 1,
    channel: "alfred.control",
    type: "text",
    text,
    speak: true,
    atMs: Date.now(),
  };
  if (context) body.context = context;
  await room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify(body)), {
    reliable: true,
    topic: "alfred.control",
  });
}

async function openLiveTalk(prompt: string): Promise<void> {
  if (livePhase !== "listening") return;
  livePhase = "talking";
  liveOpening = prompt;
  liveRecent.length = 0;
  liveRecent.push(prompt);
  stopStandby();
  const context = contextBeforeWake(standbyTranscript, prompt);
  userTranscript.handle({ type: "final", text: prompt });
  thread.handleUserFinal(prompt);
  try {
    await connect({ liveOnly: true });
    if (!liveMode || livePhase !== "talking") return;
    await publishSpokenTurn(prompt, context);
    setStatus("Online // live conversation");
  } catch (err) {
    console.error("[voice-client] live conversation", err);
    setStatus(formatConnectError(err));
    if (liveMode) {
      livePhase = "listening";
      startStandby();
    } else {
      livePhase = "off";
      setSessionToggle(false);
    }
  }
}

function noteLiveUserFinal(text: string): void {
  const said = text.trim();
  if (!said || said === liveOpening.trim()) return;
  liveRecent.push(said);
  void fetch(alfredApiPath("/notes/aside-signoff"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: said, recent: liveRecent.slice(-6), scene: "talk" }),
  })
    .then((res) => res.json() as Promise<{ end?: boolean }>)
    .then((data) => {
      if (data.end && livePhase === "talking") void returnToListening();
    })
    .catch(() => undefined);
}

async function returnToListening(): Promise<void> {
  if (!liveMode || livePhase !== "talking") return;
  livePhase = "listening";
  if (room || sessionOp === "connecting" || speechEngineRunning()) {
    await disconnect();
  }
  if (!liveMode) return;
  standbyTranscript = "";
  standbyFrom = 0;
  startStandby();
}

async function stopLiveMode(): Promise<void> {
  liveMode = false;
  livePhase = "off";
  setLiveButton(false);
  stopStandby();
  if (room || sessionOp === "connecting" || speechEngineRunning()) {
    await disconnect();
  } else {
    teardownUi("Offline");
    setSessionToggle(false);
  }
}

liveModeBtn.addEventListener("click", () => {
  if (liveMode) {
    void stopLiveMode().catch((err) => console.error(err));
    return;
  }
  if (room || sessionOp === "connecting" || speechEngineRunning()) {
    setStatus("Stop the uplink before Live listening");
    return;
  }
  liveMode = true;
  livePhase = "listening";
  standbyTranscript = "";
  standbyFrom = 0;
  setLiveButton(true);
  startStandby();
});

connectBtn.addEventListener("click", () => {
  if (liveMode) {
    if (livePhase === "talking") {
      void returnToListening().catch((err) => console.error(err));
      return;
    }
    void stopLiveMode().catch((err) => console.error(err));
    return;
  }
  if (room || sessionOp === "connecting" || speechEngineRunning()) {
    void disconnect().catch((err) => console.error(err));
    return;
  }
  void connect().catch((err) => {
    console.error(err);
    setStatus(formatConnectError(err));
    connectBtn.disabled = false;
    setSessionToggle(false);
    sessionOp = "idle";
  });
});

shhhBtn.addEventListener("click", () => {
  void shhh().catch((err) => console.error(err));
});

muteBtn.addEventListener("click", () => {
  void toggleMute().catch((err) => console.error(err));
});

nvcMode.addEventListener("change", () => {
  const live = nvcMode.value === "live";
  const me = nvcMode.value === "me-practice";
  nvcHeat.disabled = live;
  nvcBeginner.disabled = !me;
  nvcTopic.disabled = live;
  if (!me) nvcBeginner.checked = false;
  else if (!nvcBeginner.dataset.touched) nvcBeginner.checked = true;
});
nvcBeginner.addEventListener("change", () => {
  nvcBeginner.dataset.touched = "1";
});

nvcBtn.addEventListener("click", () => {
  if (nvcPracticeActive) {
    void sendNvcCommand({ action: "end" })
      .then(() => {
        nvcPracticeActive = false;
        setNvcLive(false);
        updateSessionControls(Boolean(room) || speechEngineRunning());
        setStatus("Online // ending NVC practice");
      })
      .catch((err) => {
        console.error(err);
        setStatus(err instanceof Error ? err.message : String(err));
      });
    return;
  }
  if (typeof nvcDialog.showModal === "function") nvcDialog.showModal();
  else nvcDialog.setAttribute("open", "");
});

nvcForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null;
  const value = submitter?.value ?? "cancel";
  nvcDialog.close();
  if (value !== "start") return;
  const mode =
    nvcMode.value === "live" ? "live" : nvcMode.value === "coach-demo" ? "coach-demo" : "me-practice";
  const heat =
    nvcHeat.value === "warm" ? "warm" : nvcHeat.value === "hot" ? "hot" : "mild";
  const beginner = mode === "me-practice" && nvcBeginner.checked;
  const topic = nvcTopic.value.trim();
  void sendNvcCommand({
    action: "start",
    mode,
    ...(mode === "live"
      ? {}
      : {
          heat,
          beginner,
          ...(topic ? { topic, topicSource: "user" as const } : { topicSource: "alfred" as const }),
        }),
  })
    .then(() => {
      nvcPracticeActive = true;
      nvcHud.clear();
      if (mode === "live") {
        setNvcLive(true);
        if (speechEngineRunning()) hushSpeechEngine();
      }
      updateSessionControls(Boolean(room) || speechEngineRunning());
      setStatus(
        mode === "live" ? "Online // NVC live" : `Online // NVC ${mode} · ${heat}${beginner ? " · beginner" : ""}`,
      );
    })
    .catch((err) => {
      console.error(err);
      setStatus(err instanceof Error ? err.message : String(err));
    });
});

// Belt-and-suspenders with LiveKit's disconnectOnPageLeave — iframe teardown /
// desktop shell close must not leave a published mic or a billed live room.
function leaveOnPageHide(): void {
  const active = room;
  const sessionId = activeSessionId;
  const engine = speechEngineRunning();
  if (!active && !sessionId && !engine) return;
  room = undefined;
  const leave = engine
    ? stopSpeechEngineSession()
    : active
      ? forceLeave(active).then(() => endLiveSession(sessionId))
      : endLiveSession(sessionId);
  void leave.finally(() => {
    teardownUi("Offline");
    sessionOp = "idle";
  });
}
window.addEventListener("pagehide", leaveOnPageHide);
window.addEventListener("beforeunload", leaveOnPageHide);

if (isEmbedded()) {
  document.documentElement.classList.add("embedded");
  window.parent.postMessage({ channel: SHELL_CHANNEL, type: "wave-ready" }, location.origin);
}
waveform.detach();
applyLayoutDom("voice");
updateSessionControls(false);
setSessionToggle(false);
publishShell();
