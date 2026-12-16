"use server";
import { localPath } from "../safe-path";
import { keepInstallation } from "../export";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { BACKUP_NAME_RE, deleteBackup, migrate, mutate, newId, readBackup, readDb, replaceDb, snapshotLabel, takeSnapshot } from "../db";
import { mergeCheck, mergePlayers as mergeRecords, type MergeProblem } from "../merge";
import { recomputeRatings } from "../elo";
import { adminConfigured, clearSessionCookie, hashPassword, requireAdmin, rotateSessionSecret, secureCookies, setMemberCookie, setSessionCookie, verifyPassword } from "../auth";
import { createHash, timingSafeEqual } from "node:crypto";
import { UserError } from "../errors";
import { syncKnockout } from "../knockout";
import { applyReset, isResetScope, type ResetScope } from "../reset";
import { fmt, isLang, LANG_COOKIE, type Lang } from "../i18n";
import { localDay } from "../time";
import { currentSeason, seasonTable } from "../club";
import { str, nameField, num, type Msgs, msgs, revalidateAll, pushOffsite, OPEN_GATE, run, attempt, log, reserveTry, failTry, clearTries, nameOf, tiebreaksFrom } from "./core";

/** Admin and club settings: language, sign-in and passwords, switches, backups and restore, merge, reset, club identity, member code, seasons. */

/** Per-device UI language (EN/DE), kept in a plain cookie for a year. */
export async function setLanguage(lang: Lang) {
  return attempt(async () => {
    if (!isLang(lang)) throw new UserError((await msgs()).unknownLanguage);
    const jar = await cookies();
    jar.set(LANG_COOKIE, lang, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", secure: await secureCookies() });
  }, OPEN_GATE);
}

/* ------------------------------------------------------------------ */
/* Admin, settings, backups                                            */
/* ------------------------------------------------------------------ */

export async function setupAdmin(fd: FormData) {
  return run(async () => {
    const E = await msgs();
    if (await adminConfigured()) throw new UserError(E.adminAlreadySet);
    const pw = str(fd, "password");
    if (pw.length < 4) redirect("/admin?error=short");
    if (pw !== str(fd, "confirm")) redirect("/admin?error=mismatch");
    const hash = hashPassword(pw);
    await mutate((db) => {
      // Checked again inside the write: two first-run setups at the same moment must not both win.
      if (db.settings.adminPasswordHash) throw new UserError(E.adminAlreadySet);
      db.settings.adminPasswordHash = hash;
      log(db, "Admin password created");
    });
    await clearTries("adminLock");
    await setSessionCookie(hash);
    revalidateAll();
    redirect("/admin");
  }, OPEN_GATE);
}

export async function login(fd: FormData) {
  return run(async () => {
    const { settings } = await readDb();
    if (!(await reserveTry("adminLock"))) redirect("/admin?error=locked");
    if (!settings.adminPasswordHash || !verifyPassword(str(fd, "password"), settings.adminPasswordHash)) {
      redirect((await failTry("adminLock", "Admin sign-in")) ? "/admin?error=locked" : "/admin?error=wrong");
    }
    await setSessionCookie(settings.adminPasswordHash);
    await clearTries("adminLock");
    await mutate((db) => log(db, "Admin signed in"));
    revalidateAll();
    redirect(localPath(str(fd, "next"), "/admin"));
  }, OPEN_GATE);
}

export async function logout() {
  return run(async () => {
    await clearSessionCookie();
    revalidateAll();
    redirect("/");
  }, OPEN_GATE);
}

export async function changePassword(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const hash = (await readDb()).settings.adminPasswordHash;
    const pw = str(fd, "password");
    if (pw.length < 4) redirect("/admin?error=short");
    if (pw !== str(fd, "confirm")) redirect("/admin?error=mismatch");
    // The current password is guessable like at sign-in, so it shares the sign-in brake.
    if (!(await reserveTry("adminLock"))) redirect("/admin?error=locked");
    if (!hash || !verifyPassword(str(fd, "current"), hash)) redirect((await failTry("adminLock", "Admin password change")) ? "/admin?error=locked" : "/admin?error=wrong");
    await clearTries("adminLock");
    const next = hashPassword(pw);
    await mutate((db) => {
      db.settings.adminPasswordHash = next;
      log(db, "Admin password changed");
    });
    // Admin cookies are bound to the password hash: every other admin device is now signed out; this one gets a fresh cookie.
    await setSessionCookie(next);
    redirect("/admin?ok=changed");
  });
}

