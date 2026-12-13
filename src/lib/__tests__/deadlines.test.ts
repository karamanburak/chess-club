import { describe, expect, test } from "bun:test";
import { applyDeadlines, reopenRound } from "../deadlines";
import { recomputeRatings } from "../elo";
import { generateKnockoutRound } from "../knockout";
import { roundComplete, standings } from "../queries";
import { tournamentRules } from "../rules";
import type { Tournament } from "../types";
import { db, game, player, tournament } from "./fixtures";

/** Round 1 of a four-player Swiss: a beat b, c against d is still open. Deadline 15 December (club time: Berlin). */
function setup(extra: Partial<Tournament> = {}) {
  const players = ["a", "b", "c", "d"].map((id) => player(id));
  const g1 = game("a", "b", "1-0", { tournamentId: "t1", round: 1, board: 1 });
  const g2 = game("c", "d", null, { tournamentId: "t1", round: 1, board: 2, scheduledAt: "2026-12-14T18:00:00.000Z", place: "Room 3" });
  const t = tournament(["a", "b", "c", "d"], {
    rounds: [
      {
        number: 1,
        deadline: "2026-12-15",
        byePlayerId: null,
        createdAt: "2026-12-01T10:00:00.000Z",
        pairings: [
          { board: 1, whiteId: "a", blackId: "b", gameId: g1.id },
          { board: 2, whiteId: "c", blackId: "d", gameId: g2.id },
        ],
      },
    ],
    ...extra,
  });
  const d = db(players, [g1, g2], [t]);
  recomputeRatings(d);
  return { d, t, g1, g2 };
}

describe("applyDeadlines", () => {
  test("the play-by day itself still counts, club time", () => {
    const { d, g2 } = setup();
    // 15 December 23:30 in Berlin.
    expect(applyDeadlines(d, new Date("2026-12-15T22:30:00.000Z"))).toBe(0);
    expect(g2.result).toBeNull();
  });

  test("the day after, an unplayed board is closed for both: 0 points, no Elo, the round is complete", () => {
    const { d, t, g1, g2 } = setup();
    const ratings = d.players.map((p) => p.rating);
    // 16 December 00:30 in Berlin.
    expect(applyDeadlines(d, new Date("2026-12-15T23:30:00.000Z"))).toBe(1);
    expect(g2.result).toBe("-/-");
    expect(g2.completedAt).not.toBeNull();
    expect(g2.scheduledAt).toBeUndefined();
    expect(g1.result).toBe("1-0");
    expect(roundComplete(d, t, 1)).toBe(true);
    recomputeRatings(d);
    expect(d.players.map((p) => p.rating)).toEqual(ratings);
    const by = Object.fromEntries(standings(d, t).map((r) => [r.playerId, r]));
    expect(by.c.points).toBe(0);
    expect(by.d.points).toBe(0);
    expect(by.c.forfeitsLost).toBe(1);
    expect(d.activity.at(-1)?.text).toContain("closed after its deadline");
    // Running it again changes nothing.
    expect(applyDeadlines(d, new Date("2026-12-17T10:00:00.000Z"))).toBe(0);
  });

  test("who did not play stands below who played and lost, on the same points", () => {
    const { d, t } = setup();
    applyDeadlines(d, new Date("2026-12-16T10:00:00.000Z"));
    // a 1 point; b lost over the board, c and d did not play: all three on 0, b first.
    expect(standings(d, t).map((r) => r.playerId).slice(0, 2)).toEqual(["a", "b"]);
  });

  test("a withdrawn player's open board goes to the opponent", () => {
    const { d, g2 } = setup({ withdrawnIds: ["c"] });
    applyDeadlines(d, new Date("2026-12-16T10:00:00.000Z"));
    expect(g2.result).toBe("-/+");
  });

  test("a tournament without the club rules keeps its open boards and its old ranking", () => {
    const { d, t, g2 } = setup({ bindingRules: undefined });
    expect(applyDeadlines(d, new Date("2027-01-01T10:00:00.000Z"))).toBe(0);
    expect(g2.result).toBeNull();
    // c did not turn up against d: with the rules off that is a plain loss, so c (white, listed first) is not moved down.
    g2.result = "-/+";
    g2.completedAt = "2026-12-16T10:00:00.000Z";
    const off = standings(d, t).map((r) => r.playerId);
    const on = standings(d, { ...t, bindingRules: true }).map((r) => r.playerId);
    expect(on.indexOf("c")).toBe(3);
    expect(off.indexOf("c")).toBeLessThan(3);
  });

  test("no deadline or a finished tournament: nothing is touched", () => {
    const open = setup();
    delete open.t.rounds[0].deadline;
    expect(applyDeadlines(open.d, new Date("2027-01-01T10:00:00.000Z"))).toBe(0);
    const done = setup({ status: "finished" });
    expect(applyDeadlines(done.d, new Date("2027-01-01T10:00:00.000Z"))).toBe(0);
    expect(done.g2.result).toBeNull();
  });

  test("moving the deadline reopens the closed boards of the last round only", () => {
    const { d, t, g2 } = setup();
    applyDeadlines(d, new Date("2026-12-16T10:00:00.000Z"));
    expect(reopenRound(d, t, 1)).toBe(1);
    expect(g2.result).toBeNull();
    expect(g2.completedAt).toBeNull();
    applyDeadlines(d, new Date("2026-12-16T10:00:00.000Z"));
    t.rounds.push({ number: 2, pairings: [], byePlayerId: null, createdAt: "2026-12-16T10:00:00.000Z" });
    expect(reopenRound(d, t, 1)).toBe(0);
    expect(g2.result).toBe("-/-");
  });

  test("knockout: an unplayed match sends the better seed through without a tiebreak game", () => {
    const players = Array.from({ length: 4 }, (_, i) => player(`p${i + 1}`, 1600 - i * 100));
    const t = tournament(
      players.map((p) => p.id),
      { pairingMode: "knockout", knockout: { gamesPerMatch: 1, thirdPlace: false, bracketSize: 0, matches: [] } },
    );
    const d = db(players, [], [t]);
    generateKnockoutRound(d, t);
    t.rounds[0].deadline = "2026-12-15";
    const before = d.games.length;
    expect(applyDeadlines(d, new Date("2026-12-16T10:00:00.000Z"))).toBe(2);
    expect(d.games.length).toBe(before);
    expect(t.knockout!.matches.map((m) => m.winnerId).sort()).toEqual(["p1", "p2"]);
    generateKnockoutRound(d, t); // the final can be drawn
    expect(t.rounds.length).toBe(2);
  });
});

