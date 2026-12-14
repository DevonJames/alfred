/**
 * Live oscilloscope + spectral bars driven by Web Audio AnalyserNode
 * attached to Alfred's remote MediaStreamTrack (not a canned loop).
 * Extra surfaces (Agenda, the shell meter) are the same paint.
 */

type WaveCanvas = HTMLCanvasElement | OffscreenCanvas;

interface Mirror {
  id: string;
  canvas: OffscreenCanvas;
}

export class LiveWaveform {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly mirrors: Mirror[] = [];
  private audioCtx?: AudioContext;
  private analyser?: AnalyserNode;
  private source?: MediaStreamAudioSourceNode;
  private raf = 0;
  private live = false;
  private timeData = new Uint8Array(0);
  private freqData = new Uint8Array(0);
  private smoothed = 0;
  private phase = 0;
  private barEnv: number[] = [];
  private onLevel?: (rms: number) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d context unavailable");
    this.ctx = ctx;
    if (typeof MutationObserver !== "undefined" && document.body) {
      const observer = new MutationObserver(() => {
        if (!this.raf) this.paintAll(this.live && !!this.analyser);
      });
      observer.observe(document.body, { attributes: true, attributeFilter: ["data-appearance"] });
    }
  }

  setLevelHandler(handler: (rms: number) => void): void {
    this.onLevel = handler;
  }

  /** Same paint as Talk, on a canvas that lives in Agenda or the shell. */
  setMirror(id: string, canvas: OffscreenCanvas): void {
    const existing = this.mirrors.findIndex((mirror) => mirror.id === id);
    if (existing >= 0) this.mirrors.splice(existing, 1);
    this.mirrors.push({ id, canvas });
    this.requestFrame();
  }

  resizeMirror(id: string, width: number, height: number): void {
    const mirror = this.mirrors.find((item) => item.id === id);
    if (!mirror || width < 1 || height < 1) return;
    if (mirror.canvas.width !== width || mirror.canvas.height !== height) {
      mirror.canvas.width = width;
      mirror.canvas.height = height;
    }
  }

  async attach(track: MediaStreamTrack): Promise<void> {
    this.releaseAudio();
    this.audioCtx = new AudioContext();
    if (this.audioCtx.state === "suspended") {
      await this.audioCtx.resume();
    }
    const stream = new MediaStream([track]);
    this.source = this.audioCtx.createMediaStreamSource(stream);
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.72;
    this.source.connect(this.analyser);
    // Do not connect to destination — HTMLAudioElement already plays the track.
    this.timeData = new Uint8Array(this.analyser.fftSize);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    this.live = true;
    this.requestFrame();
  }

  detach(): void {
    this.live = false;
    this.releaseAudio();
    this.paintAll(false);
    if (this.mirrors.length) this.requestFrame();
    else this.cancel();
  }

  private releaseAudio(): void {
    try {
      this.source?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      this.analyser?.disconnect();
    } catch {
      /* ignore */
    }
    void this.audioCtx?.close();
    this.source = undefined;
    this.analyser = undefined;
    this.audioCtx = undefined;
  }

  private cancel(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private requestFrame(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(this.loop);
  }

  private loop = (): void => {
    this.raf = 0;
    const analyser = this.live ? this.analyser : undefined;
    if (analyser) {
      analyser.getByteTimeDomainData(this.timeData);
      analyser.getByteFrequencyData(this.freqData);
      let sumSq = 0;
      for (let i = 0; i < this.timeData.length; i++) {
        const v = (this.timeData[i]! - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / this.timeData.length);
      this.smoothed = this.smoothed * 0.82 + rms * 0.18;
      this.onLevel?.(this.smoothed);
      this.phase += 0.02 + this.smoothed * 0.35;
      this.paintAll(true);
    } else {
      this.paintAll(false);
    }
    if (this.live || this.mirrors.length) this.requestFrame();
  };

  private fitCanvas(): void {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  private paintAll(active: boolean): void {
    this.fitCanvas();
    this.paint(this.ctx, this.canvas.width, this.canvas.height, active);
    for (let i = this.mirrors.length - 1; i >= 0; i--) {
      const mirror = this.mirrors[i]!;
      const g = mirror.canvas.getContext("2d");
      if (!g) {
        this.mirrors.splice(i, 1);
        continue;
      }
      try {
        this.paint(g, mirror.canvas.width, mirror.canvas.height, active);
      } catch {
        this.mirrors.splice(i, 1);
      }
    }
  }

  private appearance(): "dark-tech" | "dark-basic" {
    return document.body?.dataset.appearance === "dark-basic" ? "dark-basic" : "dark-tech";
  }

  private paint(
    g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean,
  ): void {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, w, h);
    if (this.appearance() === "dark-basic") {
      this.paintBasic(g, w, h, active);
      return;
    }
    if (!active || !this.analyser) {
      g.strokeStyle = "rgba(61, 255, 196, 0.25)";
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(0, h / 2);
      g.lineTo(w, h / 2);
      g.stroke();
      return;
    }

    const bloom = g.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, w * 0.45);
    bloom.addColorStop(0, `rgba(61, 255, 196, ${0.04 + this.smoothed * 0.25})`);
    bloom.addColorStop(1, "rgba(61, 255, 196, 0)");
    g.fillStyle = bloom;
    g.fillRect(0, 0, w, h);

    const bars = 64;
    const barW = w / bars;
    for (let i = 0; i < bars; i++) {
      const idx = Math.floor((i / bars) * this.freqData.length * 0.45);
      const mag = (this.freqData[idx] ?? 0) / 255;
      const bh = mag * h * 0.38;
      const x = i * barW;
      const alpha = 0.12 + mag * 0.45;
      g.fillStyle = `rgba(255, 179, 71, ${alpha})`;
      g.fillRect(x + 1, h / 2 - bh, barW - 2, bh);
      g.fillStyle = `rgba(61, 255, 196, ${alpha * 0.7})`;
      g.fillRect(x + 1, h / 2, barW - 2, bh * 0.85);
    }

    g.lineWidth = 2.2;
    g.strokeStyle = `rgba(215, 246, 255, ${0.55 + this.smoothed})`;
    g.shadowColor = "rgba(61, 255, 196, 0.65)";
    g.shadowBlur = 12 + this.smoothed * 28;
    g.beginPath();
    const step = Math.max(1, Math.floor(this.timeData.length / w));
    for (let x = 0; x < w; x++) {
      const dataIndex = Math.min(this.timeData.length - 1, x * step);
      const v = (this.timeData[dataIndex]! - 128) / 128;
      const y = h / 2 + v * (h * 0.42) * (0.35 + this.smoothed * 2.2);
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    g.shadowBlur = 0;

    g.strokeStyle = `rgba(61, 255, 196, ${0.2 + this.smoothed * 0.35})`;
    g.lineWidth = 1.2;
    g.beginPath();
    for (let x = 0; x < w; x++) {
      const dataIndex = Math.min(this.timeData.length - 1, x * step);
      const v = (this.timeData[dataIndex]! - 128) / 128;
      const y =
        h / 2 +
        v * (h * 0.28) * (0.3 + this.smoothed * 1.6) +
        Math.sin(this.phase + x * 0.02) * (2 + this.smoothed * 8);
      if (x === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();

    g.strokeStyle = "rgba(111, 143, 163, 0.35)";
    g.lineWidth = 1;
    g.setLineDash([4, 6]);
    g.beginPath();
    g.moveTo(0, h / 2);
    g.lineTo(w, h / 2);
    g.stroke();
    g.setLineDash([]);
  }

  /** Quiet white ribbon for Dark basic. Dark tech keeps the mint scope above. */
  private paintBasic(
    g: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    w: number,
    h: number,
    active: boolean,
  ): void {
    const mid = h / 2;
    if (!active || !this.analyser) {
      g.strokeStyle = "rgba(255, 255, 255, 0.22)";
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(w * 0.08, mid);
      g.lineTo(w * 0.92, mid);
      g.stroke();
      return;
    }

    const wash = g.createLinearGradient(0, 0, 0, h);
    const glow = 0.015 + this.smoothed * 0.07;
    wash.addColorStop(0, "rgba(255, 255, 255, 0)");
    wash.addColorStop(0.5, `rgba(255, 255, 255, ${glow})`);
    wash.addColorStop(1, "rgba(255, 255, 255, 0)");
    g.fillStyle = wash;
    g.fillRect(0, 0, w, h);

    const bars = 42;
    if (this.barEnv.length !== bars) this.barEnv = new Array<number>(bars).fill(0);
    const span = w * 0.76;
    const origin = (w - span) / 2;
    const gap = span / bars;
    g.lineCap = "round";
    g.lineWidth = Math.max(1.25, gap * 0.28);
    for (let i = 0; i < bars; i++) {
      const idx = Math.floor((i / bars) * this.freqData.length * 0.42);
      const mag = (this.freqData[idx] ?? 0) / 255;
      const env = (this.barEnv[i] ?? 0) * 0.78 + mag * 0.22;
      this.barEnv[i] = env;
      const shaped = Math.pow(env, 0.7);
      const bh = Math.max(1.5, shaped * h * 0.3);
      const x = origin + (i + 0.5) * gap;
      g.strokeStyle = `rgba(255, 255, 255, ${0.07 + shaped * 0.28})`;
      g.beginPath();
      g.moveTo(x, mid - bh);
      g.lineTo(x, mid + bh);
      g.stroke();
    }

    const step = Math.max(1, Math.floor(this.timeData.length / w));
    const amp = h * 0.34 * (0.28 + this.smoothed * 1.5);
    const trace = (scale: number, offset: number): void => {
      g.beginPath();
      for (let x = 0; x < w; x++) {
        const dataIndex = Math.min(this.timeData.length - 1, x * step + offset);
        const v = (this.timeData[dataIndex]! - 128) / 128;
        const y = mid + v * amp * scale;
        if (x === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
    };

    g.lineCap = "butt";
    g.lineJoin = "round";
    g.lineWidth = 1.15;
    g.strokeStyle = "rgba(255, 255, 255, 0.16)";
    trace(0.62, 18);
    g.stroke();

    g.lineWidth = 1.35;
    g.strokeStyle = `rgba(255, 255, 255, ${0.72 + Math.min(0.22, this.smoothed)})`;
    g.shadowColor = "rgba(255, 255, 255, 0.28)";
    g.shadowBlur = 8;
    trace(1, 0);
    g.stroke();
    g.shadowBlur = 0;

    g.strokeStyle = "rgba(255, 255, 255, 0.14)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(w * 0.08, mid);
    g.lineTo(w * 0.92, mid);
    g.stroke();

    g.globalCompositeOperation = "destination-in";
    const fade = g.createLinearGradient(0, 0, w, 0);
    fade.addColorStop(0, "rgba(0, 0, 0, 0)");
    fade.addColorStop(0.07, "rgba(0, 0, 0, 1)");
    fade.addColorStop(0.93, "rgba(0, 0, 0, 1)");
    fade.addColorStop(1, "rgba(0, 0, 0, 0)");
    g.fillStyle = fade;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = "source-over";
  }
}