const SWITCHES = { selfSignup: "selfSignupOff", clubNotify: "clubNotifyOff", slack: "slackOff", push: "pushOff" } as const;
export type SwitchKey = keyof typeof SWITCHES;
const SWITCH_LOG: Record<SwitchKey, string> = { selfSignup: "Self sign-up", clubNotify: "Admin phone notifications", slack: "Slack channel posts", push: "Push notifications to members" };

/** Flips one of the plain on/off switches on Admin. */
export async function setSwitch(key: SwitchKey, on: boolean) {
  return run(async () => {
    await requireAdmin();
    if (!Object.hasOwn(SWITCHES, key)) throw new Error(`unknown switch ${key}`);
    await mutate((db) => {
      const flag = SWITCHES[key];
      if (on) delete db.settings[flag];
      else db.settings[flag] = true;
      log(db, `${SWITCH_LOG[key]} turned ${on ? "on" : "off"}`);
    });
    revalidateAll();
    redirect("/admin?ok=switched");
  });
}

/**
 * Forgotten admin password. Only available when the server has ADMIN_RESET_TOKEN in its environment
 * (Vercel → Settings → Environment Variables, or .env.local). The token is compared in constant time;
 * remove it again once the password is set.
 */
export async function resetAdminPassword(fd: FormData) {
  return run(async () => {
    const expected = process.env.ADMIN_RESET_TOKEN?.trim();
    // A short token is guessable: recovery stays off until the env value has at least 32 characters.
    if (!expected || expected.length < 32) redirect("/admin?error=noreset");
    // Compare digests, so neither the time taken nor an early length mismatch tells anything about the token.
    const digest = (v: string) => createHash("sha256").update(v).digest();
    if (!timingSafeEqual(digest(str(fd, "token")), digest(expected))) redirect("/admin?error=badtoken");
    const pw = str(fd, "password");
    if (pw.length < 4) redirect("/admin?error=short");
    if (pw !== str(fd, "confirm")) redirect("/admin?error=mismatch");
    const fresh = hashPassword(pw);
    await mutate((db) => {
      db.settings.adminPasswordHash = fresh;
      delete db.settings.adminLock;
      log(db, "Admin password reset with the recovery token");
    });
    await setSessionCookie(fresh);
    revalidateAll();
    redirect("/admin?ok=recovered");
  }, OPEN_GATE);
}

/** Rotates the signing secret: every admin, member and "this is me" cookie on every device stops working, this one included. */
export async function signOutEverywhere() {
  return run(async () => {
    await requireAdmin();
    await rotateSessionSecret();
    await mutate((db) => log(db, "All devices signed out (session secret rotated)"));
    await clearSessionCookie();
    revalidateAll();
    redirect("/admin?ok=everyoneout");
  });
}

export async function updateSettings(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      db.settings.startRating = Math.round(num(fd, "startRating", db.settings.startRating));
      db.settings.byePoints = str(fd, "byePoints") === "0.5" ? 0.5 : 1;
      db.settings.defaultTiebreaks = tiebreaksFrom(fd, db.settings.defaultTiebreaks);
      const language = str(fd, "language");
      db.settings.language = isLang(language) ? language : "en";
      log(db, `Settings changed: start Elo ${db.settings.startRating}, bye ${db.settings.byePoints}, tiebreaks ${db.settings.defaultTiebreaks.join("/")}, language ${db.settings.language}`);
    });
    revalidateAll();
    redirect("/admin?ok=saved");
  });
}

/** Replaces the database with an uploaded JSON file. The current state is kept as a snapshot first. */
export async function importDatabase(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) redirect("/admin?error=nofile");
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      redirect("/admin?error=badjson");
    }
    const obj = parsed as Record<string, unknown>;
    if (!obj || !Array.isArray(obj.players) || !Array.isArray(obj.games)) redirect("/admin?error=badjson");
    const current = await readDb();
    // Keep the credentials of this installation.
    const next = keepInstallation(migrate(obj), current);
    recomputeRatings(next);
    log(next, `Database imported from "${file.name}" (${next.players.length} players, ${next.games.length} games)`);
    await replaceDb(next, "before-import");
    revalidateAll();
    redirect("/admin?ok=imported");
  });
}

