"use client";

import { useActionState, useEffect, useState } from "react";
import { createChallenge, type ChallengeFormState } from "@/lib/actions";
import { SESSION_MINUTES, type ChallengeOpponent } from "@/lib/challenges";
import { Icon } from "./icons";
import { NowButton } from "./NowButton";
import { OpponentPicker } from "./OpponentPicker";
import { SubmitButton } from "./SubmitButton";
import { TimeControlField } from "./TimeControlField";
import { useT } from "./I18nProvider";
import { useToast } from "./Toast";

/**
 * Form to challenge someone. `toId` fixes the opponent (profile page); `fromId` lets the admin act for a player.
 * Runs through useActionState so a refused challenge hands the typed values back: the form only clears once a
 * challenge was actually created.
 */
export function ChallengeForm({
  players,
  me,
  admin,
  toId,
  today,
  last,
}: {
  players: ChallengeOpponent[];
  me: string | null;
  admin: boolean;
  toId?: string;
  today: string;
  /** Place and time control of the player's last challenge: the form starts with them (`lastChallengeDetails`). */
  last?: { place: string; timeControl: string };
}) {
  const { t } = useT();
  const m = t.challenges;
  const toast = useToast();
  const [state, action] = useActionState(createChallenge, {} as ChallengeFormState);
  const v = state.values ?? {};
  // The admin picks who challenges; that player must not turn up as their own opponent.
  const [fromId, setFromId] = useState(v.fromId ?? players.find((p) => p.id !== toId)?.id ?? "");
  const others = players.filter((p) => p.id !== me && (!admin || me || p.id !== fromId));
  // One game or a session; the session's length and scoring only show once it is picked.
  const [kind, setKind] = useState(v.kind === "session" ? "session" : "game");
  const [scoring, setScoring] = useState(v.scoring === "single" ? "single" : "each");

  useEffect(() => {
    if (state.error) toast.push({ text: state.error, tone: "error" });
    else if (state.ok) toast.push({ text: m.sentOk, tone: "ok" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    // Remount on every outcome: defaults are the kept values after an error, and empty again after success.
    <form key={state.ok ?? state.error ?? "fresh"} action={action} className="flex flex-col gap-3 text-sm">
      {admin && !me && (
        <div>
          <label htmlFor="f-common-player" className="label">{t.common.player}</label>
          <select id="f-common-player" name="fromId" required className="w-full" value={fromId} onChange={(e) => setFromId(e.target.value)}>
            {players.filter((p) => p.id !== toId).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {toId ? (
        <input type="hidden" name="toId" value={toId} />
      ) : (
        <div>
          <label className="label">{m.opponent}</label>
          <OpponentPicker players={others} defaultValue={v.toId} />
        </div>
      )}
      <div>
        <div className="flex items-end justify-between gap-2">
          <label className="label">{m.when}</label>
          <NowButton label={m.now} title={m.nowHint} className="btn btn-sm btn-ghost -mb-1 text-xs text-muted hover:text-accent" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <input name="date" type="date" required defaultValue={v.date ?? today} className="w-full" aria-label={m.date} />
          <input name="time" type="time" required defaultValue={v.time ?? "18:00"} className="w-full" aria-label={m.time} />
        </div>
      </div>
      <div>
        <label htmlFor="f-place" className="label">{m.place}</label>
        <input id="f-place" name="place" required maxLength={80} defaultValue={v.place ?? last?.place ?? ""} placeholder={m.placePlaceholder} className="w-full" />
      </div>
      <div>
        <span className="label">{m.kindLabel}</span>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={m.kindLabel}>
          {[
            ["game", m.kindGame],
            ["session", m.kindSession],
          ].map(([val, l]) => (
            <label key={val} className="chip justify-center text-xs">
              <input type="radio" name="kind" value={val} checked={kind === val} onChange={() => setKind(val)} className="sr-only" />
              {l}
            </label>
          ))}
        </div>
      </div>
      {/* A session mixes speeds (a few blitz games, then a rapid one), so only a single game names its time control. */}
      {kind === "game" && (
        <div>
          <label className="label">{m.timeControl}</label>
          <TimeControlField defaultValue={v.timeControl ?? last?.timeControl ?? ""} />
        </div>
      )}
      {kind === "session" && (
        <div className="flex flex-col gap-3 rounded-xl border border-line bg-panel-2/40 p-3">
          <div>
            <span className="label">{m.sessionLength}</span>
            <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label={m.sessionLength}>
              {SESSION_MINUTES.map((n) => (
                <label key={n} className="chip justify-center px-1 text-xs">
                  <input type="radio" name="minutes" value={n} defaultChecked={(v.minutes ?? "30") === String(n)} className="sr-only" />
                  {m.durations[String(n) as keyof typeof m.durations]}
                </label>
              ))}
            </div>
          </div>
          <div>
            <span className="label">{m.sessionScoring}</span>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={m.sessionScoring}>
              {[
                ["each", m.scoringEach],
                ["single", m.scoringSingle],
              ].map(([val, l]) => (
                <label key={val} className="chip justify-center text-center text-xs">
                  <input type="radio" name="scoring" value={val} checked={scoring === val} onChange={() => setScoring(val)} className="sr-only" />
                  {l}
                </label>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted">{scoring === "each" ? m.scoringEachHint : m.scoringSingleHint}</p>
          </div>
        </div>
      )}
      <div>
        <label className="label">{m.ratedLabel}</label>
        <div className="grid grid-cols-2 gap-2">
          {[
            ["on", m.ratedOn],
            ["off", m.ratedOff],
          ].map(([val, l]) => (
            <label key={val} className="chip justify-center text-xs">
              <input type="radio" name="rated" value={val} defaultChecked={(v.rated ?? "on") === val} className="sr-only" />
              {l}
            </label>
          ))}
        </div>
      </div>
      <div>
        <label htmlFor="f-challenge-note" className="label">{m.note}</label>
        <input id="f-challenge-note" name="note" maxLength={200} defaultValue={v.note ?? ""} placeholder={m.notePlaceholder} className="w-full" />
      </div>
      <SubmitButton className="btn btn-primary self-start" pendingText={m.sending}>
        <Icon name="swords" className="h-4 w-4" /> {m.send}
      </SubmitButton>
    </form>
  );
}
