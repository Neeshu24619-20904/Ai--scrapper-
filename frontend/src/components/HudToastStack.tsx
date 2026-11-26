"use client";

import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Radio, RotateCcw, X } from "lucide-react";
import type { HudToastItem } from "@/hooks/useCareerRadar";

interface HudToastStackProps {
  toasts: HudToastItem[];
  onDismiss: (id: string) => void;
  compact?: boolean;
}

export function HudToastStack({
  toasts,
  onDismiss,
  compact = false,
}: HudToastStackProps) {
  return (
    <div
      className={`pointer-events-none fixed z-50 flex flex-col gap-2 ${
        compact
          ? "bottom-2.5 right-2.5 left-2.5"
          : "bottom-5 right-5 w-full max-w-[360px]"
      }`}
    >
      <AnimatePresence initial={false}>
        {toasts.map((toast) => {
          const isSse = toast.kind === "sse";
          const isError = toast.kind === "error";

          return (
            <motion.div
              key={toast.id}
              layout
              initial={{ opacity: 0, y: 16, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              transition={{ type: "spring", stiffness: 420, damping: 30 }}
              className={`pointer-events-auto relative overflow-hidden rounded-xl border backdrop-blur-xl shadow-[0_16px_40px_-10px_rgba(0,0,0,0.9)] ${
                compact ? "p-2.5" : "p-3.5"
              } ${
                isError
                  ? "border-rose-500/40 bg-[#14090b]/95 text-rose-100"
                  : isSse
                  ? "border-orange-500/45 bg-[#120c07]/95 text-orange-50 shadow-[0_0_24px_-8px_rgba(249,115,22,0.5)]"
                  : "border-orange-500/30 bg-[#0d0d12]/95 text-zinc-100"
              }`}
            >
              <div className="flex items-start justify-between gap-2.5">
                <div className="flex items-start gap-2.5 min-w-0">
                  <span
                    className={`mt-0.5 shrink-0 ${
                      isError
                        ? "text-rose-400"
                        : isSse
                        ? "text-orange-400"
                        : "text-amber-400"
                    }`}
                  >
                    {isError ? (
                      <AlertTriangle className="h-4 w-4" />
                    ) : isSse ? (
                      <Radio className="h-4 w-4 animate-pulse" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold tracking-tight text-white">
                      {toast.title}
                    </div>
                    <div className="truncate text-[11px] text-zinc-400">
                      {toast.subtitle}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {toast.onUndo && (
                    <button
                      onClick={toast.onUndo}
                      className="inline-flex items-center gap-1 rounded-lg border border-orange-500/40 bg-orange-500/15 px-2 py-1 text-[11px] font-semibold text-orange-300 hover:bg-orange-500/25 transition cursor-pointer"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {toast.undoLabel ?? "Undo"}
                    </button>
                  )}
                  <button
                    onClick={() => onDismiss(toast.id)}
                    aria-label="Dismiss notification"
                    className="rounded-md p-1 text-zinc-500 hover:bg-white/10 hover:text-zinc-200 transition cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Depletion bar */}
              <motion.div
                initial={{ scaleX: 1 }}
                animate={{ scaleX: 0 }}
                transition={{
                  duration: toast.durationMs / 1000,
                  ease: "linear",
                }}
                className={`origin-left absolute inset-x-0 bottom-0 h-[2px] ${
                  isError
                    ? "bg-rose-500"
                    : "bg-gradient-to-r from-orange-500 to-amber-400"
                }`}
              />
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
