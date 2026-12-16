"use server";
import { localPath } from "../safe-path";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { mutate, newId, readDb } from "../db";
import { pruneChallenges } from "../challenges";
import { recomputeRatings } from "../elo";
import { clearMeCookie, currentPlayerId, deviceKey, ensureDeviceKey, hashPassword, isAdmin, requireAdmin, secureCookies, setMeCookie, verifyPassword } from "../auth";
import { UserError } from "../errors";
import { syncKnockout } from "../knockout";
import { isAvatar, randomAvatar } from "../avatar";
import { clearPinFails, PIN_RE, pinLocked, pinSucceeded, registerPinFail, reservePinAttempt } from "../pin";
import { SKIP_COOKIE, SKIP_DAYS } from "../tokens";
import { fmt } from "../i18n";
import { getT } from "../lang";
import { addSubscription, cleanSubscription, pushKeys, sendPush } from "../push";
import { str, nameField, num, msgs, revalidateAll, run, attempt, log, nameOf } from "./core";

/** Players and identity: adding and editing players, the PIN ("this is me"), a member's own phones (Web Push), deleting a player. */

/* ------------------------------------------------------------------ */
/* Players                                                             */
/* ------------------------------------------------------------------ */

/** Admin adds anyone. Members add only themselves, see registerSelf(). */
export async function addPlayer(fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const name = nameField(fd);
    if (!name) return;
    const E = await msgs();
    // An optional first PIN: without one the first device to pick this face sets it, which the admin may not want.
    const pin = str(fd, "pin");
    if (pin && !PIN_RE.test(pin)) throw new UserError(E.pinFormatOrEmpty);
    const pinHash = pin ? hashPassword(pin) : undefined;
    await mutate((db) => {
      if (db.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) throw new UserError(fmt(E.playerExists, { name }));
      const rating = num(fd, "rating", db.settings.startRating);
      db.players.push({
        id: newId(),
        name,
        initialRating: rating,
        rating,
        gamesPlayed: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        active: true,
        createdAt: new Date().toISOString(),
        avatar: randomAvatar(),
        ...(pinHash ? { pinHash } : {}),
      });
      log(db, `Player ${name} added (start Elo ${rating}${pinHash ? ", PIN set by the admin" : ""})`);
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

export async function updatePlayer(id: string, fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const name = nameField(fd);
    await mutate((db) => {
      const p = db.players.find((x) => x.id === id);
      if (!p) return;
      if (name) p.name = name;
      p.initialRating = num(fd, "initialRating", p.initialRating);
      p.active = fd.get("active") === "on";
      p.note = str(fd, "note") || undefined;
      const avatar = str(fd, "avatar");
      if (avatar && isAvatar(avatar)) p.avatar = avatar;
      log(db, `Player ${p.name} edited (start Elo ${p.initialRating}, ${p.active ? "active" : "inactive"}, ${p.avatar})`);
      recomputeRatings(db);
    });
    revalidateAll();
  });
}

/** Changes a profile picture: the player themselves (device claimed via "This is me") or the admin. */
export async function setAvatar(id: string, seed: string) {
  return attempt(async () => {
    const E = await msgs();
    if (!(await isAdmin()) && (await currentPlayerId()) !== id) {
      throw new UserError(E.avatarNotYours);
    }
    if (!isAvatar(seed)) throw new UserError(E.invalidAvatar);
    await mutate((db) => {
      const p = db.players.find((x) => x.id === id);
      if (!p) throw new UserError(E.playerNotFound);
      p.avatar = seed;
      log(db, `Player ${p.name} got a new avatar`);
    });
    revalidateAll();
  });
}

/* ------------------------------------------------------------------ */
/* Identity: "This is me" with a four-digit PIN                        */
/* ------------------------------------------------------------------ */

/**
 * Checks a player's PIN under the lockout: the try is counted before the PIN is compared (so parallel guesses cannot
 * all pass one read of an open lock), a wrong one may lock, a right one trusts this device.
 */
async function checkPin(id: string, pin: string, pinHash: string): Promise<"ok" | "wrong" | "locked"> {
  const device = await deviceKey();
  const reserved = await mutate((d) => {
    const q = d.players.find((x) => x.id === id);
    return !!q && reservePinAttempt(q, Date.now(), device);
  });
  if (!reserved) return "locked";
  if (!verifyPassword(pin, pinHash)) {
    const locked = await mutate((d) => {
      const q = d.players.find((x) => x.id === id);
      if (!q) return false;
      const minutes = registerPinFail(q, Date.now(), device);
      if (minutes) log(d, `Too many wrong PINs for ${q.name}${device && q.pinDevices?.[device] ? " on one device" : ""}; locked for ${minutes} minutes`);
      return pinLocked(q, Date.now(), device);
    });
    return locked ? "locked" : "wrong";
  }
  const trusted = await ensureDeviceKey();
  await mutate((d) => {
    const q = d.players.find((x) => x.id === id);
    if (q) pinSucceeded(q, trusted);
  });
  return "ok";
}

/** Self sign-ups allowed per rolling day, club-wide: a cleared cookie must not turn into a stream of new players. */
const SELF_SIGNUPS_PER_DAY = 5;

/** A newcomer adds themselves once: name plus PIN, and this device becomes theirs right away. */
export async function registerSelf(fd: FormData) {
  return run(async () => {
    const E = await msgs();
    if ((await readDb()).settings.selfSignupOff) throw new UserError(E.signupClosed);
    if (await currentPlayerId()) throw new UserError(E.deviceAlreadyClaimed);
    const name = nameField(fd);
    if (name.length < 2) throw new UserError(E.enterName);
    const pin = str(fd, "pin");
    if (!PIN_RE.test(pin)) throw new UserError(E.pinFormat);
    if (pin !== str(fd, "confirm")) throw new UserError(E.pinMismatch);
    const id = newId();
    const pinHash = hashPassword(pin);
    const device = await ensureDeviceKey();
    await mutate((db) => {
      if (db.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
        throw new UserError(fmt(E.nameAlreadyListed, { name }));
      }
      const dayAgo = Date.now() - 86400_000;
      const recent = (db.settings.signupTimes ?? []).filter((at) => new Date(at).getTime() > dayAgo);
      if (recent.length >= SELF_SIGNUPS_PER_DAY) throw new UserError(E.signupBusy);
      db.settings.signupTimes = [...recent, new Date().toISOString()];
      const rating = db.settings.startRating;
      db.players.push({
        id,
        name,
        initialRating: rating,
        rating,
        gamesPlayed: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        active: true,
        createdAt: new Date().toISOString(),
        avatar: randomAvatar(),
        pinHash,
        pinDevices: { [device]: {} },
      });
      log(db, `${name} joined the club (start Elo ${rating})`);
      recomputeRatings(db);
    });
    await setMeCookie(id, pinHash);
    revalidateAll();
    redirect(noticeUrl(`/players/${id}`, fmt(E.welcomeNew, { name })));
  });
}

function noticeUrl(path: string, message: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}notice=${encodeURIComponent(message)}`;
}

/**
 * A visitor picks a player and proves it with the PIN. The first time a
 * player is claimed there is no PIN yet: the visitor sets it (twice).
 */
export async function claimWithPin(fd: FormData) {
  return run(async () => {
    const id = str(fd, "playerId");
    const pin = str(fd, "pin");
    const next = localPath(str(fd, "next"), "");
    const back = (error: string): never => redirect(`/me?player=${encodeURIComponent(id)}&error=${error}${next ? `&next=${encodeURIComponent(next)}` : ""}`);
    const E = await msgs();
    const db = await readDb();
    const p = db.players.find((x) => x.id === id);
    if (!p) throw new UserError(E.playerNotFound);
    if (!PIN_RE.test(pin)) back("short");
    let pinHash = p.pinHash;
    if (!pinHash) {
      if (pin !== str(fd, "confirm")) back("mismatch");
      const fresh = hashPassword(pin);
      pinHash = fresh;
      const device = await ensureDeviceKey();
      await mutate((d) => {
        const q = d.players.find((x) => x.id === id)!;
        if (q.pinHash) throw new UserError(E.pinJustSet);
        q.pinHash = fresh;
        pinSucceeded(q, device);
        log(d, `${q.name} set their PIN and claimed their profile`);
      });
    } else {
      const outcome = await checkPin(id, pin, pinHash);
      if (outcome !== "ok") back(outcome);
    }
    await setMeCookie(id, pinHash);
    revalidateAll();
    redirect(noticeUrl(next || `/players/${id}`, fmt(E.welcomeBack, { name: p.name })));
  });
}

/** "Just browsing": no identity on this device for a while; results can still be entered. */
export async function skipIdentity(fd: FormData) {
  return run(async () => {
    const next = localPath(str(fd, "next"));
    const jar = await cookies();
    jar.set(SKIP_COOKIE, "1", { httpOnly: true, sameSite: "lax", secure: await secureCookies(), path: "/", maxAge: SKIP_DAYS * 86400 });
    redirect(next);
  });
}

/** The player changes their own PIN (current one required). */
export async function changeOwnPin(fd: FormData) {
  return run(async () => {
    const id = str(fd, "playerId");
    const E = await msgs();
    const own = (await currentPlayerId()) === id;
    // The admin may set it too (as with the avatar); they need no current PIN, the player's own device does.
    if (!own && !(await isAdmin())) throw new UserError(E.pinNotYours);
    const current = str(fd, "current");
    const pin = str(fd, "pin");
    if (!PIN_RE.test(pin)) throw new UserError(E.newPinFormat);
    if (pin !== str(fd, "confirm")) throw new UserError(E.newPinMismatch);
    const db = await readDb();
    const p = db.players.find((x) => x.id === id);
    if (!p) throw new UserError(E.playerNotFound);
    if (own && p.pinHash) {
      const outcome = await checkPin(id, current, p.pinHash);
      if (outcome !== "ok") throw new UserError(outcome === "locked" ? E.pinLockedTry : E.currentPinWrong);
    }
    const pinHash = hashPassword(pin);
    await mutate((d) => {
      const q = d.players.find((x) => x.id === id)!;
      q.pinHash = pinHash;
      clearPinFails(q);
      log(d, `${q.name} changed their PIN`);
    });
    // The new PIN signs the player's other devices out; this one stays in (the admin's device keeps whoever it is).
    if (own) await setMeCookie(id, pinHash);
    revalidateAll();
    redirect(noticeUrl(`/players/${id}`, E.pinChanged));
  });
}

/* ------------------------------------------------------------------ */
/* Web Push: a member's own phones                                     */
/* ------------------------------------------------------------------ */

/** This phone wants challenge news for the player it belongs to (the claimed device only; push.ts checks the input). */
export async function savePushSubscription(input: unknown) {
  return attempt(async () => {
    const E = await msgs();
    const me = await currentPlayerId();
    if (!me) throw new UserError(E.pushNeedsMe);
    if (!pushKeys()) throw new UserError(E.pushOff);
    const sub = cleanSubscription(input);
    if (!sub) throw new UserError(E.pushInvalid);
    await mutate((db) => {
      const p = db.players.find((x) => x.id === me);
      if (!p) throw new UserError(E.playerNotFound);
      const fresh = !p.pushSubs?.some((x) => x.endpoint === sub.endpoint);
      p.pushSubs = addSubscription(p.pushSubs, sub, new Date().toISOString());
      if (fresh) log(db, `${p.name} turned on push notifications on a device`);
    });
  });
}

/** This phone no longer wants them (also called when the browser dropped its subscription). */
export async function removePushSubscription(endpoint: string) {
  return attempt(async () => {
    const me = await currentPlayerId();
    if (!me || typeof endpoint !== "string") return;
    await mutate((db) => {
      const p = db.players.find((x) => x.id === me);
      if (!p?.pushSubs) return;
      p.pushSubs = p.pushSubs.filter((x) => x.endpoint !== endpoint);
      if (!p.pushSubs.length) delete p.pushSubs;
    });
  });
}

/** A test notification to every phone of the claimed player, so they can see it works. */
export async function sendTestPush() {
  return attempt(async () => {
    const E = await msgs();
    const me = await currentPlayerId();
    if (!me) throw new UserError(E.pushNeedsMe);
    const keys = pushKeys();
    if (!keys) throw new UserError(E.pushOff);
    const db = await readDb();
    const p = db.players.find((x) => x.id === me);
    if (!p?.pushSubs?.length) throw new UserError(E.pushNoDevice);
    const { t } = await getT();
    const { gone, failed } = await sendPush([{ subs: p.pushSubs, message: { title: db.settings.club.name, body: t.players.push.testBody, url: `/players/${me}` } }], keys);
    if (gone.length) {
      await mutate((d) => {
        const q = d.players.find((x) => x.id === me);
        if (q?.pushSubs) q.pushSubs = q.pushSubs.filter((x) => !gone.includes(x.endpoint));
      });
    }
    if (failed.length) throw new UserError(fmt(E.pushFailed, { reason: [...new Set(failed)].join(", ") }));
    if (gone.length === p.pushSubs.length) throw new UserError(E.pushNoDevice);
  });
}

/** Admin sets a new PIN for someone who forgot theirs, or clears it so they choose one on their next claim. */
export async function resetPin(id: string, fd: FormData) {
  return run(async () => {
    await requireAdmin();
    const E = await msgs();
    const pin = str(fd, "pin");
    if (pin && !PIN_RE.test(pin)) throw new UserError(E.pinFormatOrEmpty);
    await mutate((d) => {
      const q = d.players.find((x) => x.id === id);
      if (!q) throw new UserError(E.playerNotFound);
      if (pin) q.pinHash = hashPassword(pin);
      else delete q.pinHash;
      clearPinFails(q);
      log(d, pin ? `Admin set a new PIN for ${q.name}` : `Admin cleared the PIN of ${q.name}; they choose a new one on their next claim`);
    });
    revalidateAll();
    redirect(noticeUrl(`/players/${id}`, pin ? E.pinSetByAdmin : E.pinCleared));
  });
}

/** "Sign out" on the player's own profile: this device forgets who it is and lands on the picker; PIN and player stay. */
export async function unclaimProfile() {
  return run(async () => {
    await clearMeCookie();
    revalidateAll();
    redirect("/me");
  });
}

/** Removes the player together with every game they played. Tournament pairings involving them are dropped. */
export async function deletePlayer(id: string) {
  return run(async () => {
    await requireAdmin();
    await mutate((db) => {
      const removedGames = new Set(db.games.filter((g) => g.whiteId === id || g.blackId === id).map((g) => g.id));
      db.games = db.games.filter((g) => !removedGames.has(g.id));
      for (const t of db.tournaments) {
        t.participantIds = t.participantIds.filter((p) => p !== id);
        t.withdrawnIds = t.withdrawnIds.filter((p) => p !== id);
        if (t.rrOrder) t.rrOrder = t.rrOrder.filter((p) => p !== id);
        for (const r of t.rounds) {
          r.pairings = r.pairings.filter((p) => !removedGames.has(p.gameId));
          if (r.byePlayerId === id) r.byePlayerId = null;
        }
      }
      for (const s of db.sessions) {
        s.presentIds = s.presentIds.filter((p) => p !== id);
        for (const r of s.rounds) {
          r.pairings = r.pairings.filter((p) => !removedGames.has(p.gameId));
          if (r.byePlayerId === id) r.byePlayerId = null;
        }
      }
      for (const s of db.seasons) if (s.championId === id) s.championId = null;
      db.puzzleSolves = db.puzzleSolves.filter((x) => x.playerId !== id);
      log(db, `Player ${nameOf(db, id)} deleted together with ${removedGames.size} games`);
      db.players = db.players.filter((p) => p.id !== id);
      pruneChallenges(db);
      // Bracket slots of the deleted player empty out; syncKnockout re-derives winners from what is left.
      for (const t of db.tournaments) {
        if (!t.knockout) continue;
        for (const m of t.knockout.matches) {
          m.gameIds = m.gameIds.filter((g) => !removedGames.has(g));
          if (m.a === id) m.a = null;
          if (m.b === id) m.b = null;
          if (m.winnerId === id) m.winnerId = null;
        }
        syncKnockout(db, t);
      }
      recomputeRatings(db);
    });
    revalidateAll();
    redirect("/players");
  });
}
