export const API_BASE = "http://127.0.0.1:8000";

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

export async function fetchMatches(includeDismissed = false): Promise<MatchItem[]> {
  const res = await fetch(`${API_BASE}/matches?include_dismissed=${includeDismissed}`, {
    cache: "no-store",
  });
  if (!res.ok) throw new Error("Failed to fetch matches");
  return res.json();
}

export async function updateMatchStatus(matchId: number, status: MatchStatus): Promise<void> {
  const res = await fetch(`${API_BASE}/matches/${matchId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
  if (!res.ok) throw new Error("Failed to update match status");
}

export async function fetchProfile(): Promise<ProfileData> {
  const res = await fetch(`${API_BASE}/profile`, { cache: "no-store" });
  if (!res.ok) throw new Error("Failed to fetch profile");
  return res.json();
}

export async function saveProfile(payload: {
  target_role: string;
  resume_summary: string;
  min_threshold: number;
}): Promise<void> {
  const res = await fetch(`${API_BASE}/profile`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error("Failed to save profile");
}

export async function triggerIngest(): Promise<{ scraped: number; matched_and_streamed: number }> {
  const res = await fetch(`${API_BASE}/ingest/run`, { method: "POST" });
  if (!res.ok) throw new Error("Ingestion failed");
  return res.json();
}
