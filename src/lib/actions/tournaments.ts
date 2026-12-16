"use server";
import { redirect } from "next/navigation";
import { mutate, newId } from "../db";
import { PAST_GRACE_MS } from "../challenges";
import { recomputeRatings } from "../elo";
import { reopenRound } from "../deadlines";
import { EXTRA_RULES_MAX } from "../rules";
import { generatePairings, nextPowerOfTwo, roundRobinSchedule, shuffle } from "../pairing";
import { activeParticipants, colorStats, knockoutRounds, previousPairs, roundComplete, roundHasResults, roundRobinRounds, standings, TIEBREAK_PRESETS } from "../queries";
import { requireAdmin } from "../auth";
import { UserError } from "../errors";
import { makeGame } from "../games";
import { generateKnockoutRound, syncKnockout } from "../knockout";
import { fmt } from "../i18n";
import { dayOf, daysFromToday, localDay, localStamp, zonedToUtc } from "../time";
import { carrySchedules, cleanDay, PLACE_MAX, schedulableIn } from "../schedule";
import type { Game, Tournament } from "../types";
import { str, nameField, num, TOURNAMENT_STATUSES, MAX_ROUNDS, msgs, revalidateAll, run, log, tellBoard, whoActs, requireMember, mayEditGame, nameOf, byePointsFrom, parseMode, tiebreaksFrom } from "./core";

/** Tournaments: creating and editing, participants, rounds and pairings, deadlines and board dates, finishing. */

/* ------------------------------------------------------------------ */
/* Tournaments                                                         */
/* ------------------------------------------------------------------ */

export async function createTournament(fd: FormData) {
  return run(async () => {
    await requireMember();
    const name = nameField(fd);
    if (!name) return;
    const mode = parseMode(str(fd, "pairingMode"));
    const id = newId();
    await mutate((db) => {
      const known = new Set(db.players.map((p) => p.id));
      const participantIds = [...new Set(fd.getAll("participantIds").map(String))].filter((pid) => known.has(pid));
      const t: Tournament = {
        id,
        name,
        date: str(fd, "date") || localDay(),
        status: "planned",
        pairingMode: mode,
        plannedRounds: Math.min(MAX_ROUNDS, Math.max(1, Math.round(num(fd, "plannedRounds", 5)))),
        rated: fd.get("rated") !== "off",
        timeControl: str(fd, "timeControl"),
        tiebreaks: tiebreaksFrom(fd, mode === "roundrobin" ? TIEBREAK_PRESETS.find((p) => p.key === "rr")!.order : db.settings.defaultTiebreaks),
        byePoints: byePointsFrom(fd, db.settings.byePoints),
        participantIds,
        withdrawnIds: [],
        bindingRules: true,
        rounds: [],
        createdAt: new Date().toISOString(),
      };
      if (mode === "roundrobin") t.plannedRounds = roundRobinRounds(t);
      if (mode === "knockout") {
        t.knockout = {
          gamesPerMatch: str(fd, "gamesPerMatch") === "2" ? 2 : 1,
          thirdPlace: fd.get("thirdPlace") === "on",
          bracketSize: nextPowerOfTwo(participantIds.length),
          matches: [],
        };
        t.plannedRounds = knockoutRounds(t);
      }
      db.tournaments.push(t);
      log(db, `Tournament "${t.name}" created (${mode}, ${participantIds.length} players)`);
    });
    revalidateAll();
    redirect(`/tournaments/${id}`);
  });
}

