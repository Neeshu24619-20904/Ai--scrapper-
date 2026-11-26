"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bookmark,
  Check,
  ExternalLink,
  Filter,
  Flame,
  Layers,
  Pin,
  RefreshCw,
  Search,
  Timer,
  X,
} from "lucide-react";
import type { MatchItem, MatchStatus } from "@/lib/api";
import { formatDeadline } from "@/lib/format";

export interface PaletteCommand {
  id: string;
  label: string;
  hint: string;
  icon: "scrape" | "widget-feed" | "widget-countdown" | "filter";
  run: () => void | Promise<void>;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  matches: MatchItem[];
  pinnedMatchId: number | null;
  commands: PaletteCommand[];
  onSelectMatch: (matchId: number) => void;
  onSetStatus: (matchId: number, status: MatchStatus) => void;
  onTogglePin: (matchId: number) => void;
  onOpenExternal: (url: string) => void;
}

function fuzzyScore(haystack: string, query: string): number {
  if (!query) return 1;
  const h = haystack.toLowerCase();
  const q = query.toLowerCase().trim();
  if (h.includes(q)) return 100 - h.indexOf(q);
  // Subsequence fuzzy check
  let qi = 0;
  for (let i = 0; i < h.length && qi < q.length; i++) {
    if (h[i] === q[qi]) qi++;
  }
  return qi === q.length ? 30 : 0;
}