/** Saves the current state as a named snapshot (`db-<label>-<time>.json`), e.g. before a tournament night. */
export async function createSnapshot(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const label = snapshotLabel(str(fd, "label"));
    const name = await takeSnapshot(label);
    if (!name) throw new UserError((await msgs()).snapshotFailed);
    await mutate((db) => log(db, `Snapshot ${name} taken`));
    revalidateAll();
    redirect("/admin?ok=snapshot");
  });
}

/** Sends the off-site copy right now and says whether GitHub took it: the way to test the two variables. */
export async function sendOffsiteNow() {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    const res = await pushOffsite();
    if (!res) throw new UserError(E.offsiteOff);
    if (!res.ok) throw new UserError(fmt(E.offsiteFailed, { reason: res.error }));
    redirect("/admin?ok=offsite");
  });
}

export async function removeBackup(file: string) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    if (!BACKUP_NAME_RE.test(file)) throw new UserError(E.invalidBackupName);
    if (!(await deleteBackup(file))) throw new UserError(E.backupNotFound);
    await mutate((db) => log(db, `Snapshot ${file} deleted`));
    revalidateAll();
  });
}

export async function restoreBackup(file: string) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    if (!BACKUP_NAME_RE.test(file)) throw new UserError(E.invalidBackupName);
    const next = await readBackup(file);
    if (!next) throw new UserError(E.backupNotFound);
    keepInstallation(next, await readDb());
    recomputeRatings(next);
    log(next, `Snapshot ${file} restored`);
    await replaceDb(next, "before-restore");
    revalidateAll();
    redirect("/admin?ok=restored");
  });
}

const MERGE_ERRORS: Record<MergeProblem, keyof Msgs> = {
  same: "mergeSamePlayer",
  notFound: "playerNotFound",
  playedEachOther: "mergePlayedEachOther",
  sharedTournament: "mergeSharedTournament",
  sharedSession: "mergeSharedSession",
};

/**
 * Two records for one person: every game, pairing, bye, seed and championship of `from` moves to
 * `into`, then `from` is deleted. Ratings are replayed. Refused when the two ever met on a board or
 * in the same tournament or club night, because that cannot be one person.
 */
export async function mergePlayers(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    const fromId = str(fd, "fromId");
    const intoId = str(fd, "intoId");
    if (!fromId || !intoId) throw new UserError(E.mergeChooseBoth);
    await mutate((db) => {
      const problem = mergeCheck(db, fromId, intoId);
      if (problem) throw new UserError(E[MERGE_ERRORS[problem]]);
      const fromName = nameOf(db, fromId);
      const intoName = nameOf(db, intoId);
      const moved = mergeRecords(db, fromId, intoId);
      for (const t of db.tournaments) if (t.knockout) syncKnockout(db, t);
      recomputeRatings(db);
      log(db, `Player ${fromName} merged into ${intoName} (${moved.games} games, ${moved.tournaments} tournaments, ${moved.sessions} club nights moved)`);
    });
    revalidateAll();
    redirect("/admin?ok=merged");
  });
}

const RESET_LOG: Record<ResetScope, string> = {
  everything: "Club reset: all players, games, tournaments, club nights and seasons deleted",
  history: "History reset: all games, tournaments, club nights and seasons deleted, players kept",
  tournaments: "All tournaments deleted",
  sessions: "All club nights deleted",
  friendlies: "All friendly games deleted",
};

/**
 * Danger zone: bulk delete. The current state is kept as a labeled snapshot first
 * (`db-before-reset-<scope>-<time>.json`), so a slip can be undone from the backup list.
 */
export async function resetData(scope: ResetScope) {
  return run(async () => {
    await requireAdmin();
    if (!isResetScope(scope)) throw new UserError((await msgs()).unknownResetScope);
    // Built from the state inside the write queue, not this request's cached read: nothing saved meanwhile is lost.
    await replaceDb((next) => {
      const removed = applyReset(next, scope);
      recomputeRatings(next);
      log(next, `${RESET_LOG[scope]} (${removed.players} players, ${removed.games} games, ${removed.tournaments} tournaments, ${removed.sessions} club nights)`);
      return next;
    }, `before-reset-${scope}`);
    revalidateAll();
    redirect(`/admin?ok=reset-${scope}`);
  });
}

