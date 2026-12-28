// コンソールの窓を出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod elevate;

use commands::App;
use netkit_core::{comm::Comm, monitor::Monitor, os, store::Store};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{Emitter, Manager, WindowEvent};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if elevate::run(&args) {
        return;
    }
    // 管理者として開き直したとき。別の管理者で許可しても、同じ台帳を開く
    let mut kept = None;
    if let [_, kind, pid, dir] = args.as_slice()
        && kind == "--restarted"
    {
        os::wait_for_exit(pid.parse().unwrap_or(0));
        kept = Some(PathBuf::from(dir));
    }

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let dir = match kept {
                Some(d) => d,
                None => app.path().app_local_data_dir()?,
            };
            let store = Arc::new(Store::open(&dir.join("net-kit.db"))?);
            // 保存先を確保してから、前回のキャプチャの残りを消す
            let _ = std::fs::remove_dir_all(dir.join("captures"));
            let handle = app.handle().clone();
            let h = handle.clone();
            let monitor = tauri::async_runtime::block_on(async { Monitor::start(store.clone(), Arc::new(move |e| { let _ = h.emit("monitor", e); })) })?;
            let comm = Comm::new(Arc::new(move |e| { let _ = handle.emit("comm", e); }));
            let watch = monitor.clone();
            std::thread::spawn(move || {
                let mut on = false;
                loop {
                    let now = watch.running() > 0;
                    if now != on {
                        os::keep_awake(now);
                        on = now;
                    }
                    std::thread::sleep(Duration::from_secs(2));
                }
            });
            app.manage(App { store, monitor, comm, dir, runs: Mutex::new(HashMap::new()), captures: Mutex::new(HashMap::new()) });
            Ok(())
        })
        .on_window_event(|w, e| {
            if let WindowEvent::CloseRequested { api, .. } = e
                && w.state::<App>().busy()
            {
                // 動いているものがあるときは、画面で確かめてから終える
                api.prevent_close();
                let _ = w.emit("close-asked", ());
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info, commands::restart_as_admin, commands::quit, commands::nics,
            commands::ledger_load, commands::ledger_save, commands::csv_open, commands::csv_save,
            commands::ip_apply, commands::ip_changes, commands::profiles, commands::profile_save, commands::profile_remove,
            commands::parse_targets, commands::parse_ports, commands::ping, commands::ports, commands::arp, commands::run_stop,
            commands::vendors, commands::monitor_states, commands::monitor_save, commands::monitor_remove, commands::monitor_buckets, commands::monitor_outages,
            commands::capture_start, commands::capture_stop, commands::capture_close, commands::capture_status, commands::capture_page, commands::capture_detail, commands::capture_export,
            commands::comm_open, commands::comm_send, commands::comm_close,
        ])
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|app, e| {
            if let tauri::RunEvent::Exit = e
                && let Some(s) = app.try_state::<App>()
            {
                s.end();
            }
        }),
        Err(e) => fail(&e.to_string()),
    }
}

/// 画面を出せないまま終わるときは、理由を窓で伝える
fn fail(message: &str) {
    os::message_box("Net-Kit を起動できません", message);
    std::process::exit(1);
}