export function CommandPalette({
  open,
  onClose,
  matches,
  pinnedMatchId,
  commands,
  onSelectMatch,
  onSetStatus,
  onTogglePin,
  onOpenExternal,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      const timer = setTimeout(() => inputRef.current?.focus(), 20);
      return () => clearTimeout(timer);
    }
  }, [open]);

  const filteredCommands = useMemo(() => {
    if (!query.trim()) return commands;
    return commands.filter(
      (c) => fuzzyScore(`${c.label} ${c.hint}`, query) > 0
    );
  }, [commands, query]);

  const filteredMatches = useMemo(() => {
    const scored = matches
      .map((m) => ({
        match: m,
        score: fuzzyScore(
          `${m.title} ${m.source} ${m.category} ${m.tags.join(" ")}`,
          query
        ),
      }))
      .filter((item) => item.score > 0);
    if (query.trim()) {
      scored.sort((a, b) => b.score - a.score);
    }
    return scored.slice(0, 8).map((s) => s.match);
  }, [matches, query]);

  const totalItems = filteredCommands.length + filteredMatches.length;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (totalItems === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % totalItems);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + totalItems) % totalItems);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const clamped = Math.min(activeIndex, totalItems - 1);
        if (clamped < filteredCommands.length) {
          void filteredCommands[clamped].run();
          onClose();
        } else {
          const match = filteredMatches[clamped - filteredCommands.length];
          if (match) {
            onSelectMatch(match.match_id);
            onClose();
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    open,
    totalItems,
    activeIndex,
    filteredCommands,
    filteredMatches,
    onClose,
    onSelectMatch,
  ]);

  const renderCommandIcon = (icon: PaletteCommand["icon"]) => {
    switch (icon) {
      case "scrape":
        return <RefreshCw className="h-4 w-4 text-orange-400" />;
      case "widget-feed":
        return <Layers className="h-4 w-4 text-orange-400" />;
      case "widget-countdown":
        return <Timer className="h-4 w-4 text-amber-400" />;
      case "filter":
        return <Filter className="h-4 w-4 text-orange-300" />;
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onClick={onClose}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/75 px-4 pt-20 backdrop-blur-md"
        >
          <motion.div
            initial={{ opacity: 0, y: -12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl overflow-hidden rounded-2xl border border-orange-500/35 bg-[#09090d]/98 shadow-[0_28px_80px_-15px_rgba(0,0,0,0.95),0_0_40px_-12px_rgba(249,115,22,0.35)]"
          >
            {/* Search Input */}
            <div className="flex items-center gap-3 border-b border-orange-500/20 px-4 py-3.5">
              <Search className="h-4 w-4 text-orange-400 shrink-0" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setActiveIndex(0);
                }}
                placeholder="Search opportunities, skills, or run HUD commands..."
                className="w-full bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              <button
                onClick={onClose}
                className="rounded-lg border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-mono text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                ESC
              </button>
            </div>

            {/* Results List */}
            <div className="max-h-[420px] overflow-y-auto p-2 space-y-3">
              {filteredCommands.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-mono uppercase tracking-widest text-zinc-500">
                    Mission Commands
                  </div>
                  <div className="space-y-1">
                    {filteredCommands.map((cmd, i) => {
                      const active = activeIndex === i;
                      return (
                        <button
                          key={cmd.id}
                          onMouseEnter={() => setActiveIndex(i)}
                          onClick={() => {
                            void cmd.run();
                            onClose();
                          }}
                          className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-left transition cursor-pointer ${
                            active
                              ? "bg-orange-500/15 border border-orange-500/35 text-white"
                              : "border border-transparent text-zinc-300 hover:bg-white/[0.04]"
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            {renderCommandIcon(cmd.icon)}
                            <span className="text-xs font-medium">
                              {cmd.label}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono text-zinc-500">
                            {cmd.hint}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {filteredMatches.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-mono uppercase tracking-widest text-zinc-500">
                    Opportunities ({filteredMatches.length})
                  </div>
                  <div className="space-y-1">
                    {filteredMatches.map((m, idx) => {
                      const itemIndex = filteredCommands.length + idx;
                      const active = activeIndex === itemIndex;
                      const isPinned = pinnedMatchId === m.match_id;
                      const pct = Math.round(m.similarity_score * 100);

                      return (
                        <div
                          key={m.match_id}
                          onMouseEnter={() => setActiveIndex(itemIndex)}
                          className={`flex items-center justify-between gap-3 rounded-xl px-3 py-2 border transition ${
                            active
                              ? "bg-orange-500/15 border-orange-500/35"
                              : "border-transparent hover:bg-white/[0.04]"
                          }`}
                        >
                          <button
                            onClick={() => {
                              onSelectMatch(m.match_id);
                              onClose();
                            }}
                            className="min-w-0 flex-1 text-left cursor-pointer"
                          >
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] font-mono font-bold uppercase text-orange-400">
                                {m.source}
                              </span>
                              <span className="text-[10px] font-mono text-amber-300 flex items-center gap-0.5">
                                <Flame className="h-2.5 w-2.5" />
                                {pct}%
                              </span>
                              <span className="text-[10px] text-zinc-500 font-mono">
                                {formatDeadline(m.deadline_at || m.starts_at)}
                              </span>
                            </div>
                            <div className="truncate text-xs font-medium text-zinc-100 mt-0.5">
                              {m.title}
                            </div>
                          </button>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => onTogglePin(m.match_id)}
                              title="Pin to Countdown Pill"
                              className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${
                                isPinned
                                  ? "bg-amber-500/20 border-amber-400/40 text-amber-300"
                                  : "bg-white/[0.04] border-white/10 text-zinc-400 hover:text-orange-300"
                              }`}
                            >
                              <Pin className="h-3 w-3" />
                            </button>
                            <button
                              onClick={() =>
                                onSetStatus(
                                  m.match_id,
                                  m.status === "saved" ? "unread" : "saved"
                                )
                              }
                              title="Toggle Save"
                              className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${
                                m.status === "saved"
                                  ? "bg-orange-500/20 border-orange-400/40 text-orange-300"
                                  : "bg-white/[0.04] border-white/10 text-zinc-400 hover:text-orange-300"
                              }`}
                            >
                              <Bookmark className="h-3 w-3" />
                            </button>
                            <button
                              onClick={() =>
                                onSetStatus(
                                  m.match_id,
                                  m.status === "completed"
                                    ? "unread"
                                    : "completed"
                                )
                              }
                              title="Toggle Complete"
                              className={`p-1.5 rounded-lg border text-xs transition cursor-pointer ${
                                m.status === "completed"
                                  ? "bg-amber-500/20 border-amber-400/40 text-amber-200"
                                  : "bg-white/[0.04] border-white/10 text-zinc-400 hover:text-amber-300"
                              }`}
                            >
                              <Check className="h-3 w-3" />
                            </button>
                            <button
                              onClick={() => onOpenExternal(m.url)}
                              title="Open Opportunity"
                              className="p-1.5 rounded-lg border border-orange-500/30 bg-orange-500/15 text-orange-300 hover:bg-orange-500/25 transition cursor-pointer"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {totalItems === 0 && (
                <div className="py-10 text-center text-xs text-zinc-500">
                  No matching commands or opportunities for &ldquo;{query}
                  &rdquo;
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-white/[0.07] bg-black/40 px-4 py-2 text-[10px] font-mono text-zinc-500">
              <span>↑↓ Navigate • ↵ Jump / Execute</span>
              <span className="flex items-center gap-1">
                <X className="h-3 w-3 text-zinc-600" /> Esc to close
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
