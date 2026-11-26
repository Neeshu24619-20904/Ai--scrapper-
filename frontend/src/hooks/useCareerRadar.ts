"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  API_BASE,
  fetchMatches,
  MatchItem,
  MatchStatus,
  updateMatchStatus,
} from "@/lib/api";

const PIN_STORAGE_KEY = "career_radar_pinned_match_id";
const PIN_EVENT_NAME = "career-radar-pin-sync";

export interface HudToastItem {
  id: string;
  kind: "action" | "sse" | "error";
  title: string;
  subtitle: string;
  createdAt: number;
  durationMs: number;
  undoLabel?: string;
  onUndo?: () => void;
}

function readStoredPin(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PIN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredPin(matchId: number | null) {
  if (typeof window === "undefined") return;
  try {
    if (matchId === null) {
      window.localStorage.removeItem(PIN_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PIN_STORAGE_KEY, String(matchId));
    }
    window.dispatchEvent(
      new CustomEvent(PIN_EVENT_NAME, { detail: { matchId } })
    );
  } catch {
    // Ignore storage errors
  }
}

function statusVerb(status: MatchStatus): string {
  switch (status) {
    case "saved":
      return "Saved to Pipeline";
    case "completed":
      return "Marked Completed";
    case "dismissed":
      return "Dismissed";
    case "unread":
      return "Restored to Feed";
  }
}

export function useCareerRadar(includeDismissed = false) {
  const [matches, setMatches] = useState<MatchItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [pinnedMatchId, setPinnedMatchId] = useState<number | null>(null);
  const [toasts, setToasts] = useState<HudToastItem[]>([]);
  const [lastSsePulseAt, setLastSsePulseAt] = useState<number>(0);

  const matchesRef = useRef<MatchItem[]>([]);
  useEffect(() => {
    matchesRef.current = matches;
  }, [matches]);

  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const dismissToast = useCallback((id: string) => {
    const existingTimer = toastTimersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (toast: Omit<HudToastItem, "id" | "createdAt">) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const item: HudToastItem = {
        ...toast,
        id,
        createdAt: Date.now(),
      };
      setToasts((prev) => [item, ...prev].slice(0, 4));

      const timer = setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, toast.durationMs);
      toastTimersRef.current.set(id, timer);

      return id;
    },
    []
  );

  useEffect(() => {
    const timersMap = toastTimersRef.current;
    return () => {
      timersMap.forEach((timer) => clearTimeout(timer));
      timersMap.clear();
    };
  }, []);

  // Cross-window + same-tab pinned event synchronization
  useEffect(() => {
    const syncPin = () => setPinnedMatchId(readStoredPin());
    syncPin();

    const onStorage = (e: StorageEvent) => {
      if (e.key === PIN_STORAGE_KEY) {
        syncPin();
      }
    };
    const onCustomPin = (e: Event) => {
      const custom = e as CustomEvent<{ matchId: number | null }>;
      setPinnedMatchId(custom.detail?.matchId ?? readStoredPin());
    };

    window.addEventListener("storage", onStorage);
    window.addEventListener(PIN_EVENT_NAME, onCustomPin);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(PIN_EVENT_NAME, onCustomPin);
    };
  }, []);

  const pinMatch = useCallback((matchId: number | null) => {
    writeStoredPin(matchId);
    setPinnedMatchId(matchId);
  }, []);

  const togglePinMatch = useCallback(
    (matchId: number) => {
      const next = pinnedMatchId === matchId ? null : matchId;
      pinMatch(next);
      const target = matchesRef.current.find((m) => m.match_id === matchId);
      if (target) {
        pushToast({
          kind: "action",
          title: next ? "Pinned to Countdown Pill" : "Unpinned from Countdown",
          subtitle: target.title,
          durationMs: 3200,
        });
      }
    },
    [pinnedMatchId, pinMatch, pushToast]
  );

  const refresh = useCallback(async () => {
    try {
      const data = await fetchMatches(includeDismissed);
      setMatches(data);
      setConnected(true);
      setLoading(false);
    } catch {
      // Backend still warming up
    }
  }, [includeDismissed]);

  useEffect(() => {
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const connectStream = () => {
      if (disposed) return;
      es?.close();
      es = new EventSource(`${API_BASE}/stream`);

      es.addEventListener("connected", () => {
        if (disposed) return;
        setConnected(true);
        void refresh();
      });

      es.addEventListener("new_opportunity", (event) => {
        try {
          const incoming = JSON.parse(event.data);
          const mapped: MatchItem = {
            match_id: incoming.match_id,
            title: incoming.title,
            source: incoming.source,
            category: incoming.category ?? "hackathon",
            url: incoming.url,
            starts_at: incoming.starts_at ?? null,
            deadline_at: incoming.deadline_at ?? null,
            tags: incoming.tags ?? [],
            similarity_score: incoming.score ?? 0,
            roi_advisory: incoming.roi_advisory ?? null,
            status: incoming.status ?? "unread",
          };
          const alreadyExists = matchesRef.current.some(
            (m) => m.match_id === mapped.match_id
          );
          setMatches((prev) => {
            const exists = prev.some((m) => m.match_id === mapped.match_id);
            return exists ? prev : [mapped, ...prev];
          });
          setLastSsePulseAt(Date.now());
          if (!alreadyExists) {
            pushToast({
              kind: "sse",
              title: `Live Match • ${Math.round(mapped.similarity_score * 100)}%`,
              subtitle: mapped.title,
              durationMs: 5000,
            });
          }
        } catch (err) {
          console.error("Failed to parse SSE new_opportunity:", err);
        }
      });

      es.addEventListener("match_updated", (event) => {
        try {
          const { match_id, status } = JSON.parse(event.data) as {
            match_id: number;
            status: MatchStatus;
          };
          setLastSsePulseAt(Date.now());
          setMatches((prev) => {
            if (!includeDismissed && status === "dismissed") {
              return prev.filter((m) => m.match_id !== match_id);
            }
            return prev.map((m) =>
              m.match_id === match_id ? { ...m, status } : m
            );
          });
        } catch (err) {
          console.error("Failed to parse SSE match_updated:", err);
        }
      });

      es.onerror = () => {
        if (disposed) return;
        setConnected(false);
        es?.close();
        reconnectTimer = setTimeout(connectStream, 2500);
      };
    };

    fetchMatches(includeDismissed)
      .then((data) => {
        if (disposed) return;
        setMatches(data);
        setConnected(true);
        setLoading(false);
      })
      .catch(() => {
        // Backend still warming up
      });
    connectStream();

    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      es?.close();
    };
  }, [includeDismissed, refresh, pushToast]);

  const applyStatus = useCallback(
    async (matchId: number, status: MatchStatus, fallbackItem?: MatchItem) => {
      setMatches((prev) => {
        if (!includeDismissed && status === "dismissed") {
          return prev.filter((m) => m.match_id !== matchId);
        }
        const exists = prev.some((m) => m.match_id === matchId);
        if (!exists && fallbackItem) {
          return [{ ...fallbackItem, status }, ...prev];
        }
        return prev.map((m) =>
          m.match_id === matchId ? { ...m, status } : m
        );
      });

      await updateMatchStatus(matchId, status);
    },
    [includeDismissed]
  );

  const setStatus = useCallback(
    async (
      matchId: number,
      status: MatchStatus,
      options?: { skipToast?: boolean }
    ) => {
      const target = matchesRef.current.find((m) => m.match_id === matchId);
      const previousStatus: MatchStatus = target?.status ?? "unread";
      if (target && previousStatus === status) return;

      try {
        await applyStatus(matchId, status);

        if (!options?.skipToast && target) {
          let toastId = "";
          toastId = pushToast({
            kind: "action",
            title: statusVerb(status),
            subtitle: target.title,
            durationMs: 5000,
            undoLabel: "Undo",
            onUndo: () => {
              dismissToast(toastId);
              void applyStatus(matchId, previousStatus, target).catch((err) => {
                console.error("Failed to undo status:", err);
                void refresh();
              });
            },
          });
        }
      } catch (err) {
        console.error("Failed to persist status:", err);
        pushToast({
          kind: "error",
          title: "Sync Failed",
          subtitle: target?.title ?? `Match #${matchId}`,
          durationMs: 4000,
        });
        void refresh();
      }
    },
    [applyStatus, refresh, pushToast, dismissToast]
  );

  return {
    matches,
    loading,
    connected,
    pinnedMatchId,
    toasts,
    lastSsePulseAt,
    refresh,
    setStatus,
    pinMatch,
    togglePinMatch,
    pushToast,
    dismissToast,
  };
}
