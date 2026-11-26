"use client";

import { useMemo, useState } from "react";
import { Crosshair, Pin } from "lucide-react";
import type { MatchItem } from "@/lib/api";
import { formatDeadline } from "@/lib/format";

interface OpportunityRadarProps {
  matches: MatchItem[];
  minThreshold: number;
  pinnedMatchId: number | null;
  selectedMatchId: number | null;
  nowMs: number;
  onSelectMatch: (matchId: number) => void;
}

const SVG_W = 560;
const SVG_H = 196;
const PAD_L = 38;
const PAD_R = 16;
const PAD_T = 18;
const PAD_B = 26;

function urgencyPosition(iso: string | null, nowMs: number): number {
  if (!iso) return 0.94; // Open / undated on far right
  const diffHours = (new Date(iso).getTime() - nowMs) / 3_600_000;
  if (diffHours <= 0) return 0.96;
  // Map 0h -> 0.04, 24h -> 0.25, 72h -> 0.45, 168h (7d) -> 0.65, 720h (30d) -> 0.88
  const clamped = Math.min(720, Math.max(1, diffHours));
  const norm = Math.log10(clamped + 1) / Math.log10(721);
  return 0.04 + norm * 0.84;
}

export function OpportunityRadar({
  matches,
  minThreshold,
  pinnedMatchId,
  selectedMatchId,
  nowMs,
  onSelectMatch,
}: OpportunityRadarProps) {
  const [hoveredId, setHoveredId] = useState<number | null>(null);

  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;

  const points = useMemo(() => {
    return matches.map((m, idx) => {
      const deadlineIso = m.deadline_at || m.starts_at;
      const xNorm = urgencyPosition(deadlineIso, nowMs);
      // Small deterministic jitter based on match_id to prevent overlap
      const jitter = ((m.match_id * 17) % 11) - 5;
      const x = Math.min(
        PAD_L + plotW - 6,
        Math.max(PAD_L + 6, PAD_L + xNorm * plotW + jitter * 0.8)
      );
      const score = Math.min(1, Math.max(0, m.similarity_score));
      const y = PAD_T + (1 - score) * plotH;
      const qualifies = score >= minThreshold;
      return {
        match: m,
        x,
        y,
        score,
        qualifies,
        deadlineIso,
        idx,
      };
    });
  }, [matches, minThreshold, nowMs, plotW, plotH]);

  const cutoffY = PAD_T + (1 - Math.min(1, Math.max(0, minThreshold))) * plotH;
  const qualifyingCount = points.filter((p) => p.qualifies).length;
  const hoveredPoint = points.find((p) => p.match.match_id === hoveredId) ?? null;

  return (
    <div className="relative rounded-2xl border border-orange-500/20 bg-[#0b0b10]/95 p-4 shadow-[0_18px_40px_-20px_rgba(0,0,0,0.9)]">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2">
          <Crosshair className="h-4 w-4 text-orange-400" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
            Opportunity Radar Visualizer
          </h3>
        </div>

        <div className="flex items-center gap-3 text-[11px]">
          <span className="font-mono text-orange-400 font-semibold">
            {qualifyingCount}/{matches.length} qualify (&ge;
            {Math.round(minThreshold * 100)}%)
          </span>
          <span className="hidden sm:inline text-zinc-500">
            Click node to jump
          </span>
        </div>
      </div>

      <div className="relative w-full">
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="w-full h-[185px] overflow-visible select-none"
          role="img"
          aria-label="Opportunity similarity versus deadline urgency radar"
        >
          <defs>
            <linearGradient id="crQualifyZone" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f97316" stopOpacity="0.16" />
              <stop offset="100%" stopColor="#f97316" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Qualifying zone highlight above live threshold */}
          <rect
            x={PAD_L}
            y={PAD_T}
            width={plotW}
            height={Math.max(0, cutoffY - PAD_T)}
            rx={6}
            fill="url(#crQualifyZone)"
          />

          {/* Horizontal similarity gridlines */}
          {[0.25, 0.5, 0.75, 1].map((tick) => {
            const y = PAD_T + (1 - tick) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={PAD_L + plotW}
                  y2={y}
                  stroke="rgba(255,255,255,0.06)"
                  strokeDasharray="3 4"
                />
                <text
                  x={PAD_L - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-zinc-500 text-[9px] font-mono"
                >
                  {Math.round(tick * 100)}%
                </text>
              </g>
            );
          })}

          {/* Vertical urgency markers */}
          {[
            { label: "URGENT <24h", frac: 0.14 },
            { label: "3D–7D", frac: 0.52 },
            { label: "30D+ / OPEN", frac: 0.9 },
          ].map((col) => {
            const x = PAD_L + col.frac * plotW;
            return (
              <g key={col.label}>
                <line
                  x1={x}
                  y1={PAD_T}
                  x2={x}
                  y2={PAD_T + plotH}
                  stroke="rgba(255,255,255,0.04)"
                />
                <text
                  x={x}
                  y={SVG_H - 7}
                  textAnchor="middle"
                  className="fill-zinc-500 text-[9px] font-mono tracking-wider"
                >
                  {col.label}
                </text>
              </g>
            );
          })}

          {/* Live Threshold Cutoff Line */}
          <g>
            <line
              x1={PAD_L}
              y1={cutoffY}
              x2={PAD_L + plotW}
              y2={cutoffY}
              stroke="#f97316"
              strokeWidth="1.5"
              strokeDasharray="5 4"
            />
            <rect
              x={PAD_L + plotW - 92}
              y={cutoffY - 15}
              width={90}
              height={14}
              rx={4}
              fill="#170c04"
              stroke="rgba(249,115,22,0.55)"
              strokeWidth="0.75"
            />
            <text
              x={PAD_L + plotW - 47}
              y={cutoffY - 5.5}
              textAnchor="middle"
              className="fill-orange-300 text-[8.5px] font-mono font-semibold"
            >
              CUTOFF {Math.round(minThreshold * 100)}%
            </text>
          </g>

          {/* Opportunity Nodes */}
          {points.map((pt) => {
            const isHovered = hoveredId === pt.match.match_id;
            const isSelected = selectedMatchId === pt.match.match_id;
            const isPinned = pinnedMatchId === pt.match.match_id;
            const isCompleted = pt.match.status === "completed";

            const fill = isCompleted
              ? "#52525b"
              : pt.qualifies
              ? pt.match.status === "saved"
                ? "#fbbf24"
                : "#f97316"
              : "#3f3f46";

            return (
              <g
                key={pt.match.match_id}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredId(pt.match.match_id)}
                onMouseLeave={() =>
                  setHoveredId((cur) =>
                    cur === pt.match.match_id ? null : cur
                  )
                }
                onClick={() => onSelectMatch(pt.match.match_id)}
              >
                {(isPinned || isSelected || isHovered) && (
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isHovered ? 11 : 9}
                    fill="none"
                    stroke={isPinned ? "#fbbf24" : "#fb923c"}
                    strokeOpacity={isHovered ? 0.9 : 0.65}
                    strokeWidth="1.5"
                  />
                )}
                <circle
                  cx={pt.x}
                  cy={pt.y}
                  r={isHovered ? 6 : pt.qualifies ? 4.8 : 3.6}
                  fill={fill}
                  stroke="#070709"
                  strokeWidth="1.5"
                  opacity={isCompleted ? 0.5 : pt.qualifies ? 1 : 0.65}
                />
              </g>
            );
          })}
        </svg>

        {/* Interactive Hover Readout */}
        {hoveredPoint && (
          <div className="pointer-events-none absolute top-1 left-11 z-10 max-w-[280px] rounded-xl border border-orange-500/40 bg-[#09090c]/95 px-3 py-2 shadow-xl backdrop-blur-md">
            <div className="flex items-center gap-1.5 text-[10px] font-mono">
              <span className="uppercase text-orange-400 font-bold">
                {hoveredPoint.match.source}
              </span>
              <span className="text-zinc-500">•</span>
              <span className="text-zinc-200 font-semibold">
                {Math.round(hoveredPoint.score * 100)}% Match
              </span>
              <span className="text-zinc-500">•</span>
              <span className="text-amber-300">
                {formatDeadline(hoveredPoint.deadlineIso, nowMs)}
              </span>
              {pinnedMatchId === hoveredPoint.match.match_id && (
                <Pin className="h-3 w-3 text-amber-400 inline" />
              )}
            </div>
            <div className="mt-0.5 truncate text-xs font-medium text-white">
              {hoveredPoint.match.title}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
