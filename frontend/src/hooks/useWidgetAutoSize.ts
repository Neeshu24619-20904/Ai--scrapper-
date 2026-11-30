"use client";

import { useEffect, useRef, useState } from "react";
import { resizeCurrentWidgetWindow } from "@/lib/tauri";

/**
 * Keeps a frameless desktop widget window sized tightly to its root element's
 * rendered bounds so no excess background remains around it and the window
 * grows/shrinks dynamically with content.
 */
export function useWidgetAutoSize<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null);
  const lastSizeRef = useRef<{ width: number; height: number } | null>(null);

  useEffect(() => {
    if (!el) return;

    let rafId = 0;

    const syncSize = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.ceil(rect.width);
      const height = Math.ceil(rect.height);
      if (width <= 0 || height <= 0) return;

      const prev = lastSizeRef.current;
      if (prev && prev.width === width && prev.height === height) return;
      lastSizeRef.current = { width, height };
      void resizeCurrentWidgetWindow(width, height);
    };

    const scheduleSync = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(syncSize);
    };

    syncSize();
    const observer = new ResizeObserver(scheduleSync);
    observer.observe(el);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [el]);

  return setEl;
}
