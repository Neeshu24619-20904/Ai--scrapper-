import { invoke } from "@tauri-apps/api/core";
import {
  getCurrentWebviewWindow,
  WebviewWindow,
} from "@tauri-apps/api/webviewWindow";

export type WidgetWindowLabel = "widget-feed" | "widget-countdown";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function openControlPlaneWindow(): Promise<void> {
  if (isTauriRuntime()) {
    const dashboard = await WebviewWindow.getByLabel("dashboard");
    if (dashboard) {
      await dashboard.show();
      await dashboard.setFocus();
      return;
    }
  }
  window.open("/", "_blank", "noopener,noreferrer");
}

export async function toggleWidgetWindow(
  label: WidgetWindowLabel
): Promise<boolean> {
  if (isTauriRuntime()) {
    const win = await WebviewWindow.getByLabel(label);
    if (win) {
      const visible = await win.isVisible();
      if (visible) {
        await win.hide();
        return false;
      }
      await win.show();
      await win.setFocus();
      return true;
    }
  }

  const route =
    label === "widget-feed" ? "/widgets/feed" : "/widgets/countdown";
  window.open(route, "_blank", "noopener,noreferrer");
  return true;
}

export async function hideCurrentWidgetWindow(): Promise<void> {
  if (isTauriRuntime()) {
    await getCurrentWebviewWindow().hide();
    return;
  }
  window.close();
}

export async function minimizeControlPlaneWindow(): Promise<void> {
  if (isTauriRuntime()) {
    await getCurrentWebviewWindow().minimize();
    return;
  }
  window.blur();
}

export async function openExternalUrl(url: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("open_external_url", { url });
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export async function resizeCurrentWidgetWindow(
  width: number,
  height: number
): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("resize_widget_window", { width, height });
  } catch {
    // Ignore transient resize errors while window initializes or closes
  }
}
