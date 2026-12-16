export const money = (n: number, digits = 2) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits });
export const signedMoney = (n: number, digits = 2) => `${n > 0 ? "+" : ""}${money(n, digits)}`;
export const signedPct = (n: number, digits = 2) => `${n > 0 ? "+" : ""}${n.toFixed(digits)}%`;

const part = (d: Date | string, tz: string, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...o }).format(new Date(d));

export const indiaTime = (d: Date | string) =>
  part(d, "Asia/Kolkata", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
export const indiaClock = (d: Date | string) =>
  part(d, "Asia/Kolkata", { hour: "numeric", minute: "2-digit", hour12: true });
/** Thu 17 Dec 2026 */
export const indiaDay = (d: Date | string) =>
  part(d, "Asia/Kolkata", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).replace(/,/g, "");
export const weekday = (isoDay: string) => part(`${isoDay}T12:00:00Z`, "UTC", { weekday: "long" });
/** YYYY-MM-DD */
export const isoDayIn = (d: Date | string, tz: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
export const newYorkDay = (d: Date | string) => isoDayIn(d, "America/New_York");
export const maskEmail = (e: string) => e.replace(/^(.)[^@]*/, "$1***");
