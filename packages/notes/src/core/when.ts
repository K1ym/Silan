// @effect-diagnostics globalDate:off -- Notes uses synchronous JavaScript calendar and timestamp operations.
/** A moment's time of day, in the reader's own clock: "11:44 AM". */
export function clockTime(value: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
    new Date(value),
  );
}

/** A moment's day as Notion names it: Today, Yesterday, or the date. */
export function dayName(value: string): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" }).format(date);
}
