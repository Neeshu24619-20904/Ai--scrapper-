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

const TOKEN_STORAGE_KEY = "career_radar_token";
const SESSIONS_STORAGE_KEY = "career_radar_saved_sessions";

function notifyAuthChange() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event("career-radar-auth-changed"));
  }
}

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setAuthToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
  notifyAuthChange();
}

export function getSavedSessions(): SavedProfileSession[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(SESSIONS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SavedProfileSession[]) : [];
  } catch {
    return [];
  }
}

export function upsertSavedSession(session: SavedProfileSession): void {
  if (typeof window === "undefined") return;
  const existing = getSavedSessions().filter((s) => s.user.id !== session.user.id);
  const updated = [session, ...existing];
  localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(updated));
  setAuthToken(session.token);
}

export function switchProfileSession(userId: number): SavedProfileSession | null {
  const target = getSavedSessions().find((s) => s.user.id === userId) || null;
  if (target) {
    setAuthToken(target.token);
  }
  return target;
}

export function removeProfileSession(userId: number): SavedProfileSession | null {
  if (typeof window === "undefined") return null;
  const remaining = getSavedSessions().filter((s) => s.user.id !== userId);
  localStorage.setItem(SESSIONS_STORAGE_KEY, JSON.stringify(remaining));
  const nextActive = remaining[0] || null;
  setAuthToken(nextActive ? nextActive.token : null);
  return nextActive;
}

export async function loginUser(
  username: string,
  password: string
): Promise<{ access_token: string; user: UserInfo }> {
  const res = await fetch(`${API_BASE_URL}/auth/login`, {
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
  const res = await fetch(`${API_BASE_URL}/auth/register`, {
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