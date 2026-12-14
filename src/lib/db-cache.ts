/**
 * Keeps the club's JSON text of one known version in this server instance, so a read only has to ask Postgres for
 * the version number (a few bytes) and downloads the whole state again only after it changed. Without it every
 * request pulled the full row, twice (proxy + page), and the auto-refreshing pages did so every few seconds:
 * that used up the database's monthly network transfer.
 *
 * The text is kept, never the parsed object: every caller parses its own copy, because mutate() changes the
 * state in place and other code tells state objects apart by identity.
 */
export type StateRow = { version: number; data: string | null };

/** What the query sends as "the version I already have" while nothing is cached. No stored version is negative. */
export const NO_VERSION = -1;

export function stateCache() {
  let version = NO_VERSION;
  let text = "";
  return {
    /** The version whose text is held here, or NO_VERSION. */
    known(): number {
      return version;
    },
    /**
     * The state's JSON text for a row read with `data` left out (null) when the version matched `known()`.
     * Returns null when the row carries no text and the cache has none for that version: read again in full.
     */
    take(row: StateRow): string | null {
      if (row.data !== null) {
        version = Number(row.version);
        text = row.data;
        return text;
      }
      return Number(row.version) === version ? text : null;
    },
    /** A save went through: this instance now knows the new version without reading it back. */
    saved(nextVersion: number, json: string): void {
      version = nextVersion;
      text = json;
    },
    forget(): void {
      version = NO_VERSION;
      text = "";
    },
  };
}