describe("tournamentRules", () => {
  test("a Swiss tournament names its rounds, bye, tiebreak order and the deadline rule", () => {
    const text = tournamentRules(tournament([], { timeControl: "10+2", byePoints: 0.5 }))
      .flatMap((s) => s.lines)
      .join("\n");
    expect(text).toContain("Swiss system over 3 rounds");
    expect(text).toContain("gets ½ point for it");
    expect(text).toContain("Time control: 10+2.");
    expect(text).toContain("Buchholz, Sonneborn-Berger, Direct encounter, Number of wins");
    expect(text).toContain("closed automatically as not played");
    expect(text).not.toContain("better seed");
  });

  test("a knockout has no points table and sends the better seed through", () => {
    const sections = tournamentRules(tournament([], { pairingMode: "knockout", rated: false, knockout: { gamesPerMatch: 2, thirdPlace: true, bracketSize: 4, matches: [] } }));
    const text = sections.flatMap((s) => s.lines).join("\n");
    expect(sections.map((s) => s.key)).toEqual(["format", "ranking", "unplayed", "leaving"]);
    expect(text).toContain("two games per match");
    expect(text).toContain("third place");
    expect(text).toContain("do not count for Elo");
    expect(text).toContain("better seed");
    expect(text).not.toContain("Buchholz");
  });

  test("the admin's own rules come last, one per line, and only when there are any", () => {
    const base = tournamentRules(tournament([]));
    expect(base.map((s) => s.key)).not.toContain("extra");
    const sections = tournamentRules(tournament([], { extraRules: "- Write to your opponent within three days.\n\n2. Phones stay off the table.\nPhones stay off the table.\n" }));
    expect(sections.at(-1)).toEqual({ key: "extra", title: "Also in this tournament", lines: ["Write to your opponent within three days.", "Phones stay off the table."] });
    // The derived sections are untouched by it.
    expect(sections.slice(0, 4)).toEqual(base);
  });
});
