/**
 * SoundFX — tiny Web Audio synthesizer for the game's UI/physics cues.
 *
 * No external audio files, no Phaser sound manager, no preload: every sound is
 * generated on the fly from OscillatorNode + GainNode. All cues are short
 * (<150ms) and quiet by default; a single master gain + mute toggle gate them.
 *
 * Browser rules we respect:
 * - The AudioContext is created/resumed only inside a user gesture (call
 *   `SFX.resume()` from a pointerdown handler). Before that, every cue is a
 *   silent no-op — nothing throws.
 * - If Web Audio is unavailable or anything throws, we fail silently: sound
 *   must never break the game or spam the console.
 *
 * Mute state lives in-memory here; the scene persists it server-side per user
 * (no localStorage — the webview sandbox doesn't reliably keep it).
 */

const MASTER_VOL = 0.35; // quiet by default; individual cues scale down from here

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let muted = false;

/** Create the context on first gesture, or resume it if the browser suspended it. */
function resume(): void {
  try {
    if (ctx) {
      if (ctx.state === 'suspended') void ctx.resume();
      return;
    }
    const AC: typeof AudioContext | undefined =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_VOL;
    master.connect(ctx.destination);
  } catch {
    ctx = null;
    master = null;
  }
}

type BlipOpts = {
  type?: OscillatorType;
  /** start frequency (Hz) */
  from: number;
  /** optional glide target (Hz) reached at end of `dur` */
  to?: number;
  /** duration in seconds */
  dur: number;
  /** peak gain (0..1), before master */
  peak?: number;
  /** start offset in seconds (for arpeggios / double-blips) */
  delay?: number;
  /** attack time in seconds */
  attack?: number;
};

/** One short enveloped oscillator tone. Silent no-op if audio isn't ready/muted. */
function blip(o: BlipOpts): void {
  if (!ctx || !master || muted) return;
  try {
    const t0 = ctx.currentTime + (o.delay ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type ?? 'sine';
    osc.frequency.setValueAtTime(o.from, t0);
    if (o.to !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.to), t0 + o.dur);
    }
    const peak = o.peak ?? 0.5;
    const atk = Math.min(o.attack ?? 0.005, o.dur * 0.5);
    // Exponential ramps can't touch 0, so bracket with tiny epsilons.
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak, t0 + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.dur);
    osc.connect(g).connect(master);
    osc.start(t0);
    osc.stop(t0 + o.dur + 0.02);
  } catch {
    /* never let audio break the game */
  }
}

function setMuted(m: boolean): void {
  muted = m;
  if (m) rollStop(); // kill the rolling loop immediately on mute
  if (ctx && master) {
    try {
      master.gain.setTargetAtTime(m ? 0 : MASTER_VOL, ctx.currentTime, 0.015);
    } catch {
      /* ignore */
    }
  }
}

// --- Rate-limited contact cue -------------------------------------------
// The marble can brush several parts in one frame; a global ~80ms gate keeps a
// burst of contacts from machine-gunning into noise.
let lastContactAt = -1;

function contact(impact: number): void {
  if (!ctx || !master || muted) return;
  const now = ctx.currentTime;
  if (now - lastContactAt < 0.08) return; // ~80ms rate limit
  lastContactAt = now;
  const k = Math.max(0, Math.min(1, impact));
  // Short woody knock; pitch + level rise a little with impact.
  blip({ type: 'triangle', from: 150 + k * 130, to: 92 + k * 60, dur: 0.05, peak: 0.1 + k * 0.12, attack: 0.002 });
}

// --- Rolling loop (one managed voice, owned by the run lifecycle) ---------
// Looping brown-ish noise through a lowpass whose cutoff + level follow marble
// speed. The scene drives it from `this.playing` EVERY frame (roll while
// playing, rollStop otherwise), so it stops within one frame on every path a
// run can end — the reliability the abandon clause required.
let noiseBuf: AudioBuffer | null = null;
let roll: { src: AudioBufferSourceNode; filt: BiquadFilterNode; gain: GainNode } | null = null;

function makeNoiseBuffer(context: AudioContext): AudioBuffer {
  const len = Math.floor(context.sampleRate * 0.5);
  const buf = context.createBuffer(1, len, context.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    last = (last + 0.02 * white) / 1.02; // integrate → brown-ish rumble
    data[i] = last * 3.5;
  }
  return buf;
}

