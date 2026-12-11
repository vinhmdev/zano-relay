/** Vietnamese display of the contract's epoch-millisecond timestamps and durations. Pure. */
const AT_FORMAT = new Intl.DateTimeFormat("vi-VN", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1000));
  if (seconds < 60) return `${seconds} giây`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} giờ`;
  return `${Math.round(hours / 24)} ngày`;
}

export const DateTimeFormatService = {
  /** "10/12/2026, 10:42", or "—" when there is no time. */
  formatAt(atMs: number | null | undefined): string {
    return atMs === null || atMs === undefined ? "—" : AT_FORMAT.format(new Date(atMs));
  },
  /** "12 giây", "3 phút", "5 giờ", "2 ngày". */
  formatDuration,
  /** "3 phút trước", or "—". */
  formatAgo(atMs: number | null | undefined, nowMs: number = Date.now()): string {
    return atMs === null || atMs === undefined ? "—" : `${formatDuration(nowMs - atMs)} trước`;
  },
};
