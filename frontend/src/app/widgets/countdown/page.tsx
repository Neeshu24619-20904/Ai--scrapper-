"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCareerRadar } from "@/hooks/useCareerRadar";
import { openExternalUrl } from "@/lib/tauri";

export default function CountdownWidgetPage() {
  const { matches, pinnedMatchId } = useCareerRadar(false);
  const [now, setNow] = useState(() => Date.now());
  const [cycleOffset, setCycleOffset] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const upcomingEvents = useMemo(() => {
    const dated = matches
      .filter((m) => m.status !== "completed" && (m.starts_at || m.deadline_at))
      .map((m) => ({
        ...m,
        targetMs: new Date((m.starts_at || m.deadline_at)!).getTime(),
      }))
      .filter((m) => m.targetMs > now)
      .sort((a, b) => a.targetMs - b.targetMs);

    if (pinnedMatchId === null) return dated;
    const pinnedIdx = dated.findIndex((m) => m.match_id === pinnedMatchId);
    if (pinnedIdx <= 0) return dated;
    const pinnedItem = dated[pinnedIdx];
    return [pinnedItem, ...dated.filter((m) => m.match_id !== pinnedMatchId)];
  }, [matches, now, pinnedMatchId]);

  const activeIndex =
    upcomingEvents.length > 0
      ? ((cycleOffset % upcomingEvents.length) + upcomingEvents.length) %
        upcomingEvents.length
      : 0;

  const activeEvent = upcomingEvents[activeIndex] ?? null;

  if (!activeEvent) {
    return (
      <div className="min-h-screen flex items-center justify-center p-1 select-none">
        <div
          data-tauri-drag-region
          className="flex flex-row items-center gap-2.5 whitespace-nowrap rounded-full bg-zinc-950/90 border border-white/15 px-4 py-2 text-xs text-zinc-400 shadow-xl cursor-grab"
        >
          <span className="h-2 w-2 rounded-full bg-orange-400/60" />
          <span>No upcoming deadlines</span>
        </div>
      </div>
    );
  }

  const diffSec = Math.max(0, Math.floor((activeEvent.targetMs - now) / 1000));
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const isUrgent = diffSec < 7200;

  return (
    <div className="min-h-screen flex items-center justify-center p-1 select-none">
      <div
        data-tauri-drag-region
        className={`flex flex-row items-center gap-2.5 whitespace-nowrap rounded-full bg-zinc-950/90 border px-3.5 py-2 backdrop-blur-2xl shadow-xl cursor-grab active:cursor-grabbing ${
          isUrgent ? "border-rose-500/50 text-rose-100" : "border-white/15 text-zinc-100"
        }`}
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full animate-pulse pointer-events-none ${
            isUrgent ? "bg-rose-400" : "bg-orange-400"
          }`}
        />

        <div className="max-w-[140px] truncate text-xs font-medium pointer-events-none">
          {activeEvent.title}
        </div>

        <div
          className={`font-mono text-xs font-semibold tabular-nums shrink-0 pointer-events-none ${
            isUrgent ? "text-rose-300" : "text-orange-400"
          }`}
        >
          {days > 0 ? `${days}d ` : ""}
          {String(hours).padStart(2, "0")}:{String(mins).padStart(2, "0")}:
          {String(secs).padStart(2, "0")}
        </div>

        <div
          data-no-drag="true"
          onMouseDown={(e) => e.stopPropagation()}
          className="flex flex-row items-center gap-1 shrink-0"
        >
          <button
            onClick={() => setCycleOffset((c) => c - 1)}
            disabled={upcomingEvents.length <= 1}
            title="Previous deadline"
            className="p-0.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-300 disabled:opacity-35 transition cursor-pointer"
          >
            <ChevronLeft className="h-3 w-3" />
          </button>
          <button
            onClick={() => setCycleOffset((c) => c + 1)}
            disabled={upcomingEvents.length <= 1}
            title="Next deadline"
            className="p-0.5 rounded-full bg-white/10 hover:bg-white/20 text-zinc-300 disabled:opacity-35 transition cursor-pointer"
          >
            <ChevronRight className="h-3 w-3" />
          </button>

          <button
            onClick={() => void openExternalUrl(activeEvent.url)}
            className="ml-0.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-orange-500 hover:bg-orange-400 text-black transition cursor-pointer"
          >
            Go ↗
          </button>
        </div>
      </div>
    </div>
  );
}
