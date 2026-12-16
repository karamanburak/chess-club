import type { Database } from "./types";

/**
 * How big the club's stored state is. The whole club is one JSON document that every save writes again in full,
 * so its size is what a write costs. Admin → Data shows it, so growth is noticed long before it hurts.
 */

/** From here on the Admin card says "keep an eye on it". */
export const SIZE_WATCH = 1_000_000;
/** From here on every save moves several megabytes: time to archive old seasons or split the storage. */
export const SIZE_LARGE = 4_000_000;

export type SizeLevel = "ok" | "watch" | "large";

/** Bytes of the state as it is stored (UTF-8 JSON). */
export function stateBytes(db: Database): number {
  return new TextEncoder().encode(JSON.stringify(db)).length;
}

export function sizeLevel(bytes: number): SizeLevel {
  return bytes >= SIZE_LARGE ? "large" : bytes >= SIZE_WATCH ? "watch" : "ok";
}

/** "184 KB", "1.2 MB": decimal units, one decimal only for megabytes. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Share of the "large" mark, 0–100, for the bar. */
export function sizePercent(bytes: number): number {
  return Math.max(0, Math.min(100, Math.round((bytes / SIZE_LARGE) * 100)));
}
