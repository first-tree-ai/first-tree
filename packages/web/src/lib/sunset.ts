export const SUNSET_ANNOUNCEMENT_PATH = "/announcements/shutdown";
export const DATA_SETTINGS_PATH = "/settings/data";
export const SOURCE_REPOSITORY_URL = "https://github.com/first-tree-ai/first-tree";
export const SELF_HOSTING_GUIDE_URL = `${SOURCE_REPOSITORY_URL}/blob/main/docs/self-hosting.md`;

const DAY_MS = 24 * 60 * 60 * 1_000;
const HOUR_MS = 60 * 60 * 1_000;

export type SunsetDescription = {
  ended: boolean;
  /** Calendar date in the viewer's time zone. */
  dateLabel: string;
  /** Exact time with the zone, for the announcement page. */
  dateTimeLabel: string;
  /** For example "in 7 days" or "in 5 hours". */
  remainingLabel: string;
};

export function describeSunset(sunsetAt: Date, now: Date = new Date()): SunsetDescription {
  const remainingMs = sunsetAt.getTime() - now.getTime();
  return {
    ended: remainingMs <= 0,
    dateLabel: sunsetAt.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }),
    dateTimeLabel: sunsetAt.toLocaleString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }),
    remainingLabel: remainingLabel(remainingMs),
  };
}

function remainingLabel(remainingMs: number): string {
  if (remainingMs < HOUR_MS) return "in less than an hour";
  if (remainingMs < DAY_MS) {
    const hours = Math.floor(remainingMs / HOUR_MS);
    return `in ${hours} ${hours === 1 ? "hour" : "hours"}`;
  }
  const days = Math.ceil(remainingMs / DAY_MS);
  return `in ${days} ${days === 1 ? "day" : "days"}`;
}
