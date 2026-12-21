import { toDateKey } from "../timeFormat";

export function todayLocal(): string {
  return toDateKey(new Date());
}

// Calendar arithmetic uses UTC midnight so a DST change never adds or removes a day.
function midnight(key: string): Date {
  return new Date(`${key}T00:00:00Z`);
}

function dateKey(value: Date): string {
  const year = String(value.getUTCFullYear()).padStart(4, "0");
  const month = String(value.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}-${String(value.getUTCDate()).padStart(2, "0")}`;
}

export function isValidISODate(key: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(key) && dateKey(midnight(key)) === key;
}

function lastDay(value: Date): number {
  const end = new Date(value);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return end.getUTCDate();
}

export function addMonths(key: string, months: number): string {
  const value = midnight(key);
  const day = value.getUTCDate();
  value.setUTCMonth(value.getUTCMonth() + months, 1);
  value.setUTCDate(Math.min(day, lastDay(value)));
  return dateKey(value);
}

export function addDays(key: string, days: number): string {
  const value = midnight(key);
  value.setUTCDate(value.getUTCDate() + days);
  return dateKey(value);
}

export function diffDays(from: string, to: string): number {
  return (midnight(to).getTime() - midnight(from).getTime()) / 86_400_000;
}

export function monthsBetween(from: string, to: string): number {
  const a = midnight(from);
  const b = midnight(to);
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  const partial = b.getUTCDate() < a.getUTCDate() && b.getUTCDate() !== lastDay(b);
  return months - (partial ? 1 : 0);
}
