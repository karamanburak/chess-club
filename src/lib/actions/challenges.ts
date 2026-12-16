"use server";
import { mutate, newId } from "../db";
import { challengeCheck, drawColors, effectiveStatus, expireChallenges, gameBySession, involves, nextSessionColors, openBetween, parseSession, PAST_GRACE_MS, recordable, sessionScore, TIME_CONTROL_RE, type ChallengeProblem } from "../challenges";
import { recomputeRatings } from "../elo";
import { resultLabel } from "../queries";
import { UserError } from "../errors";
import { makeGame } from "../games";
import { scoreText } from "../score";
import { fmt } from "../i18n";
import { slackEscape } from "../slack";
import { localStamp, zonedToUtc } from "../time";
import type { Database } from "../types";
import { str, type Msgs, msgs, parseResult, revalidateAll, run, attempt, log, tellClub, tellPlayers, whoActs, nameOf } from "./core";

/** Challenges: two members agree on a game or a session, answer, move, withdraw and record it. */

/* ------------------------------------------------------------------ */
/* Challenges: two members agree on a game                             */
/* ------------------------------------------------------------------ */

const CHALLENGE_ERRORS: Record<ChallengeProblem, keyof Msgs> = {
  self: "challengeSelf",
  notFound: "playerNotFound",
  inactive: "challengeInactive",
  past: "challengePast",
  exists: "challengeExists",
  tooMany: "challengeTooMany",
};

/** The acting player for challenge actions: the claimed device, or for the admin the `as` field / the challenger. */
async function challengeActor(fallback?: string | null): Promise<{ admin: boolean; me: string | null }> {
  const who = await whoActs();
  if (!who.admin && !who.me) throw new UserError((await msgs()).membersOnly);
  return { admin: who.admin, me: who.me ?? fallback ?? null };
}

/** What the challenge form gets back: an error with the typed values to keep, or the moment it went through. */
export interface ChallengeFormState {
  error?: string;
  values?: Record<string, string>;
  ok?: number;
}

const CHALLENGE_FIELDS = ["fromId", "toId", "date", "time", "place", "timeControl", "rated", "note", "kind", "minutes", "scoring"] as const;

/** useActionState action: on a user error the typed values come back so the form does not reset. */
export async function createChallenge(_prev: ChallengeFormState, fd: FormData): Promise<ChallengeFormState> {
  const res = await attempt(async () => {
    const E = await msgs();
    const who = await challengeActor(str(fd, "fromId") || null);
    const fromId = who.admin && str(fd, "fromId") ? str(fd, "fromId") : who.me;
    const toId = str(fd, "toId");
    if (!fromId) throw new UserError(E.membersOnly);
    const at = zonedToUtc(str(fd, "date"), str(fd, "time"));
    if (!at) throw new UserError(E.challengePast);
    const session = parseSession(str(fd, "kind"), str(fd, "minutes"), str(fd, "scoring"));
    if (session === "invalid") throw new UserError(E.sessionDetails);
    // Where and how fast are part of the deal, not decoration: the form marks them required, the server insists.
    // A session has no single time control (its games may be played at different speeds), so it needs a place only.
    const timeControl = session ? "" : str(fd, "timeControl");
    if (!str(fd, "place") || (!session && !timeControl)) throw new UserError(E.challengeDetails);
    if (!session && !TIME_CONTROL_RE.test(timeControl)) throw new UserError(E.timeControlFormat);
    await mutate((db) => {
      expireChallenges(db);
      const problem = challengeCheck(db, fromId, toId, at);
      if (problem) throw new UserError(E[CHALLENGE_ERRORS[problem]]);
      const now = new Date().toISOString();
      db.challenges.push({
        id: newId(),
        fromId,
        toId,
        at,
        place: str(fd, "place").slice(0, 80),
        timeControl: timeControl.slice(0, 20),
        note: str(fd, "note").slice(0, 200),
        status: "pending",
        proposedBy: fromId,
        whiteId: null,
        rated: str(fd, "rated") !== "off",
        gameId: null,
        ...(session ? { session, gameIds: [] } : {}),
        createdAt: now,
        updatedAt: now,
      });
      const what = session ? ` (session ${session.minutes} min, ${session.scoring === "each" ? "every game counts" : "one game"})` : "";
      log(db, `${nameOf(db, fromId)} challenged ${nameOf(db, toId)} for ${localStamp(at)}${what}${str(fd, "rated") === "off" ? " (unrated)" : ""}`);
      tellClub(db, db.challenges[db.challenges.length - 1], (m, f) => fmt(m.created, f));
      tellPlayers(db, db.challenges[db.challenges.length - 1], (m, f) => fmt(m.created, f));
    });
    revalidateAll();
  });
  if (res.error) return { error: res.error, values: Object.fromEntries(CHALLENGE_FIELDS.map((k) => [k, str(fd, k)])) };
  return { ok: Date.now() };
}

