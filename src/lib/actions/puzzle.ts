"use server";
import { revalidatePath } from "next/cache";
import { mutate } from "../db";
import { currentPlayerId } from "../auth";
import { UserError } from "../errors";
import { puzzleOfTheDay } from "../puzzles";
import { isSolution } from "../puzzle-stats";
import { localDay } from "../time";
import { msgs, attempt } from "./core";

/** The daily puzzle: a claimed device reports its outcome once a day. */

/**
 * The daily puzzle finished on a claimed device: stored once per player and day (the first outcome stays, so
 * "Start over" cannot improve it). A "solved" must carry the solver's moves, checked against today's puzzle.
 * Guests and an admin device without a claimed player record nothing. Not logged: it is no club change.
 */
export async function recordPuzzle(outcome: "solved" | "shown", moves: string[], misses: number, hint: boolean) {
  return attempt(async () => {
    const me = await currentPlayerId();
    if (!me) return;
    const puzzle = puzzleOfTheDay();
    if (outcome !== "solved" && outcome !== "shown") return;
    if (outcome === "solved" && (!Array.isArray(moves) || !isSolution(puzzle, moves.map(String)))) throw new UserError((await msgs()).puzzleNotSolved);
    const day = localDay();
    await mutate((db) => {
      if (db.puzzleSolves.some((x) => x.day === day && x.playerId === me)) return;
      db.puzzleSolves.push({
        day,
        playerId: me,
        puzzleId: puzzle.id,
        result: outcome,
        misses: Math.max(0, Math.min(99, Math.round(Number(misses) || 0))),
        hint: !!hint,
        at: new Date().toISOString(),
      });
    });
    revalidatePath("/admin");
    revalidatePath("/hall-of-fame");
  });
}
