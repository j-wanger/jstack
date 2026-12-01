// CPU-time sample parsing, verbatim grammar from nana-pi packages/nana-pack/bin/pi-watchdog.mjs
// (parseCpuSample) at donor commit b0ed1491e95cf6c688efb1117d0fa1cab93c51b9.
const WIN_CPU_TICKS_PER_SECOND = 10_000_000;

/** Parse one CPU reader result as seconds: Windows TimeSpan ticks, or ps [dd-][hh:]mm:ss[.fraction]. */
export function parseCpuSample(raw, platform = process.platform) {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (platform === 'win32') {
    if (!/^\d+$/.test(text)) return null;
    const ticks = Number(text);
    return Number.isFinite(ticks) ? ticks / WIN_CPU_TICKS_PER_SECOND : null;
  }
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):([0-5]\d(?:\.\d+)?)$/.exec(text);
  if (!match) return null;
  const total = Number(match[1] ?? 0) * 86400 + Number(match[2] ?? 0) * 3600 + Number(match[3]) * 60 + Number(match[4]);
  return Number.isFinite(total) ? total : null;
}
