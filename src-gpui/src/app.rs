//! 共通のナビゲーションとバックグラウンド処理。
use crate::{
    backend::{Backend, Initial},
    device::Devices,
    network::Network,
    tools::Tools,
    ui,
};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, input::InputState};
use netkit_core::{
    Error, Result,
    os::{self, Nic},
};
use std::{
    collections::HashMap,
    future::Future,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Page {
    Ledger,
    Monitor,
    Ping,
    Arp,
    Duplicate,
    Ports,
    Capture,
    Comm,
    Mac,
    Ip,
    Nic,
}

impl Page {
    const GROUPS: &'static [(&'static str, &'static [Self])] = &[
        ("台帳", &[Self::Ledger, Self::Monitor]),
        (
            "調査",
            &[
                Self::Ping,
                Self::Arp,
                Self::Duplicate,
                Self::Ports,
                Self::Capture,
                Self::Comm,
                Self::Mac,
            ],
        ),
        ("このPC", &[Self::Ip, Self::Nic]),
    ];

    pub fn all() -> impl Iterator<Item = Self> {
        Self::GROUPS
            .iter()
            .flat_map(|(_, pages)| pages.iter().copied())
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Ledger => "管理台帳",
            Self::Monitor => "常時監視",
            Self::Ping => "Ping",
            Self::Arp => "ARP探索",
            Self::Duplicate => "IP重複調査",
            Self::Ports => "ポート確認",
            Self::Capture => "パケットキャプチャ",
            Self::Comm => "通信テスト",
            Self::Mac => "MACアドレス検索",
            Self::Ip => "IP設定",
            Self::Nic => "ネットワーク情報",
        }
    }
}

