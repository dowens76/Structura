use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
#[cfg(not(target_os = "macos"))]
use tauri::menu::PredefinedMenuItem;
use tauri::menu::{Menu, MenuItem, HELP_SUBMENU_ID};
use tauri::{AppHandle, Manager};
use tauri_plugin_shell::ShellExt;
use tauri_plugin_shell::process::CommandChild;

/// Managed state holding the Node.js sidecar handle so we can kill it on exit.
struct NodeProcess(Mutex<Option<CommandChild>>);

// ── Helper: find a TCP port ───────────────────────────────────────────────────

/// Try the preferred port first so the URL is predictable (http://localhost:3737).
/// Falls back to any OS-assigned free port if 3737 is already in use.
fn find_preferred_port(preferred: u16) -> u16 {
    if TcpListener::bind(format!("127.0.0.1:{preferred}")).is_ok() {
        preferred
    } else {
        let listener = TcpListener::bind("127.0.0.1:0").expect("Failed to bind to a port");
        listener.local_addr().unwrap().port()
    }
}

// ── Tauri command: open print dialog ─────────────────────────────────────────
//
// window.print() is ignored by WKWebView on macOS.  This command calls the
// native print API on the main window instead.

#[tauri::command]
async fn print_page(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("main") {
        window.print().map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ── Tauri command: capture current viewport as PNG ───────────────────────────
//
// Called from the ExportLayout PNG path as part of a scroll-and-stitch
// pipeline.  Uses WKWebView's native takeSnapshot() API — the same full HTML
// renderer used to display the page — so custom fonts (Ezra SIL, Gentium Plus),
// BiDi text shaping, and SVG overlays all render exactly as seen on screen.
// JavaScript scrolls through the content in viewport-sized strips and composites
// the base64 PNG strips onto a single canvas to reconstruct the full page.
//
// macOS implementation: dispatches to the main thread via with_webview(), calls
// WKWebView.takeSnapshotWithConfiguration(_:completionHandler:), converts the
// returned NSImage to PNG bytes via NSBitmapImageRep, and pipes the result back
// to the command thread through an mpsc channel.

#[cfg(target_os = "macos")]
#[tauri::command]
async fn capture_viewport_png(app: AppHandle) -> Result<String, String> {
    use base64::Engine;
    use std::sync::mpsc;

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "No main window".to_string())?;

    let (tx, rx) = mpsc::channel::<Result<Vec<u8>, String>>();

    // with_webview dispatches the closure to the main thread asynchronously
    // and returns immediately.  We block below on rx.recv_timeout() until the
    // takeSnapshot completion handler fires and sends its result.
    window
        .with_webview(move |webview| {
            use block2::RcBlock;
            use objc2::runtime::AnyObject;
            use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
            use objc2_foundation::{NSDictionary, NSError, NSString};
            use objc2_web_kit::WKWebView;

            // Build the completion handler block.
            // WKWebView calls it on the main thread once the snapshot is ready.
            let completion = RcBlock::new(
                move |ns_image: *mut NSImage, _error: *mut NSError| {
                    let result: Result<Vec<u8>, String> = (|| unsafe {
                        // nil image means the snapshot failed
                        let image = ns_image
                            .as_ref()
                            .ok_or_else(|| "takeSnapshot: NSImage is nil".to_string())?;

                        // NSImage → TIFF bytes (lossless intermediate)
                        let tiff = image
                            .TIFFRepresentation()
                            .ok_or_else(|| "TIFFRepresentation returned nil".to_string())?;

                        // TIFF bytes → NSBitmapImageRep (understands pixel data)
                        let bitmap = NSBitmapImageRep::imageRepWithData(&tiff)
                            .ok_or_else(|| "imageRepWithData returned nil".to_string())?;

                        // NSBitmapImageRep → PNG NSData
                        let props = NSDictionary::<NSString, AnyObject>::new();
                        let png_data = bitmap
                            .representationUsingType_properties(
                                NSBitmapImageFileType::PNG,
                                &props,
                            )
                            .ok_or_else(|| "PNG representation returned nil".to_string())?;

                        Ok(png_data.as_bytes_unchecked().to_vec())
                    })();
                    let _ = tx.send(result);
                },
            );

            // Cast the opaque webview handle to WKWebView and fire the snapshot.
            // SAFETY: on macOS the inner pointer is always a WKWebView instance.
            unsafe {
                let wk: &WKWebView = &*webview.inner().cast::<WKWebView>();
                wk.takeSnapshotWithConfiguration_completionHandler(None, &*completion);
            }
        })
        .map_err(|e| format!("with_webview dispatch failed: {e}"))?;

    // Offload the blocking recv to a dedicated thread so we don't stall the
    // tokio worker.  with_webview already dispatched the snapshot work to the
    // main thread; we just need to wait for its completion handler to reply.
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(std::time::Duration::from_secs(15))
            .map_err(|e| format!("capture_viewport_png timed out: {e}"))
            .and_then(|r| r) // flatten Result<Result<...>>
            .map(|bytes| base64::engine::general_purpose::STANDARD.encode(&bytes))
    })
    .await
    .map_err(|e| format!("spawn_blocking join error: {e}"))?
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn capture_viewport_png(_app: AppHandle) -> Result<String, String> {
    Err("capture_viewport_png is only supported on macOS".to_string())
}

