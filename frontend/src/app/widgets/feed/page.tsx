"use client";

import { useEffect, useMemo, useState } from "react";
import { HudToastStack } from "@/components/HudToastStack";
import { useCareerRadar } from "@/hooks/useCareerRadar";
import { useWidgetAutoSize } from "@/hooks/useWidgetAutoSize";
import { fetchCurrentUser, UserInfo } from "@/lib/api";
import { formatDeadline } from "@/lib/format";
import {
  hideCurrentWidgetWindow,
  openControlPlaneWindow,
  openExternalUrl,
} from "@/lib/tauri";

export default function FeedWidgetPage() {
  const widgetRef = useWidgetAutoSize<HTMLDivElement>();
  const {
    matches,
    loading,
    connected,
    isAuthenticated,
    pinnedMatchId,
    toasts,
    setStatus,
    togglePinMatch,
    dismissToast,
  } = useCareerRadar(false);

  const [user, setUser] = useState<UserInfo | null>(null);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }
    let cancelled = false;
    void fetchCurrentUser()
      .then((u) => {
        if (!cancelled) setUser(u);
      })
      .catch(() => {
        if (!cancelled) setUser(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const activeUser = isAuthenticated ? user : null;

  const visibleMatches = useMemo(
    () =>
      matches
        .filter((m) => m.status !== "dismissed")
        .slice(0, 5),
    [matches]
  );

  return (
    <div
      ref={widgetRef}
      className="w-[380px] bg-slate-950/95 text-slate-100 border border-slate-800/90 rounded-2xl shadow-2xl overflow-hidden select-none"
    >
      {/* Compact Header */}
      <div
        data-tauri-drag-region
        className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-slate-900/90 border-b border-slate-800/80 cursor-grab active:cursor-grabbing"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`h-2 w-2 rounded-full shrink-0 ${
              connected ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-amber-400"
            }`}
            title={connected ? "Live SSE connected" : "Disconnected"}
          />
          <div className="min-w-0">
            <div className="text-xs font-semibold tracking-tight text-slate-100 truncate">
              Career Radar Feed
            </div>
            {activeUser ? (
              <div className="text-[11px] text-slate-400 truncate">
                {activeUser.full_name} · {activeUser.email}
              </div>
            ) : (
              <div className="text-[11px] text-slate-500 truncate">
                Not signed in
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => void openControlPlaneWindow()}
            className="px-2 py-1 text-[11px] font-medium rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
            title="Open Control Plane"
          >
            Dashboard
          </button>
          <button
            type="button"
            onClick={() => void hideCurrentWidgetWindow()}
            className="px-1.5 py-1 text-xs rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors"
            title="Hide widget"
            aria-label="Hide widget"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-3 space-y-2">
        {!isAuthenticated ? (
          <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-center space-y-2">
            <p className="text-xs text-slate-300">
              Sign in from the Control Plane to stream live opportunities.
            </p>
            <button
              type="button"
              onClick={() => void openControlPlaneWindow()}
              className="w-full py-1.5 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white transition-colors"
            >
              Open Control Plane
            </button>
          </div>
        ) : loading ? (
          <div className="py-4 text-center text-xs text-slate-400">
            Syncing opportunity feed...
          </div>
        ) : visibleMatches.length === 0 ? (
          <div className="rounded-xl border border-slate-800/80 bg-slate-900/40 p-3 text-center space-y-1.5">
            <p className="text-xs text-slate-300">No active matches yet.</p>
            <p className="text-[11px] text-slate-500">
              Run a scrape from the Control Plane or wait for the next sync.
            </p>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {visibleMatches.map((item) => {
              const isPinned = pinnedMatchId === item.match_id;
              const targetDate = item.deadline_at ?? item.starts_at;
              const timeLabel = targetDate ? formatDeadline(targetDate) : null;
              return (
                <li
                  key={item.match_id}
                  className="rounded-xl border border-slate-800/80 bg-slate-900/60 hover:bg-slate-900 px-2.5 py-2 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void openExternalUrl(item.url)}
                      className="text-left text-xs font-medium text-slate-100 hover:text-indigo-300 line-clamp-1 transition-colors"
                      title={item.title}
                    >
                      {item.title}
                    </button>
                    <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300">
                      {Math.round(item.similarity_score * 100)}%
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-slate-400">
                    <div className="flex items-center gap-1.5 truncate">
                      <span className="uppercase tracking-wider text-slate-500">
                        {item.source}
                      </span>
                      {timeLabel && <span>· {timeLabel}</span>}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => togglePinMatch(item.match_id)}
                        className={`px-1.5 py-0.5 rounded transition-colors ${
                          isPinned
                            ? "bg-amber-500/20 text-amber-300"
                            : "hover:bg-slate-800 text-slate-400"
                        }`}
                        title={isPinned ? "Unpin" : "Pin to countdown"}
                      >
                        {isPinned ? "Pinned" : "Pin"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void setStatus(item.match_id, "saved")}
                        className="px-1.5 py-0.5 rounded hover:bg-emerald-500/20 text-emerald-300 transition-colors"
                        title="Save"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => void setStatus(item.match_id, "dismissed")}
                        className="px-1.5 py-0.5 rounded hover:bg-rose-500/20 text-slate-400 hover:text-rose-300 transition-colors"
                        title="Dismiss"
                      >
                        ✕
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <HudToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
