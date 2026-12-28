//! ベンチマーク時にだけ、画面表示を待って経過時間を出力する。
use crate::app::{NetKit, Page};
use gpui::{Context, Window};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub fn run(window: &Window, cx: &Context<NetKit>) {
    let startup = frame(window);
    let executor = cx.background_executor().clone();
    cx.spawn_in(window, async move |view, cx| {
        let Ok(first) = startup.await else { return };
        println!("NETKIT_READY {}", first.1);
        let mut milliseconds = Vec::with_capacity(20);
        for index in 0..22 {
            executor.timer(Duration::from_millis(70)).await;
            let page = if index % 2 == 0 {
                Page::Mac
            } else {
                Page::Ledger
            };
            let start = Instant::now();
            let Ok(painted) = view.update_in(cx, |view, window, cx| {
                view.go(page, window, cx);
                frame(window)
            }) else {
                return;
            };
            let Ok((end, _)) = painted.await else { return };
            if index >= 2 {
                milliseconds.push(end.duration_since(start).as_secs_f64() * 1000.);
            }
        }
        if std::env::var_os("NETKIT_SMOKE_SCREENS").is_some() {
            for page in Page::all() {
                let Ok(painted) = view.update_in(cx, |view, window, cx| {
                    view.go(page, window, cx);
                    frame(window)
                }) else {
                    return;
                };
                if painted.await.is_err() {
                    return;
                }
                println!("NETKIT_SCREEN {}", page.title());
            }
        }
        println!("NETKIT_SWITCH {}", serde_json::json!(milliseconds));
        let _ = cx.update(|window, _| window.remove_window());
    })
    .detach();
}

fn frame(window: &Window) -> tokio::sync::oneshot::Receiver<(Instant, f64)> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window.on_next_frame(move |window, _| {
        // 次のフレームまで進めて、更新した画面に描画の機会を与える。
        window.on_next_frame(move |_, _| {
            let wall = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs_f64()
                * 1000.;
            let _ = send.send((Instant::now(), wall));
        });
    });
    receive
}
