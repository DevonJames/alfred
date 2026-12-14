import { SelfVoiceGate } from "@alfred/core";
import { AudioFrame, FrameProcessor } from "@livekit/rtc-node";

/**
 * The same self-voice gate the cascade stack uses: compare the mic to the
 * audio Alfred is playing, drop only the frames that match, and let a real
 * interruption through. The microphone stays open.
 */
export class GptLiveSelfVoice {
  readonly gate = new SelfVoiceGate();
  readonly input = new SelfVoiceInput(this.gate);

  /** Outbound TTS. Armed while this audio is what the room is playing. */
  hearOwnVoice(frame: AudioFrame): void {
    this.gate.arm();
    this.gate.pushReference(asPcm(frame));
  }

  /** Room echo after he stops, then the gate opens on its own. */
  tail(ms = 2500): void {
    this.gate.armCooldown(ms);
  }

  /** He was cut off. Forget the reply so the user's voice is not gated. */
  interrupted(): void {
    this.gate.clear();
  }
}

class SelfVoiceInput extends FrameProcessor<AudioFrame> {
  private enabled = true;

  constructor(private readonly gate: SelfVoiceGate) {
    super();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  process(frame: AudioFrame): AudioFrame {
    if (!this.enabled || !this.gate.isSelfEcho(asPcm(frame))) return frame;
    return new AudioFrame(
      new Int16Array(frame.samplesPerChannel * frame.channels),
      frame.sampleRate,
      frame.channels,
      frame.samplesPerChannel,
    );
  }

  close(): void {
    this.gate.clear();
  }
}

function asPcm(frame: AudioFrame) {
  const bytes = new Uint8Array(frame.data.byteLength);
  bytes.set(new Uint8Array(frame.data.buffer, frame.data.byteOffset, frame.data.byteLength));
  return {
    data: bytes,
    sampleRate: frame.sampleRate,
    channels: frame.channels,
    samplesPerChannel: frame.samplesPerChannel,
  };
}
