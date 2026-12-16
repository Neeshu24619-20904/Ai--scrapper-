"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bookmark,
  Check,
  ChevronDown,
  Command,
  ExternalLink,
  Layers,
  LogOut,
  Minus,
  Pin,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Timer,
  Trash2,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { CommandPalette, type PaletteCommand } from "@/components/CommandPalette";
import { HudToastStack } from "@/components/HudToastStack";
import { RadarLogo } from "@/components/RadarBrand";
import { useCareerRadar } from "@/hooks/useCareerRadar";
import {
  fetchCurrentUser,
  fetchProfile,
  getAuthToken,
  getSavedSessions,
  loginUser,
  registerUser,
  removeProfileSession,
  SavedProfileSession,
  saveProfile,
  switchProfileSession,
  triggerIngest,
  upsertSavedSession,
  UserInfo,
} from "@/lib/api";
import { formatCategoryLabel, formatDeadline } from "@/lib/format";
import {
  minimizeControlPlaneWindow,
  openExternalUrl,
  toggleWidgetWindow,
} from "@/lib/tauri";

type DashboardTab = "active" | "saved" | "completed" | "dismissed";

const SUGGESTED_SKILLS = [
  "Kubernetes",
  "Distributed Systems",
  "CUDA",
  "Rust",
  "Computer Vision",
  "DevOps",
  "LLM Infra",
  "FastAPI",
  "PostgreSQL",
];

