import { describe, expect, test } from "bun:test";
import { NO_VERSION, stateCache, type StateRow } from "../db-cache";

/** Stands in for the club_state row and answers the way the SQL in db.ts does: no text when the version matches. */
function fakeTable(version: number, text: string) {
  const table = { version, text, sent: 0 };
  const read = (known: number): StateRow => {
    const data = table.version === known ? null : table.text;
    if (data) table.sent += data.length;
    return { version: table.version, data };
  };
  return { table, read };
}

describe("stateCache", () => {
  test("the first read downloads the state, later reads of the same version do not", () => {
    const { table, read } = fakeTable(3, '{"a":1}');
    const held = stateCache();
    expect(held.known()).toBe(NO_VERSION);
    expect(held.take(read(held.known()))).toBe('{"a":1}');
    expect(held.known()).toBe(3);
    const before = table.sent;
    expect(held.take(read(held.known()))).toBe('{"a":1}');
    expect(held.take(read(held.known()))).toBe('{"a":1}');
    expect(table.sent).toBe(before);
  });

  test("a change made by another instance is downloaded on the next read", () => {
    const { table, read } = fakeTable(3, '{"a":1}');
    const held = stateCache();
    held.take(read(held.known()));
    table.version = 4;
    table.text = '{"a":2}';
    expect(held.take(read(held.known()))).toBe('{"a":2}');
    expect(held.known()).toBe(4);
  });

  test("after its own save the instance reads the new version without a download", () => {
    const { table, read } = fakeTable(3, '{"a":1}');
    const held = stateCache();
    held.take(read(held.known()));
    table.version = 4;
    table.text = '{"a":2}';
    held.saved(4, '{"a":2}');
    const before = table.sent;
    expect(held.take(read(held.known()))).toBe('{"a":2}');
    expect(table.sent).toBe(before);
  });

  test("a save that lost the version race leaves the cache alone, so the next read fetches the winner", () => {
    const { table, read } = fakeTable(3, '{"a":1}');
    const held = stateCache();
    held.take(read(held.known()));
    table.version = 4;
    table.text = '{"winner":true}';
    // db.ts calls saved() only when the UPDATE matched; here it did not.
    expect(held.known()).toBe(3);
    expect(held.take(read(held.known()))).toBe('{"winner":true}');
  });

  test("a row without text for a version that is not held asks for a full read", () => {
    const held = stateCache();
    expect(held.take({ version: 7, data: null })).toBeNull();
    held.saved(7, "{}");
    held.forget();
    expect(held.known()).toBe(NO_VERSION);
    expect(held.take({ version: 7, data: null })).toBeNull();
  });

  test("a version that arrives as a string (driver quirk) still matches", () => {
    const held = stateCache();
    held.take({ version: "5" as unknown as number, data: "{}" });
    expect(held.known()).toBe(5);
    expect(held.take({ version: "5" as unknown as number, data: null })).toBe("{}");
  });
});
