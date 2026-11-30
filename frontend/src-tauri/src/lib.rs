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
    LogicalPosition, Manager, Position, RunEvent, WindowEvent,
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

#[cfg(target_os = "linux")]
fn relax_gtk_min_size(widget: &gtk::Widget) {
    use gtk::prelude::{Cast, ContainerExt, WidgetExt};

    widget.set_size_request(1, 1);
    if let Ok(container) = widget.clone().dynamic_cast::<gtk::Container>() {
        for child in container.children() {
            relax_gtk_min_size(&child);
        }
    }
}

#[cfg(target_os = "linux")]
fn widget_corner_radius(label: &str, height: i32) -> Option<i32> {
    match label {
        "widget-feed" => Some(16),
        "widget-countdown" => Some(height / 2),
        _ => None,
    }
}

#[cfg(target_os = "linux")]
fn rounded_rect_region(width: i32, height: i32, radius: i32) -> gtk::cairo::Region {
    let region = gtk::cairo::Region::create();
    if width <= 0 || height <= 0 {
        return region;
    }

    let r = radius.min(width / 2).min(height / 2).max(0) as f64;
    if r <= 0.0 {
        let _ = region.union_rectangle(&gtk::cairo::RectangleInt::new(0, 0, width, height));
        return region;
    }

    for y in 0..height {
        let dy = if (y as f64) < r {
            r - 0.5 - (y as f64)
        } else if (y as f64) >= (height as f64) - r {
            (y as f64) - ((height as f64) - r) + 0.5
        } else {
            0.0
        };

        let dx = if dy > 0.0 {
            let inset = r - (r * r - dy * dy).max(0.0).sqrt();
            inset.round() as i32
        } else {
            0
        };

        let span = (width - 2 * dx).max(0);
        if span > 0 {
            let _ = region.union_rectangle(&gtk::cairo::RectangleInt::new(dx, y, span, 1));
        }
    }

    region
}

#[cfg(target_os = "linux")]
fn apply_widget_rounded_shape(win: &tauri::WebviewWindow, width: i32, height: i32) {
    use gtk::prelude::WidgetExt;

    let Some(radius) = widget_corner_radius(win.label(), height) else {
        return;
    };

    if let Ok(gtk_win) = win.gtk_window() {
        let region = rounded_rect_region(width, height, radius);
        gtk_win.shape_combine_region(Some(&region));
    }
}

#[cfg(target_os = "linux")]
fn configure_widget_window(win: &tauri::WebviewWindow) {
    use gtk::prelude::{Cast, CssProviderExt, StyleContextExt, WidgetExt};

    let provider = gtk::CssProvider::new();
    let css = b"
        window,
        window.background,
        decoration,
        decoration:backdrop {
            box-shadow: none;
            border: none;
            outline: none;
            margin: 0;
            padding: 0;
            background-color: transparent;
            background-image: none;
        }
    ";
    let _ = provider.load_from_data(css);

    if let Ok(gtk_win) = win.gtk_window() {
        let ctx = gtk_win.style_context();
        ctx.add_provider(&provider, gtk::STYLE_PROVIDER_PRIORITY_USER);
        relax_gtk_min_size(gtk_win.upcast_ref::<gtk::Widget>());

        let label = win.label().to_string();
        gtk_win.connect_size_allocate(move |w, alloc| {
            if let Some(radius) = widget_corner_radius(&label, alloc.height()) {
                let region = rounded_rect_region(alloc.width(), alloc.height(), radius);
                w.shape_combine_region(Some(&region));
            }
        });
    }
}

#[tauri::command]
fn resize_widget_window(
    window: tauri::WebviewWindow,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let w = width.ceil().max(1.0);
    let h = height.ceil().max(1.0);
    let size = tauri::LogicalSize::new(w, h);

    #[cfg(target_os = "linux")]
    if let Ok(gtk_win) = window.gtk_window() {
        use gtk::prelude::Cast;
        relax_gtk_min_size(gtk_win.upcast_ref::<gtk::Widget>());
    }

    let _ = window.set_min_size(None::<tauri::LogicalSize<f64>>);
    let _ = window.set_max_size(None::<tauri::LogicalSize<f64>>);
    window.set_size(size).map_err(|e| e.to_string())?;
    let _ = window.set_min_size(Some(size));
    let _ = window.set_max_size(Some(size));

    #[cfg(target_os = "linux")]
    apply_widget_rounded_shape(&window, w as i32, h as i32);

    Ok(())
}

fn resolve_backend_dir() -> Option<PathBuf> {
    for candidate in ["../../backend", "../backend", "backend"] {
        let path = PathBuf::from(candidate);
        if path.join("app/main.py").exists() {
            return Some(path);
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
   unsafe{
     std::env::set_var("NO_PROXY", "127.0.0.1,localhost");
    std::env::set_var("no_proxy", "127.0.0.1,localhost");
   }

    let app = tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![open_external_url, resize_widget_window])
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

            let window_positions = [
                ("dashboard", 120.0_f64, 60.0_f64),
                ("widget-feed", 60.0_f64, 80.0_f64),
                ("widget-countdown", 480.0_f64, 80.0_f64),
            ];
            for (label, x, y) in window_positions {
                if let Some(win) = app.get_webview_window(label) {
                    #[cfg(target_os = "linux")]
                    if label != "dashboard" {
                        configure_widget_window(&win);
                    }
                    if label == "widget-feed" {
                        let _ = win.set_size(tauri::LogicalSize::new(380.0, 220.0));
                    } else if label == "widget-countdown" {
                        let _ = win.set_size(tauri::LogicalSize::new(210.0, 36.0));
                    }
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_position(Position::Logical(LogicalPosition::new(x, y)));
                    let _ = win.set_focus();
                }
            }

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
