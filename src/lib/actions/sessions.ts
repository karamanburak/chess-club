"use server";
import { redirect } from "next/navigation";
import { mutate, newId } from "../db";
import { recomputeRatings } from "../elo";
import { generatePairings } from "../pairing";
import { activeSession, colorStats, previousPairs, roundHasResults, sessionRoundComplete } from "../queries";
import { requireAdmin } from "../auth";
import { UserError } from "../errors";
import { makeGame } from "../games";
import { dayOf } from "../time";
import type { Database } from "../types";
import { str, type Msgs, msgs, revalidateAll, run, log, requireMember, nameOf } from "./core";

/** Club nights: starting one, pairing rounds, late arrivals and early leavers, closing. */

/* ------------------------------------------------------------------ */
/* Club nights                                                         */
/* ------------------------------------------------------------------ */

function pairSessionRound(db: Database, sessionId: string, E: Msgs): number {
  const s = db.sessions.find((x) => x.id === sessionId);
  if (!s) throw new UserError(E.sessionNotFound);
  const present = s.presentIds.filter((id) => db.players.some((p) => p.id === id));
  if (present.length < 2) throw new UserError(E.twoPresent);
  const last = s.rounds[s.rounds.length - 1];
  if (last && !sessionRoundComplete(db, last)) throw new UserError(E.finishRoundFirst);

  const byeHistory = new Set(s.rounds.map((r) => r.byePlayerId).filter((x): x is string => !!x));
  const ratingOf = new Map(db.players.map((p) => [p.id, p.rating]));
  const { pairs, byeId } = generatePairings({
    players: present.map((id) => ({ id, score: 0, rating: ratingOf.get(id) ?? 0 })),
    previousPairs: previousPairs(db, { sessionId: s.id }),
    softPairs: s.avoidRematches ? previousPairs(db) : undefined,
    colorStats: colorStats(db),
    byeHistory,
    mode: "random",
  });
  const number = s.rounds.length + 1;
  const pairings = pairs.map((p, i) => {
    const g = makeGame(db, { whiteId: p.whiteId, blackId: p.blackId, rated: s.rated, tournamentId: null, round: null, board: i + 1, sessionId: s.id });
    db.games.push(g);
    return { board: i + 1, whiteId: p.whiteId, blackId: p.blackId, gameId: g.id };
  });
  s.rounds.push({ number, pairings, byePlayerId: byeId, createdAt: new Date().toISOString() });
  log(db, `Club night: round ${number} paired, ${pairings.length} boards${byeId ? `, bye ${nameOf(db, byeId)}` : ""}`);
  return number;
}

export async function sessionStart(fd: FormData) {
  return run(async () => {
    await requireMember();
    const ids = [...new Set(fd.getAll("playerIds").map(String))];
    if (ids.length < 2) return;
    const E = await msgs();
    const round = await mutate((db) => {
      if (activeSession(db)) throw new UserError(E.nightAlreadyRunning);
      const s = {
        id: newId(),
        createdAt: new Date().toISOString(),
        closedAt: null,
        presentIds: ids,
        rated: fd.get("rated") !== "off",
        avoidRematches: fd.get("avoidRematches") === "on",
        rounds: [],
      };
      db.sessions.push(s);
      log(db, `Club night started with ${ids.length} players${s.rated ? "" : " (unrated)"}`);
      return pairSessionRound(db, s.id, E);
    });
    revalidateAll();
    redirect(`/pairing?reveal=${round}`); // plays the board draw once, see PairingReveal
  });
}

export async function sessionNextRound(id: string) {
  return run(async () => {
    await requireMember();
    const E = await msgs();
    const round = await mutate((db) => pairSessionRound(db, id, E));
    revalidateAll();
    redirect(`/pairing?reveal=${round}`);
  });
}

/** Regenerates the current round as long as no result has been entered. */
export async function sessionRepair(id: string) {
  return run(async () => {
    await requireMember();
    const E = await msgs();
    const round = await mutate((db): number | undefined => {
      const s = db.sessions.find((x) => x.id === id);
      if (!s || !s.rounds.length) return;
      const last = s.rounds[s.rounds.length - 1];
      if (roundHasResults(db, last)) throw new UserError(E.roundHasResults);
      const ids = new Set(last.pairings.map((p) => p.gameId));
      db.games = db.games.filter((g) => !ids.has(g.id));
      s.rounds.pop();
      log(db, `Club night: round ${last.number} dissolved for re-pairing`);
      return pairSessionRound(db, s.id, E);
    });
    revalidateAll();
    if (round) redirect(`/pairing?reveal=${round}`);
  });
}