function roll_(speed01: number): void {
  if (!ctx || !master || muted) {
    rollStop();
    return;
  }
  try {
    if (!noiseBuf) noiseBuf = makeNoiseBuffer(ctx);
    if (!roll) {
      const src = ctx.createBufferSource();
      src.buffer = noiseBuf;
      src.loop = true;
      const filt = ctx.createBiquadFilter();
      filt.type = 'lowpass';
      const gain = ctx.createGain();
      gain.gain.value = 0.0001;
      src.connect(filt).connect(gain).connect(master);
      src.start();
      roll = { src, filt, gain };
    }
    const s = Math.max(0, Math.min(1, speed01));
    const now = ctx.currentTime;
    roll.filt.frequency.setTargetAtTime(320 + s * 1500, now, 0.05);
    roll.gain.gain.setTargetAtTime(s * 0.16, now, 0.05);
  } catch {
    /* never let audio break the game */
  }
}

function rollStop(): void {
  if (!roll) return;
  const r = roll;
  roll = null;
  try {
    if (ctx) {
      r.gain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.04);
      r.src.stop(ctx.currentTime + 0.2);
    } else {
      r.src.stop();
    }
  } catch {
    /* ignore */
  }
}

export const SFX = {
  /** Call from a user-gesture handler (pointerdown) to unlock/resume audio. */
  resume,
  isMuted: (): boolean => muted,
  setMuted,
  toggleMuted: (): boolean => {
    setMuted(!muted);
    return muted;
  },

  /** Part placement confirmed — soft low "thunk". */
  place(): void {
    blip({ type: 'sine', from: 190, to: 92, dur: 0.12, peak: 0.5, attack: 0.004 });
  },

  /** Rotation snapped to a detent — tiny click. */
  tick(): void {
    blip({ type: 'square', from: 880, dur: 0.02, peak: 0.12 });
  },

  /** A part is picked up from the tray — soft upward pluck. */
  select(): void {
    blip({ type: 'triangle', from: 520, to: 720, dur: 0.05, peak: 0.15, attack: 0.003 });
  },

  /** ✓/✕ chip tapped — a light confirm (rising) or cancel (falling) blip. */
  chip(confirm: boolean): void {
    if (confirm) blip({ type: 'sine', from: 660, to: 900, dur: 0.05, peak: 0.15 });
    else blip({ type: 'sine', from: 480, to: 360, dur: 0.05, peak: 0.13 });
  },

  /** Marble contacts a solid part — rate-limited woody knock (impact 0..1). */
  contact,

  /** Drive the rolling loop toward this speed (0..1). Call every playing frame. */
  roll: roll_,

  /** Stop the rolling loop. Idempotent; safe to call on any run-end path. */
  rollStop,

  /** A run (test or official) starts — short rising whoosh. */
  whoosh(): void {
    blip({ type: 'triangle', from: 180, to: 620, dur: 0.14, peak: 0.3, attack: 0.03 });
  },

  /** Marble bounces on a trampoline — springy boing; pitch rises with impact (0..1). */
  boing(impact = 0.5): void {
    const clamp = Math.max(0, Math.min(1, impact));
    const base = 250 + clamp * 200;
    blip({ type: 'triangle', from: base * 1.7, to: base * 0.7, dur: 0.13, peak: 0.4, attack: 0.004 });
  },

  /** Goal reached — small 3-note ascending arpeggio. */
  goal(): void {
    const notes = [523.25, 659.25, 783.99]; // C5 · E5 · G5
    notes.forEach((f, i) => blip({ type: 'triangle', from: f, dur: 0.12, peak: 0.34, delay: i * 0.075 }));
  },

  /** Failure / floored — muted descending tone. */
  fail(): void {
    blip({ type: 'sine', from: 220, to: 78, dur: 0.14, peak: 0.3, attack: 0.006 });
  },

  /** Invalid placement / refusal — gentle "nuh-uh" double-blip. */
  refuse(): void {
    blip({ type: 'sine', from: 300, to: 235, dur: 0.06, peak: 0.22 });
    blip({ type: 'sine', from: 300, to: 235, dur: 0.06, peak: 0.22, delay: 0.1 });
  },
};
