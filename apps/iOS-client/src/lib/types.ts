/**
 * Wire types shared by the cloud and desktop clients.
 * These mirror the desktop host contract in PRD §8.3 and §11.2.
 */

export type ConnectionMode = "local" | "direct" | "relay" | "offline";
export type Confidence = "remembered" | "likely" | "ambiguous" | "inferred" | "unknown";
export type ProcessingState = "stored" | "extracting" | "indexed" | "needs_resolution";
export type MemoryKind = "entity" | "episode" | "note";
export type EntityType = "Person" | "Place" | "Thing" | "Organization" | "Event" | "Topic";
export type ForgetScope = "artifact" | "extracted" | "entity" | "episode" | "subgraph";

export interface CloudUser {
  id: string;
  email: string;
  displayName: string | null;
}

export interface DesktopSummary {
  serverId: string;
  name: string;
  claimedAt: string | null;
  lastSeenAt: string;
  online: boolean;
}

export interface Candidate {
  type: "lan" | "wan" | "relay";
  url: string;
  priority: number;
}

export interface ConnectInfo {
  desktopClientId: string;
  name: string;
  claimSecret: string;
  claimed: boolean;
  activeMemoryProvider: string;
  privacyMode: "local_only" | "private_hybrid" | "user_managed";
  voiceMode: "cascaded" | "unified";
  profileId: string;
  capabilities: string[];
}

export interface ArtifactRef {
  id: string;
  hash: string;
  hashAlgorithm: string;
  filename: string;
  mimeType: string;
  byteLength: number;
  available: boolean;
  url: string;
}

export interface AssertionRef {
  id: string;
  text: string;
  confidence: Confidence;
  revision: number;
  current: boolean;
  supersedes: string | null;
  supersededBy: string | null;
  sourceKind: string;
  createdAt: string;
}

export interface RelatedRef {
  id: string;
  title: string;
  kind: MemoryKind;
  entityType: EntityType | null;
  relation: string;
}

export interface Reminder {
  dueAt: string;
  dateOnly: boolean;
  timezone: string;
  status: "pending" | "completed" | "dismissed" | "snoozed";
  surfacedAt: string | null;
  snoozedUntil: string | null;
}

export interface Memory {
  id: string;
  kind: MemoryKind;
  entityType: EntityType | null;
  title: string;
  summary: string;
  revision: number;
  processingState: ProcessingState;
  confidence: Confidence;
  needsResolution: { field: string; question: string; options: string[] }[];
  occurredAt: string | null;
  visibility: "private" | "public";
  owner: string;
  reminder: Reminder | null;
  createdAt: string;
  updatedAt: string;
  artifactsForgotten: boolean;
  artifacts: ArtifactRef[];
  assertions: AssertionRef[];
  related: RelatedRef[];
  /** Present on search results only. */
  score?: number;
  via?: "lexical" | "semantic" | "graph";
  matchedTerms?: string[];
  /** Present on due-reminder results only. */
  overdue?: boolean;
}

export interface AskSource {
  id: string;
  title: string;
  kind: MemoryKind;
  score: number;
  via: string;
  occurredAt: string | null;
  assertionIds: string[];
}

export interface AskAnswer {
  answer: string;
  confidence: Confidence;
  interpretedAs: string;
  sources: AskSource[];
}

export interface ProvenanceChain {
  assertion: AssertionRef & { memoryId: string; artifactIds: string[] };
  memory: { id: string; title: string; kind: string; revision: number } | null;
  supersedes: AssertionRef | null;
  supersededBy: AssertionRef | null;
  artifacts: { id: string; hash: string; filename: string; mimeType: string; present: boolean }[];
  relatedEntities: { id: string; title: string; relation: string }[];
}

export interface ConversationTurn {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  text: string;
  ledger: "pending" | "generating" | "delivered" | "superseded" | "cancelled";
  addendumOf: string | null;
  memoryIdsUsed: string[];
  createdAt: string;
}

