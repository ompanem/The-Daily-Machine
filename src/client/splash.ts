import { requestExpandedMode } from '@devvit/web/client';

// Open the full Phaser game (the 'game' entrypoint) from the lightweight splash.
const buildButton = document.getElementById('build-button') as HTMLButtonElement;
buildButton.addEventListener('click', (e) => {
  requestExpandedMode(e, 'game');
});

// --- Countdown to the next official run (00:00 UTC) --------------------------
// Computed client-side — the run is always midnight UTC, so no fetch is needed.
const countdownEl = document.getElementById('countdown') as HTMLSpanElement;

function msToNextRun(): number {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0);
  return Math.max(0, next - now.getTime());
}

function fmt(ms: number): string {
  const s = Math.floor(ms / 1000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

function tickCountdown(): void {
  countdownEl.textContent = fmt(msToNextRun());
}
tickCountdown();
setInterval(tickCountdown, 1000);

// --- Live board status (one light fetch of the existing machine-state) -------
type SplashPart = { authorUserId: string; placedDay: string };
type SplashState = { level: number; parts: SplashPart[]; maxParts: number; day: string };

async function loadStatus(): Promise<void> {
  try {
    const res = await fetch('/api/machine-state');
    if (!res.ok) return; // keep the static fallback line
    const s = (await res.json()) as SplashState;
    if (!Array.isArray(s.parts)) return;

    const builders = new Set(
      s.parts.filter((p) => p.placedDay === s.day).map((p) => p.authorUserId)
    ).size;

    (document.getElementById('level') as HTMLSpanElement).textContent = `Level ${s.level}`;
    (document.getElementById('parts') as HTMLSpanElement).textContent =
      `${s.parts.length}/${s.maxParts} parts`;
    (document.getElementById('builders') as HTMLSpanElement).textContent =
      `👷 ${builders} builder${builders === 1 ? '' : 's'} today`;
  } catch {
    /* offline preview — the static status line stays. */
  }
}
void loadStatus();
