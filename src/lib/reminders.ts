import { effectiveStatus } from "./challenges";
import { dicts, fmt, type Dict } from "./i18n";
import { scheduledGames } from "./schedule";
import { daysFromToday, dayOf, localDay, localTime } from "./time";
import type { Database } from "./types";

/**
 * The morning reminder: one Web Push per player and occasion, sent once a day by `/api/cron/reminders`.
 * Two occasions: a game with a date today (an agreed challenge or a tournament board the two players dated), and a
 * round whose "play by" day is today or tomorrow while the player's board has no result. Pure: who gets which text.
 */
export interface Reminder {
  playerId: string;
  body: string;
  url: string;
}

type Msgs = Dict["home"]["remind"];

export function dueReminders(db: Database, now: Date = new Date(), m: Msgs = dicts.en.home.remind): Reminder[] {
  const today = localDay(now);
  const name = (id: string) => db.players.find((p) => p.id === id)?.name ?? "?";
  const out: Reminder[] = [];
  /** Boards already announced with their time today: the deadline line would only repeat them. */
  const told = new Set<string>();

  for (const c of db.challenges) {
    if (effectiveStatus(c, now.getTime()) !== "accepted" || dayOf(c.at) !== today) continue;
    for (const playerId of [c.fromId, c.toId]) {
      const opponent = name(playerId === c.fromId ? c.toId : c.fromId);
      out.push({ playerId, url: "/challenges", body: fmt(m.game, { time: localTime(new Date(c.at)), opponent, place: c.place ? ` · ${c.place}` : "" }) });
    }
  }

  for (const s of scheduledGames(db, undefined, now.getTime())) {
    if (dayOf(s.at) !== today) continue;
    told.add(s.game.id);
    for (const playerId of [s.game.whiteId, s.game.blackId]) {
      const opponent = name(playerId === s.game.whiteId ? s.game.blackId : s.game.whiteId);
      out.push({
        playerId,
        url: `/tournaments/${s.tournament.id}`,
        body: fmt(m.board, { time: localTime(new Date(s.at)), tournament: s.tournament.name, opponent, place: s.place ? ` · ${s.place}` : "" }),
      });
    }
  }

  const games = new Map(db.games.map((g) => [g.id, g]));
  for (const t of db.tournaments) {
    if (t.status !== "running") continue;
    const round = t.rounds[t.rounds.length - 1];
    if (!round?.deadline) continue;
    const days = daysFromToday(round.deadline, now);
    if (days !== 0 && days !== 1) continue;
    for (const p of round.pairings) {
      const g = games.get(p.gameId);
      if (!g || g.result || p.board <= 0 || told.has(g.id)) continue;
      for (const playerId of [p.whiteId, p.blackId]) {
        if (t.withdrawnIds.includes(playerId)) continue;
        const opponent = name(playerId === p.whiteId ? p.blackId : p.whiteId);
        out.push({ playerId, url: `/tournaments/${t.id}`, body: fmt(days === 0 ? m.deadlineToday : m.deadlineTomorrow, { tournament: t.name, round: round.number, opponent }) });
      }
    }
  }
  return out;
}

/**
 * Claims today's run inside mutate(): returns the reminders when this is the first call of the club day and marks
 * the day, so a second invocation (the scheduler may repeat itself) sends nothing.
 */
export function claimReminders(db: Database, now: Date = new Date(), m?: Msgs): Reminder[] {
  const today = localDay(now);
  if (db.settings.remindedDay === today) return [];
  db.settings.remindedDay = today;
  return dueReminders(db, now, m);
}

/** The bearer secret the scheduler must present; null (feature off) when unset or shorter than 16 characters. */
export function cronSecret(env: Record<string, string | undefined> = process.env): string | null {
  const s = env.CRON_SECRET?.trim() ?? "";
  return s.length >= 16 ? s : null;
}