export async function updateTournament(id: string, fd: FormData) {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      const t = db.tournaments.find((x) => x.id === id);
      if (!t) return;
      const name = nameField(fd);
      if (name) t.name = name;
      if (str(fd, "date")) t.date = str(fd, "date");
      t.timeControl = str(fd, "timeControl");
      t.tiebreaks = tiebreaksFrom(fd, t.tiebreaks);
      // The admin's own rules for this tournament (rules.ts shows them after the derived ones); empty removes them.
      if (fd.has("extraRules")) {
        const extra = str(fd, "extraRules").slice(0, EXTRA_RULES_MAX);
        if (extra) t.extraRules = extra;
        else delete t.extraRules;
        // Same form: the switch for the club rules (Rules button, binding deadlines, no-shows last).
        if (fd.get("bindingRules") === "on") t.bindingRules = true;
        else delete t.bindingRules;
      }
      if (t.pairingMode !== "roundrobin" && t.pairingMode !== "knockout") {
        t.plannedRounds = Math.max(Math.max(1, t.rounds.length), Math.min(MAX_ROUNDS, Math.round(num(fd, "plannedRounds", t.plannedRounds))));
      }
      if (t.status === "planned") {
        t.pairingMode = parseMode(str(fd, "pairingMode"));
        if (t.pairingMode === "roundrobin") t.plannedRounds = roundRobinRounds(t);
        if (t.pairingMode === "knockout") {
          t.knockout = {
            gamesPerMatch: str(fd, "gamesPerMatch") === "2" ? 2 : 1,
            thirdPlace: fd.get("thirdPlace") === "on",
            bracketSize: nextPowerOfTwo(t.participantIds.length),
            matches: [],
          };
          t.plannedRounds = knockoutRounds(t);
        } else {
          delete t.knockout;
        }
        t.rated = fd.get("rated") === "on";
        t.byePoints = byePointsFrom(fd, t.byePoints);
      }
      log(db, `Tournament "${t.name}" settings edited`);
    });
    revalidateAll();
  });
}

export async function setParticipants(id: string, fd: FormData) {
  return run(async () => {
    await requireMember();
    const E = await msgs();
    await mutate((db) => {
      const t = db.tournaments.find((x) => x.id === id);
      if (!t) return;
      if ((t.pairingMode === "roundrobin" || t.pairingMode === "knockout") && t.rounds.length) throw new UserError(E.fieldFixed);
      const chosen = new Set(fd.getAll("participantIds").map(String));
      const locked = new Set<string>();
      for (const r of t.rounds) {
        if (r.byePlayerId) locked.add(r.byePlayerId);
        for (const p of r.pairings) {
          locked.add(p.whiteId);
          locked.add(p.blackId);
        }
      }
      for (const l of locked) chosen.add(l);
      t.participantIds = db.players.filter((p) => chosen.has(p.id)).map((p) => p.id);
      log(db, `Tournament "${t.name}": field set to ${t.participantIds.length} players`);
      if (t.pairingMode === "roundrobin") t.plannedRounds = roundRobinRounds(t);
      if (t.pairingMode === "knockout" && t.knockout) {
        t.knockout.bracketSize = nextPowerOfTwo(t.participantIds.length);
        t.plannedRounds = knockoutRounds(t);
      }
    });
    revalidateAll();
  });
}

/** A withdrawn player keeps their results but is skipped in future pairings. */
export async function toggleWithdraw(id: string, playerId: string) {
  return run(async () => {
    await requireMember();
    // A member withdraws (or rejoins) only themselves: in a bracket a withdrawal hands the match to the opponent.
    const who = await whoActs();
    if (!who.admin && who.me !== playerId) throw new UserError((await msgs()).withdrawSelfOnly);
    await mutate((db) => {
      const t = db.tournaments.find((x) => x.id === id);
      if (!t || !t.participantIds.includes(playerId)) return;
      if (t.withdrawnIds.includes(playerId)) {
        t.withdrawnIds = t.withdrawnIds.filter((p) => p !== playerId);
        log(db, `Tournament "${t.name}": ${nameOf(db, playerId)} rejoined`);
      } else {
        t.withdrawnIds.push(playerId);
        log(db, `Tournament "${t.name}": ${nameOf(db, playerId)} withdrew`);
      }
      // In a bracket the withdrawal decides the running match (see syncKnockout).
      if (t.knockout) syncKnockout(db, t);
    });
    revalidateAll();
  });
}

