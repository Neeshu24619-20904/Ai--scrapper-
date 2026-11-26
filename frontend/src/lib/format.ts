export function formatDeadline(iso: string | null, nowMs?: number): string {
  if (!iso) return "Open";
  const now = nowMs ?? Date.now();
  const diffMs = new Date(iso).getTime() - now;
  if (diffMs <= 0) return "Ended";
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h left`;
  const mins = Math.floor((diffMs % 3_600_000) / 60_000);
  if (hours > 0) return `${hours}h left`;
  return `${Math.max(1, mins)}m left`;
}

export function isDeadlineUrgent(iso: string | null, nowMs?: number): boolean {
  if (!iso) return false;
  const now = nowMs ?? Date.now();
  const diffMs = new Date(iso).getTime() - now;
  return diffMs > 0 && diffMs < 48 * 3_600_000;
}

export function formatCategoryLabel(category: string): string {
  if (category === "cp_contest") return "CP Contest";
  if (category === "hackathon") return "Hackathon";
  return category.replace(/_/g, " ");
}