function parseSkillTokens(summary: string): string[] {
  return summary
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export default function ControlPlanePage() {
  const {
    matches,
    loading,
    connected,
    isAuthenticated,
    pinnedMatchId,
    toasts,
    refresh,
    setStatus,
    togglePinMatch,
    dismissToast,
  } = useCareerRadar(true);

  const [user, setUser] = useState<UserInfo | null>(null);
  const [savedSessions, setSavedSessions] = useState<SavedProfileSession[]>([]);
  const [authChecked, setAuthChecked] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const [authMode, setAuthMode] = useState<"login" | "register">("register");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [fullName, setFullName] = useState("");
  const [mobileNumber, setMobileNumber] = useState("");
  const [professionalEmail, setProfessionalEmail] = useState("");
  const [goalPrompt, setGoalPrompt] = useState(
    "Become a strong software & AI infrastructure engineer; track GSoC, Codeforces contests, and academic deadlines."
  );
  const [password, setPassword] = useState("");
  const [authLoading, setAuthLoading] = useState(false);
  const [authStatus, setAuthStatus] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [targetRole, setTargetRole] = useState(
    "Cloud, AI Infrastructure & DevOps Engineer"
  );
  const [resumeSummary, setResumeSummary] = useState(
    "Python, FastAPI, Docker, Kubernetes, Helm, PostgreSQL, distributed systems, computer vision pipelines, and competitive programming."
  );
  const [customSkill, setCustomSkill] = useState("");
  const [minThreshold, setMinThreshold] = useState(0.25);
  const [savingProfile, setSavingProfile] = useState(false);
  const [ingesting, setIngesting] = useState(false);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const [activeTab, setActiveTab] = useState<DashboardTab>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [focusedMatchId, setFocusedMatchId] = useState<number | null>(null);

  const cardRefs = useRef(new Map<number, HTMLElement>());
  const profileMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (
        profileMenuRef.current &&
        !profileMenuRef.current.contains(e.target as Node)
      ) {
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onClickOutside);
    return () => window.removeEventListener("mousedown", onClickOutside);
  }, []);

  useEffect(() => {
    fetchCurrentUser()
      .then((u) => {
        setUser(u);
        const token = getAuthToken();
        if (u && token) {
          upsertSavedSession({ token, user: u });
        }
        setSavedSessions(getSavedSessions());
      })
      .finally(() => setAuthChecked(true));
  }, [isAuthenticated]);

  useEffect(() => {
    if (!user) return;
    fetchProfile()
      .then((data) => {
        if (data.configured) {
          if (data.target_role) setTargetRole(data.target_role);
          if (data.resume_summary) setResumeSummary(data.resume_summary);
          if (typeof data.min_threshold === "number") {
            setMinThreshold(data.min_threshold);
          }
        }
      })
      .catch(() => {});
  }, [user]);

  const kpis = useMemo(() => {
    const active = matches.filter(
      (m) => m.status !== "dismissed" && m.status !== "completed"
    );
    const saved = matches.filter((m) => m.status === "saved");
    const topMatch =
      active.length > 0
        ? Math.round(Math.max(...active.map((m) => m.similarity_score)) * 100)
        : 0;
    const sources = new Set(matches.map((m) => m.source)).size;

    return {
      activeCount: active.length,
      savedCount: saved.length,
      topMatch,
      sourceCount: sources,
    };
  }, [matches]);

  const tabCounts = useMemo(
    () => ({
      active: matches.filter(
        (m) => m.status !== "dismissed" && m.status !== "completed"
      ).length,
      saved: matches.filter((m) => m.status === "saved").length,
      completed: matches.filter((m) => m.status === "completed").length,
      dismissed: matches.filter((m) => m.status === "dismissed").length,
    }),
    [matches]
  );

  const filteredMatches = useMemo(() => {
    return matches.filter((m) => {
      if (
        activeTab === "active" &&
        (m.status === "dismissed" || m.status === "completed")
      ) {
        return false;
      }
      if (activeTab === "saved" && m.status !== "saved") return false;
      if (activeTab === "completed" && m.status !== "completed") return false;
      if (activeTab === "dismissed" && m.status !== "dismissed") return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const inTitle = m.title.toLowerCase().includes(q);
        const inSource = m.source.toLowerCase().includes(q);
        const inTags = m.tags.some((t) => t.toLowerCase().includes(q));
        if (!inTitle && !inSource && !inTags) return false;
      }
      return true;
    });
  }, [matches, activeTab, searchQuery]);

  const scrollToMatch = useCallback((matchId: number) => {
    setFocusedMatchId(matchId);
    requestAnimationFrame(() => {
      cardRefs.current
        .get(matchId)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }, []);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    setAuthStatus(null);

    try {
      if (authMode === "login") {
        setAuthStatus("Signing in...");
        const res = await loginUser(username, password);
        setUser(res.user);
        setSavedSessions(getSavedSessions());
        setAddingAccount(false);
        await refresh();
      } else {
        setAuthStatus("Creating account & encoding 384-dim career vector...");
        const res = await registerUser({
          username,
          email,
          full_name: fullName,
          password,
          mobile_number: mobileNumber || undefined,
          professional_email: professionalEmail || undefined,
          goal_prompt: goalPrompt || undefined,
          target_role: targetRole,
          resume_summary: resumeSummary,
        });
        setAuthStatus("Running initial scrape...");
        await triggerIngest().catch(() => {});
        setUser(res.user);
        setSavedSessions(getSavedSessions());
        setAddingAccount(false);
        await refresh();
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthLoading(false);
      setAuthStatus(null);
    }
  };

  const handleSwitchProfile = async (targetUserId: number) => {
    const switched = switchProfileSession(targetUserId);
    if (!switched) return;
    setUser(switched.user);
    setSavedSessions(getSavedSessions());
    setProfileMenuOpen(false);
    setAddingAccount(false);
    await refresh();
  };

  const handleSignOutCurrent = async () => {
    if (!user) return;
    const nextSession = removeProfileSession(user.id);
    setSavedSessions(getSavedSessions());
    setProfileMenuOpen(false);
    if (nextSession) {
      setUser(nextSession.user);
      await refresh();
    } else {
      setUser(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setBanner(null);
    try {
      await saveProfile({
        target_role: targetRole,
        resume_summary: resumeSummary,
        min_threshold: minThreshold,
      });
      setBanner({
        type: "success",
        text: "Target career vector updated and re-indexed in pgvector.",
      });
      await refresh();
    } catch {
      setBanner({
        type: "error",
        text: "Error saving profile. Check that FastAPI is running on port 8000.",
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const handleScrapeNow = useCallback(async () => {
    setIngesting(true);
    setBanner(null);
    try {
      const res = await triggerIngest();
      setBanner({
        type: "success",
        text: `Scraped ${res.scraped} events • ${res.matched_and_streamed} new matches streamed.`,
      });
      await refresh();
    } catch {
      setBanner({
        type: "error",
        text: "Scrape failed. Check backend logs.",
      });
    } finally {
      setIngesting(false);
    }
  }, [refresh]);

  const hasSkill = useCallback(
    (skill: string) =>
      resumeSummary.toLowerCase().includes(skill.toLowerCase()),
    [resumeSummary]
  );

  const toggleSkillChip = useCallback(
    (skill: string) => {
      const tokens = parseSkillTokens(resumeSummary);
      const exists = tokens.some(
        (t) => t.toLowerCase() === skill.toLowerCase()
      );
      if (exists) {
        setResumeSummary(
          tokens
            .filter((t) => t.toLowerCase() !== skill.toLowerCase())
            .join(", ")
        );
      } else {
        const trimmed = resumeSummary.trim().replace(/[.,;\s]+$/, "");
        setResumeSummary(trimmed ? `${trimmed}, ${skill}` : skill);
      }
    },
    [resumeSummary]
  );

  const addCustomSkill = () => {
    const clean = customSkill.trim();
    if (!clean) return;
    if (!hasSkill(clean)) {
      const trimmed = resumeSummary.trim().replace(/[.,;\s]+$/, "");
      setResumeSummary(trimmed ? `${trimmed}, ${clean}` : clean);
    }
    setCustomSkill("");
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!user || addingAccount) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }
      if (paletteOpen) return;

      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      if (filteredMatches.length === 0) return;
      const key = e.key.toLowerCase();
      const currentIdx = filteredMatches.findIndex(
        (m) => m.match_id === focusedMatchId
      );

      if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        const nextIdx =
          currentIdx < 0
            ? 0
            : Math.min(filteredMatches.length - 1, currentIdx + 1);
        const nextId = filteredMatches[nextIdx].match_id;
        setFocusedMatchId(nextId);
        cardRefs.current
          .get(nextId)
          ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        const prevIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
        const prevId = filteredMatches[prevIdx].match_id;
        setFocusedMatchId(prevId);
        cardRefs.current
          .get(prevId)
          ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else {
        const active =
          currentIdx >= 0 ? filteredMatches[currentIdx] : filteredMatches[0];
        if (!active) return;

        if (key === "s") {
          e.preventDefault();
          void setStatus(
            active.match_id,
            active.status === "saved" ? "unread" : "saved"
          );
        } else if (key === "c") {
          e.preventDefault();
          void setStatus(
            active.match_id,
            active.status === "completed" ? "unread" : "completed"
          );
        } else if (key === "x") {
          e.preventDefault();
          void setStatus(active.match_id, "dismissed");
        } else if (key === "o") {
          e.preventDefault();
          void openExternalUrl(active.url);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [user, addingAccount, paletteOpen, filteredMatches, focusedMatchId, setStatus]);

  const paletteCommands: PaletteCommand[] = useMemo(
    () => [
      {
        id: "scrape",
        label: "Run Scraper Now",
        hint: "POST /ingest/run",
        icon: "scrape",
        run: handleScrapeNow,
      },
      {
        id: "toggle-feed",
        label: "Toggle Feed Widget",
        hint: "Tauri Window",
        icon: "widget-feed",
        run: async () => {
          await toggleWidgetWindow("widget-feed");
        },
      },
      {
        id: "toggle-countdown",
        label: "Toggle Countdown Pill",
        hint: "Tauri Window",
        icon: "widget-countdown",
        run: async () => {
          await toggleWidgetWindow("widget-countdown");
        },
      },
      {
        id: "filter-saved",
        label: "Filter: Saved",
        hint: "Bookmarked matches",
        icon: "filter",
        run: () => setActiveTab("saved"),
      },
      {
        id: "filter-active",
        label: "Filter: Active",
        hint: "Unread & saved",
        icon: "filter",
        run: () => setActiveTab("active"),
      },
    ],
    [handleScrapeNow]
  );

  if (!authChecked) {
    return <div className="bg-[#09090b] min-h-screen" />;
  }

  if (!user || addingAccount) {
    return (
      <div className="bg-[#09090b] min-h-screen text-zinc-100 flex items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-zinc-900/70 p-7 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
                <RadarLogo size={20} />
              </div>
              <div>
                <h1 className="text-lg font-semibold tracking-tight text-white">
                  Career Radar
                </h1>
                <p className="text-xs text-zinc-400">
                  {authMode === "login"
                    ? "Sign in with your username and password."
                    : "Create your autonomous career workspace."}
                </p>
              </div>
            </div>

            {user && addingAccount && (
              <button
                type="button"
                onClick={() => setAddingAccount(false)}
                className="px-3 py-1.5 rounded-xl text-xs font-medium bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-white/10 cursor-pointer"
              >
                Back to @{user.username || user.full_name}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-zinc-950 border border-white/10">
            <button
              type="button"
              onClick={() => {
                setAuthMode("login");
                setAuthError(null);
              }}
              className={`py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
                authMode === "login"
                  ? "bg-orange-500 text-black"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Log In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode("register");
                setAuthError(null);
              }}
              className={`py-1.5 text-xs font-semibold rounded-lg transition cursor-pointer ${
                authMode === "register"
                  ? "bg-orange-500 text-black"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              Sign Up
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-zinc-300">
                  Username
                </label>
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="neeshant"
                  className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 focus:outline-none focus:border-orange-500 transition"
                />
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-zinc-300">
                  Password
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••"
                  className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 focus:outline-none focus:border-orange-500 transition"
                />
              </div>
            </div>

            {authMode === "register" && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-300">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Neeshant Ahire"
                      className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 focus:outline-none focus:border-orange-500 transition"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-300">
                      Mobile Number
                    </label>
                    <input
                      type="tel"
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value)}
                      placeholder="+91 9876543210"
                      className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 focus:outline-none focus:border-orange-500 transition"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-300">
                      Primary Email
                    </label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@gmail.com"
                      className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 focus:outline-none focus:border-orange-500 transition"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-zinc-300">
                      Professional / Academic Email{" "}
                      <span className="text-zinc-500">(optional)</span>
                    </label>
                    <input
                      type="email"
                      value={professionalEmail}
                      onChange={(e) => setProfessionalEmail(e.target.value)}
                      placeholder="id@university.edu"
                      className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 focus:outline-none focus:border-orange-500 transition"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-xs font-medium text-zinc-300">
                    Goal & Scraping Directive Prompt
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={goalPrompt}
                    onChange={(e) => setGoalPrompt(e.target.value)}
                    placeholder="Describe your career goal, coding platforms (Codeforces, GSoC), and what deadlines to watch..."
                    className="w-full px-3.5 py-2 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 leading-relaxed focus:outline-none focus:border-orange-500 transition"
                  />
                </div>
              </>
            )}

            {authError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200">
                {authError}
              </div>
            )}

            {authStatus && (
              <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/30 text-xs text-orange-200">
                {authStatus}
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="w-full py-2.5 rounded-xl text-sm font-semibold bg-orange-500 hover:bg-orange-400 text-black transition disabled:opacity-50 cursor-pointer"
            >
              {authLoading
                ? "Please Wait..."
                : authMode === "login"
                ? "Log In"
                : "Create Account & Initialize Feed"}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-[#09090b] min-h-screen text-zinc-100">
      <header className="sticky top-0 z-30 border-b border-white/10 bg-[#09090b]/90 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
              <RadarLogo size={18} />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-base font-semibold tracking-tight text-white">
                  Career Radar
                </h1>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 text-[11px] text-zinc-300">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      connected
                        ? "bg-orange-400 shadow-[0_0_8px_#fb923c]"
                        : "bg-zinc-500"
                    }`}
                  />
                  {connected ? "SSE Live" : "Connecting"}
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Autonomous Career OS • @{user.username || user.full_name}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={() => setPaletteOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-300 transition cursor-pointer"
            >
              <Command className="h-3.5 w-3.5 text-orange-400" />
              <span className="font-mono text-[11px]">⌘K</span>
            </button>

            <button
              onClick={() => void toggleWidgetWindow("widget-feed")}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 transition cursor-pointer"
            >
              <Layers className="h-3.5 w-3.5 text-orange-400" />
              Toggle Feed
            </button>

            <button
              onClick={() => void toggleWidgetWindow("widget-countdown")}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 transition cursor-pointer"
            >
              <Timer className="h-3.5 w-3.5 text-amber-400" />
              Toggle Countdown
            </button>

            <button
              onClick={() => void handleScrapeNow()}
              disabled={ingesting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-orange-500 hover:bg-orange-400 text-black transition disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${ingesting ? "animate-spin" : ""}`}
              />
              {ingesting ? "Running..." : "Run Scraper"}
            </button>

            <div className="relative" ref={profileMenuRef}>
              <button
                type="button"
                onClick={() => setProfileMenuOpen((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-200 transition cursor-pointer"
              >
                <UserCheck className="h-3.5 w-3.5 text-orange-400" />
                <span>@{user.username || user.email.split("@")[0]}</span>
                <ChevronDown className="h-3.5 w-3.5 text-zinc-400" />
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-2xl bg-zinc-900 border border-white/10 shadow-2xl p-2 z-50 space-y-1">
                  <div className="px-2.5 py-1.5 border-b border-white/10">
                    <div className="text-xs font-semibold text-white">
                      {user.full_name}
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">
                      {user.email}
                    </div>
                  </div>

                  {savedSessions.length > 1 && (
                    <div className="py-1 space-y-1">
                      <div className="px-2.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                        Switch Profile
                      </div>
                      {savedSessions.map((session) => {
                        const isCurrent = session.user.id === user.id;
                        return (
                          <button
                            key={session.user.id}
                            type="button"
                            onClick={() =>
                              void handleSwitchProfile(session.user.id)
                            }
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl text-xs transition cursor-pointer ${
                              isCurrent
                                ? "bg-orange-500/15 text-orange-300 font-medium"
                                : "text-zinc-300 hover:bg-white/5"
                            }`}
                          >
                            <span className="truncate">
                              @{session.user.username || session.user.full_name}
                            </span>
                            {isCurrent && (
                              <Check className="h-3.5 w-3.5 text-orange-400 shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      setAuthMode("login");
                      setUsername("");
                      setPassword("");
                      setAuthError(null);
                      setAuthStatus(null);
                      setAddingAccount(true);
                    }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-zinc-200 hover:bg-white/5 transition cursor-pointer"
                  >
                    <UserPlus className="h-3.5 w-3.5 text-orange-400" />
                    Add / Switch Account
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleSignOutCurrent()}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs text-rose-300 hover:bg-rose-500/15 transition cursor-pointer"
                  >
                    <LogOut className="h-3.5 w-3.5" />
                    Sign Out
                  </button>
                </div>
              )}
            </div>

            <button
              onClick={() => void minimizeControlPlaneWindow()}
              title="Minimize Control Panel"
              aria-label="Minimize Control Panel"
              className="p-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-400 hover:text-zinc-100 transition cursor-pointer"
            >
              <Minus className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-8 space-y-8">
        <section className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="p-5 rounded-2xl bg-zinc-900/70 border border-white/10">
            <div className="text-xs font-medium text-zinc-400">
              Active Matches
            </div>
            <div className="mt-2 text-2xl font-bold font-mono text-white">
              {kpis.activeCount}
            </div>
          </div>

          <div className="p-5 rounded-2xl bg-zinc-900/70 border border-white/10">
            <div className="text-xs font-medium text-zinc-400">Saved</div>
            <div className="mt-2 text-2xl font-bold font-mono text-orange-400">
              {kpis.savedCount}
            </div>
          </div>

          <div className="p-5 rounded-2xl bg-zinc-900/70 border border-white/10">
            <div className="text-xs font-medium text-zinc-400">Top Match %</div>
            <div className="mt-2 text-2xl font-bold font-mono text-white">
              {kpis.topMatch}%
            </div>
          </div>

          <div className="p-5 rounded-2xl bg-zinc-900/70 border border-white/10">
            <div className="text-xs font-medium text-zinc-400">Sources</div>
            <div className="mt-2 text-2xl font-bold font-mono text-amber-400">
              {kpis.sourceCount}
            </div>
          </div>
        </section>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <section className="lg:col-span-5">
            <form
              onSubmit={handleSaveProfile}
              className="p-6 rounded-2xl bg-zinc-900/70 border border-white/10 space-y-5"
            >
              <div>
                <h2 className="text-base font-semibold text-white">
                  Target Career Vector
                </h2>
                <p className="text-xs text-zinc-400 mt-1">
                  Encoded locally into pgvector to rank opportunities by cosine
                  similarity.
                </p>
              </div>

              {user.goal_prompt && (
                <div className="p-3 rounded-xl bg-zinc-950/90 border border-white/[0.08] space-y-1">
                  <div className="text-[11px] font-medium text-orange-400">
                    Active Goal Directive
                  </div>
                  <p className="text-xs text-zinc-300 leading-relaxed">
                    {user.goal_prompt}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-300">
                  Target Role
                </label>
                <input
                  type="text"
                  value={targetRole}
                  onChange={(e) => setTargetRole(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 focus:outline-none focus:border-orange-500 transition"
                />
              </div>

              <div className="space-y-2.5">
                <label className="block text-xs font-medium text-zinc-300">
                  Interactive Skill Chips
                </label>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTED_SKILLS.map((skill) => {
                    const active = hasSkill(skill);
                    return (
                      <button
                        type="button"
                        key={skill}
                        onClick={() => toggleSkillChip(skill)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition cursor-pointer ${
                          active
                            ? "bg-orange-500/20 text-orange-200 border-orange-500/40"
                            : "bg-zinc-950 text-zinc-400 border-white/10 hover:border-white/25 hover:text-zinc-200"
                        }`}
                      >
                        {active ? (
                          <Check className="h-3 w-3 text-orange-400" />
                        ) : (
                          <Plus className="h-3 w-3 text-zinc-500" />
                        )}
                        {skill}
                      </button>
                    );
                  })}
                </div>

                <div className="flex gap-2 pt-1">
                  <input
                    type="text"
                    value={customSkill}
                    onChange={(e) => setCustomSkill(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addCustomSkill();
                      }
                    }}
                    placeholder="Add custom skill..."
                    className="flex-1 px-3 py-2 text-xs rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
                  />
                  <button
                    type="button"
                    onClick={addCustomSkill}
                    className="px-3.5 py-2 text-xs font-medium rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-zinc-200 transition cursor-pointer"
                  >
                    Add
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-zinc-300">
                  Resume Summary
                </label>
                <textarea
                  rows={4}
                  value={resumeSummary}
                  onChange={(e) => setResumeSummary(e.target.value)}
                  required
                  className="w-full px-3.5 py-2.5 text-sm rounded-xl bg-zinc-950 border border-white/10 text-zinc-100 leading-relaxed focus:outline-none focus:border-orange-500 transition"
                />
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-300">
                    Match Threshold
                  </span>
                  <span className="font-mono font-semibold text-orange-400">
                    {Math.round(minThreshold * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.15}
                  max={0.8}
                  step={0.05}
                  value={minThreshold}
                  onChange={(e) => setMinThreshold(parseFloat(e.target.value))}
                  className="w-full cr-slider"
                />
              </div>

              <button
                type="submit"
                disabled={savingProfile}
                className="w-full py-2.5 rounded-xl text-sm font-semibold bg-orange-500 hover:bg-orange-400 text-black transition disabled:opacity-50 cursor-pointer"
              >
                {savingProfile ? "Re-Indexing..." : "Save & Re-Index"}
              </button>

              {banner && (
                <div
                  className={`p-3 rounded-xl text-xs border ${
                    banner.type === "error"
                      ? "bg-rose-500/10 border-rose-500/30 text-rose-200"
                      : "bg-orange-500/10 border-orange-500/30 text-orange-200"
                  }`}
                >
                  {banner.text}
                </div>
              )}
            </form>
          </section>

          <section className="lg:col-span-7 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="inline-flex items-center p-1 rounded-xl bg-zinc-900/90 border border-white/10">
                {(
                  [
                    { id: "active", label: "Active", count: tabCounts.active },
                    { id: "saved", label: "Saved", count: tabCounts.saved },
                    {
                      id: "completed",
                      label: "Completed",
                      count: tabCounts.completed,
                    },
                    {
                      id: "dismissed",
                      label: "Dismissed",
                      count: tabCounts.dismissed,
                    },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                      activeTab === tab.id
                        ? "bg-orange-500 text-black font-semibold"
                        : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    {tab.label}{" "}
                    <span
                      className={`ml-1 font-mono text-[11px] ${
                        activeTab === tab.id ? "text-black/75" : "text-zinc-500"
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                ))}
              </div>

              <div className="relative sm:w-56">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-zinc-500" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter matches..."
                  className="w-full pl-8 pr-3 py-2 text-xs rounded-xl bg-zinc-900/70 border border-white/10 text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-orange-500"
                />
              </div>
            </div>

            {loading ? (
              <div className="p-8 rounded-2xl bg-zinc-900/70 border border-white/10 text-center text-sm text-zinc-400">
                Loading opportunities...
              </div>
            ) : filteredMatches.length === 0 ? (
              <div className="p-10 rounded-2xl bg-zinc-900/50 border border-dashed border-white/10 text-center text-sm text-zinc-400">
                No opportunities in this view.
              </div>
            ) : (
              <div className="space-y-4">
                <AnimatePresence initial={false}>
                  {filteredMatches.map((item) => {
                    const matchPct = Math.round(item.similarity_score * 100);
                    const qualifies = item.similarity_score >= minThreshold;
                    const deadlineIso = item.deadline_at || item.starts_at;
                    const isFocused = focusedMatchId === item.match_id;
                    const isPinned = pinnedMatchId === item.match_id;

                    return (
                      <motion.article
                        key={item.match_id}
                        layout
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -6 }}
                        transition={{ duration: 0.16 }}
                        ref={(el) => {
                          if (el) cardRefs.current.set(item.match_id, el);
                          else cardRefs.current.delete(item.match_id);
                        }}
                        onClick={() => setFocusedMatchId(item.match_id)}
                        className={`p-5 rounded-2xl bg-zinc-900/70 border space-y-3 transition ${
                          isFocused
                            ? "border-orange-500/70 ring-1 ring-orange-500/40"
                            : "border-white/10 hover:border-white/20"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-4">
                          <div className="space-y-1.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="text-[11px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-md bg-orange-500/15 text-orange-300 border border-orange-500/25">
                                {item.source}
                              </span>
                              <span className="text-[11px] text-zinc-400">
                                {formatCategoryLabel(item.category)}
                              </span>
                              <span className="text-zinc-600">•</span>
                              <span className="font-mono text-zinc-400">
                                {deadlineIso
                                  ? formatDeadline(deadlineIso, now)
                                  : "Open"}
                              </span>
                            </div>
                            <h3 className="text-base font-semibold text-white leading-snug">
                              {item.title}
                            </h3>
                          </div>

                          <div className="shrink-0 text-right space-y-1.5">
                            <span
                              className={`inline-block text-xs font-mono font-semibold px-2.5 py-1 rounded-full border ${
                                qualifies
                                  ? "bg-orange-500/15 text-orange-300 border-orange-500/30"
                                  : "bg-zinc-800 text-zinc-400 border-white/10"
                              }`}
                            >
                              {matchPct}% Match
                            </span>
                            <div className="w-24 h-1.5 rounded-full bg-white/10 overflow-hidden ml-auto">
                              <div
                                style={{
                                  width: `${Math.max(6, Math.min(100, matchPct))}%`,
                                }}
                                className={`h-full rounded-full ${
                                  qualifies ? "bg-orange-500" : "bg-zinc-500"
                                }`}
                              />
                            </div>
                          </div>
                        </div>

                        {item.roi_advisory && (
                          <div className="p-3.5 rounded-xl bg-zinc-950/80 border border-white/[0.07] border-l-2 border-l-orange-500 text-xs text-zinc-300 leading-relaxed">
                            {item.roi_advisory}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                togglePinMatch(item.match_id);
                              }}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                                isPinned
                                  ? "bg-amber-500/20 text-amber-300 border-amber-400/40"
                                  : "bg-white/5 text-zinc-300 border-white/10 hover:bg-white/10"
                              }`}
                            >
                              <Pin className="h-3.5 w-3.5" />
                              {isPinned ? "Pinned" : "Pin"}
                            </button>

                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void setStatus(
                                  item.match_id,
                                  item.status === "saved" ? "unread" : "saved"
                                );
                              }}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                                item.status === "saved"
                                  ? "bg-orange-500/20 text-orange-300 border-orange-400/40"
                                  : "bg-white/5 text-zinc-300 border-white/10 hover:bg-white/10"
                              }`}
                            >
                              <Bookmark className="h-3.5 w-3.5" />
                              {item.status === "saved" ? "Saved" : "Save"}
                            </button>

                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                void setStatus(
                                  item.match_id,
                                  item.status === "completed"
                                    ? "unread"
                                    : "completed"
                                );
                              }}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium border transition cursor-pointer ${
                                item.status === "completed"
                                  ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/35"
                                  : "bg-white/5 text-zinc-300 border-white/10 hover:bg-white/10"
                              }`}
                            >
                              <Check className="h-3.5 w-3.5" />
                              {item.status === "completed"
                                ? "Completed"
                                : "Complete"}
                            </button>

                            {item.status === "dismissed" ? (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void setStatus(item.match_id, "unread");
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-white/5 text-zinc-300 border border-white/10 hover:bg-white/10 transition cursor-pointer"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Restore
                              </button>
                            ) : (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void setStatus(item.match_id, "dismissed");
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-white/5 text-zinc-400 border border-white/10 hover:bg-rose-500/15 hover:text-rose-300 transition cursor-pointer"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                Dismiss
                              </button>
                            )}
                          </div>

                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              void openExternalUrl(item.url);
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-orange-500 hover:bg-orange-400 text-black transition cursor-pointer"
                          >
                            Open
                            <ExternalLink className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </motion.article>
                    );
                  })}
                </AnimatePresence>
              </div>
            )}
          </section>
        </div>
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        matches={matches}
        pinnedMatchId={pinnedMatchId}
        commands={paletteCommands}
        onSelectMatch={scrollToMatch}
        onSetStatus={(id, st) => void setStatus(id, st)}
        onTogglePin={togglePinMatch}
        onOpenExternal={(url) => void openExternalUrl(url)}
      />

      <HudToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}