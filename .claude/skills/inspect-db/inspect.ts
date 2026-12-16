/**
 * Read-only health report for a club data folder.
 *
 *   bun .claude/skills/inspect-db/inspect.ts [dir]      (default: ./data)
 *
 * Prints a summary and every consistency problem it can find. Never writes.
 * The checks live in src/lib/health.ts and are the same ones the Admin page shows.
 */
import fs from "node:fs";
import path from "node:path";
import { migrate } from "../../../src/lib/db";
import { checkHealth } from "../../../src/lib/health";

const dir = path.resolve(process.argv[2] ?? "data");
const file = path.join(dir, "db.json");
if (!fs.existsSync(file)) {
  console.error(`No db.json in ${dir}. If the club lives in Postgres (DATABASE_URL), export it from /admin first.`);
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(file, "utf8"));
const db = migrate(structuredClone(raw));
const { summary, problems } = checkHealth(db, undefined, raw);

console.log(`Club:        ${db.settings.club.name}`);
console.log(`File:        ${file} (${(fs.statSync(file).size / 1024).toFixed(1)} KB)`);
console.log(`Players:     ${summary.players} (${summary.activePlayers} active, ${summary.withPin} with PIN)`);
console.log(`Games:       ${summary.games} (${summary.completed} completed, ${summary.open} open)`);
console.log(`Tournaments: ${db.tournaments.length} — ${db.tournaments.map((t) => `${t.name} [${t.pairingMode}, ${t.status}, ${t.rounds.length}/${t.plannedRounds} rounds]`).join("; ") || "none"}`);
console.log(`Club nights: ${summary.sessions} (${summary.openSessions} open)`);
console.log(`Seasons:     ${db.seasons.map((s) => `${s.name} ${s.start}→${s.end ?? "open"}`).join("; ")}`);
console.log(`Security:    admin ${db.settings.adminPasswordHash ? "set" : "NOT set"}, member code ${db.settings.memberCodeHash ? "set" : "not set (open club)"}`);
const backups = fs.existsSync(path.join(dir, "backups")) ? fs.readdirSync(path.join(dir, "backups")).filter((f) => f.endsWith(".json")).sort() : [];
console.log(`Backups:     ${backups.length}${backups.length ? ` (latest ${backups[backups.length - 1]})` : ""}`);

console.log("");
if (problems.length === 0) console.log("✔ No consistency problems found.");
else {
  console.log(`✘ ${problems.length} problem(s):`);
  for (const p of problems) console.log(`  - ${p.text}`);
  process.exitCode = 2;
}
