import { describe, expect, test } from "bun:test";
import { claimReminders, cronSecret, dueReminders } from "../reminders";
import { zonedToUtc } from "../time";
import { db, game, player, tournament } from "./fixtures";
import type { Challenge, Database } from "../types";

/** 08:00 club time on 10 March 2027: the morning the scheduler runs. */
const NOW = new Date(zonedToUtc("2027-03-10", "08:00")!);
const at = (day: string, time: string) => zonedToUtc(day, time)!;

function challenge(over: Partial<Challenge>): Challenge {
  return {
    id: over.id ?? "c1",
    fromId: "a",
    toId: "b",
    at: at("2027-03-10", "18:30"),
    place: "Club room",
    timeControl: "10+0",
    note: "",
    status: "accepted",
    proposedBy: "a",
    whiteId: "a",
    rated: true,
    gameId: null,
    createdAt: "2027-03-01T10:00:00.000Z",
    updatedAt: "2027-03-01T10:00:00.000Z",
    ...over,
  };
}

/** A running tournament whose last round has one open board a–b and one played board c–d. */
function withRound(deadline?: string, schedule?: { scheduledAt: string; place?: string }): Database {
  const open = game("a", "b", null, { id: "g1", tournamentId: "t1", round: 1, board: 1, ...schedule });
  const done = game("c", "d", "1-0", { id: "g2", tournamentId: "t1", round: 1, board: 2 });
  const t = tournament(["a", "b", "c", "d"], {
    rounds: [
      {
        number: 1,
        deadline,
        byePlayerId: null,
        createdAt: "2027-03-01T10:00:00.000Z",
        pairings: [
          { board: 1, whiteId: "a", blackId: "b", gameId: "g1" },
          { board: 2, whiteId: "c", blackId: "d", gameId: "g2" },
        ],
      },
    ],
  });
  return db([player("a"), player("b"), player("c"), player("d")], [open, done], [t]);
}

describe("dueReminders", () => {
  test("an agreed challenge today reminds both players with time, opponent and place", () => {
    const d = db([player("a"), player("b")]);
    d.challenges = [challenge({})];
    const list = dueReminders(d, NOW);
    expect(list).toHaveLength(2);
    expect(list.find((r) => r.playerId === "a")).toEqual({ playerId: "a", url: "/challenges", body: "Today 18:30: you play B · Club room" });
    expect(list.find((r) => r.playerId === "b")?.body).toBe("Today 18:30: you play A · Club room");
  });

  test("tomorrow's game, an open proposal and a played one stay quiet", () => {
    const d = db([player("a"), player("b")]);
    d.challenges = [
      challenge({ id: "tomorrow", at: at("2027-03-11", "18:30") }),
      challenge({ id: "pending", status: "pending" }),
      challenge({ id: "played", status: "played" }),
    ];
    expect(dueReminders(d, NOW)).toEqual([]);
  });

  test("the club day counts, not the UTC day: 00:30 club time belongs to today", () => {
    const d = db([player("a"), player("b")]);
    d.challenges = [challenge({ at: at("2027-03-11", "00:30") })];
    expect(dueReminders(d, NOW)).toEqual([]);
    expect(dueReminders(d, new Date(at("2027-03-11", "00:05")))).toHaveLength(2);
  });

  test("a round that ends tomorrow reminds only the players of the open board", () => {
    const list = dueReminders(withRound("2027-03-11"), NOW);
    expect(list.map((r) => r.playerId).sort()).toEqual(["a", "b"]);
    expect(list[0]).toEqual({ playerId: "a", url: "/tournaments/t1", body: "Play by tomorrow: Test Open, round 1 against B" });
  });

  test("on the last day the text says so; later deadlines and none at all stay quiet", () => {
    expect(dueReminders(withRound("2027-03-10"), NOW)[0].body).toBe("Last day: Test Open, round 1 against B is still open");
    expect(dueReminders(withRound("2027-03-13"), NOW)).toEqual([]);
    expect(dueReminders(withRound("2027-03-09"), NOW)).toEqual([]);
    expect(dueReminders(withRound(), NOW)).toEqual([]);
  });

  test("a board dated today is announced once, with its time, not again as a deadline", () => {
    const list = dueReminders(withRound("2027-03-10", { scheduledAt: at("2027-03-10", "19:00"), place: "Cafe" }), NOW);
    expect(list).toHaveLength(2);
    expect(list[0].body).toBe("Today 19:00: Test Open, you play B · Cafe");
  });

  test("a withdrawn player is not reminded", () => {
    const d = withRound("2027-03-11");
    d.tournaments[0].withdrawnIds = ["b"];
    expect(dueReminders(d, NOW).map((r) => r.playerId)).toEqual(["a"]);
  });
});

describe("claimReminders", () => {
  test("goes out once per club day", () => {
    const d = db([player("a"), player("b")]);
    d.challenges = [challenge({})];
    expect(claimReminders(d, NOW)).toHaveLength(2);
    expect(d.settings.remindedDay).toBe("2027-03-10");
    expect(claimReminders(d, NOW)).toEqual([]);
    // The next morning it runs again.
    d.challenges = [challenge({ at: at("2027-03-11", "18:30") })];
    expect(claimReminders(d, new Date(at("2027-03-11", "08:00")))).toHaveLength(2);
  });
});

describe("cronSecret", () => {
  test("needs 16 characters, otherwise the route is off", () => {
    expect(cronSecret({})).toBeNull();
    expect(cronSecret({ CRON_SECRET: "short" })).toBeNull();
    expect(cronSecret({ CRON_SECRET: " abcdefghijklmnop " })).toBe("abcdefghijklmnop");
  });
});