// ── Tauri command: native folder picker ───────────────────────────────────────

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path.map(|p| p.to_string()));
    });
    rx.recv().ok().flatten()
}

// ── Tauri command: native save-file dialog + write ────────────────────────────
//
// Called from the frontend export toolbar for PNG (and any future binary
// export formats).  The frontend passes a base64 data-URL; this command
// strips the header, decodes the bytes, shows the native save dialog, and
// writes the file to whatever path the user picked.  Returns `true` if the
// file was saved, `false` if the user cancelled.

#[tauri::command]
async fn save_file(
    app: AppHandle,
    filename: String,
    data_url: String,
    filter_name: String,
    ext: String,
) -> Result<bool, String> {
    use base64::Engine;
    use tauri_plugin_dialog::DialogExt;

    // Strip "data:<mime>;base64," prefix
    let b64 = data_url
        .split(',')
        .nth(1)
        .ok_or_else(|| "Invalid data URL: missing comma separator".to_string())?;

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("Base64 decode error: {e}"))?;

    // Show native save dialog
    let (tx, rx) = std::sync::mpsc::channel::<Option<String>>();
    app.dialog()
        .file()
        .set_file_name(&filename)
        .add_filter(&filter_name, &[ext.as_str()])
        .save_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });

    match rx.recv().ok().flatten() {
        Some(path) => {
            std::fs::write(&path, &bytes)
                .map_err(|e| format!("Failed to write {path}: {e}"))?;
            log::info!("Saved export file to {path}");
            Ok(true)
        }
        None => {
            log::info!("Save file dialog cancelled by user");
            Ok(false)
        }
    }
}

// ── Tauri command: list system font families ──────────────────────────────────
//
// WKWebView does not support the browser's Local Font Access API
// (window.queryLocalFonts), so the font-picker dialog falls back to this
// native command on macOS.  NSFontManager.availableFontFamilies() returns every
// installed font family in one call; the result is sorted and deduplicated
// before being returned to the frontend.

#[cfg(target_os = "macos")]
#[tauri::command]
async fn list_fonts(app: AppHandle) -> Result<Vec<String>, String> {
    use std::sync::mpsc;

    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "No main window".to_string())?;

    let (tx, rx) = mpsc::channel::<Vec<String>>();

    // NSFontManager must be called from the main thread.
    // with_webview() dispatches to the main thread — the same guarantee used
    // by capture_viewport_png.  We ignore the WKWebView parameter and just
    // use the dispatch as a way to safely obtain MainThreadMarker.
    window
        .with_webview(move |_webview| {
            use objc2::MainThreadMarker;
            use objc2_app_kit::NSFontManager;

            let families = if let Some(mtm) = MainThreadMarker::new() {
                let fm = NSFontManager::sharedFontManager(mtm);
                let arr = fm.availableFontFamilies();
                let mut v: Vec<String> = (0..arr.count())
                    .map(|i| arr.objectAtIndex(i).to_string())
                    .collect();
                v.sort_unstable();
                v.dedup();
                v
            } else {
                Vec::new()
            };
            let _ = tx.send(families);
        })
        .map_err(|e| format!("with_webview dispatch failed: {e}"))?;

    tauri::async_runtime::spawn_blocking(move || {
        rx.recv()
            .unwrap_or_default()
    })
    .await
    .map_err(|e| format!("list_fonts join error: {e}"))
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
async fn list_fonts(_app: AppHandle) -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

