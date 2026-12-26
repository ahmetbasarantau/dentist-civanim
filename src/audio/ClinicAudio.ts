/**
 * Zero-asset procedural Web Audio API clinical audio engine for Dental Shift.
 * Produces pitch-shifting turbine whine, contra-angle torque, air-water spray,
 * percussion tap, cold spray, Rubber Dam clamp click, curing beeps, Apex Locator cadence,
 * pulpal proximity heartbeat, and Hoca stamp thud.
 */
export class ClinicAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private drillOsc: OscillatorNode | null = null;
  private drillSubOsc: OscillatorNode | null = null;
  private drillGain: GainNode | null = null;
  private sprayNoise: AudioBufferSourceNode | null = null;
  private sprayGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted = false;
  private lastHeartbeatAt = 0;
  private lastApexAt = 0;
  private lastCureBeepAt = 0;

  public unlock(): void {
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.42;
      this.masterGain.connect(this.ctx.destination);
      this.createNoiseBuffer();
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume();
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.03);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  private createNoiseBuffer(): void {
    if (!this.ctx) return;
    const len = this.ctx.sampleRate * 2;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    this.noiseBuffer = buf;
  }

  /** Continuous drill sound with real-time pitch & harshness based on tissue resistance. */
  public updateDrill(active: boolean, isHighSpeed: boolean, resistance: number): void {
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    if (!active) {
      if (this.drillGain) {
        this.drillGain.gain.setTargetAtTime(0, now, 0.045);
      }
      if (this.sprayGain) {
        this.sprayGain.gain.setTargetAtTime(0, now, 0.045);
      }
      return;
    }

    if (!this.drillOsc) {
      this.drillOsc = this.ctx.createOscillator();
      this.drillSubOsc = this.ctx.createOscillator();
      this.drillGain = this.ctx.createGain();
      const filter = this.ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 1800;
      filter.Q.value = 1.4;

      this.drillOsc.type = "sawtooth";
      this.drillSubOsc.type = "triangle";
      this.drillGain.gain.value = 0;

      this.drillOsc.connect(filter);
      this.drillSubOsc.connect(filter);
      filter.connect(this.drillGain);
      this.drillGain.connect(this.masterGain);
      this.drillOsc.start();
      this.drillSubOsc.start();

      if (this.noiseBuffer) {
        this.sprayNoise = this.ctx.createBufferSource();
        this.sprayNoise.buffer = this.noiseBuffer;
        this.sprayNoise.loop = true;
        const hp = this.ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 3400;
        this.sprayGain = this.ctx.createGain();
        this.sprayGain.gain.value = 0;
        this.sprayNoise.connect(hp);
        hp.connect(this.sprayGain);
        this.sprayGain.connect(this.masterGain);
        this.sprayNoise.start();
      }
    }

    const baseFreq = isHighSpeed ? 2150 : 340;
    const pitchDrop = resistance * (isHighSpeed ? 520 : 120);
    const freq = Math.max(120, baseFreq - pitchDrop + (Math.random() - 0.5) * 40);
    this.drillOsc.frequency.setTargetAtTime(freq, now, 0.025);
    this.drillSubOsc?.frequency.setTargetAtTime(freq * 0.5, now, 0.025);
    this.drillGain?.gain.setTargetAtTime(isHighSpeed ? 0.14 + resistance * 0.08 : 0.18 + resistance * 0.09, now, 0.025);
    this.sprayGain?.gain.setTargetAtTime(isHighSpeed ? 0.07 + resistance * 0.04 : 0.01, now, 0.03);
  }

  public stopAll(): void {
    this.updateDrill(false, true, 0);
  }

  private tone(freq: number, dur: number, type: OscillatorType = "sine", vol = 0.25, slideTo?: number): void {
    if (!this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  public playTap(): void {
    this.tone(920, 0.06, "triangle", 0.28, 340);
  }

  public playPercussion(sensitive: boolean): void {
    this.tone(sensitive ? 620 : 1180, sensitive ? 0.14 : 0.07, "triangle", 0.3, sensitive ? 280 : 620);
  }

  public playColdSpray(): void {
    if (!this.ctx || !this.masterGain || !this.noiseBuffer || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 4600;
    bp.Q.value = 0.9;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.38);
  }

  public playClampClick(): void {
    this.tone(1600, 0.05, "square", 0.18, 650);
    setTimeout(() => this.tone(980, 0.08, "triangle", 0.22, 420), 45);
  }

  public playCureBeep(): void {
    const nowMs = performance.now();
    if (nowMs - this.lastCureBeepAt < 950) return;
    this.lastCureBeepAt = nowMs;
    this.tone(1760, 0.09, "sine", 0.18);
  }

  public playApexBeep(distanceRatio: number): void {
    // distanceRatio: 1 = far, 0 = at 0.0mm apex
    const intervalMs = Math.max(120, 620 * distanceRatio);
    const nowMs = performance.now();
    if (nowMs - this.lastApexAt < intervalMs) return;
    this.lastApexAt = nowMs;
    const freq = distanceRatio < 0.08 ? 1980 : 880 + (1 - distanceRatio) * 820;
    this.tone(freq, distanceRatio < 0.08 ? 0.16 : 0.055, "sine", 0.2);
  }

  public playHeartbeat(intensity: number): void {
    const interval = Math.max(380, 920 - intensity * 480);
    const nowMs = performance.now();
    if (nowMs - this.lastHeartbeatAt < interval) return;
    this.lastHeartbeatAt = nowMs;
    this.tone(72, 0.12, "sine", 0.28 * intensity, 42);
    setTimeout(() => this.tone(58, 0.14, "sine", 0.20 * intensity, 38), 160);
  }

  public playPainAlert(): void {
    this.tone(240, 0.22, "sawtooth", 0.22, 130);
  }

  public playStamp(isSuccess: boolean): void {
    if (isSuccess) {
      this.tone(523.25, 0.14, "triangle", 0.25);
      setTimeout(() => this.tone(659.25, 0.14, "triangle", 0.25), 90);
      setTimeout(() => this.tone(783.99, 0.28, "triangle", 0.28), 180);
    } else {
      this.tone(260, 0.24, "sawtooth", 0.22, 145);
    }
  }
}
