"use client";

import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bookmark,
  Check,
  Minus,
  Pin,
  RefreshCw,
  X,
} from "lucide-react";
import { HudToastStack } from "@/components/HudToastStack";
import { useCareerRadar } from "@/hooks/useCareerRadar";
import { MatchItem, triggerIngest } from "@/lib/api";
import { formatDeadline } from "@/lib/format";
import {
  hideCurrentWidgetWindow,
  openControlPlaneWindow,
  openExternalUrl,
} from "@/lib/tauri";

type FilterTab = "all" | "saved" | "hackathon" | "cp_contest";

export default function FeedWidgetPage() {
  const {
    matches,
    loading,
    connected,
    pinnedMatchId,
    toasts,
    refresh,
    setStatus,
    togglePinMatch,
    dismissToast,
  } = useCareerRadar(false);

  const [activeTab, setActiveTab] = useState<FilterTab>("all");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const filtered = useMemo(() => {
    return matches.filter((m) => {
      if (activeTab === "saved" && m.status !== "saved") return false;
      if (activeTab === "hackathon" && m.category !== "hackathon") return false;
      if (activeTab === "cp_contest" && m.category !== "cp_contest")
        return false;
      if (query.trim()) {
        const q = query.toLowerCase();
        const inTitle = m.title.toLowerCase().includes(q);
        const inTags = m.tags.some((t) => t.toLowerCase().includes(q));
        if (!inTitle && !inTags) return false;
      }
      return true;
    });
  }, [matches, activeTab, query]);

  const handleManualSync = async () => {
    setSyncing(true);
    try {
      await triggerIngest();
      await refresh();
    } catch {
      // Backend offline
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-start justify-center p-2 select-none">
      <div className="w-full max-w-[380px] rounded-2xl border border-white/15 bg-zinc-950/92 backdrop-blur-2xl shadow-2xl text-zinc-100 overflow-hidden">
        {/* Clean Single-Row Draggable Header */}
        <div
          data-tauri-drag-region
          className="flex items-center justify-between px-4 py-3 border-b border-white/10 bg-white/[0.02] cursor-grab active:cursor-grabbing"
        >
          <div className="flex items-center gap-2 pointer-events-none">
            <span
              className={`h-2 w-2 rounded-full ${
                connected
                  ? "bg-orange-400 shadow-[0_0_8px_#fb923c]"
                  : "bg-zinc-500"
              }`}
            />
            <span className="text-xs font-semibold tracking-wider text-zinc-100">
              ai-scrapper
            </span>
            <span className="text-[11px] font-mono px-1.5 py-0.5 rounded-full bg-white/10 text-zinc-300">
              {filtered.length}
            </span>
          </div>

          <div
            data-no-drag="true"
            onMouseDown={(e) => e.stopPropagation()}
            className="flex items-center gap-1.5"
          >
            <button
              onClick={() => void handleManualSync()}
              disabled={syncing}
              title="Sync Opportunities"
              className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-300 transition disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${syncing ? "animate-spin text-orange-400" : ""}`}
              />
            </button>

            <button
              onClick={() => void openControlPlaneWindow()}
              className="px-2.5 py-1 text-[11px] font-medium rounded-lg bg-orange-500/15 hover:bg-orange-500/25 text-orange-300 border border-orange-500/30 transition cursor-pointer"
            >
              Panel
            </button>

            <button
              onClick={() => void hideCurrentWidgetWindow()}
              title="Hide Widget"
              className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-400 hover:text-zinc-200 transition cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Minimal Filter Bar */}
        <div className="p-3 space-y-2.5 border-b border-white/10">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter opportunities..."
            className="w-full px-3 py-1.5 text-xs rounded-xl bg-white/[0.04] border border-white/10 text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-orange-500/60 transition"
          />

          <div className="flex items-center gap-1.5">
            {(
              [
                { id: "all", label: "All" },
                { id: "saved", label: "Saved" },
                { id: "hackathon", label: "Hackathons" },
                { id: "cp_contest", label: "CP" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition cursor-pointer ${
                  activeTab === tab.id
                    ? "bg-orange-500 text-black font-semibold"
                    : "bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-zinc-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scannable Card Feed */}
        <div className="max-h-[470px] overflow-y-auto p-3 space-y-2.5">
          {loading ? (
            <div className="p-6 text-center text-xs text-zinc-400">
              Connecting to local vector engine...
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-6 text-center text-xs text-zinc-500">
              No matching opportunities in this view.
            </div>
          ) : (
            <AnimatePresence initial={false}>
              {filtered.map((item: MatchItem) => {
                const isExpanded = expandedId === item.match_id;
                const matchPct = Math.round(item.similarity_score * 100);
                const deadlineIso = item.deadline_at || item.starts_at;
                const isPinned = pinnedMatchId === item.match_id;

                return (
                  <motion.div
                    key={item.match_id}
                    layout
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.16 }}
                    className={`p-3.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-2.5 transition hover:border-orange-500/30 ${
                      item.status === "completed" ? "opacity-55" : ""
                    }`}
                  >
                    {/* 1. Top Meta Row */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/10 text-zinc-200">
                          {item.source}
                        </span>
                        <span className="text-[11px] font-mono text-zinc-400 truncate">
                          {formatDeadline(deadlineIso, now)}
                        </span>
                      </div>

                      <span className="shrink-0 text-[11px] font-mono font-semibold px-2 py-0.5 rounded-full bg-orange-500/15 text-orange-300 border border-orange-500/30">
                        {matchPct}% Match
                      </span>
                    </div>

                    {/* 2. Clickable Title + Expandable AI ROI Drawer */}
                    <button
                      onClick={() =>
                        setExpandedId(isExpanded ? null : item.match_id)
                      }
                      className="w-full text-left cursor-pointer group"
                    >
                      <h3 className="text-[13.5px] font-medium text-zinc-100 group-hover:text-orange-300 transition leading-snug line-clamp-2">
                        {item.title}
                      </h3>
                    </button>

                    <AnimatePresence initial={false}>
                      {isExpanded && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          className="overflow-hidden"
                        >
                          <div className="p-2.5 rounded-lg bg-black/45 border border-white/10 space-y-2">
                            <p className="text-xs text-zinc-300 leading-relaxed">
                              {item.roi_advisory ||
                                "High semantic alignment with your target stack."}
                            </p>
                            {item.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1">
                                {item.tags.slice(0, 4).map((tag) => (
                                  <span
                                    key={tag}
                                    className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.06] text-zinc-300"
                                  >
                                    #{tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    {/* 3. Bottom Action Row */}
                    <div className="flex items-center justify-between pt-1">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => togglePinMatch(item.match_id)}
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                            isPinned
                              ? "bg-amber-500/20 text-amber-300 border-amber-400/35"
                              : "bg-white/[0.04] text-zinc-300 border-white/10 hover:bg-white/10"
                          }`}
                        >
                          <Pin className="h-3 w-3" />
                          Pin
                        </button>

                        <button
                          onClick={() =>
                            void setStatus(
                              item.match_id,
                              item.status === "saved" ? "unread" : "saved"
                            )
                          }
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                            item.status === "saved"
                              ? "bg-orange-500/20 text-orange-300 border-orange-400/35"
                              : "bg-white/[0.04] text-zinc-300 border-white/10 hover:bg-white/10"
                          }`}
                        >
                          <Bookmark className="h-3 w-3" />
                          Save
                        </button>

                        <button
                          onClick={() =>
                            void setStatus(
                              item.match_id,
                              item.status === "completed"
                                ? "unread"
                                : "completed"
                            )
                          }
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                            item.status === "completed"
                              ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/35"
                              : "bg-white/[0.04] text-zinc-300 border-white/10 hover:bg-white/10"
                          }`}
                        >
                          <Check className="h-3 w-3" />
                          Done
                        </button>

                        <button
                          onClick={() =>
                            void setStatus(item.match_id, "dismissed")
                          }
                          title="Dismiss"
                          className="p-1 rounded-lg bg-white/[0.04] text-zinc-400 border border-white/10 hover:bg-rose-500/20 hover:text-rose-300 transition cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <button
                        onClick={() => void openExternalUrl(item.url)}
                        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-orange-500 hover:bg-orange-400 text-black transition cursor-pointer"
                      >
                        Open ↗
                      </button>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          )}
        </div>
      </div>

      <HudToastStack toasts={toasts} onDismiss={dismissToast} compact />
    </div>
  );
}