export async function generateNextRound(id: string) {
  return run(async () => {
    await requireMember();
    const E = await msgs();
    const round = await mutate((db): number | undefined => {
      const t = db.tournaments.find((x) => x.id === id);
      if (!t) return;
      if (t.status === "finished") throw new UserError(E.tournamentFinished);
      const last = t.rounds[t.rounds.length - 1];
      if (last && !roundComplete(db, t, last.number)) throw new UserError(E.enterAllResultsFirst);
      if (t.rounds.length >= t.plannedRounds) throw new UserError(E.allRoundsPlayed);
      const roundNumber = t.rounds.length + 1;
      log(db, `Tournament "${t.name}": round ${roundNumber} drawn`);

      let pairs: { whiteId: string; blackId: string; forfeitGameId?: string }[];
      let byeId: string | null;

      if (t.pairingMode === "knockout") {
        generateKnockoutRound(db, t, E);
        t.status = "running";
        recomputeRatings(db);
        return t.rounds.length;
      }

      if (t.pairingMode === "roundrobin") {
        if (t.participantIds.length < 2) throw new UserError(E.twoParticipants);
        if (!t.rrOrder || !t.rounds.length) t.rrOrder = shuffle(t.participantIds);
        const schedule = roundRobinSchedule(t.rrOrder);
        const r = schedule[roundNumber - 1];
        if (!r) throw new UserError(E.roundRobinComplete);
        const withdrawn = new Set(t.withdrawnIds);
        pairs = r.pairs.filter((p) => !withdrawn.has(p.whiteId) && !withdrawn.has(p.blackId));
        byeId = r.byeId && !withdrawn.has(r.byeId) ? r.byeId : null;
        // Withdrawn opponent → the remaining player gets a forfeit win, recorded as a game.
        for (const p of r.pairs) {
          const wW = withdrawn.has(p.whiteId);
          const bW = withdrawn.has(p.blackId);
          if (wW !== bW) {
            const g = makeGame(db, { whiteId: p.whiteId, blackId: p.blackId, rated: false, tournamentId: t.id, round: roundNumber, board: 0, sessionId: null });
            g.result = wW ? "-/+" : "+/-";
            g.completedAt = new Date().toISOString();
            db.games.push(g);
            pairs.push({ whiteId: p.whiteId, blackId: p.blackId, forfeitGameId: g.id });
          }
        }
      } else {
        const active = activeParticipants(t);
        if (active.length < 2) throw new UserError(E.twoActiveParticipants);
        const table = standings(db, t).filter((r) => !r.withdrawn);
        const byeHistory = new Set(t.rounds.map((r) => r.byePlayerId).filter((x): x is string => !!x));
        const out = generatePairings({
          players: table.map((r) => ({ id: r.playerId, score: r.points, rating: r.rating })),
          previousPairs: previousPairs(db, { tournamentId: t.id }),
          colorStats: colorStats(db, { tournamentId: t.id }),
          byeHistory,
          mode: t.pairingMode,
        });
        pairs = out.pairs;
        byeId = out.byeId;
      }

      let board = 0;
      const pairings = pairs.map((p) => {
        board += 1;
        if (p.forfeitGameId) {
          const g = db.games.find((x) => x.id === p.forfeitGameId)!;
          g.board = board;
          return { board, whiteId: p.whiteId, blackId: p.blackId, gameId: g.id };
        }
        const g = makeGame(db, { whiteId: p.whiteId, blackId: p.blackId, rated: t.rated, tournamentId: t.id, round: roundNumber, board, sessionId: null });
        db.games.push(g);
        return { board, whiteId: p.whiteId, blackId: p.blackId, gameId: g.id };
      });
      t.rounds.push({ number: roundNumber, pairings, byePlayerId: byeId, createdAt: new Date().toISOString() });
      t.status = "running";
      recomputeRatings(db);
      return roundNumber;
    });
    revalidateAll();
    if (round) redirect(`/tournaments/${id}?reveal=${round}`); // one-time board reveal, see PairingReveal
  });
}