function findChallenge(db: Database, id: string, E: Msgs) {
  const c = db.challenges.find((x) => x.id === id);
  if (!c) throw new UserError(E.challengeNotFound);
  return c;
}

/** Accept or decline the current proposal. Only the side that did not make it may answer. */
export async function answerChallenge(id: string, answer: "accept" | "decline") {
  return run(async () => {
    const E = await msgs();
    const who = await challengeActor();
    await mutate((db) => {
      expireChallenges(db);
      const c = findChallenge(db, id, E);
      if (effectiveStatus(c) !== "pending") throw new UserError(E.challengeNotOpen);
      if (!who.admin && (!who.me || !involves(c, who.me))) throw new UserError(E.challengeNotYours);
      if (!who.admin && who.me === c.proposedBy) throw new UserError(E.challengeNotYourTurn);
      c.status = answer === "accept" ? "accepted" : "declined";
      // Colours are drawn the moment both agree, so neither side gets to choose.
      c.whiteId = c.status === "accepted" ? drawColors(c).whiteId : null;
      c.updatedAt = new Date().toISOString();
      log(db, `Challenge ${nameOf(db, c.fromId)} – ${nameOf(db, c.toId)} ${c.status}${c.whiteId ? `, ${nameOf(db, c.whiteId)} has white` : ""}`);
      if (c.status === "accepted") tellClub(db, c, (m, f) => fmt(m.accepted, f));
      tellPlayers(db, c, (m, f) => fmt(c.status === "accepted" ? m.accepted : m.declined, f));
    });
    revalidateAll();
  });
}

/** Either side proposes a different time; the ball passes to the other side. */
export async function proposeChallengeTime(id: string, fd: FormData) {
  return run(async () => {
    const E = await msgs();
    const who = await challengeActor();
    const at = zonedToUtc(str(fd, "date"), str(fd, "time"));
    // Same rules as a new challenge: "right now" still passes, the minute of another open game of the pair does not.
    if (!at || new Date(at).getTime() < Date.now() - PAST_GRACE_MS) throw new UserError(E.challengePast);
    const minute = (iso: string) => Math.floor(new Date(iso).getTime() / 60_000);
    await mutate((db) => {
      expireChallenges(db);
      const c = findChallenge(db, id, E);
      if (!["pending", "accepted"].includes(effectiveStatus(c))) throw new UserError(E.challengeNotOpen);
      if (!who.admin && (!who.me || !involves(c, who.me))) throw new UserError(E.challengeNotYours);
      if (openBetween(db, c.fromId, c.toId).some((o) => o.id !== c.id && minute(o.at) === minute(at))) throw new UserError(E.challengeExists);
      if (c.gameIds?.length) throw new UserError(E.sessionHasGames);
      // A new time may move the place or the format too, under the same rules as createChallenge.
      if (fd.has("place")) {
        const place = str(fd, "place").slice(0, 80);
        if (!place) throw new UserError(E.challengeDetails);
        c.place = place;
      }
      if (fd.has("timeControl") && !c.session) {
        const timeControl = str(fd, "timeControl");
        if (!timeControl) throw new UserError(E.challengeDetails);
        if (!TIME_CONTROL_RE.test(timeControl)) throw new UserError(E.timeControlFormat);
        c.timeControl = timeControl;
      }
      c.at = at;
      c.status = "pending";
      c.whiteId = null;
      c.proposedBy = who.me && involves(c, who.me) ? who.me : c.fromId;
      c.updatedAt = new Date().toISOString();
      log(db, `Challenge ${nameOf(db, c.fromId)} – ${nameOf(db, c.toId)}: new time ${localStamp(at)} proposed by ${nameOf(db, c.proposedBy)}`);
      tellPlayers(db, c, (m, f) => fmt(m.newTime, f));
    });
    revalidateAll();
  });
}

export async function cancelChallenge(id: string) {
  return run(async () => {
    const E = await msgs();
    const who = await challengeActor();
    await mutate((db) => {
      expireChallenges(db);
      const c = findChallenge(db, id, E);
      if (!["pending", "accepted"].includes(effectiveStatus(c))) throw new UserError(E.challengeNotOpen);
      if (!who.admin && (!who.me || !involves(c, who.me))) throw new UserError(E.challengeNotYours);
      if (c.gameIds?.length) throw new UserError(E.sessionHasGames);
      c.status = "cancelled";
      c.updatedAt = new Date().toISOString();
      log(db, `Challenge ${nameOf(db, c.fromId)} – ${nameOf(db, c.toId)} withdrawn`);
      tellPlayers(db, c, (m, f) => fmt(m.withdrawn, f));
    });
    revalidateAll();
  });
}

