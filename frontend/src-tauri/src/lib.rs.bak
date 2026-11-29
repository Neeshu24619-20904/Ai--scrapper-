use std::{
    net::{SocketAddr, TcpStream},
    path::PathBuf,
    process::{Child, Command},
    sync::Mutex,
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, RunEvent, WindowEvent,
};

struct BackendProcess(Mutex<Option<Child>>);

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("Only http/https URLs are permitted".into());
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(target_os = "linux")]
    {
        if Command::new("wslview").arg(&url).spawn().is_err() {
            Command::new("xdg-open")
                .arg(&url)
                .spawn()
                .map_err(|e| e.to_string())?;
        }
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

fn resolve_backend_dir() -> Option<PathBuf> {
    let manifest_backend = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../backend");
    for candidate in [
        manifest_backend,
        PathBuf::from("../../backend"),
        PathBuf::from("../backend"),
        PathBuf::from("backend"),
    ] {
        if candidate.join("app/main.py").exists() {
            return Some(candidate);
        }
    }
    None
}

fn spawn_backend_if_needed() -> Option<Child> {
    let addr = SocketAddr::from(([127, 0, 0, 1], 8000));
    if TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok() {
        return None;
    }

    let backend_dir = resolve_backend_dir()?;
    let venv_uvicorn = backend_dir.join(".venv/bin/uvicorn");
    let program = if venv_uvicorn.exists() {
        PathBuf::from(".venv/bin/uvicorn")
    } else {
        PathBuf::from("uvicorn")
    };

    Command::new(program)
        .args(["app.main:app", "--host", "127.0.0.1", "--port", "8000"])
        .current_dir(&backend_dir)
        .spawn()
        .ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    unsafe {
        std::env::set_var("NO_PROXY", "127.0.0.1,localhost");
        std::env::set_var("no_proxy", "127.0.0.1,localhost");

        #[cfg(target_os = "linux")]
        {
            // WebKitGTK 2.42+ renders blank windows when EGL/DRI2 or DMABUF fails (e.g. WSLg without /dev/dri).
            if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            }
            if std::env::var_os("WSL_DISTRO_NAME").is_some()
                || std::env::var_os("WSL_INTEROP").is_some()
            {
                if std::env::var_os("GDK_BACKEND").is_none() {
                    std::env::set_var("GDK_BACKEND", "x11");
                }
                if std::env::var_os("LIBGL_ALWAYS_SOFTWARE").is_none() {
                    std::env::set_var("LIBGL_ALWAYS_SOFTWARE", "1");
                }
                if std::env::var_os("WEBKIT_DISABLE_COMPOSITING_MODE").is_none() {
                    std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
                }
            }
        }
    }

    let app = tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![open_external_url])
        .setup(|app| {
            if let Some(child) = spawn_backend_if_needed() {
                if let Ok(mut guard) = app.state::<BackendProcess>().0.lock() {
                    *guard = Some(child);
                }
            }

            let open_dashboard =
                MenuItem::with_id(app, "open_dashboard", "Open Control Plane", true, None::<&str>)?;
            let toggle_widgets =
                MenuItem::with_id(app, "toggle_widgets", "Toggle Desktop Widgets", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit ai-scrapper", true, None::<&str>)?;

            let menu = Menu::with_items(app, &[&open_dashboard, &toggle_widgets, &quit_item])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("ai-scrapper")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open_dashboard" => {
                        if let Some(win) = app.get_webview_window("dashboard") {
                            let _ = win.show();
                            let _ = win.set_focus();
                        }
                    }
                    "toggle_widgets" => {
                        for label in ["widget-feed", "widget-countdown"] {
                            if let Some(win) = app.get_webview_window(label) {
                                if win.is_visible().unwrap_or(true) {
                                    let _ = win.hide();
                                } else {
                                    let _ = win.show();
                                }
                            }
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            tray_builder.build(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "dashboard" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building ai-scrapper");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<BackendProcess>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut child) = guard.take() {
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }
    });
}