/** Late arrival: joins immediately if someone has a bye, otherwise waits for the next round. */
export async function sessionAddPlayer(id: string, fd: FormData) {
  return run(async () => {
    await requireMember();
    const playerId = str(fd, "playerId");
    if (!playerId) return;
    await mutate((db) => {
      const s = db.sessions.find((x) => x.id === id);
      if (!s || s.presentIds.includes(playerId) || !db.players.some((p) => p.id === playerId)) return;
      s.presentIds.push(playerId);
      log(db, `Club night: ${nameOf(db, playerId)} arrived`);
      const last = s.rounds[s.rounds.length - 1];
      if (last && last.byePlayerId && last.byePlayerId !== playerId) {
        const { whiteId, blackId } = generatePairings({
          players: [
            { id: last.byePlayerId, score: 0, rating: 0 },
            { id: playerId, score: 0, rating: 0 },
          ],
          previousPairs: new Set(),
          colorStats: colorStats(db),
          byeHistory: new Set(),
          mode: "random",
        }).pairs[0];
        const board = last.pairings.length + 1;
        const g = makeGame(db, { whiteId, blackId, rated: s.rated, tournamentId: null, round: null, board, sessionId: s.id });
        db.games.push(g);
        last.pairings.push({ board, whiteId, blackId, gameId: g.id });
        last.byePlayerId = null;
      }
    });
    revalidateAll();
  });
}

/** Someone leaves early: remove from the night; an unplayed board is dissolved and the opponent gets a bye. */
export async function sessionRemovePlayer(id: string, playerId: string) {
  return run(async () => {
    await requireMember();
    await mutate((db) => {
      const s = db.sessions.find((x) => x.id === id);
      if (!s) return;
      s.presentIds = s.presentIds.filter((p) => p !== playerId);
      log(db, `Club night: ${nameOf(db, playerId)} left`);
      const last = s.rounds[s.rounds.length - 1];
      if (!last) return;
      if (last.byePlayerId === playerId) last.byePlayerId = null;
      const games = new Map(db.games.map((g) => [g.id, g]));
      const pairing = last.pairings.find((p) => p.whiteId === playerId || p.blackId === playerId);
      if (pairing && !games.get(pairing.gameId)?.result) {
        db.games = db.games.filter((g) => g.id !== pairing.gameId);
        last.pairings = last.pairings.filter((p) => p.gameId !== pairing.gameId);
        last.pairings.forEach((p, i) => (p.board = i + 1));
        const opponent = pairing.whiteId === playerId ? pairing.blackId : pairing.whiteId;
        if (!last.byePlayerId) last.byePlayerId = opponent;
      }
    });
    revalidateAll();
  });
}

export async function sessionClose(id: string) {
  return run(async () => {
    await requireMember();
    await mutate((db) => {
      const s = db.sessions.find((x) => x.id === id);
      if (!s) return;
      // Drop boards that never got a result.
      const pendingIds = new Set(sessionPending(db, s.id));
      db.games = db.games.filter((g) => !pendingIds.has(g.id));
      for (const r of s.rounds) r.pairings = r.pairings.filter((p) => !pendingIds.has(p.gameId));
      s.rounds = s.rounds.filter((r) => r.pairings.length || r.byePlayerId);
      s.closedAt = new Date().toISOString();
      log(db, `Club night closed after ${s.rounds.length} rounds${pendingIds.size ? `, ${pendingIds.size} unplayed boards dropped` : ""}`);
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

function sessionPending(db: Database, sessionId: string): string[] {
  return db.games.filter((g) => g.sessionId === sessionId && g.result === null).map((g) => g.id);
}

export async function sessionDelete(id: string) {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      log(db, `Club night of ${dayOf(db.sessions.find((s) => s.id === id)?.createdAt ?? "?")} deleted`);
      db.sessions = db.sessions.filter((s) => s.id !== id);
      db.games = db.games.filter((g) => g.sessionId !== id);
      recomputeRatings(db);
    });
    revalidateAll();
    redirect("/pairing");
  });
}

export async function sessionDeleteLastRound(id: string) {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      const s = db.sessions.find((x) => x.id === id);
      if (!s || !s.rounds.length) return;
      const last = s.rounds.pop()!;
      log(db, `Club night: round ${last.number} deleted`);
      const ids = new Set(last.pairings.map((p) => p.gameId));
      db.games = db.games.filter((g) => !ids.has(g.id));
      recomputeRatings(db);
    });
    revalidateAll();
  });
}