// ── First-run: copy user.db.template → appDataDir/user.db ───────────────────

fn ensure_user_db(app: &AppHandle) -> Result<PathBuf, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;
    std::fs::create_dir_all(&app_data)
        .map_err(|e| format!("Failed to create app data dir: {e}"))?;

    let user_db = app_data.join("user.db");
    if !user_db.exists() {
        let template = if cfg!(debug_assertions) {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("user.db.template")
        } else {
            app.path()
                .resource_dir()
                .map_err(|e| format!("Failed to resolve resource dir: {e}"))?
                .join("user.db.template")
        };
        if template.exists() {
            std::fs::copy(&template, &user_db)
                .map_err(|e| format!("Failed to copy user.db.template: {e}"))?;
            log::info!("First run: created user.db from template");
        } else {
            log::warn!("user.db.template not found — user.db will be created fresh by the app");
        }
    }
    Ok(user_db)
}

// ── Spawn Next.js sidecar ─────────────────────────────────────────────────────

/// When running from an MSIX package, the package's private LocalCache folder
/// (`%LOCALAPPDATA%\Packages\<family name>\LocalCache`), which Windows deletes
/// on uninstall. `None` when not packaged (the .exe install) or off Windows.
#[cfg(target_os = "windows")]
fn msix_local_cache_dir() -> Option<PathBuf> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentPackageFamilyName(length: *mut u32, name: *mut u16) -> i32;
    }
    // PACKAGE_FAMILY_NAME_MAX_LENGTH is 64; leave room for the terminator.
    let mut buf = [0u16; 128];
    let mut len = buf.len() as u32;
    // Returns APPMODEL_ERROR_NO_PACKAGE (15700) when not packaged.
    let rc = unsafe { GetCurrentPackageFamilyName(&mut len, buf.as_mut_ptr()) };
    if rc != 0 || len == 0 {
        return None;
    }
    let family = String::from_utf16_lossy(&buf[..(len as usize - 1).min(buf.len())]);
    let local_app_data = std::env::var_os("LOCALAPPDATA")?;
    Some(
        PathBuf::from(local_app_data)
            .join("Packages")
            .join(family)
            .join("LocalCache"),
    )
}

#[cfg(not(target_os = "windows"))]
fn msix_local_cache_dir() -> Option<PathBuf> {
    None
}

