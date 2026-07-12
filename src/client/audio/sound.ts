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
  if (ctx && master) {
    try {
      master.gain.setTargetAtTime(m ? 0 : MASTER_VOL, ctx.currentTime, 0.015);
    } catch {
      /* ignore */
    }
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
