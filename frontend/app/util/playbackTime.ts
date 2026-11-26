// Parse "1:02:03", "62:03", "3723", "1h2m3s", "45m" into seconds.
export function parseTimeInput(input: string | null | undefined): number | null {
  if (input == null) return null;
  const value = input.trim().toLowerCase();
  if (value === "") return null;

  if (/^\d+(\.\d+)?$/.test(value)) return Math.floor(parseFloat(value));

  if (/^\d+(:\d{1,2}){1,2}$/.test(value)) {
    return value.split(":").reduce((total, part) => total * 60 + parseInt(part, 10), 0);
  }

  const match = value.match(/^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$/);
  if (match && (match[1] || match[2] || match[3])) {
    const [, h, m, s] = match;
    return (parseInt(h ?? "0", 10) * 3600) + (parseInt(m ?? "0", 10) * 60) + parseInt(s ?? "0", 10);
  }

  return null;
}

export function formatTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

// Device-local progress survives remounts, reloads, and tab eviction on mobile
// even when the last server update was missed.
export interface LocalProgress {
  time: number;
  savedAt: number;
}

const progressKey = (videoId: string) => `ganymede-progress:${videoId}`;

export function saveLocalProgress(videoId: string, time: number): void {
  if (!Number.isFinite(time) || time <= 0) return;
  try {
    const entry: LocalProgress = { time: Math.floor(time), savedAt: Date.now() };
    localStorage.setItem(progressKey(videoId), JSON.stringify(entry));
  } catch {
    // Storage may be unavailable (private mode, quota).
  }
}

export function loadLocalProgress(videoId: string): LocalProgress | null {
  try {
    const raw = localStorage.getItem(progressKey(videoId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalProgress>;
    if (typeof parsed.time !== "number" || typeof parsed.savedAt !== "number") return null;
    return { time: parsed.time, savedAt: parsed.savedAt };
  } catch {
    return null;
  }
}
