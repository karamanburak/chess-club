import { describe, expect, test } from "bun:test";
import { formatBytes, SIZE_LARGE, SIZE_WATCH, sizeLevel, sizePercent, stateBytes } from "../storage-size";
import { db, player } from "./fixtures";

describe("storage size", () => {
  test("levels switch at the two marks", () => {
    expect(sizeLevel(0)).toBe("ok");
    expect(sizeLevel(SIZE_WATCH - 1)).toBe("ok");
    expect(sizeLevel(SIZE_WATCH)).toBe("watch");
    expect(sizeLevel(SIZE_LARGE - 1)).toBe("watch");
    expect(sizeLevel(SIZE_LARGE)).toBe("large");
  });

  test("formats bytes in decimal units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(184_300)).toBe("184 KB");
    expect(formatBytes(1_240_000)).toBe("1.2 MB");
  });

  test("the bar never leaves 0–100", () => {
    expect(sizePercent(0)).toBe(0);
    expect(sizePercent(SIZE_LARGE / 2)).toBe(50);
    expect(sizePercent(SIZE_LARGE * 3)).toBe(100);
  });

  test("counts UTF-8 bytes of the stored JSON, so it grows with the data", () => {
    const small = db([player("a")]);
    const bigger = db([player("a"), player("Jörg")]);
    expect(stateBytes(small)).toBe(new TextEncoder().encode(JSON.stringify(small)).length);
    expect(stateBytes(bigger)).toBeGreaterThan(stateBytes(small));
  });
});