export async function updateClub(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    await mutate((db) => {
      const c = db.settings.club;
      c.name = nameField(fd) || c.name;
      c.meets = str(fd, "meets");
      const next = str(fd, "nextNight");
      if (next && !/^\d{4}-\d{2}-\d{2}$/.test(next)) throw new UserError(E.nextNightNeedsDate);
      c.nextNight = next;
      c.announcement = str(fd, "announcement").slice(0, 300);
      log(db, `Club identity edited: ${c.name}`);
    });
    revalidateAll();
    redirect("/admin?ok=club");
  });
}

/* ------------------------------------------------------------------ */
/* Member code                                                         */
/* ------------------------------------------------------------------ */

/** Sets or changes the club-wide member code. Every member is asked for the new one once. */
export async function setMemberCode(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const code = str(fd, "code");
    if (code.length < 4) redirect("/admin?error=codeshort");
    if (code !== str(fd, "confirm")) redirect("/admin?error=codemismatch");
    await mutate((db) => {
      db.settings.memberCodeHash = hashPassword(code);
      log(db, "Member code set: members will be asked for it once per device");
    });
    revalidateAll();
    redirect("/admin?ok=member");
  });
}

/** Turns the door code off: the club is open to anyone who knows the address again. */
export async function clearMemberCode() {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      delete db.settings.memberCodeHash;
      log(db, "Member code turned off");
    });
    revalidateAll();
    redirect("/admin?ok=memberoff");
  });
}

/** A visitor types the member code on /join. */
export async function joinClub(fd: FormData) {
  return run(async () => {
    const db = await readDb();
    const hash = db.settings.memberCodeHash;
    const next = localPath(str(fd, "next"));
    if (!hash) redirect(next);
    const back = (error: string) => `/join?error=${error}&next=${encodeURIComponent(next)}`;
    if (!(await reserveTry("memberLock"))) redirect(back("locked"));
    if (!verifyPassword(str(fd, "code"), hash)) redirect(back((await failTry("memberLock", "Member code")) ? "locked" : "wrong"));
    await clearTries("memberLock");
    await setMemberCookie(hash);
    revalidateAll();
    redirect(next);
  }, OPEN_GATE);
}

/* ------------------------------------------------------------------ */
/* Seasons                                                             */
/* ------------------------------------------------------------------ */

export async function startSeason(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    await mutate((db) => {
      if (currentSeason(db)) throw new UserError(E.closeSeasonFirst);
      const start = str(fd, "start") || localDay();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) throw new UserError(E.seasonNeedsStart);
      const lastEnd = db.seasons.map((s) => s.end ?? "").sort().at(-1) ?? "";
      if (lastEnd && start <= lastEnd) throw new UserError(fmt(E.seasonMustStartAfter, { date: lastEnd }));
      const name = nameField(fd) || fmt(E.defaultSeasonName, { year: start.slice(0, 4) });
      db.seasons.push({ id: newId(), name, start, end: null, championId: null });
      log(db, `${name} started (${start})`);
    });
    revalidateAll();
    redirect("/admin?ok=season");
  });
}

/** Ends the running season today and crowns whoever tops its table. */
export async function closeSeason(id: string) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    await mutate((db) => {
      const s = db.seasons.find((x) => x.id === id);
      if (!s) return;
      if (s.end) throw new UserError(E.seasonAlreadyClosed);
      const end = localDay();
      s.end = end < s.start ? s.start : end;
      const table = seasonTable(db, s);
      s.championId = table[0]?.playerId ?? null;
      log(db, `${s.name} closed${s.championId ? `, champion ${nameOf(db, s.championId)}` : ""}`);
    });
    revalidateAll();
  });
}

export async function reopenSeason(id: string) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    await mutate((db) => {
      const s = db.seasons.find((x) => x.id === id);
      if (!s) return;
      if (currentSeason(db)) throw new UserError(E.anotherSeasonRunning);
      const later = db.seasons.some((x) => x.id !== id && x.start > s.start);
      if (later) throw new UserError(E.onlyLatestSeasonReopens);
      s.end = null;
      s.championId = null;
      log(db, `${s.name} reopened`);
    });
    revalidateAll();
  });
}

export async function renameSeason(id: string, fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    await mutate((db) => {
      const s = db.seasons.find((x) => x.id === id);
      if (!s) return;
      const name = nameField(fd);
      if (!name) throw new UserError(E.seasonNeedsName);
      log(db, `Season "${s.name}" renamed to "${name}"`);
      s.name = name;
    });
    revalidateAll();
  });
}
