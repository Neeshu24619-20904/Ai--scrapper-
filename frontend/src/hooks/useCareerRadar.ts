"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  API_BASE,
  fetchMatches,
  getAuthToken,
  MatchItem,
  MatchStatus,
  setAuthToken,
  TOKEN_KEY,
  updateMatchStatus,
} from "@/lib/api";

const PIN_STORAGE_KEY = "career_radar_pinned_match_id";
const PIN_EVENT_NAME = "career-radar-pin-sync";
const AUTH_EVENT_NAME = "radar-auth-changed";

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
  const [token, setToken] = useState<string | null>(null);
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

  const toastTimersRef = useRef<
  Map<string, ReturnType<typeof setTimeout>> | null
>(null);

  const getTimersMap =useCallback( () => {
    if (!toastTimersRef.current) {
      toastTimersRef.current = new Map();
    }
    return toastTimersRef.current;
  } , [] );

  const dismissToast = useCallback((id: string) => {
    const map = getTimersMap();
    const existingTimer = map.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      map.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, [getTimersMap]);

  const pushToast = useCallback(
    (toast: Omit<HudToastItem, "id" | "createdAt">) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const item: HudToastItem = {
        ...toast,
        id,
        createdAt: Date.now(),
      };
      setToasts((prev) => [item, ...prev].slice(0, 4));

      const map = getTimersMap();
      const timer = setTimeout(() => {
        map.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, toast.durationMs);
      map.set(id, timer);

      return id;
    },
    [getTimersMap]
  );

  useEffect(() => {
    return () => {
      const timersMap = toastTimersRef.current;
      timersMap?.forEach((timer) => clearTimeout(timer));
      timersMap?.clear();
    };
  }, []);

  // Cross-window + same-tab auth token synchronization
  useEffect(() => {
    const syncToken = () => setToken(getAuthToken());
    syncToken();

    const onStorage = (e: StorageEvent) => {
      if (e.key === TOKEN_KEY) {
        syncToken();
      }
    };

    window.addEventListener("storage", onStorage);
    window.addEventListener(AUTH_EVENT_NAME, syncToken);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(AUTH_EVENT_NAME, syncToken);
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
    const activeToken = getAuthToken();
    if (!activeToken) {
      setMatches([]);
      setConnected(false);
      setLoading(false);
      return;
    }

    try {
      const data = await fetchMatches(includeDismissed);
      setMatches(data);
      setConnected(true);
      setLoading(false);
    } catch {
      setLoading(false);
    }
  }, [includeDismissed]);

  useEffect(() => {
    if (!token) {
      return;
    }

    let abortController: AbortController | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const handleSseEvent = (eventName: string, rawData: string) => {
      if (eventName === "connected") {
        if (disposed) return;
        setConnected(true);
        void refresh();
        return;
      }

      if (eventName === "new_opportunity") {
        try {
          const incoming = JSON.parse(rawData);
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
        return;
      }

      if (eventName === "match_updated") {
        try {
          const { match_id, status } = JSON.parse(rawData) as {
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
      }
    };

    const connectStream = async () => {
      if (disposed) return;
      abortController?.abort();
      const controller = new AbortController();
      abortController = controller;

      try {
        const res = await fetch(`${API_BASE}/stream`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "text/event-stream",
          },
          cache: "no-store",
          signal: controller.signal,
        });

        if (res.status === 401) {
          setConnected(false);
          setAuthToken(null);
          return;
        }
        if (!res.ok || !res.body) {
          throw new Error(`Stream failed with status ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        while (!disposed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";

          for (const frame of frames) {
            if (!frame.trim()) continue;
            let eventName = "message";
            const dataLines: string[] = [];
            for (const line of frame.split(/\r?\n/)) {
              if (line.startsWith(":")) {
                continue;
              }
              if (line.startsWith("event:")) {
                eventName = line.slice(6).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (dataLines.length > 0) {
              handleSseEvent(eventName, dataLines.join("\n"));
            }
          }
        }
      } catch (err) {
        if (disposed || (err instanceof DOMException && err.name === "AbortError")) {
          return;
        }
      }

      if (!disposed) {
        setConnected(false);
        if (getAuthToken()) {
          reconnectTimer = setTimeout(() => {
            void connectStream();
          }, 2500);
        }
      }
    };

    const initialRefreshTimer = setTimeout(() => {
      void refresh();
    }, 0);
    void connectStream();

    return () => {
      disposed = true;
      clearTimeout(initialRefreshTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      abortController?.abort();
      setConnected(false);
    };
  }, [includeDismissed, refresh, pushToast, token]);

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
    matches: token ? matches : [],
    loading: token ? loading : false,
    connected: token ? connected : false,
    isAuthenticated: Boolean(token),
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