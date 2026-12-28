//! Net-Kit のネイティブ画面。
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod app;
mod backend;
mod benchmark;
mod comm_events;
mod device;
mod network;
#[cfg(feature = "review")]
mod review;
mod tokens;
mod tools;
mod ui;

#[path = "../../src-tauri/src/elevate.rs"]
mod elevate;

use app::NetKit;
use backend::Backend;
use gpui::{App, AppContext, Bounds, QuitMode, WindowBounds, WindowOptions, px, size};
use gpui_component::Root;
use netkit_core::os;
use std::path::PathBuf;

fn main() {
    if let Err(error) = run() {
        os::message_box("Net-Kit を起動できません", &error.to_string());
        std::process::exit(1);
    }
}

fn run() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().collect();
    if elevate::run(&args) {
        return Ok(());
    }
    let mut data_dir = None;
    let mut fixture = None;
    match args.as_slice() {
        [_, option, pid, directory] if option == "--restarted" => {
            os::wait_for_exit(pid.parse()?);
            data_dir = Some(PathBuf::from(directory));
        }
        [_, option, path] if option == "--data-dir" => data_dir = Some(PathBuf::from(path)),
        [_, option, path] if option == "--benchmark-fixture" => {
            fixture = Some(serde_json::from_slice(&std::fs::read(path)?)?);
        }
        #[cfg(feature = "review")]
        [_, option] if option == "--review" => fixture = Some(review::ledger()),
        [_] => {}
        _ => return Err("使い方: net-kit-gpui [--data-dir 保存先]".into()),
    }
    let (backend, initial) = Backend::open(data_dir, fixture)?;
    gpui_platform::application()
        .with_quit_mode(QuitMode::LastWindowClosed)
        .run(move |cx: &mut App| {
            gpui_component::init(cx);
            ui::set_theme(false, None, cx);
            let mut bounds = Bounds::centered(None, size(px(1280.), px(800.)), cx);
            if cfg!(feature = "review") {
                bounds.origin = Default::default();
            }
            let options = WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(960.), px(640.))),
                ..Default::default()
            };
            cx.spawn(async move |cx| {
                let opened = cx.update(|cx| {
                    cx.open_window(options, move |window, cx| {
                        window.set_window_title("Net-Kit");
                        let view = cx.new(|cx| NetKit::new(backend, initial, window, cx));
                        cx.new(|cx| Root::new(view, window, cx))
                    })
                });
                if let Err(error) = opened.await {
                    os::message_box("Net-Kit を起動できません", &error.to_string());
                    cx.update(|cx| cx.quit());
                }
            })
            .detach();
        });
    Ok(())
}
