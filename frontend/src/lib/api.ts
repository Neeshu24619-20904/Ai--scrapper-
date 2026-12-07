export const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:8000";
export const TOKEN_KEY = "career_radar_token";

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

export interface ProfileData {
  configured: boolean;
  target_role?: string;
  resume_summary?: string;
  min_threshold?: number;
  updated_at?: string;
}

export interface UserInfo {
  id: number;
  email: string;
  full_name: string;
}

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
  window.dispatchEvent(new Event("radar-auth-changed"));
}

async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getAuthToken();
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (res.status === 401) {
    setAuthToken(null);
  }
  return res;
}

export async function registerUser(payload: {
  email: string;
  full_name: string;
  password: string;
  target_role: string;
  resume_summary: string;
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
  setAuthToken(data.access_token);
  return data;
}

export async function loginUser(
  email: string,
  password: string
): Promise<{ access_token: string; user: UserInfo }> {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Invalid email or password");
  }
  const data = await res.json();
  setAuthToken(data.access_token);
  return data;
}

export async function fetchCurrentUser(): Promise<UserInfo | null> {
  if (!getAuthToken()) return null;
  const res = await authFetch("/auth/me", { cache: "no-store" });
  if (!res.ok) return null;
  return res.json();
}

export async function fetchMatches(includeDismissed = false): Promise<MatchItem[]> {
  const res = await authFetch(`/matches?include_dismissed=${includeDismissed}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error("Failed to fetch matches");
  return res.json();
}

export async function updateMatchStatus(matchId: number, status: MatchStatus): Promise<void> {
  const res = await authFetch(`/matches/${matchId}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error("Failed to update match status");
}

export async function fetchProfile(): Promise<ProfileData> {
  const res = await authFetch("/profile", { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to fetch profile");
  return res.json();
}

export async function saveProfile(payload: {
  target_role: string;
  resume_summary: string;
  min_threshold: number;
}): Promise<void> {
  const res = await authFetch("/profile", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("Failed to save profile");
}

export async function triggerIngest(): Promise<{
  scraped: number;
  matched_and_streamed: number;
  failed_scrapers?: number;
}> {
  const res = await authFetch("/ingest/run", { method: "POST" });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Ingestion failed (${res.status})`);
  }
  return res.json();
}