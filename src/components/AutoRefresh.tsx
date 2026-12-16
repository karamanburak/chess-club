"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Re-fetches the page's server components when its tab or app comes back to the front (a phone unlocked, the club
 * opened again from the Home Screen), so nobody reads a stale round. No timer and no polling: while the page stays
 * open, whoever wants the newest results reloads. Pure re-render: form state and scroll position are kept.
 */
export function AutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) router.refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [router]);
  return null;
}
