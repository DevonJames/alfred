import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  attachAudioNotePhoto,
  attachAudioNoteVideo,
  audioNoteFromEpisode,
  completeAudioNote,
  ingestAudioNote,
  patchAudioNoteDetails,
  updateAudioNoteExpanded,
  updateAudioNoteProgress,
} from "./audio-note-ingest.js";
import { OipLocalMemoryProvider } from "./oip-local/provider.js";

const FAKE_M4A = Buffer.from("fake-m4a-bytes");

describe("ingestAudioNote", () => {
  const dirs: string[] = [];
  const prevOip = process.env.ALFRED_MEMORY_OIP_PATH;
  const prevPersona = process.env.ALFRED_PERSONA_DIR;

  afterEach(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
    dirs.length = 0;
    if (prevOip === undefined) delete process.env.ALFRED_MEMORY_OIP_PATH;
    else process.env.ALFRED_MEMORY_OIP_PATH = prevOip;
    if (prevPersona === undefined) delete process.env.ALFRED_PERSONA_DIR;
    else process.env.ALFRED_PERSONA_DIR = prevPersona;
  });

  it("stores an audio artifact, file entity, episode, and metadata observations", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const result = await ingestAudioNote({
      filename: "standup.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Weekly standup",
      transcript: "We decided to ship the pricing change on Friday. Devon will write the email.",
      metadata: {
        summary: "Team agreed to ship pricing on Friday.",
        takeaways: ["Ship the pricing change Friday"],
        nextSteps: [{ text: "Write the pricing email", assignee: "Devon", dueDate: "2026-09-08" }],
        openQuestions: ["Does marketing need a heads-up?"],
        attendees: ["Devon"],
        template: "meeting",
      },
    });

    expect(result.mode).toBe("audio_note");
    expect(result.artifactId).toBeTruthy();
    expect(result.fileEntityId).toBeTruthy();
    expect(result.episodeId).toBeTruthy();
    expect(result.created.episodes).toBe(1);
    expect(result.created.entities).toBe(1);
    expect(result.created.observations).toBeGreaterThanOrEqual(4);

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const fileHits = provider.sqlite.findByName("standup.m4a", "Entity");
    expect(fileHits.length).toBeGreaterThan(0);
    const file = await provider.resolveRef(fileHits[0]!.id);
    expect(file?.drefs.sourceArtifact).toBe(result.artifactId);
    expect(file?.schemaType).toBe("https://schema.org/AudioObject");
    expect(file?.provenance?.sourceType).toBe("audio_note");

    const episode = await provider.resolveRef(result.episodeId);
    expect(episode?.type).toBe("Episode");
    expect(episode?.drefs.sourceArtifact).toBe(result.artifactId);
    expect(episode?.drefs.recording).toBe(result.fileEntityId);
    expect(episode?.schema?.processingStatus).toBe("completed");
    expect(episode?.schema?.takeaways).toEqual(["Ship the pricing change Friday"]);
    expect(provider.sqlite.listAudioNoteEpisodes(10).some((row) => row.id === result.episodeId)).toBe(
      true,
    );

    const retrieved = await provider.retrieve({
      text: "what were the action items from the weekly standup note",
      limit: 10,
    });
    expect(retrieved.items.some((i) => /source=audio note/.test(i.content))).toBe(true);
    expect(retrieved.items.some((i) => /note=Weekly standup/.test(i.content))).toBe(true);
    expect(retrieved.items.some((i) => /pricing|Write the pricing email/i.test(i.content))).toBe(true);

    const actionHits = provider.sqlite.findBySearchSubstring("Write the pricing email");
    expect(actionHits.length).toBeGreaterThan(0);
    const action = await provider.resolveRef(actionHits[0]!.id);
    expect(action?.remindAt).toBe("2026-09-08");
    expect(action?.reminderStatus).toBe("pending");
  });

  it("can write a growing transcript without replacing metadata", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-progress-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const result = await ingestAudioNote({
      filename: "tour.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Rental tour",
      transcript: "",
      metadata: {
        summary: "",
        takeaways: [],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        template: "meeting",
      },
    });

    await updateAudioNoteProgress({
      episodeId: result.episodeId,
      transcript: "Kitchen has new appliances.",
      processingStatus: "processing",
      durationSeconds: 5400,
    });

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const episode = await provider.resolveRef(result.episodeId);
    expect(episode?.schema?.transcript).toBe("Kitchen has new appliances.");
    expect(episode?.schema?.processingStatus).toBe("processing");
    expect(episode?.schema?.durationSeconds).toBe(5400);
  });

  it("attaches a still and keeps it when the note completes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-photo-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const started = await ingestAudioNote({
      filename: "lecture.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Lecture",
      transcript: "",
      metadata: {
        summary: "",
        takeaways: [],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        template: "meeting",
      },
    });

    const photo = await attachAudioNotePhoto({
      episodeId: started.episodeId,
      filename: "slide.jpg",
      bytes: Buffer.from("fake-jpeg"),
      mimeType: "image/jpeg",
      offsetSeconds: 94,
      analysis: {
        summary: "A slide about pricing.",
        fullText: "Q3 pricing change ships Friday",
        handwrittenNotes: [],
        names: [],
        dates: ["Friday"],
        places: [],
        objects: ["slide"],
        documentType: "screenshot",
      },
      analysisStatus: "completed",
    });

    expect(photo.offsetSeconds).toBe(94);
    expect(photo.analysis?.fullText).toContain("pricing");

    const providerBefore = new OipLocalMemoryProvider(path.join(root, "oip"));
    const fileHits = providerBefore.sqlite.findBySearchSubstring("Lecture · still at");
    expect(fileHits.length).toBeGreaterThan(0);
    const entityHit = fileHits.find((row) => row.record_type === "Entity") ?? fileHits[0]!;
    const file = await providerBefore.resolveRef(entityHit.id);
    expect(file?.type).toBe("Entity");
    expect(file?.schemaType).toBe("https://schema.org/ImageObject");
    expect(file?.drefs.isPartOf).toBe(started.episodeId);
    expect(file?.drefs.sourceArtifact).toBe(photo.artifactId);
    expect(file?.alfred?.entityClass).toBe("audio_note_photo");

    const artifact = await providerBefore.resolveRef(photo.artifactId);
    expect(artifact?.type).toBe("Artifact");
    expect(artifact?.drefs.isPartOf).toBe(started.episodeId);
    expect(artifact?.originalFilename).toBe("slide.jpg");

    const episodeBefore = await providerBefore.resolveRef(started.episodeId);
    const hasPart = episodeBefore?.drefs.hasPart;
    const hasPartIds = Array.isArray(hasPart) ? hasPart : [hasPart];
    expect(hasPartIds).toContain(file?.id);

    const inbound = providerBefore.sqlite.edgesTo(started.episodeId);
    expect(inbound.some((edge) => edge.source_id === file?.id && edge.predicate === "isPartOf")).toBe(true);
    const outbound = providerBefore.sqlite.edgesFrom(started.episodeId);
    expect(outbound.some((edge) => edge.target_id === file?.id && edge.predicate === "hasPart")).toBe(true);
    expect((fileHits[0]?.search_text ?? "").toLowerCase()).toMatch(/photo|still|image/);

    await completeAudioNote({
      episodeId: started.episodeId,
      transcript: "We walked through the pricing slide.",
      metadata: {
        summary: "Walked through the pricing slide.",
        takeaways: ["Pricing ships Friday"],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        template: "meeting",
      },
    });

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const episode = await provider.resolveRef(started.episodeId);
    const parsed = audioNoteFromEpisode(episode!);
    expect(parsed.photos).toHaveLength(1);
    expect(parsed.photos[0]?.offsetSeconds).toBe(94);
    expect(parsed.photos[0]?.analysis?.fullText).toContain("Q3 pricing");
    expect(parsed.summary).toBe("Walked through the pricing slide.");
    const hasPartAfter = episode?.drefs.hasPart;
    const hasPartAfterIds = Array.isArray(hasPartAfter) ? hasPartAfter : [hasPartAfter];
    expect(hasPartAfterIds).toContain(file?.id);
  });

  it("keeps the brief summary when an expanded version is saved", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-expand-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const started = await ingestAudioNote({
      filename: "long.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Long tour",
      transcript: "Kitchen has new appliances.",
      metadata: {
        summary: "Walked the kitchen.",
        takeaways: ["New appliances"],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        template: "meeting",
      },
    });

    await updateAudioNoteExpanded({
      episodeId: started.episodeId,
      summary: "A longer walkthrough of the kitchen, including the appliance brands and layout.",
      takeaways: ["New appliances", "Layout works for two cooks", "Need to measure the pantry"],
    });

    await completeAudioNote({
      episodeId: started.episodeId,
      transcript: "Kitchen has new appliances.",
      metadata: {
        summary: "Walked the kitchen.",
        takeaways: ["New appliances"],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        template: "meeting",
      },
    });

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const parsed = audioNoteFromEpisode((await provider.resolveRef(started.episodeId))!);
    expect(parsed.summary).toBe("Walked the kitchen.");
    expect(parsed.takeaways).toEqual(["New appliances"]);
    expect(parsed.expandedSummary).toContain("appliance brands");
    expect(parsed.expandedTakeaways).toHaveLength(3);
  });

  it("lets a user correct inferred attendees without rewriting the brief", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-edit-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const started = await ingestAudioNote({
      filename: "names.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Standup",
      transcript: "Sara and Devon talked.",
      metadata: {
        summary: "Covered the standup.",
        takeaways: ["Ship Friday"],
        nextSteps: [{ text: "Write the email", assignee: "Deven" }],
        openQuestions: [],
        attendees: ["Deven", "Sarah", "Alex"],
        template: "meeting",
      },
    });

    await completeAudioNote({
      episodeId: started.episodeId,
      transcript: "Sara and Devon talked.",
      metadata: {
        summary: "Covered the standup.",
        takeaways: ["Ship Friday"],
        nextSteps: [{ text: "Write the email", assignee: "Devon" }],
        openQuestions: [],
        attendees: ["Devon", "Sara"],
        template: "meeting",
      },
      writeObservations: false,
    });

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const parsed = audioNoteFromEpisode((await provider.resolveRef(started.episodeId))!);
    expect(parsed.summary).toBe("Covered the standup.");
    expect(parsed.takeaways).toEqual(["Ship Friday"]);
    expect(parsed.attendees).toEqual(["Devon", "Sara"]);
    expect(parsed.nextSteps[0]).toEqual({ text: "Write the email", assignee: "Devon" });
  });

  it("keeps successive detail edits on a shared provider without a full rebuild", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-edit-shared-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const started = await ingestAudioNote({
      filename: "names.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Standup",
      transcript: "Sara and Devon talked.",
      metadata: {
        summary: "Covered the standup.",
        takeaways: ["Ship Friday"],
        nextSteps: [{ text: "Write the email", assignee: "Deven" }],
        openQuestions: [],
        attendees: ["Deven"],
        template: "meeting",
      },
      provider,
    });

    const first = await provider.resolveRef(started.episodeId);
    const learnedAt = first?.provenance?.learnedAt || first?.learnedAt || first?.createdAt;

    await completeAudioNote({
      episodeId: started.episodeId,
      transcript: "Sara and Devon talked.",
      metadata: {
        summary: "Covered the standup.",
        takeaways: ["Ship Friday"],
        nextSteps: [{ text: "Write the email", assignee: "Devon" }],
        openQuestions: [],
        attendees: ["Devon"],
        template: "meeting",
        location: "Alexandria",
      },
      writeObservations: false,
      provider,
    });

    await completeAudioNote({
      episodeId: started.episodeId,
      transcript: "Sara and Devon talked.",
      metadata: {
        summary: "Covered the standup.",
        takeaways: ["Ship Friday", "Weekly cadence"],
        nextSteps: [{ text: "Write the email", assignee: "Devon" }],
        openQuestions: ["When is the launch?"],
        attendees: ["Devon", "Sara"],
        template: "meeting",
        location: "Alexandria",
      },
      writeObservations: false,
      provider,
    });

    const latest = await provider.resolveRef(started.episodeId);
    const parsed = audioNoteFromEpisode(latest!);
    expect(parsed.takeaways).toEqual(["Ship Friday", "Weekly cadence"]);
    expect(parsed.attendees).toEqual(["Devon", "Sara"]);
    expect(parsed.openQuestions).toEqual(["When is the launch?"]);
    expect(parsed.location).toBe("Alexandria");
    expect(latest?.provenance?.learnedAt || latest?.learnedAt).toBe(learnedAt);
    expect(provider.sqlite.listByType("Episode", 10).some((row) => row.id === started.episodeId)).toBe(
      true,
    );
  });

  it("patches note details without rewriting the transcript revision payload", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-patch-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const started = await ingestAudioNote({
      filename: "edit.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Standup",
      transcript: "Sara and Devon talked.",
      metadata: {
        summary: "Covered the standup.",
        takeaways: ["Ship Friday"],
        nextSteps: [],
        openQuestions: [],
        attendees: ["Deven"],
        template: "meeting",
      },
      provider,
    });
    await patchAudioNoteDetails({
      episodeId: started.episodeId,
      title: "Standup",
      metadata: {
        summary: "Covered the standup.",
        takeaways: ["Ship Friday"],
        nextSteps: [],
        openQuestions: [],
        attendees: ["Devon", "Sara"],
        template: "meeting",
        location: "Alexandria",
      },
      provider,
    });
    const parsed = audioNoteFromEpisode((await provider.resolveRef(started.episodeId))!);
    expect(parsed.attendees).toEqual(["Devon", "Sara"]);
    expect(parsed.location).toBe("Alexandria");
    expect(parsed.transcript).toBe("Sara and Devon talked.");
  });

  it("attaches a video and keeps it when the note completes", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "alfred-audionote-video-"));
    dirs.push(root);
    process.env.ALFRED_MEMORY_OIP_PATH = path.join(root, "oip");
    process.env.ALFRED_PERSONA_DIR = path.join(root, "persona");

    const started = await ingestAudioNote({
      filename: "walkthrough.m4a",
      bytes: FAKE_M4A,
      mimeType: "audio/mp4",
      title: "Walkthrough",
      transcript: "",
      metadata: {
        summary: "",
        takeaways: [],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        template: "meeting",
      },
    });

    const video = await attachAudioNoteVideo({
      episodeId: started.episodeId,
      filename: "clip.mov",
      bytes: Buffer.from("fake-mov"),
      mimeType: "video/quicktime",
      offsetSeconds: 42,
      durationSeconds: 8,
      audioFileOffsetSeconds: 40,
    });

    expect(video.offsetSeconds).toBe(42);
    expect(video.durationSeconds).toBe(8);
    expect(video.audioFileOffsetSeconds).toBe(40);

    const providerBefore = new OipLocalMemoryProvider(path.join(root, "oip"));
    const fileHits = providerBefore.sqlite.findBySearchSubstring("Walkthrough · video at");
    expect(fileHits.length).toBeGreaterThan(0);
    const entityHit = fileHits.find((row) => row.record_type === "Entity") ?? fileHits[0]!;
    const file = await providerBefore.resolveRef(entityHit.id);
    expect(file?.type).toBe("Entity");
    expect(file?.schemaType).toBe("https://schema.org/VideoObject");
    expect(file?.drefs.isPartOf).toBe(started.episodeId);
    expect(file?.drefs.sourceArtifact).toBe(video.artifactId);
    expect(file?.alfred?.entityClass).toBe("audio_note_video");

    const artifact = await providerBefore.resolveRef(video.artifactId);
    expect(artifact?.type).toBe("Artifact");
    expect(artifact?.drefs.isPartOf).toBe(started.episodeId);
    expect(artifact?.originalFilename).toBe("clip.mov");

    const episodeBefore = await providerBefore.resolveRef(started.episodeId);
    const hasPart = episodeBefore?.drefs.hasPart;
    const hasPartIds = Array.isArray(hasPart) ? hasPart : [hasPart];
    expect(hasPartIds).toContain(file?.id);

    const inbound = providerBefore.sqlite.edgesTo(started.episodeId);
    expect(inbound.some((edge) => edge.source_id === file?.id && edge.predicate === "isPartOf")).toBe(true);
    const outbound = providerBefore.sqlite.edgesFrom(started.episodeId);
    expect(outbound.some((edge) => edge.target_id === file?.id && edge.predicate === "hasPart")).toBe(true);
    expect((fileHits[0]?.search_text ?? "").toLowerCase()).toMatch(/video/);

    await completeAudioNote({
      episodeId: started.episodeId,
      transcript: "We filmed the whiteboard.",
      metadata: {
        summary: "Filmed the whiteboard.",
        takeaways: [],
        nextSteps: [],
        openQuestions: [],
        attendees: [],
        template: "meeting",
      },
    });

    const provider = new OipLocalMemoryProvider(path.join(root, "oip"));
    const episode = await provider.resolveRef(started.episodeId);
    const parsed = audioNoteFromEpisode(episode!);
    expect(parsed.videos).toHaveLength(1);
    expect(parsed.videos[0]?.filename).toBe("clip.mov");
    expect(parsed.videos[0]?.offsetSeconds).toBe(42);
    expect(parsed.videos[0]?.audioFileOffsetSeconds).toBe(40);
    const hasPartAfter = episode?.drefs.hasPart;
    const hasPartAfterIds = Array.isArray(hasPartAfter) ? hasPartAfter : [hasPartAfter];
    expect(hasPartAfterIds).toContain(file?.id);
  });
});