/**
 * What `/api/conversation/turn` actually returns today (SessionOrchestrator).
 * Older PRD-shaped `{ userTurn, assistantTurn }` is still accepted if present.
 */
export interface ChatTurnResponse {
  sessionId: string;
  assistantText?: string;
  recentTurns?: Array<{
    id?: string;
    sessionId?: string;
    role?: string;
    text?: string;
    createdAt?: string;
    isAddendum?: boolean;
    parentTurnId?: string;
  }>;
  state?: string;
  /** Legacy PRD shape — preferred when present. */
  userTurn?: ConversationTurn;
  assistantTurn?: ConversationTurn;
}

/** @deprecated Prefer ChatTurnResponse — kept for call sites still importing the old name. */
export type TurnResponse = ChatTurnResponse;

/** Which Mac voice worker the desktop is serving for Talk. */
export type VoiceStack = "cascade" | "live" | "live2";

export interface SessionToken {
  sessionId: string;
  room: string;
  identity: string;
  url: string | null;
  token: string | null;
  transport: "livekit" | "http-capture";
  transportReason: string | null;
  /** Legacy field from older desktops; prefer `voiceStack`. */
  voiceMode: "cascaded" | "unified";
  /**
   * `cascade` = Deepgram→LLM→ElevenLabs (`make alfred`).
   * `live` = GPT-Live / Ripple (`make alfred VOICE=live`).
   * Null on older desktops that omit the field.
   */
  voiceStack: VoiceStack | null;
  /** LiveKit Agents dispatch name when `voiceStack === "live"` (e.g. alfred-live). */
  agentName: string | null;
  profileId: string;
}

export interface SessionEvent {
  id: string;
  sessionId: string;
  seq: number;
  type:
    | "state"
    | "caption.user"
    | "caption.assistant"
    | "ledger"
    | "failover"
    | "delegation"
    | "memory.commit";
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface DesktopSettings {
  privacyMode: "local_only" | "private_hybrid" | "user_managed";
  activeMemoryProvider: string;
  voiceMode: "cascaded" | "unified";
  modelMode?: "cloud" | "local";
  localOnly?: boolean;
  profileId: string;
  desktopName: string;
  device: { id: string; name: string; scopes: string[] };
  providerSelectorsLocked: boolean;
}

export interface PublicCandidate {
  id: string;
  url: string;
  title: string;
  summary: string;
  topics: string[];
  matchedInterests: string[];
  score: number;
}

/** Daily Brief payload from GET /api/briefing (desktop @alfred/briefing). */
export interface BriefingDisplayLine {
  text: string;
  newsIndex?: number;
  newsTitle?: string;
  newsUrl?: string;
}

export interface BriefingDisplaySection {
  id: string;
  title?: string;
  lines: BriefingDisplayLine[];
}

export interface BriefingDisplay {
  when: string;
  sections: BriefingDisplaySection[];
}

export interface BriefingPayload {
  briefing?: {
    greeting?: string;
    date?: string;
    weatherText?: string | null;
    marketsText?: string | null;
    newsText?: string | null;
    agendaText?: string | null;
    remindersText?: string | null;
  };
  speech?: string;
  markdown?: string;
  display?: BriefingDisplay;
  generated?: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  modality: "voice" | "chat" | "mixed";
  stack?: string;
  preview: string;
  messageCount: number;
}

export interface ConversationHistoryMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: string;
  source: "voice" | "text";
}

export interface ConversationRecord extends ConversationSummary {
  messages: ConversationHistoryMessage[];
}

export interface AgendaCalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendarId: string;
  calendarTitle: string;
  sourceTitle: string;
  location?: string;
}

export interface AgendaCalendarColumn {
  id: string;
  title: string;
  sourceTitle: string;
  sourceType?: string;
  color?: string;
  access: "none" | "read" | "write";
  ignoreOverlaps?: boolean;
  events: AgendaCalendarEvent[];
}

