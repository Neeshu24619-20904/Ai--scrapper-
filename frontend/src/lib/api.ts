export const API_BASE = (
  process.env.NEXT_PUBLIC_API_URL || "http://127.0.0.1:8000"
).replace(/\/$/, "");

export const API_BASE_URL = API_BASE;

export const TOKEN_KEY = "career_radar_token";
export const SESSIONS_STORAGE_KEY = "career_radar_saved_sessions";
export const AUTH_EVENT_NAME = "radar-auth-changed";

export type MatchStatus = "unread" | "saved" | "dismissed" | "completed";

export interface MatchItem {
  match_id: number;
  title: string;
  source: string;
  category: string;
  url: string;
  starts_at: string | null;
  deadline_at: string | null;
  tags: string[];
  similarity_score: number;
  roi_advisory: string | null;
  status: MatchStatus;
}

export interface UserInfo {
  id: number;
  username?: string | null;
  email: string;
  full_name: string;
  mobile_number?: string | null;
  goal_prompt?: string | null;
}

export interface SavedProfileSession {
  token: string;
  user: UserInfo;
}

export interface ProfileData {
  configured: boolean;
  target_role?: string;
  resume_summary?: string;
  min_threshold?: number;
  updated_at?: string;
}

function notifyAuthChange(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(AUTH_EVENT_NAME));
  }
}

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) {
    window.localStorage.setItem(TOKEN_KEY, token);
  } else {
    window.localStorage.removeItem(TOKEN_KEY);
  }
  notifyAuthChange();
}

export function getSavedSessions(): SavedProfileSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(SESSIONS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SavedProfileSession[]) : [];
  } catch {
    return [];
  }
}

export function upsertSavedSession(session: SavedProfileSession): void {
  if (typeof window === "undefined") return;
  const existing = getSavedSessions().filter(
    (s) => s.user.id !== session.user.id
  );
  const updated = [session, ...existing];
  window.localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(updated));
  setAuthToken(session.token);
}

export function switchProfileSession(
  userId: number
): SavedProfileSession | null {
  const target = getSavedSessions().find((s) => s.user.id === userId) || null;
  if (target) {
    setAuthToken(target.token);
  }
  return target;
}

export function removeProfileSession(
  userId: number
): SavedProfileSession | null {
  if (typeof window === "undefined") return null;
  const remaining = getSavedSessions().filter((s) => s.user.id !== userId);
  window.localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(remaining));
  const nextActive = remaining[0] || null;
  setAuthToken(nextActive ? nextActive.token : null);
  return nextActive;
}

function getAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = getAuthToken();
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

export async function loginUser(
  username: string,
  password: string
): Promise<{ access_token: string; user: UserInfo }> {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Login failed");
  }
  const data = await res.json();
  upsertSavedSession({ token: data.access_token, user: data.user });
  return data;
}

export async function registerUser(payload: {
  username: string;
  email: string;
  full_name: string;
  password: string;
  mobile_number?: string;
  professional_email?: string;
  goal_prompt?: string;
  target_role?: string;
  resume_summary?: string;
}): Promise<{ access_token: string; user: UserInfo }> {
  const res = await fetch(`${API_BASE}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Registration failed");
  }
  const data = await res.json();
  upsertSavedSession({ token: data.access_token, user: data.user });
  return data;
}

export async function fetchCurrentUser(): Promise<UserInfo | null> {
  const token = getAuthToken();
  if (!token) return null;

  try {
    const res = await fetch(`${API_BASE}/auth/me`, {
      headers: getAuthHeaders(),
      cache: "no-store",
    });
    if (res.status === 401) {
      setAuthToken(null);
      return null;
    }
    if (!res.ok) return null;
    return (await res.json()) as UserInfo;
  } catch {
    return null;
  }
}

export async function fetchProfile(): Promise<ProfileData> {
  const res = await fetch(`${API_BASE}/profile`, {
    headers: getAuthHeaders(),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch profile (${res.status})`);
  }
  return (await res.json()) as ProfileData;
}

export async function saveProfile(payload: {
  target_role: string;
  resume_summary: string;
  min_threshold: number;
}): Promise<{
  status: string;
  target_role: string;
  min_threshold: number;
  newly_matched: number;
}> {
  const res = await fetch(`${API_BASE}/profile`, {
    method: "POST",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Failed to save profile");
  }
  return res.json();
}

export async function fetchMatches(
  includeDismissed = false
): Promise<MatchItem[]> {
  const params = new URLSearchParams({
    include_dismissed: String(includeDismissed),
  });
  const res = await fetch(`${API_BASE}/matches?${params.toString()}`, {
    headers: getAuthHeaders(),
    cache: "no-store",
  });
  if (res.status === 401) {
    setAuthToken(null);
    return [];
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch matches (${res.status})`);
  }
  return (await res.json()) as MatchItem[];
}

export async function updateMatchStatus(
  matchId: number,
  status: MatchStatus
): Promise<{ match_id: number; status: MatchStatus }> {
  const res = await fetch(`${API_BASE}/matches/${matchId}`, {
    method: "PATCH",
    headers: getAuthHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ status }),
  });
  if (!res.ok) {
    throw new Error(`Failed to update match status (${res.status})`);
  }
  return res.json();
}

export async function triggerIngest(): Promise<{
  scraped: number;
  matched_and_streamed: number;
}> {
  const res = await fetch(`${API_BASE}/ingest/run`, {
    method: "POST",
    headers: getAuthHeaders(),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Scraper run failed");
  }
  return res.json();
}