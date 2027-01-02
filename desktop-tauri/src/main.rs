#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod server;
mod shell;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::menu::{AboutMetadata, CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::webview::{DownloadEvent, NewWindowResponse, PermissionKind, PermissionResponse, WebviewWindowBuilder};
use tauri::{AppHandle, Manager, RunEvent, Theme, Url, WebviewUrl, WebviewWindow, WindowEvent, Wry};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

use server::Handle;
use shell::{Badge, Prefs, ShellState};

const MAIN: &str = "main";
const CHROME: &str = if cfg!(target_os = "macos") { "inset" } else { "native" };

#[derive(Default)]
struct App {
    url: Mutex<Option<Url>>,
    owned: Mutex<Option<Arc<Handle>>>,
    starting: Mutex<Option<Arc<Handle>>>,
    store: Mutex<PathBuf>,
    login_path: Mutex<Option<String>>,
    log_path: Mutex<PathBuf>,
    shell: Mutex<Option<ShellState>>,
    badge: Mutex<Badge>,
    zoom: Mutex<f64>,
    quitting: AtomicBool,
    stopped: AtomicBool,
    show_when_ready: AtomicBool,
}

fn data_dir(app: &AppHandle) -> PathBuf {
    app.path().app_data_dir().unwrap_or_else(|_| server::home_dir())
}

fn show_window(app: &AppHandle) {
    match app.get_webview_window(MAIN) {
        Some(w) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        None => app.state::<App>().show_when_ready.store(true, Ordering::SeqCst),
    }
}

fn is_app_page(app: &AppHandle, url: &Url) -> bool {
    app.state::<App>().url.lock().unwrap().as_ref().is_some_and(|u| u.origin() == url.origin())
}

fn from_page(window: &WebviewWindow) -> bool {
    window.label() == MAIN && window.url().is_ok_and(|u| is_app_page(window.app_handle(), &u))
}

#[tauri::command]
fn shell_state(window: WebviewWindow, state: ShellState) {
    if !from_page(&window) {
        return;
    }
    let app = window.app_handle();
    let previous = app.state::<App>().shell.lock().unwrap().replace(state.clone());
    if previous.as_ref() == Some(&state) {
        return;
    }
    let _ = window.set_background_color(Some(shell::background(&state.scheme)));
    if previous.is_none_or(|p| p.mode != state.mode || p.rail != state.rail) {
        shell::write_prefs(&data_dir(app), &Prefs { mode: state.mode, rail: state.rail });
    }
}

#[tauri::command]
fn badge(window: WebviewWindow, state: Badge) {
    if from_page(&window) && state.valid() {
        apply_badge(window.app_handle(), state);
    }
}

fn apply_badge(app: &AppHandle, badge: Badge) {
    if std::mem::replace(&mut *app.state::<App>().badge.lock().unwrap(), badge) == badge {
        return;
    }
    if let Some(w) = app.get_webview_window(MAIN) {
        #[cfg(target_os = "macos")]
        let _ = w.set_badge_label(badge.label());
        #[cfg(target_os = "linux")]
        let _ = w.set_badge_count((badge.count > 0).then_some(i64::from(badge.count)));
        #[cfg(windows)]
        let _ = (w, badge.label());
    }
    if let Some(tray) = app.tray_by_id(MAIN) {
        let _ = tray.set_tooltip(Some(badge.tooltip()));
    }
}

#[tauri::command]
fn title_drag(window: WebviewWindow) {
    if from_page(&window) {
        let _ = window.start_dragging();
    }
}

#[tauri::command]
fn title_dblclick(window: WebviewWindow) {
    if !from_page(&window) || window.is_fullscreen().unwrap_or(false) {
        return;
    }
    let _ = match window.is_maximized() {
        Ok(true) => window.unmaximize(),
        _ => window.maximize(),
    };
}

fn start_owned(app: &AppHandle) -> Result<(), server::StartError> {
    let st = app.state::<App>();
    let resources = app.path().resource_dir().unwrap_or_default();
    let runtime = server::Runtime {
        node: resources.join("node").join(if cfg!(windows) { "node.exe" } else { "node" }),
        server_root: resources.join("server"),
    };
    let home = server::home_dir();
    let login = st.login_path.lock().unwrap().clone();
    let store = st.store.lock().unwrap().clone();
    let launch = |port: u16, same_start: bool| {
        let (log, path) = server::open_log(&data_dir(app), same_start);
        *st.log_path.lock().unwrap() = path;
        let started = server::start(&runtime, port, login.as_deref(), &home, log, |h| *st.starting.lock().unwrap() = Some(h.clone()));
        *st.starting.lock().unwrap() = None;
        started
    };
    let port = server::choose_port();
    let handle = match launch(port, false) {
        Err(e) if e.port_busy && port == server::PREFERRED_PORT => {
            if let Some(winner) = server::find_running(&store) {
                *st.url.lock().unwrap() = Url::parse(&winner.url).ok();
                *st.owned.lock().unwrap() = None;
                return Ok(());
            }
            launch(0, true)?
        }
        other => other?,
    };
    *st.url.lock().unwrap() = Url::parse(&handle.url.lock().unwrap()).ok();
    *st.owned.lock().unwrap() = Some(handle.clone());
    let app = app.clone();
    std::thread::spawn(move || watch(app, handle));
    Ok(())
}

fn watch(app: AppHandle, handle: Arc<Handle>) {
    let code = loop {
        if let Some(code) = handle.exit_code() {
            break code;
        }
        std::thread::sleep(Duration::from_millis(500));
    };
    if app.state::<App>().quitting.load(Ordering::SeqCst) || handle.stopping.load(Ordering::SeqCst) {
        return;
    }
    let on_main = app.clone();
    let _ = app.run_on_main_thread(move || apply_badge(&on_main, Badge::default()));
    let restart = app
        .dialog()
        .message(format!("The Worca server stopped ({code})."))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Restart".into(), "Quit".into()))
        .blocking_show();
    if !restart {
        app.exit(0);
        return;
    }
    match start_owned(&app) {
        Ok(()) => {
            let on_main = app.clone();
            let _ = app.run_on_main_thread(move || {
                let _ = build_tray_menu(&on_main);
                let url = on_main.state::<App>().url.lock().unwrap().clone();
                if let (Some(w), Some(url)) = (on_main.get_webview_window(MAIN), url) {
                    let _ = w.navigate(url);
                }
            });
        }
        Err(e) => report_start_failure(&app, e),
    }
}

fn report_start_failure(app: &AppHandle, e: server::StartError) {
    let st = app.state::<App>();
    if st.quitting.load(Ordering::SeqCst) {
        return;
    }
    let lines: Vec<&str> = e.stderr_tail.lines().filter(|l| !l.trim().is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(20)..].join("\n");
    let log = st.log_path.lock().unwrap().display().to_string();
    eprintln!("worca desktop: start failed: {}\n{tail}", e.message);
    app.dialog().message(format!("{}\n\n{tail}\n\nLog: {log}", e.message)).title("Worca could not start").kind(MessageDialogKind::Error).blocking_show();
    app.exit(1);
}

fn boot(app: AppHandle) {
    let st = app.state::<App>();
    let home = server::home_dir();
    *st.login_path.lock().unwrap() = server::login_path(&home);
    let store = server::store_dir(&home);
    *st.store.lock().unwrap() = store.clone();
    match server::find_running(&store) {
        Some(found) => *st.url.lock().unwrap() = Url::parse(&found.url).ok(),
        None => {
            if let Err(e) = start_owned(&app) {
                report_start_failure(&app, e);
                return;
            }
        }
    }
    if st.quitting.load(Ordering::SeqCst) {
        return;
    }
    let on_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Err(e) = create_window(&on_main).and_then(|()| create_tray(&on_main)) {
            eprintln!("worca desktop: the window failed: {e}");
            on_main.exit(1);
        }
    });
}

