/**
 * Speaks nothing. Local-only Talk still shows the reply as captions.
 * A future local speech server can replace this without changing the session.
 */
import { createId, type MultiContextTTSSession, type ProviderHealth, type ProviderManifest, type TTSProvider, type TtsChunk, type TtsDeliveryEvent, type TtsSynthesizeRequest } from "@alfred/contracts";

export const LOCAL_TEXT_TTS_PROVIDER_ID = "tts.local.text";

class TextSession implements MultiContextTTSSession {
  async openContext(): Promise<void> {}

  async *synthesizeToContext(
    contextId: string,
    text: string,
  ): AsyncIterable<TtsDeliveryEvent> {
    const responseSegmentId = contextId;
    yield {
      type: "audio-buffered",
      responseSegmentId,
      contextId,
      audioStartMs: 0,
      audioEndMs: 0,
    };
    yield {
      type: "word-aligned",
      responseSegmentId,
      contextId,
      word: text,
      characterStart: 0,
      characterEnd: text.length,
      audioStartMs: 0,
      audioEndMs: 0,
    };
    yield {
      type: "playback-confirmed",
      responseSegmentId,
      contextId,
      playedThroughMs: 0,
      deliveredText: text,
    };
  }

  async closeContext(): Promise<void> {}
  async close(): Promise<void> {}
}

export class LocalTextTTSProvider implements TTSProvider {
  readonly manifest: ProviderManifest = {
    id: LOCAL_TEXT_TTS_PROVIDER_ID,
    displayName: "Local text (no speech synthesis)",
    kind: "tts",
    version: "0.1.0",
    capabilities: ["tts"],
  };

  async healthCheck(): Promise<ProviderHealth> {
    return {
      providerId: this.manifest.id,
      status: "healthy",
      checkedAt: new Date().toISOString(),
      message: "Replies are shown as text. No local speech synthesizer is configured.",
    };
  }

  async *synthesize(request: TtsSynthesizeRequest): AsyncIterable<TtsChunk> {
    yield {
      chunkId: createId("tts"),
      text: request.text,
      durationMs: 0,
    };
  }

  async openMultiContextSession(): Promise<MultiContextTTSSession> {
    return new TextSession();
  }
}