export interface AgendaBoard {
  view: "today" | "week";
  timeZone: string;
  start: string;
  end: string;
  dateLabel?: string;
  rangeLabel?: string;
  focusDate: string;
  todayDate: string;
  dayOffset?: number;
  focusLabel?: string;
  calendars: AgendaCalendarColumn[];
  error?: string;
}

export interface AgendaTimeBlock {
  id: string;
  name: string;
  start: string;
  end: string;
  repeat: "all" | "weekdays" | "weekends" | "custom";
  days: number[];
  calendarId: string;
  categoryIds: string[];
  activeOnDate?: boolean;
}

export interface OpenAppleReminder {
  id: string;
  title: string;
  due: string | null;
}

export type FitnessItemStatus = "scheduled" | "in_progress" | "completed" | "skipped";
export type FitnessMealType = "breakfast" | "lunch" | "dinner" | "snack";

export interface FitnessMeal {
  id: string;
  name: string;
  mealType: FitnessMealType;
  servings?: number;
  status: FitnessItemStatus;
  notes?: string;
}

export interface FitnessWorkout {
  id: string;
  name: string;
  status: FitnessItemStatus;
  notes?: string;
}

export interface FitnessDayPlan {
  date: string;
  timezone: string;
  asOf: string;
  meals: FitnessMeal[];
  workouts: FitnessWorkout[];
}

export type MedicinePeriod = "morning" | "midday" | "evening";
export type MedicineDays = "daily" | number[];
export type MedicineLogMode = "only" | "all" | "except" | "undo" | "status";

export interface MedicineItem {
  id: string;
  name: string;
  quantity: string;
  period: MedicinePeriod;
  instruction: string;
  days: MedicineDays;
  labelText: string;
  needsReview: boolean;
  imageId?: string;
  taken: boolean;
  dueToday: boolean;
}

export interface MedicineSchedule {
  dayKey: string;
  items: MedicineItem[];
  summary?: string;
}

export interface BriefingPrefs {
  launchesMode: "on" | "off" | "request";
  launchLocationIds: string;
  includeCrypto: boolean;
  cryptoId: string;
  includeMetals: boolean;
  metalSymbol: "gold" | "silver";
  includeIngestedNotes: boolean;
  includeFitness?: boolean;
  includeFinance?: boolean;
  newsSources: string[];
  agendaCalendarIds: string[];
}

export interface BriefingIntegrationSource {
  id: "fitness" | "finance";
  label: string;
  provides: string[];
  connected: boolean;
}

export interface BriefingPrefsCatalog {
  launchSites: Array<{ id: string; label: string }>;
  crypto: Array<{ id: string; label: string }>;
  metals: Array<{ id: string; label: string }>;
  newsSources: string[];
  calendars: Array<{ id: string; label: string }>;
  integrations?: BriefingIntegrationSource[];
  launchesModes: Array<{ id: string; label: string }>;
}

export interface VerifyReport {
  ok: boolean;
  checked: { memories: number; assertions: number; artifacts: number; drefs: number };
  problems: { kind: string; id: string; detail: string }[];
  verifiedAt: string;
}

export interface RebuildReport {
  rebuiltAt: string;
  prunedReferences: number;
  indexed: { memories: number; distinctTerms: number; reminders: number };
}

/** A capture waiting for the desktop to become reachable (§11.3). */
export interface OutboxItem {
  id: string;
  text: string;
  createdAt: string;
  files: { uri: string; name: string; mimeType: string }[];
  attempts: number;
  lastError: string | null;
}

/** Force-sim snapshot from GET /api/memory/graph (mirrors desktop graph UI). */
export interface GraphNode {
  id: string;
  label: string;
  type: string;
  schemaType: string | null;
  searchText: string;
  degree: number;
  updatedAt: string | null;
  addedAt?: string | null;
}

export interface GraphLink {
  source: string;
  target: string;
  predicate: string;
}