fn open_outside(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    let st = app.state::<App>();
    let Some(url) = st.url.lock().unwrap().clone() else { return Err(tauri::Error::WindowNotFound) };
    let prefs = shell::read_prefs(&data_dir(app));
    let css = (st.owned.lock().unwrap().is_none() && CHROME != "native")
        .then(|| app.path().resource_dir().ok())
        .flatten()
        .and_then(|r| std::fs::read_to_string(r.join("server/ui/public/shell/desktop-shell.css")).ok());

    let (nav, popup, perm) = (app.clone(), app.clone(), app.clone());
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .title("Worca")
        .inner_size(1280.0, 860.0)
        .min_inner_size(900.0, 600.0)
        .visible(false)
        .disable_drag_drop_handler()
        .initialization_script(shell::init_script(CHROME, css.as_deref()))
        .on_navigation(move |url| {
            if is_app_page(&nav, url) || matches!(url.scheme(), "about" | "blob" | "data") {
                return true;
            }
            open_outside(&nav, url);
            false
        })
        .on_new_window(move |url, _| {
            if is_app_page(&popup, &url) {
                return NewWindowResponse::Allow;
            }
            open_outside(&popup, &url);
            NewWindowResponse::Deny
        })
        .on_permission_request(move |webview, kind| match kind {
            PermissionKind::Microphone if webview.url().is_ok_and(|u| is_app_page(&perm, &u)) => PermissionResponse::Allow,
            _ => PermissionResponse::Deny,
        })
        .on_download(|_, event| {
            if let DownloadEvent::Requested { destination, .. } = event {
                *destination = free_name(destination);
            }
            true
        });
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .accept_first_mouse(true)
        .traffic_light_position(if prefs.rail { tauri::LogicalPosition::new(4.0, 9.0) } else { tauri::LogicalPosition::new(18.0, 17.0) });
    let window = builder.build()?;
    let dark = window.theme().is_ok_and(|t| t == Theme::Dark);
    let _ = window.set_background_color(Some(shell::background(&shell::scheme_of(prefs.mode, dark))));
    let w = window.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } if !w.state::<App>().quitting.load(Ordering::SeqCst) => {
            api.prevent_close();
            let _ = w.hide();
        }
        WindowEvent::Resized(_) => {
            let on = w.is_fullscreen().unwrap_or(false);
            let _ = w.eval(format!("window.__worcaShell&&window.__worcaShell('worca:shell-fullscreen',{on})"));
        }
        _ => {}
    });
    let hidden = std::env::args().any(|a| a == "--hidden") && !st.show_when_ready.load(Ordering::SeqCst);
    if !hidden {
        window.show()?;
        window.set_focus()?;
    }
    Ok(())
}

