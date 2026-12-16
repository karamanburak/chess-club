"use server";
import { mutate } from "../db";
import { DOUBLE_FORFEIT, recomputeRatings } from "../elo";
import { resultLabel } from "../queries";
import { requireAdmin } from "../auth";
import { UserError } from "../errors";
import { makeGame } from "../games";
import { syncKnockout } from "../knockout";
import { dayOf, localDay } from "../time";
import type { GameResult } from "../types";
import { str, msgs, parseResult, revalidateAll, run, attempt, log, whoActs, mayEditGame, nameOf, whereOf, playedAt } from "./core";

/** Games: recording a past friendly, setting or correcting a result, swapping colours, deleting a game. */

/* ------------------------------------------------------------------ */
/* Games                                                               */
/* ------------------------------------------------------------------ */

/** Admin bookkeeping: a friendly game entered after the fact (Games → "Record a past game"). Members go through challenges. */
export async function recordFriendlyGame(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    const whiteId = str(fd, "whiteId");
    const blackId = str(fd, "blackId");
    const result = parseResult(str(fd, "result"), E);
    if (!whiteId || !blackId || whiteId === blackId) return;
    await mutate((db) => {
      const g = makeGame(db, { whiteId, blackId, rated: fd.get("rated") !== "off", tournamentId: null, round: null, board: null, sessionId: null });
      g.result = result;
      const when = playedAt(str(fd, "date"), E);
      g.createdAt = when;
      g.completedAt = when;
      db.games.push(g);
      log(db, `Friendly game ${nameOf(db, whiteId)} – ${nameOf(db, blackId)}: ${resultLabel(result)}${g.rated ? "" : " (unrated)"}${dayOf(when) !== localDay() ? ` played ${dayOf(when)}` : ""}`);
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

export async function setGameResult(gameId: string, result: GameResult | null) {
  return attempt(async () => {
    const E = await msgs();
    const who = await whoActs();
    // "Neither side played" is the organiser's verdict on a tournament board, never something a player enters.
    const double = result === DOUBLE_FORFEIT;
    if (double && !who.admin) throw new UserError(E.doubleForfeitAdminOnly);
    if (result !== null && !double) parseResult(result, E);
    await mutate((db) => {
      const g = db.games.find((x) => x.id === gameId);
      if (!g) return;
      if (!mayEditGame(who, g)) throw new UserError(who.me ? E.notYourGame : E.claimFirst);
      if (double && !g.tournamentId) throw new UserError(E.doubleForfeitTournamentOnly);
      // A board closed as unplayed (by the deadline or the admin) is settled for its two players: the admin corrects it.
      if (g.result === DOUBLE_FORFEIT && !who.admin) throw new UserError(E.boardClosed);
      // Friendlies (incl. challenge results) are recorded once by the players; changing them afterwards is a correction, admin only.
      const friendly = !g.tournamentId && !g.sessionId;
      if (friendly && !who.admin) throw new UserError(E.friendlyAdminOnly);
      if (friendly && result === null) throw new UserError(E.friendlyNeedsResult);
      const t = g.tournamentId ? db.tournaments.find((x) => x.id === g.tournamentId) : undefined;
      if (t?.knockout && g.round !== null && g.round < t.rounds.length) {
        throw new UserError(E.knockoutRoundLocked);
      }
      const before = g.result;
      g.result = result;
      g.completedAt = result ? (g.completedAt ?? new Date().toISOString()) : null;
      log(db, `${whereOf(db, g)}: ${nameOf(db, g.whiteId)} – ${nameOf(db, g.blackId)} ${result ? resultLabel(result) : "result cleared"}${before && result && before !== result ? ` (was ${resultLabel(before)})` : ""}`);
      if (t?.knockout) syncKnockout(db, t);
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

export async function swapColors(gameId: string) {
  return attempt(async () => {
    const E = await msgs();
    const who = await whoActs();
    await mutate((db) => {
      const g = db.games.find((x) => x.id === gameId);
      if (!g) return;
      if (!mayEditGame(who, g)) throw new UserError(who.me ? E.notYourGame : E.claimFirst);
      if (g.result) throw new UserError(E.clearResultBeforeSwap);
      [g.whiteId, g.blackId] = [g.blackId, g.whiteId];
      log(db, `${whereOf(db, g)}: colors swapped, ${nameOf(db, g.whiteId)} now white against ${nameOf(db, g.blackId)}`);
      for (const t of db.tournaments)
        for (const r of t.rounds)
          for (const p of r.pairings) if (p.gameId === gameId) [p.whiteId, p.blackId] = [p.blackId, p.whiteId];
      for (const s of db.sessions)
        for (const r of s.rounds)
          for (const p of r.pairings) if (p.gameId === gameId) [p.whiteId, p.blackId] = [p.blackId, p.whiteId];
    });
    revalidateAll();
  });
}

export async function deleteGame(gameId: string) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    await mutate((db) => {
      const g = db.games.find((x) => x.id === gameId);
      if (!g) return;
      if (g.tournamentId) throw new UserError(E.tournamentGamesViaRound);
      // A challenge whose game goes away is back to "agreed", so the result can be entered again.
      const reopened = db.challenges.filter((c) => c.gameId === gameId);
      for (const c of reopened) {
        c.status = "accepted";
        c.gameId = null;
        c.updatedAt = new Date().toISOString();
      }
      // A session loses just this game; one that was finished and now has none left is open again.
      for (const c of db.challenges.filter((x) => x.gameIds?.includes(gameId))) {
        c.gameIds = c.gameIds!.filter((x) => x !== gameId);
        if (c.status === "played" && c.gameIds.length === 0) {
          c.status = "accepted";
          reopened.push(c);
        }
        c.updatedAt = new Date().toISOString();
      }
      log(db, `${whereOf(db, g)}: game ${nameOf(db, g.whiteId)} – ${nameOf(db, g.blackId)} deleted${reopened.length ? ", challenge reopened" : ""}`);
      db.games = db.games.filter((x) => x.id !== gameId);
      for (const s of db.sessions) for (const r of s.rounds) r.pairings = r.pairings.filter((p) => p.gameId !== gameId);
      recomputeRatings(db);
    });
    revalidateAll();
  });
}