/** The agreed game was played: record it as a friendly game and close the challenge. */
export async function recordChallengeResult(id: string, fd: FormData) {
  return run(async () => {
    const E = await msgs();
    const who = await challengeActor();
    const result = parseResult(str(fd, "result"), E);
    await mutate((db) => {
      expireChallenges(db);
      const c = findChallenge(db, id, E);
      // A challenge may be recorded once agreed; one that slipped past its day still counts if both agree it was played.
      if (!recordable(c)) throw new UserError(E.challengeNotAccepted);
      if (!who.admin && (!who.me || !involves(c, who.me))) throw new UserError(E.challengeNotYours);
      if (gameBySession(c)) throw new UserError(E.sessionUseAddGame);
      // Colours were drawn at acceptance; older records without one get the draw now.
      c.whiteId ??= drawColors(c).whiteId;
      const whiteId = c.whiteId;
      const blackId = whiteId === c.fromId ? c.toId : c.fromId;
      // Rated or not was agreed when the challenge was sent, so nobody flips it at the board.
      const g = makeGame(db, { whiteId, blackId, rated: c.rated, tournamentId: null, round: null, board: null, sessionId: null });
      g.result = result;
      // Stamp the game at the agreed time when that is in the past, otherwise now.
      const when = new Date(c.at).getTime() < Date.now() ? c.at : new Date().toISOString();
      g.createdAt = when;
      g.completedAt = when;
      db.games.push(g);
      c.status = "played";
      c.gameId = g.id;
      c.updatedAt = new Date().toISOString();
      log(db, `Challenge played: ${nameOf(db, whiteId)} – ${nameOf(db, blackId)} ${resultLabel(result)}`);
      tellClub(db, c, (m) => fmt(m.result, { game: slackEscape(`${nameOf(db, whiteId)} ${resultLabel(result)} ${nameOf(db, blackId)}`) }));
      tellPlayers(db, c, (m) => fmt(m.result, { game: `${nameOf(db, whiteId)} ${resultLabel(result)} ${nameOf(db, blackId)}` }));
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

/**
 * One game of an `each` session: a rated (or not, as agreed) friendly on its own, colours alternating from the draw.
 * The session stays open for the next game until someone finishes it.
 */
export async function addSessionGame(id: string, fd: FormData) {
  return run(async () => {
    const E = await msgs();
    const who = await challengeActor();
    const result = parseResult(str(fd, "result"), E);
    await mutate((db) => {
      expireChallenges(db);
      const c = findChallenge(db, id, E);
      if (!gameBySession(c) || !recordable(c)) throw new UserError(E.challengeNotAccepted);
      if (!who.admin && (!who.me || !involves(c, who.me))) throw new UserError(E.challengeNotYours);
      c.whiteId ??= drawColors(c).whiteId;
      const { whiteId, blackId } = nextSessionColors(c);
      const g = makeGame(db, { whiteId, blackId, rated: c.rated, tournamentId: null, round: null, board: null, sessionId: null });
      g.result = result;
      // Live: now. Entered afterwards: within the booked block, so the games keep their order and their day.
      const start = new Date(c.at).getTime();
      const when = new Date(Math.max(start, Math.min(Date.now(), start + (c.session?.minutes ?? 0) * 60_000))).toISOString();
      g.createdAt = when;
      g.completedAt = when;
      db.games.push(g);
      c.gameIds = [...(c.gameIds ?? []), g.id];
      c.updatedAt = new Date().toISOString();
      log(db, `Session ${nameOf(db, c.fromId)} – ${nameOf(db, c.toId)}, game ${c.gameIds.length}: ${nameOf(db, whiteId)} – ${nameOf(db, blackId)} ${resultLabel(result)}`);
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

/** Closes an `each` session once its games are in; the card then shows the final score. */
export async function finishSession(id: string) {
  return run(async () => {
    const E = await msgs();
    const who = await challengeActor();
    await mutate((db) => {
      expireChallenges(db);
      const c = findChallenge(db, id, E);
      if (!gameBySession(c) || !recordable(c)) throw new UserError(E.challengeNotAccepted);
      if (!who.admin && (!who.me || !involves(c, who.me))) throw new UserError(E.challengeNotYours);
      if (!c.gameIds?.length) throw new UserError(E.sessionNoGames);
      c.status = "played";
      c.updatedAt = new Date().toISOString();
      const score = sessionScore(c, new Map(db.games.map((g) => [g.id, g])));
      const line = `${nameOf(db, c.fromId)} ${scoreText(score.from)}–${scoreText(score.to)} ${nameOf(db, c.toId)}`;
      log(db, `Session finished: ${line} (${score.games} games)`);
      tellClub(db, c, (m) => fmt(m.sessionResult, { score: slackEscape(line), games: String(score.games) }));
      tellPlayers(db, c, (m) => fmt(m.sessionResult, { score: line, games: String(score.games) }));
    });
    revalidateAll();
  });
}