fn free_name(path: &std::path::Path) -> PathBuf {
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (0..)
        .map(|n| if n == 0 { path.to_path_buf() } else { path.with_file_name(format!("{stem} ({n}){ext}")) })
        .find(|p| !p.exists())
        .unwrap_or_else(|| path.to_path_buf())
}

fn tray_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let owned = app.state::<App>().owned.lock().unwrap().is_some();
    let menu = Menu::new(app)?;
    menu.append(&MenuItem::with_id(app, "open", "Open Worca", true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    if !cfg!(target_os = "linux") {
        let on = app.autolaunch().is_enabled().unwrap_or(false);
        menu.append(&CheckMenuItem::with_id(app, "login", "Launch at login", true, on, None::<&str>)?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, "quit", if owned { "Quit Worca (stops the Worca server)" } else { "Quit Worca" }, true, None::<&str>)?)?;
    Ok(menu)
}

fn build_tray_menu(app: &AppHandle) -> tauri::Result<()> {
    match app.tray_by_id(MAIN) {
        Some(tray) => tray.set_menu(Some(tray_menu(app)?)),
        None => Ok(()),
    }
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    let icon = if cfg!(target_os = "macos") {
        tauri::include_image!("../desktop/assets/trayTemplate@2x.png")
    } else {
        tauri::include_image!("../desktop/assets/tray-white@2x.png")
    };
    let tray = TrayIconBuilder::with_id(MAIN);
    let tray = if cfg!(target_os = "macos") { tray.icon_templated(icon) } else { tray.icon(icon) };
    tray.tooltip("Worca").menu(&tray_menu(app)?).build(app)?;
    Ok(())
}

fn app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let sep = || PredefinedMenuItem::separator(app);
    let about = AboutMetadata { name: Some("Worca".into()), version: Some(app.package_info().version.to_string()), ..Default::default() };
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "Worca",
                true,
                &[
                    &PredefinedMenuItem::about(app, Some("About Worca"), Some(about))?,
                    &sep()?,
                    &PredefinedMenuItem::services(app, None)?,
                    &sep()?,
                    &PredefinedMenuItem::hide(app, Some("Hide Worca"))?,
                    &PredefinedMenuItem::hide_others(app, None)?,
                    &PredefinedMenuItem::show_all(app, None)?,
                    &sep()?,
                    &MenuItem::with_id(app, "quit", "Quit Worca", true, Some("CmdOrCtrl+Q"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &sep()?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "View",
                true,
                &[
                    &MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?,
                    &sep()?,
                    &MenuItem::with_id(app, "zoom-reset", "Actual Size", true, Some("CmdOrCtrl+0"))?,
                    &MenuItem::with_id(app, "zoom-in", "Zoom In", true, Some("CmdOrCtrl+="))?,
                    &MenuItem::with_id(app, "zoom-out", "Zoom Out", true, Some("CmdOrCtrl+-"))?,
                    &sep()?,
                    &PredefinedMenuItem::fullscreen(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[&PredefinedMenuItem::minimize(app, None)?, &PredefinedMenuItem::close_window(app, None)?, &sep()?, &PredefinedMenuItem::bring_all_to_front(app, None)?],
            )?,
        ],
    )
}

fn zoom(app: &AppHandle, step: Option<f64>) {
    let st = app.state::<App>();
    let mut level = st.zoom.lock().unwrap();
    *level = step.map_or(0.0, |s| (*level + s).clamp(-4.0, 6.0));
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.set_zoom(1.2_f64.powf(*level));
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => show_window(app),
        "quit" => app.exit(0),
        "login" => {
            let auto = app.autolaunch();
            let _ = if auto.is_enabled().unwrap_or(false) { auto.disable() } else { auto.enable() };
            let _ = build_tray_menu(app);
        }
        "reload" => {
            if let Some(w) = app.get_webview_window(MAIN) {
                let _ = w.reload();
            }
        }
        "zoom-reset" => zoom(app, None),
        "zoom-in" => zoom(app, Some(0.5)),
        "zoom-out" => zoom(app, Some(-0.5)),
        _ => {}
    }
}

fn stop_servers(app: &AppHandle) {
    let st = app.state::<App>();
    if st.stopped.swap(true, Ordering::SeqCst) {
        return;
    }
    let store = st.store.lock().unwrap().clone();
    let handles = [st.starting.lock().unwrap().take(), st.owned.lock().unwrap().take()];
    for handle in handles.into_iter().flatten() {
        handle.stop(Some(&store));
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_window(app)))
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--hidden"])))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(App::default())
        .invoke_handler(tauri::generate_handler![shell_state, badge, title_dblclick, title_drag])
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .setup(|app| {
            let handle = app.handle().clone();
            if cfg!(target_os = "macos") {
                app.set_menu(app_menu(&handle)?)?;
            }
            std::thread::spawn(move || boot(handle));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("worca desktop");
    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, .. } => {
            let st = app.state::<App>();
            st.quitting.store(true, Ordering::SeqCst);
            let running = st.owned.lock().unwrap().is_some() || st.starting.lock().unwrap().is_some();
            if running && !st.stopped.load(Ordering::SeqCst) {
                api.prevent_exit();
                let app = app.clone();
                std::thread::spawn(move || {
                    stop_servers(&app);
                    app.exit(0);
                });
            }
        }
        RunEvent::Exit => {
            app.state::<App>().quitting.store(true, Ordering::SeqCst);
            stop_servers(app);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_window(app),
        _ => {}
    });
}
