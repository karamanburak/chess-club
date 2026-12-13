"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/icons";
import { useT } from "@/components/I18nProvider";
import type { RuleSection } from "@/lib/rules";

/**
 * "Rules" in the tournament header (and as a text link next to the deadline pill): opens the tournament's rules in a
 * modal. The sections come ready-made from `tournamentRules()` on the server, so this stays a thin shell.
 */
export function RulesButton({ title, sections, link }: { title: string; sections: RuleSection[]; link?: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className={link ? "underline underline-offset-2 hover:text-accent cursor-pointer no-print" : "btn"}>
        {!link && <Icon name="scale" className="h-4 w-4" />} {title}
      </button>
      <dialog
        ref={dialog}
        aria-label={title}
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === e.currentTarget) setOpen(false);
        }}
        className="m-auto rounded-2xl border border-line bg-panel p-0 text-fg text-left shadow-2xl backdrop:bg-black/60 backdrop:backdrop-blur-sm open:fade-up w-[min(92vw,40rem)] max-h-[min(88vh,48rem)]"
      >
        {open && (
          <div className="flex flex-col max-h-[min(88vh,48rem)]">
            <div className="flex items-center justify-between gap-3 px-6 pt-5 pb-3 border-b border-line">
              <h2 className="card-title">{title}</h2>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setOpen(false)} aria-label={t.common.close} title={t.common.close}>
                <Icon name="close" className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-col gap-5 px-6 py-5 text-sm overflow-y-auto">
              {sections.map((s) => (
                <div key={s.key}>
                  <h3 className="label mb-1.5">{s.title}</h3>
                  <ul className="flex flex-col gap-1.5 list-disc pl-5 marker:text-muted/60">
                    {s.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <div className="px-6 py-4 border-t border-line flex justify-end">
              <button type="button" className="btn btn-primary" onClick={() => setOpen(false)} autoFocus>
                {t.common.close}
              </button>
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