/** Manually rewrite the boards of a round that has no results yet. */
export async function updateRoundPairings(id: string, roundNumber: number, fd: FormData) {
  return run(async () => {
    await requireMember();
    const E = await msgs();
    await mutate((db) => {
      const t = db.tournaments.find((x) => x.id === id);
      if (!t) return;
      const round = t.rounds.find((r) => r.number === roundNumber);
      if (!round) return;
      if (t.pairingMode === "knockout") throw new UserError(E.knockoutNoManualEdit);
      if (roundHasResults(db, round)) throw new UserError(E.roundHasResultsClearFirst);

      const seen = new Set<string>();
      const use = (pid: string) => {
        if (!pid) return;
        if (!t.participantIds.includes(pid)) throw new UserError(E.playerNotFound);
        if (seen.has(pid)) throw new UserError(E.playerOnTwoBoards);
        seen.add(pid);
      };
      const newPairs: { whiteId: string; blackId: string }[] = [];
      for (let i = 0; i < round.pairings.length; i++) {
        const w = str(fd, `white_${i}`);
        const b = str(fd, `black_${i}`);
        if (!w && !b) continue;
        if (!w || !b) throw new UserError(fmt(E.boardNeedsTwo, { n: i + 1 }));
        if (w === b) throw new UserError(fmt(E.boardSamePlayer, { n: i + 1 }));
        use(w);
        use(b);
        newPairs.push({ whiteId: w, blackId: b });
      }
      const bye = str(fd, "bye");
      if (bye) use(bye);

      const oldGameIds = new Set(round.pairings.map((p) => p.gameId));
      const oldGames = db.games.filter((g) => oldGameIds.has(g.id));
      db.games = db.games.filter((g) => !oldGameIds.has(g.id));
      const newGames: Game[] = [];
      round.pairings = newPairs.map((p, i) => {
        const g = makeGame(db, { whiteId: p.whiteId, blackId: p.blackId, rated: t.rated, tournamentId: t.id, round: roundNumber, board: i + 1, sessionId: null });
        db.games.push(g);
        newGames.push(g);
        return { board: i + 1, whiteId: p.whiteId, blackId: p.blackId, gameId: g.id };
      });
      // Two players who stay on one board keep the time they agreed on.
      carrySchedules(oldGames, newGames);
      round.byePlayerId = bye || null;
      log(db, `Tournament "${t.name}": boards of round ${roundNumber} edited by hand`);
    });
    revalidateAll();
  });
}

/** The organiser's "play by" day for a round; an empty field removes it. */
export async function setRoundDeadline(id: string, roundNumber: number, fd: FormData) {
  return run(async () => {
    await requireMember();
    const E = await msgs();
    const who = await whoActs();
    const raw = str(fd, "deadline");
    const day = raw ? cleanDay(raw) : null;
    if (raw && !day) throw new UserError(E.deadlineInvalid);
    await mutate((db) => {
      const t = db.tournaments.find((x) => x.id === id);
      const round = t?.rounds.find((r) => r.number === roundNumber);
      if (!t || !round) return;
      if (t.status === "finished") throw new UserError(E.tournamentFinished);
      if ((round.deadline ?? null) === day) return;
      // With the club rules on, the day is binding (deadlines.ts closes the unplayed boards after it): a past one would forfeit them at once.
      if (t.bindingRules && day && (daysFromToday(day) ?? -1) < 0) throw new UserError(E.deadlinePast);
      // Once the day has passed the round is closed: only the admin extends it, which reopens the unplayed boards.
      const passed = !!t.bindingRules && !!round.deadline && (daysFromToday(round.deadline) ?? 0) < 0;
      if (passed && !who.admin) throw new UserError(E.deadlineAdminOnly);
      if (day) round.deadline = day;
      else delete round.deadline;
      const reopened = passed ? reopenRound(db, t, roundNumber) : 0;
      log(db, `Tournament "${t.name}": round ${roundNumber} ${day ? `to be played by ${day}` : "has no deadline any more"}${reopened ? `, ${reopened} unplayed ${reopened === 1 ? "board" : "boards"} reopened` : ""}`);
    });
    revalidateAll();
  });
}