#[derive(Default)]
pub struct Fields(HashMap<&'static str, Entity<InputState>>);

impl Fields {
    pub fn field(
        &mut self,
        key: &'static str,
        label: &'static str,
        default: &str,
        width: f32,
        window: &mut Window,
        cx: &mut App,
    ) -> Div {
        let input = self
            .0
            .entry(key)
            .or_insert_with(|| ui::input(default.to_owned(), window, cx));
        ui::field(label, input, width)
    }

    pub fn get(&self, key: &'static str, cx: &App) -> SharedString {
        self.0
            .get(key)
            .map(|input| input.read(cx).value())
            .unwrap_or_default()
    }

    pub fn set(
        &mut self,
        key: &'static str,
        value: impl Into<SharedString>,
        window: &mut Window,
        cx: &mut App,
    ) {
        let value = value.into();
        if let Some(input) = self.0.get(key) {
            input.update(cx, |input, cx| input.set_value(value, window, cx));
        } else {
            self.0.insert(key, ui::input(value, window, cx));
        }
    }

    pub fn focus(&self, key: &'static str, window: &mut Window, cx: &mut App) {
        if let Some(input) = self.0.get(key) {
            input.update(cx, |input, cx| input.focus(window, cx));
        }
    }

    pub fn number<T: std::str::FromStr>(
        &self,
        key: &'static str,
        name: &str,
        cx: &App,
    ) -> Result<T> {
        crate::device::normalized(&self.get(key, cx))
            .trim()
            .parse()
            .map_err(|_| Error::invalid(format!("{name}を確認してください")))
    }
}

#[derive(Clone)]
struct Notice {
    message: SharedString,
    error: bool,
}

pub struct NetKit {
    pub backend: Backend,
    pub page: Page,
    pub devices: Devices,
    pub network: Network,
    pub tools: Tools,
    pub nics: Vec<Nic>,
    pub nic: Option<String>,
    pub benchmark: bool,
    monitor_error: Arc<Mutex<Option<String>>>,
    notices: HashMap<Page, Notice>,
    dark: bool,
    picking_nic: bool,
    focus: FocusHandle,
    closing: bool,
}

impl NetKit {
    pub fn new(
        backend: Backend,
        initial: Initial,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let Initial {
            ledger,
            nics,
            nic_error,
            mut comm_events,
            benchmark,
            monitor_error,
        } = initial;
        let focus = cx.focus_handle();
        focus.focus(window, cx);
        let mut view = Self {
            backend,
            page: Page::Ledger,
            devices: Devices::new(ledger, window, cx),
            network: Network::default(),
            tools: Tools::default(),
            nic: preferred_nic(&nics),
            nics,
            benchmark,
            monitor_error,
            notices: HashMap::new(),
            dark: false,
            picking_nic: false,
            focus,
            closing: false,
        };
        if let Some(error) = nic_error {
            view.notices.insert(
                Page::Nic,
                Notice {
                    message: error.into(),
                    error: true,
                },
            );
        }
        let this = cx.entity().downgrade();
        window.on_window_should_close(cx, move |window, cx| {
            this.update(cx, |view, cx| view.confirm_close(window, cx))
                .unwrap_or(true)
        });
        if !benchmark {
            cx.spawn_in(window, async move |this, cx| {
                while let Some(event) = comm_events.recv().await {
                    if this
                        .update_in(cx, |view, _, cx| {
                            view.tools.receive(event);
                            for _ in 0..127 {
                                let Some(event) = comm_events.try_recv() else {
                                    break;
                                };
                                view.tools.receive(event);
                            }
                            view.tools.comm_omitted = comm_events.omitted();
                            if view.page == Page::Comm {
                                cx.notify();
                            }
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .detach();
            let executor = cx.background_executor().clone();
            cx.spawn_in(window, async move |this, cx| {
                let mut previous_awake = false;
                loop {
                    executor.timer(Duration::from_millis(500)).await;
                    if this
                        .update_in(cx, |view, window, cx| {
                            let awake = view.backend.monitor.running() > 0;
                            if awake != previous_awake {
                                os::keep_awake(awake);
                                previous_awake = awake;
                            }
                            if view.page == Page::Monitor {
                                cx.notify();
                            }
                            if view.page == Page::Capture {
                                view.refresh_capture(window, cx);
                            }
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            })
            .detach();
        }
        if benchmark {
            crate::benchmark::run(window, cx);
        }
        view
    }

    pub fn go(&mut self, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        self.page = page;
        self.picking_nic = false;
        match page {
            Page::Ip => self.load_profiles(window, cx),
            Page::Nic if !self.benchmark => self.refresh_nics(window, cx),
            Page::Capture => self.refresh_capture(window, cx),
            _ => {}
        }
        cx.notify();
    }

    pub fn nic_required(&self) -> Result<String> {
        self.nic
            .clone()
            .ok_or_else(|| Error::invalid("調査に使うNICを選んでください"))
    }

    pub fn status(
        &mut self,
        page: Page,
        message: impl Into<SharedString>,
        error: bool,
        cx: &mut Context<Self>,
    ) {
        self.notices.insert(
            page,
            Notice {
                message: message.into(),
                error,
            },
        );
        cx.notify();
    }

    pub fn error(&mut self, page: Page, error: Error, cx: &mut Context<Self>) {
        self.status(page, error.message, true, cx);
    }

    pub fn clear_status(&mut self, page: Page, cx: &mut Context<Self>) {
        self.notices.remove(&page);
        cx.notify();
    }

    pub fn background<T: Send + 'static>(
        &self,
        page: Page,
        window: &Window,
        cx: &Context<Self>,
        work: impl FnOnce() -> Result<T> + Send + 'static,
        done: impl FnOnce(&mut Self, Result<T>, &mut Window, &mut Context<Self>) + 'static,
    ) {
        self.complete(
            page,
            window,
            cx,
            self.backend.runtime.spawn_blocking(work),
            done,
        );
    }

    pub fn background_async<T: Send + 'static>(
        &self,
        page: Page,
        window: &Window,
        cx: &Context<Self>,
        work: impl Future<Output = Result<T>> + Send + 'static,
        done: impl FnOnce(&mut Self, Result<T>, &mut Window, &mut Context<Self>) + 'static,
    ) {
        self.complete(page, window, cx, self.backend.runtime.spawn(work), done);
    }

    fn complete<T: Send + 'static>(
        &self,
        page: Page,
        window: &Window,
        cx: &Context<Self>,
        task: tokio::task::JoinHandle<Result<T>>,
        done: impl FnOnce(&mut Self, Result<T>, &mut Window, &mut Context<Self>) + 'static,
    ) {
        cx.spawn_in(window, async move |this, cx| {
            let result = task
                .await
                .unwrap_or_else(|_| Err(Error::new("internal", "処理が途中で止まりました")));
            let _ = this.update_in(cx, |view, window, cx| {
                done(view, result, window, cx);
                if view.page == page {
                    cx.notify();
                }
            });
        })
        .detach();
    }

    pub fn save_file(
        &self,
        page: Page,
        name: &'static str,
        window: &Window,
        cx: &Context<Self>,
        write: impl FnOnce(PathBuf) -> Result<String> + Send + 'static,
    ) {
        let directory = std::env::current_dir().unwrap_or_default();
        let pick = cx.prompt_for_new_path(&directory, Some(name));
        cx.spawn_in(window, async move |this, cx| {
            let result = pick.await;
            let _ = this.update_in(cx, |view, window, cx| match result {
                Ok(Ok(Some(path))) => view.background(
                    page,
                    window,
                    cx,
                    move || write(path),
                    move |view, result, _, cx| match result {
                        Ok(message) => view.status(page, message, false, cx),
                        Err(error) => view.error(page, error, cx),
                    },
                ),
                Ok(Ok(None)) => {}
                _ => view.status(page, "ファイルの選択に失敗しました", true, cx),
            });
        })
        .detach();
    }

    fn confirm_close(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.devices.saving || self.network.applying || self.tools.starting_capture {
            self.status(
                self.page,
                "処理が終わってからウィンドウを閉じてください",
                true,
                cx,
            );
            return false;
        }
        let capture = self.tools.capture.as_ref().is_some_and(|s| {
            let status = s.status();
            status.running || status.packets > 0 && !self.tools.capture_saved
        });
        let running = capture
            || self.backend.monitor.running() > 0
            || self.backend.comm.running() > 0
            || self.network.has_runs();
        if !running {
            return true;
        }
        if self.closing {
            return false;
        }
        self.closing = true;
        let answer = window.prompt(
            PromptLevel::Warning,
            "Net-Kit を終了しますか？",
            Some("実行中の処理が止まり、保存していないキャプチャは消えます。"),
            &["キャンセル", "止めて終了"],
            cx,
        );
        cx.spawn_in(window, async move |this, cx| {
            let choice = answer.await;
            let _ = this.update_in(cx, |view, window, _| {
                view.closing = false;
                if matches!(choice, Ok(1)) {
                    window.remove_window();
                }
            });
        })
        .detach();
        false
    }

    pub fn replace_nics(&mut self, list: Vec<Nic>) {
        if !list.iter().any(|n| Some(&n.guid) == self.nic.as_ref()) {
            self.nic = preferred_nic(&list);
        }
        self.nics = list;
    }

    fn sidebar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let nic = self
            .nics
            .iter()
            .find(|n| Some(&n.guid) == self.nic.as_ref());
        let label = nic
            .map_or("NIC がありません", |n| n.name.as_str())
            .to_owned();
        let address = nic
            .and_then(|n| n.addresses.first())
            .map_or("—".to_owned(), |a| a.ip.to_string());
        div()
            .id("sidebar")
            .flex()
            .flex_col()
            .flex_none()
            .w(px(224.))
            .h_full()
            .overflow_y_scroll()
            .p_4()
            .gap_2()
            .bg(cx.theme().sidebar)
            .border_r_1()
            .border_color(cx.theme().border)
            .child(
                div()
                    .text_size(px(16.))
                    .font_weight(FontWeight::BOLD)
                    .child("Net-Kit"),
            )
            .child(
                div()
                    .text_color(cx.theme().muted_foreground)
                    .child("調査に使う NIC"),
            )
            .child(
                ui::control("nic-picker", label)
                    .w_full()
                    .on_click(cx.listener(|view, _, _, cx| {
                        view.picking_nic = !view.picking_nic;
                        cx.notify();
                    })),
            )
            .child(div().text_color(cx.theme().muted_foreground).child(address))
            .when(self.picking_nic, |nav| {
                nav.children(self.nics.iter().map(|nic| {
                    let guid = nic.guid.clone();
                    ui::control(format!("select-nic-{guid}"), nic.name.clone()).on_click(
                        cx.listener(move |view, _, _, cx| {
                            view.nic = Some(guid.clone());
                            view.picking_nic = false;
                            cx.notify();
                        }),
                    )
                }))
            })
            .children(Page::GROUPS.iter().map(|(name, pages)| {
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .pt_2()
                    .child(
                        div()
                            .px_2()
                            .text_color(cx.theme().muted_foreground)
                            .child(*name),
                    )
                    .children(pages.iter().copied().map(|page| {
                        // ui-original: 今の画面に選択色を使い、全行をクリックできるようにする。
                        let active = page == self.page;
                        let highlight = cx.theme().accent;
                        let hover = cx.theme().list_hover;
                        let row = div()
                            .id(page.title())
                            .flex()
                            .items_center()
                            .h(px(32.))
                            .px_2()
                            .rounded(px(4.))
                            .child(page.title())
                            .when(active, |row| {
                                row.bg(highlight).font_weight(FontWeight::BOLD)
                            })
                            .hover(move |row| row.bg(if active { highlight } else { hover }));
                        let open = ui::row_callback(cx, move |view, _, window, cx| {
                            view.go(page, window, cx)
                        });
                        ui::activate(row, highlight, move |window, cx| open(0, window, cx))
                    }))
            }))
    }
}

impl Render for NetKit {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let body = match self.page {
            Page::Ledger => self.ledger(window, cx),
            Page::Monitor => self.monitor(window, cx),
            Page::Ping | Page::Arp | Page::Duplicate | Page::Ports => self.scan_screen(window, cx),
            Page::Capture => self.capture_screen(window, cx),
            Page::Comm => self.comm_screen(window, cx),
            Page::Mac => self.mac_screen(window, cx),
            Page::Ip => self.ip_screen(window, cx),
            Page::Nic => self.nic_screen(cx),
        };
        let notice = self.notices.get(&self.page).cloned().or_else(|| {
            if self.page != Page::Monitor {
                return None;
            }
            self.monitor_error
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone()
                .map(|message| Notice {
                    message: message.into(),
                    error: true,
                })
        });
        div()
            .relative()
            .flex()
            .size_full()
            .track_focus(&self.focus)
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .font_family(cx.theme().font_family.clone())
            .text_size(px(14.))
            .child(self.sidebar(cx))
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w_0()
                    .min_h_0()
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .justify_between()
                            .h(px(48.))
                            .flex_none()
                            .px_6()
                            .border_b_1()
                            .border_color(cx.theme().border)
                            .child(
                                div()
                                    .text_size(px(16.))
                                    .font_weight(FontWeight::BOLD)
                                    .child(self.page.title()),
                            )
                            .child(
                                ui::control(
                                    "theme",
                                    if self.dark {
                                        "明るい配色"
                                    } else {
                                        "暗い配色"
                                    },
                                )
                                .on_click(cx.listener(
                                    |view, _, window, cx| {
                                        view.dark = !view.dark;
                                        ui::set_theme(view.dark, Some(window), cx);
                                        cx.notify();
                                    },
                                )),
                            ),
                    )
                    .child(
                        div()
                            .flex_1()
                            .min_h_0()
                            .flex()
                            .flex_col()
                            .p_6()
                            .gap_3()
                            .child(body)
                            .child(div().h(px(24.)).flex_none().truncate().when_some(
                                notice,
                                |row, notice| {
                                    let color = if notice.error {
                                        cx.theme().danger
                                    } else {
                                        cx.theme().muted_foreground
                                    };
                                    row.text_color(color).child(notice.message)
                                },
                            )),
                    ),
            )
    }
}

impl Drop for NetKit {
    fn drop(&mut self) {
        self.network.cancel_runs();
        if let Some(capture) = self.tools.capture.take() {
            capture.stop();
        }
        self.tools.end_comm(&self.backend.comm);
        self.backend.monitor.shutdown();
        os::keep_awake(false);
    }
}

fn preferred_nic(nics: &[Nic]) -> Option<String> {
    nics.iter()
        .find(|n| n.up && n.physical && !n.addresses.is_empty())
        .or_else(|| nics.iter().find(|n| n.up))
        .or_else(|| nics.first())
        .map(|n| n.guid.clone())
}