fn spawn_server(app: &AppHandle, port: u16) -> Result<CommandChild, String> {
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| format!("Failed to resolve resource dir: {e}"))?;

    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data dir: {e}"))?;

    // In debug mode, use the source tree directly (resources aren't reliably
    // synced to target/debug/ during `tauri dev`). In release, use the bundle.
    let server_dir = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join("server")
    } else {
        resource_dir.join("server")
    };

    // Texts and lexica are content packs, downloaded on demand (Manage
    // Content) rather than bundled. In release they live in the machine-local
    // app data folder: local, not roaming, because on Windows app_data_dir is
    // the roaming profile, the wrong place for up to ~300 MB. Under MSIX they
    // go in the package's own LocalCache folder, named explicitly rather than
    // relying on AppData write virtualization, which writes to the real
    // %LOCALAPPDATA%\com.structura.app when that folder already exists (e.g.
    // left by the .exe installer) and so leaves the content behind on
    // uninstall. LocalCache survives Store updates and is removed on
    // uninstall. App updates never touch it, so a removed text stays removed.
    //
    // In dev mode, read the project's data/ folder instead (through
    // STRUCTURA_RESOURCES_DIR, which leaves it read-only to the app) to avoid
    // triggering Tauri's file watcher with SQLite WAL changes in src-tauri/.
    let dev_data_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.join("data"));
    let content_dir = if cfg!(debug_assertions) {
        None
    } else {
        let base = match msix_local_cache_dir() {
            Some(dir) => dir,
            None => app
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("Failed to resolve app local data dir: {e}"))?,
        };
        let dir = base.join("content");
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Failed to create content dir: {e}"))?;
        Some(dir)
    };

    // The built-in Synoptic View seed JSON is bundled at resources/seed (see
    // tauri.conf.json's resources map). Debug mode reads the project's
    // data/seed directory.
    let seed_dir = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .map(|p| p.join("data").join("seed"))
            .unwrap_or_else(|| resource_dir.join("seed"))
    } else {
        resource_dir.join("seed")
    };

    log::info!("Spawning Next.js server on port {port}");
    log::info!("  server_dir:    {}", server_dir.display());
    match (&content_dir, &dev_data_dir) {
        (Some(dir), _) => log::info!("  content_dir:   {}", dir.display()),
        (None, Some(dir)) => log::info!("  dev data_dir:  {}", dir.display()),
        (None, None) => log::warn!("  no content dir resolved"),
    }
    log::info!("  seed_dir:      {}", seed_dir.display());
    log::info!("  app_data_dir:  {}", app_data_dir.display());

    let mut sidecar = app
        .shell()
        .sidecar("node")
        .map_err(|e| format!("Failed to create node sidecar: {e}"))?
        .args(["server.js"])
        .current_dir(&server_dir)
        .env("PORT", port.to_string())
        .env("HOSTNAME", "127.0.0.1")
        .env("NODE_ENV", "production");
    if let Some(dir) = &content_dir {
        sidecar = sidecar.env("STRUCTURA_CONTENT_DIR", dir.to_string_lossy().to_string());
    } else if let Some(dir) = &dev_data_dir {
        sidecar = sidecar.env("STRUCTURA_RESOURCES_DIR", dir.to_string_lossy().to_string());
    }
    let sidecar = sidecar
        .env("STRUCTURA_SEED_DIR", seed_dir.to_string_lossy().to_string())
        .env("STRUCTURA_USER_DATA_DIR", app_data_dir.to_string_lossy().to_string())
        // Disable Next.js telemetry — prevents writes to ~/.next/telemetry on startup.
        .env("NEXT_TELEMETRY_DISABLED", "1")
        // On Linux the AppImage runtime sets LD_LIBRARY_PATH to its bundled GTK/WebKit
        // libraries.  The Node.js sidecar inherits this and may pick up wrong/old
        // shared-library versions, causing it to crash before printing "Ready".
        // Clearing LD_LIBRARY_PATH forces the dynamic linker to use system libraries,
        // which is correct for a self-contained Node.js 24 binary.
        .env("LD_LIBRARY_PATH", "")
        ;

    let (mut rx, child) = sidecar.spawn().map_err(|e| format!("Failed to spawn node sidecar: {e}"))?;

    let app_handle = app.clone();
    let navigated = Arc::new(Mutex::new(false));

    // ── Kick off the webview-side reachability check ──────────────────────────
    // Navigation itself is driven by JS in frontend/index.html (fetch-polling
    // the port from inside the webview, then redirecting) rather than by
    // calling window.navigate() from here. A Rust-side TCP check only proves
    // the *host process* can reach the port — on some locked-down Windows
    // machines the webview process is blocked separately (firewall/proxy/
    // endpoint security), which would otherwise pass our check and then fail
    // as soon as we navigated, showing a bare "can't reach this page". Letting
    // the webview prove reachability itself closes that gap.
    if let Some(window) = app.get_webview_window("main") {
        // Self-retrying in case this eval races the page's own inline <script>
        // (which defines __structuraStartHealthCheck) instead of guarding with
        // a plain `&&`, which would silently no-op and strand the user on the
        // "Starting Structura…" placeholder forever.
        let _ = window.eval(format!(
            "(function poll(){{ if (window.__structuraStartHealthCheck) {{ window.__structuraStartHealthCheck({port}); }} else {{ setTimeout(poll, 50); }} }})()"
        ));
    }

    // ── TCP port-polling fallback ─────────────────────────────────────────────
    // On Linux the "Ready" message in stdout may never arrive if the server
    // crashes before printing it.  As a belt-and-suspenders check we also poll
    // the TCP port directly so we can detect (and report) a server that never
    // comes up at all. This no longer drives navigation — see above — it only
    // gates the startup-timeout dialog below.
    {
        let app_handle2  = app.clone();
        let navigated2   = navigated.clone();
        tauri::async_runtime::spawn(async move {
            use tokio::net::TcpStream;
            use tokio::time::{sleep, Duration};
            let addr = format!("127.0.0.1:{port}");
            // Poll every 500 ms for up to 60 seconds (120 attempts).
            for _ in 0u32..120 {
                sleep(Duration::from_millis(500)).await;
                if TcpStream::connect(&addr).await.is_ok() {
                    let mut nav = navigated2.lock().unwrap();
                    if !*nav {
                        *nav = true;
                        log::info!("Server TCP-ready");
                    }
                    return;
                }
            }
            // 60 seconds elapsed and the port never opened.
            let nav = navigated2.lock().unwrap();
            if !*nav {
                drop(nav);
                log::error!("Server did not become ready within 60 s");
                use tauri_plugin_dialog::DialogExt;
                app_handle2
                    .dialog()
                    .message("Structura's server did not start within 60 seconds.\n\nPlease try relaunching the app. If the problem persists, check the application logs for details.")
                    .title("Structura — Startup Timeout")
                    .show(|_| {});
            }
        });
    }

    // ── stdout / stderr watcher ───────────────────────────────────────────────
    // Collect recent stderr lines so we can include them in error messages.
    let stderr_buf: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

    {
        let app_handle   = app_handle.clone();
        let navigated    = navigated.clone();
        let stderr_buf   = stderr_buf.clone();

        tauri::async_runtime::spawn(async move {
            while let Some(event) = rx.recv().await {
                match event {
                    tauri_plugin_shell::process::CommandEvent::Stdout(line) => {
                        let text = String::from_utf8_lossy(&line);
                        log::info!("[node] {}", text.trim());
                        // Next.js standalone prints "✓ Ready in Nms" to stdout.
                        // Navigation itself is driven by the webview-side health
                        // check in frontend/index.html — this just marks that the
                        // server came up, so the startup-timeout dialog doesn't fire.
                        let mut nav = navigated.lock().unwrap();
                        if !*nav && (text.contains("Ready") || text.contains("Listening on") || text.contains("started server")) {
                            *nav = true;
                            log::info!("Server ready");
                        }
                    }
                    tauri_plugin_shell::process::CommandEvent::Stderr(line) => {
                        let text = String::from_utf8_lossy(&line);
                        log::warn!("[node stderr] {}", text.trim());
                        // Keep a rolling buffer of recent stderr for error dialogs.
                        {
                            let mut buf = stderr_buf.lock().unwrap();
                            buf.push(text.trim().to_string());
                            if buf.len() > 20 { buf.remove(0); }
                        }
                        // Next.js 16 may print "▲ Next.js ... Ready" to stderr.
                        let mut nav = navigated.lock().unwrap();
                        if !*nav && (text.contains("Ready") || text.contains("started server")) {
                            *nav = true;
                            log::info!("Server ready (stderr)");
                        }
                    }
                    tauri_plugin_shell::process::CommandEvent::Error(err) => {
                        log::error!("[node error] {err}");
                    }
                    tauri_plugin_shell::process::CommandEvent::Terminated(status) => {
                        log::error!("[node] Process terminated: {:?}", status);
                        // If the process died before we ever navigated, show an error
                        // dialog so the user isn't left staring at the loading screen.
                        let nav = navigated.lock().unwrap();
                        if !*nav {
                            drop(nav);
                            let recent_stderr = {
                                let buf = stderr_buf.lock().unwrap();
                                if buf.is_empty() {
                                    "(no output captured)".to_string()
                                } else {
                                    buf.join("\n")
                                }
                            };
                            let msg = format!(
                                "The Structura server process exited unexpectedly (status: {:?}).\n\nRecent output:\n{}\n\nPlease try relaunching the app.",
                                status, recent_stderr
                            );
                            use tauri_plugin_dialog::DialogExt;
                            app_handle
                                .dialog()
                                .message(msg)
                                .title("Structura — Server Crashed")
                                .show(|_| {});
                        }
                    }
                    _ => {}
                }
            }
        });
    }

    Ok(child)
}