export interface MemoryGraphSnapshot {
  root: string;
  generatedAt: string;
  stats: {
    nodes: number;
    links: number;
    recordsIndexed: number;
    edgesIndexed: number;
    packagesOnDisk: number;
    rebuilt: boolean;
  };
  nodes: GraphNode[];
  links: GraphLink[];
}

export interface MemoryGraphNeighbor {
  predicate: string;
  direction: "out" | "in";
  id: string;
  label: string;
  type: string;
}

export type AudioNoteTemplate = "meeting" | "brainstorm" | "checkin" | "freeform";
export type AudioNoteStatus = "processing" | "completed" | "failed";

export interface AudioNoteActionItem {
  text: string;
  assignee?: string;
  dueDate?: string;
}

export interface AudioNotePhotoAnalysis {
  summary: string;
  fullText: string;
  handwrittenNotes: Array<{ content: string; location?: string } | string>;
  names: string[];
  dates: string[];
  places: string[];
  objects: string[];
  documentType?: string;
  backend?: string;
  model?: string;
}

export interface AudioNotePhoto {
  id: string;
  artifactId: string;
  fileEntityId: string | null;
  filename: string;
  mimeType: string;
  offsetSeconds: number;
  capturedAt: string;
  url: string;
  analysisStatus: "pending" | "completed" | "failed";
  analysis?: AudioNotePhotoAnalysis;
  analysisError?: string;
  sourceVideoId?: string;
}

export interface AudioNoteVideo {
  id: string;
  artifactId: string;
  fileEntityId: string | null;
  filename: string;
  mimeType: string;
  offsetSeconds: number;
  durationSeconds: number;
  audioFileOffsetSeconds: number;
  capturedAt: string;
  url: string;
  posterPhotoId?: string;
}

export interface AudioNote {
  id: string;
  title: string;
  template: AudioNoteTemplate;
  processingStatus: AudioNoteStatus;
  summary: string;
  takeaways: string[];
  nextSteps: AudioNoteActionItem[];
  openQuestions: string[];
  attendees: { name: string }[];
  location?: string | null;
  transcript: string;
  audioUrl: string;
  artifactId: string | null;
  fileEntityId: string | null;
  episodeId: string;
  durationSeconds: number | null;
  createdAt: string;
  updatedAt: string;
  jobId?: string;
  job?: AudioNoteJob | null;
  expandedSummary?: string | null;
  expandedTakeaways?: string[];
  photos?: AudioNotePhoto[];
  videos?: AudioNoteVideo[];
  expectedVideos?: number;
  videoAudioStitched?: boolean;
}

export interface AudioNoteJob {
  id: string;
  noteId: string;
  status: "queued" | "processing" | "completed" | "failed";
  progress: number;
  message: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NoteUploadSession {
  id: string;
  filename: string;
  mimeType: string;
  byteLength: number;
  chunkSize: number;
  totalChunks: number;
  received: number[];
  status: "uploading" | "assembling" | "completed" | "failed";
  noteId?: string;
  jobId?: string;
  error?: string;
}

export interface MemoryGraphNodeDetail {
  index: {
    id: string;
    logical_id?: string;
    record_type: string;
    schema_type?: string | null;
    name?: string | null;
    search_text?: string | null;
    updated_at?: string | null;
  } | null;
  revision: {
    id?: string;
    type?: string;
    name?: string;
    text?: string;
    schema?: Record<string, unknown>;
    predicate?: string;
    object?: string;
    [key: string]: unknown;
  } | null;
  neighbors: MemoryGraphNeighbor[];
  file?: {
    artifactId: string;
    mimeType: string;
    filename: string;
    url: string;
    kind: "image" | "pdf" | "text" | "audio" | "video";
  } | null;
  image?: {
    artifactId: string;
    mimeType: string;
    filename: string;
    url: string;
    kind: "image" | "pdf" | "text" | "audio" | "video";
  } | null;
  notePhotos?: AudioNotePhoto[];
}
