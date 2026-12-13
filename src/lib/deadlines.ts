import { DOUBLE_FORFEIT } from "./elo";
import { syncKnockout } from "./knockout";
import { daysFromToday, zonedToUtc } from "./time";
import type { Database, Game, Tournament } from "./types";

/**
 * The "play by" day of a round is binding: once it has passed (club time), every board of that round still without a
 * result is closed by the system. Neither side played = double forfeit ("-/-", both 0 points, no Elo); when exactly
 * one of the two has withdrawn, the other one wins by forfeit instead.
 *
 * Runs on every load of the club state (`settleDeadlines` in db.ts), like `migrate()`: the outcome follows from the
 * stored deadline and the calendar alone, so every read shows it and the next save persists it. Rounds without a
 * deadline and tournaments without `bindingRules` are never touched; to reopen a closed round the admin moves its deadline (`setRoundDeadline`).
 */
export function applyDeadlines(db: Database, now: Date = new Date()): number {
  let closed = 0;
  const games = new Map(db.games.map((g) => [g.id, g]));
  for (const t of db.tournaments) {
    if (t.status === "finished" || !t.bindingRules) continue;
    let touched = 0;
    for (const round of t.rounds) {
      if (!round.deadline) continue;
      const days = daysFromToday(round.deadline, now);
      if (days === null || days >= 0) continue;
      const at = zonedToUtc(round.deadline, "23:59") ?? now.toISOString();
      const done: Game[] = [];
      for (const p of round.pairings) {
        const g = games.get(p.gameId);
        if (!g || g.result || !p.board) continue;
        g.result = deadlineResult(t, g);
        g.completedAt = at;
        delete g.scheduledAt;
        delete g.place;
        done.push(g);
      }
      if (!done.length) continue;
      touched += done.length;
      db.activity.push({
        id: crypto.randomUUID(),
        at: now.toISOString(),
        admin: false,
        text: `Tournament "${t.name}": round ${round.number} closed after its deadline ${round.deadline}, ${done.length} unplayed ${done.length === 1 ? "board" : "boards"} forfeited`,
      });
    }
    if (touched && t.knockout) syncKnockout(db, t);
    closed += touched;
  }
  return closed;
}

/** What the deadline writes on an unplayed board: a win for the side still in the tournament, else nothing for either. */
function deadlineResult(t: Tournament, g: Game): NonNullable<Game["result"]> {
  const whiteOut = t.withdrawnIds.includes(g.whiteId);
  const blackOut = t.withdrawnIds.includes(g.blackId);
  if (whiteOut !== blackOut) return whiteOut ? "-/+" : "+/-";
  return DOUBLE_FORFEIT;
}

/**
 * Reopens the boards the deadline closed as unplayed, for a round whose deadline was moved or removed. Only the last
 * round: once a later one is drawn the results are history. Returns how many boards are open again.
 */
export function reopenRound(db: Database, t: Tournament, roundNumber: number): number {
  const round = t.rounds.find((r) => r.number === roundNumber);
  if (!round || t.rounds.some((r) => r.number > roundNumber)) return 0;
  const games = new Map(db.games.map((g) => [g.id, g]));
  let n = 0;
  for (const p of round.pairings) {
    const g = games.get(p.gameId);
    if (!g || g.result !== DOUBLE_FORFEIT) continue;
    g.result = null;
    g.completedAt = null;
    n++;
  }
  if (n && t.knockout) syncKnockout(db, t);
  return n;
}