// ── App entry point ───────────────────────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::default().level(log::LevelFilter::Info).build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .on_menu_event(|app, event| {
            if event.id() == "open_log_folder" {
                match app.path().app_log_dir() {
                    Ok(dir) => {
                        let _ = std::fs::create_dir_all(&dir);

                        // On macOS, app_log_dir() resolves to
                        // ~/Library/Logs/com.structura.app — and because that
                        // directory name ends in ".app", Finder/LaunchServices
                        // treat it as an application bundle rather than a
                        // plain folder. Plain `open <dir>` then tries to
                        // *launch* it as an app and fails with "the
                        // application cannot be opened because its
                        // executable is missing" instead of showing it in
                        // Finder. Revealing the log file inside it with
                        // `open -R` sidesteps that: it selects the file in a
                        // normal Finder window without trying to launch
                        // anything.
                        #[cfg(target_os = "macos")]
                        {
                            let log_file = dir.join(format!("{}.log", app.package_info().name));
                            let target = if log_file.exists() { log_file } else { dir };
                            if let Err(e) = app
                                .shell()
                                .command("open")
                                .args(["-R", &target.to_string_lossy()])
                                .spawn()
                            {
                                log::error!("Failed to reveal log folder: {e}");
                            }
                        }
                        #[cfg(not(target_os = "macos"))]
                        {
                            if let Err(e) = app.shell().open(dir.to_string_lossy().to_string(), None) {
                                log::error!("Failed to open log folder: {e}");
                            }
                        }
                    }
                    Err(e) => log::error!("Failed to resolve log folder: {e}"),
                }
            }
        })
        .setup(|app| {
            // Start from Tauri's default menu (app/File/Edit/View/Window/Help,
            // with "About Structura" in the app-name submenu on macOS) and add
            // an "Open Log Folder" item to its Help submenu, so the log file
            // is reachable even when the webview shows nothing but a bare
            // server error (e.g. the Node process fails before Next.js
            // renders any React content). Native window menus render
            // independently of whatever the webview is displaying.
            //
            // A previous version of this code replaced the whole menu bar
            // with a bare "Help" submenu, which on macOS also wiped out the
            // app-name submenu — taking "About Structura" (and with it the
            // only place to check the app's version number) along with it.
            {
                let handle = app.handle();
                let menu = Menu::default(handle)?;
                if let Some(help_menu) = menu.get(HELP_SUBMENU_ID).and_then(|i| i.as_submenu().cloned()) {
                    let open_logs = MenuItem::with_id(
                        handle,
                        "open_log_folder",
                        "Open Log Folder",
                        true,
                        None::<&str>,
                    )?;
                    #[cfg(not(target_os = "macos"))]
                    help_menu.append(&PredefinedMenuItem::separator(handle)?)?;
                    help_menu.append(&open_logs)?;
                }
                app.set_menu(menu)?;
            }

            // Ensure user.db exists (first-run copy from template)
            if let Err(e) = ensure_user_db(app.handle()) {
                log::error!("ensure_user_db failed: {e}");
            }

            // Find a port and spawn the Next.js sidecar.
            // Prefer 3737 so the URL is always http://localhost:3737 — predictable
            // for browser access and Reveal.js iframe embedding.
            let port = find_preferred_port(3737);
            match spawn_server(app.handle(), port) {
                Ok(child) => {
                    app.manage(NodeProcess(Mutex::new(Some(child))));
                }
                Err(e) => {
                    log::error!("spawn_server failed: {e}");
                    use tauri_plugin_dialog::DialogExt;
                    app.dialog()
                        .message(format!("Failed to start server:\n\n{e}"))
                        .title("Structura — Startup Error")
                        .show(|_| {});
                }
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![pick_folder, save_file, print_page, capture_viewport_png, list_fonts])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app_handle.try_state::<NodeProcess>() {
                    if let Ok(mut guard) = state.0.lock() {
                        if let Some(child) = guard.take() {
                            log::info!("Killing Node.js sidecar on exit");
                            let _ = child.kill();
                        }
                    }
                }
            }
        });
}
