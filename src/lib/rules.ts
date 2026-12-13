import { fmt, plural } from "./i18n";
import { tournaments as tournamentMessages } from "./i18n/messages/tournaments";
import { scoreText } from "./score";
import type { Tournament } from "./types";

export type RulesMsgs = typeof tournamentMessages.en.rules;
type TiebreakMsgs = typeof tournamentMessages.en.tiebreaks;

/** Longest text of additional rules a tournament stores, and how many lines of it are shown. */
export const EXTRA_RULES_MAX = 1000;
const EXTRA_RULES_LINES = 20;

/** The admin's free text as rule lines: one per line, list marks the admin typed are dropped, no duplicates. */
export function extraRuleLines(text: string | undefined): string[] {
  const lines = (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•–]|\d+[.)])\s+/, "").trim())
    .filter(Boolean);
  return [...new Set(lines)].slice(0, EXTRA_RULES_LINES);
}

export interface RuleSection {
  key: keyof RulesMsgs["sections"];
  title: string;
  lines: string[];
}

/**
 * The rules of one tournament as the app applies them, read from its settings: nothing here is free text, so the card
 * cannot promise something the code does not do. The one exception is `Tournament.extraRules`, the admin's own additions,
 * which get a section of their own at the end. English by default; pass `t.tournaments.rules` and
 * `t.tournaments.tiebreaks` for the current language.
 */
export function tournamentRules(
  t: Pick<Tournament, "pairingMode" | "plannedRounds" | "rated" | "timeControl" | "tiebreaks" | "byePoints" | "knockout" | "extraRules">,
  m: RulesMsgs = tournamentMessages.en.rules,
  tb: TiebreakMsgs = tournamentMessages.en.tiebreaks,
): RuleSection[] {
  const mode = t.pairingMode;
  const ko = mode === "knockout";
  const rounds = plural(t.plannedRounds, m.rounds);

  const format: string[] = [];
  if (mode === "knockout") {
    format.push(t.knockout?.gamesPerMatch === 2 ? m.knockoutTwo : m.knockoutOne, m.knockoutTie);
    if (t.knockout?.thirdPlace) format.push(m.thirdPlace);
  } else {
    format.push(fmt(m[mode], { rounds }));
    const points = fmt(t.byePoints > 0 && t.byePoints <= 1 ? m.points.one : m.points.other, { n: scoreText(t.byePoints) });
    format.push(fmt(m.bye, { points }) + (mode === "swiss" ? ` ${m.byeSwiss}` : ""));
  }
  if (t.timeControl) format.push(fmt(m.timeControl, { tc: t.timeControl }));
  format.push(t.rated ? m.rated : m.unrated);

  const ranking: string[] = [];
  if (ko) ranking.push(m.knockoutPlaces);
  else {
    ranking.push(m.scoring, m.forfeitPoints, m.noShowLast);
    const order = t.tiebreaks.length ? t.tiebreaks : (["buchholz", "wins"] as const);
    ranking.push(fmt(m.tiebreaks, { list: order.map((k) => tb[k].label).join(", ") }));
  }

  const unplayed = [m.arrange, m.deadline, m.noShow, m.closed + (ko ? ` ${m.closedKnockout}` : ""), m.extend, m.nextRound];

  const leaving = [m.withdraw];
  if (ko) leaving.push(m.withdrawKnockout);
  else if (mode === "roundrobin") leaving.push(m.withdrawRR);
  if (!ko) leaving.push(m.withdrawOpen);

  const sections: RuleSection[] = [
    { key: "format", title: m.sections.format, lines: format },
    { key: "ranking", title: m.sections.ranking, lines: ranking },
    { key: "unplayed", title: m.sections.unplayed, lines: unplayed },
    { key: "leaving", title: m.sections.leaving, lines: leaving },
  ];
  // The admin's additions come last and never replace a line above: those describe what the app enforces.
  const extra = extraRuleLines(t.extraRules);
  if (extra.length) sections.push({ key: "extra", title: m.sections.extra, lines: extra });
  return sections;
}