/**
 * When and where the two players of a tournament board meet. One editable entry, no accept/decline: they agree
 * among themselves and either of them (or the admin) writes it down; `mode` "clear" removes it again.
 */
export async function setGameSchedule(gameId: string, mode: "set" | "clear", fd: FormData) {
  return run(async () => {
    const E = await msgs();
    const who = await whoActs();
    const date = str(fd, "date");
    const time = str(fd, "time");
    const place = str(fd, "place").slice(0, PLACE_MAX);
    let at: string | null = null;
    if (mode === "set") {
      if (!date || !time) throw new UserError(E.scheduleNeedsBoth);
      at = zonedToUtc(date, time);
      // Like a challenge: "right now" still passes, yesterday does not.
      if (!at || new Date(at).getTime() < Date.now() - PAST_GRACE_MS) throw new UserError(E.challengePast);
    }
    await mutate((db) => {
      const g = db.games.find((x) => x.id === gameId);
      if (!g) return;
      if (!mayEditGame(who, g)) throw new UserError(who.me ? E.scheduleNotYours : E.claimFirst);
      const t = schedulableIn(db, g);
      if (!t) throw new UserError(E.gameNotSchedulable);
      // The round's "play by" day is binding, so a date after it would be forfeited before it is played.
      const playBy = t.bindingRules ? t.rounds.find((r) => r.number === g.round)?.deadline : undefined;
      if (at && playBy && dayOf(at) > playBy) throw new UserError(fmt(E.scheduleAfterDeadline, { date: playBy }));
      if ((g.scheduledAt ?? null) === at && (at === null || (g.place ?? "") === place)) return;
      const pair = `${nameOf(db, g.whiteId)} – ${nameOf(db, g.blackId)}`;
      if (at) {
        g.scheduledAt = at;
        if (place) g.place = place;
        else delete g.place;
        log(db, `Tournament "${t.name}": round ${g.round}, ${pair} set for ${localStamp(at)}${place ? ` (${place})` : ""}`);
        tellBoard(db, g, t, (m, f) => fmt(m.set, f));
      } else {
        delete g.scheduledAt;
        delete g.place;
        log(db, `Tournament "${t.name}": round ${g.round}, ${pair} has no time any more`);
        tellBoard(db, g, t, (m, f) => fmt(m.cleared, f));
      }
    });
    revalidateAll();
  });
}

export async function deleteLastRound(id: string) {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      const t = db.tournaments.find((x) => x.id === id);
      if (!t || !t.rounds.length) return;
      const last = t.rounds.pop()!;
      log(db, `Tournament "${t.name}": round ${last.number} deleted`);
      const ids = new Set(last.pairings.map((p) => p.gameId));
      db.games = db.games.filter((g) => !ids.has(g.id));
      if (t.knockout) t.knockout.matches = t.knockout.matches.filter((m) => m.round !== last.number);
      if (!t.rounds.length) {
        t.status = "planned";
        delete t.rrOrder;
      } else if (t.status === "finished") t.status = "running";
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

export async function setTournamentStatus(id: string, status: Tournament["status"]) {
  return run(async () => {
    await requireMember();
    if (!TOURNAMENT_STATUSES.includes(status)) return;
    await mutate((db) => {
      const t = db.tournaments.find((x) => x.id === id);
      if (!t) return;
      t.status = status;
      log(db, `Tournament "${t.name}" marked ${status}`);
    });
    revalidateAll();
  });
}

export async function deleteTournament(id: string) {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      log(db, `Tournament "${db.tournaments.find((t) => t.id === id)?.name ?? "?"}" deleted`);
      db.tournaments = db.tournaments.filter((t) => t.id !== id);
      db.games = db.games.filter((g) => g.tournamentId !== id);
      recomputeRatings(db);
    });
    revalidateAll();
    redirect("/tournaments");
  });
}
