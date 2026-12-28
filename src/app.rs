//! 共通のナビゲーションとバックグラウンド処理。
use crate::{
    backend::{Backend, Initial},
    device::Devices,
    network::Network,
    tokens,
    tools::Tools,
    ui,
};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, WindowExt, input::InputState, popover::Popover,
};
use netkit_core::{
    Error, Result,
    os::{self, Nic},
};
use std::{
    cell::Cell,
    collections::HashMap,
    future::Future,
    net::Ipv4Addr,
    ops::RangeInclusive,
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

    #[cfg(feature = "review")]
    pub fn all() -> impl Iterator<Item = Self> {
        Self::GROUPS
            .iter()
            .flat_map(|(_, pages)| pages.iter().copied())
    }

    /// 画面の審査で使う名前
    #[cfg(feature = "review")]
    pub fn id(self) -> &'static str {
        match self {
            Self::Ledger => "ledger",
            Self::Monitor => "monitor",
            Self::Ping => "ping",
            Self::Arp => "arp",
            Self::Duplicate => "duplicate",
            Self::Ports => "ports",
            Self::Capture => "capture",
            Self::Comm => "comm",
            Self::Mac => "mac",
            Self::Ip => "ip",
            Self::Nic => "nic",
        }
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
pub struct Fields(
    HashMap<&'static str, Entity<InputState>>,
    /// 直前に読み取れなかった欄
    Cell<Option<&'static str>>,
);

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
        self.field_if(key, label, default, width, true, window, cx)
    }

    #[expect(clippy::too_many_arguments)]
    pub fn field_if(
        &mut self,
        key: &'static str,
        label: &'static str,
        default: &str,
        width: f32,
        enabled: bool,
        window: &mut Window,
        cx: &mut App,
    ) -> Div {
        let input = self
            .0
            .entry(key)
            .or_insert_with(|| ui::input(default.to_owned(), window, cx));
        ui::field_if(label, input, width, enabled, cx)
    }

    pub fn entity(
        &mut self,
        key: &'static str,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<InputState> {
        self.0
            .entry(key)
            .or_insert_with(|| ui::input("", window, cx))
            .clone()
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

    pub fn values<const N: usize>(&self, keys: [&'static str; N], cx: &App) -> [String; N] {
        keys.map(|key| self.get(key, cx).to_string())
    }

    pub fn put<const N: usize>(
        &mut self,
        keys: [&'static str; N],
        values: [String; N],
        window: &mut Window,
        cx: &mut App,
    ) {
        for (key, value) in keys.into_iter().zip(values) {
            self.set(key, value, window, cx);
        }
    }

    /// 読み取れなかった欄へ移る
    pub fn focus_wrong(&self, window: &mut Window, cx: &mut App) {
        if let Some(key) = self.1.take() {
            self.focus(key, window, cx);
        }
    }

    pub fn wrong(&self, key: &'static str, message: impl Into<String>) -> Error {
        self.1.set(Some(key));
        Error::invalid(message)
    }

    pub fn ip(&self, key: &'static str, name: &str, cx: &App) -> Result<Ipv4Addr> {
        crate::device::normalized(&self.get(key, cx))
            .trim()
            .parse()
            .map_err(|_| self.wrong(key, format!("{name}は 192.168.1.10 の形で入力してください")))
    }

    /// 範囲の中の整数を読む。name には、欄の名前を書く
    pub fn number<T: TryFrom<u32>>(
        &self,
        key: &'static str,
        name: &str,
        range: RangeInclusive<u32>,
        unit: &str,
        cx: &App,
    ) -> Result<T> {
        crate::device::normalized(&self.get(key, cx))
            .trim()
            .parse()
            .ok()
            .filter(|value| range.contains(value))
            .and_then(|value| T::try_from(value).ok())
            .ok_or_else(|| {
                let (low, high) = (ui::grouped(*range.start()), ui::grouped(*range.end()));
                self.wrong(
                    key,
                    format!("{name}は {low}〜{high}{unit} の整数で入力してください"),
                )
            })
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
    pub sample: bool,
    monitor_error: Arc<Mutex<Option<String>>>,
    notices: HashMap<Page, Notice>,
    pub dark: bool,
    pub picking_nic: bool,
    pub picking_ip_nic: bool,
    pub focus: FocusHandle,
    /// IP設定を適用する前の確認の「キャンセル」
    pub ip_cancel: FocusHandle,
    pub(crate) closing: bool,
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
            sample,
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
            sample,
            monitor_error,
            notices: HashMap::new(),
            dark: false,
            picking_nic: false,
            picking_ip_nic: false,
            focus,
            ip_cancel: cx.focus_handle(),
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
        if !sample {
            cx.spawn_in(window, async move |this, cx| {
                while let Some(event) = comm_events.recv().await {
                    if this
                        .update_in(cx, |view, window, cx| {
                            view.tools.receive(event);
                            for _ in 0..127 {
                                let Some(event) = comm_events.try_recv() else {
                                    break;
                                };
                                view.tools.receive(event);
                            }
                            view.tools.comm_omitted = comm_events.omitted();
                            view.forget_peer(window, cx);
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
                let mut watched = (Vec::new(), 0);
                loop {
                    executor.timer(Duration::from_millis(500)).await;
                    if this
                        .update_in(cx, |view, window, cx| {
                            let awake = view.backend.monitor.running() > 0;
                            if awake != previous_awake {
                                os::keep_awake(awake);
                                previous_awake = awake;
                            }
                            view.network.states = view.backend.monitor.states();
                            if view.page == Page::Monitor {
                                // 通信断と復旧、1分ごとの記録を、開いたままの画面にも出す
                                let now = (view.network.changes(), netkit_core::now_ms() / 60_000);
                                if watched != now {
                                    watched = now;
                                    view.load_watch_history(window, cx);
                                }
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
        #[cfg(feature = "review")]
        if sample {
            crate::review::run(window, cx);
        }
        view
    }

    pub fn go(&mut self, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        self.page = page;
        self.picking_nic = false;
        self.picking_ip_nic = false;
        self.network.picking_targets = false;
        self.tools.picking_peer = false;
        match page {
            Page::Ip => {
                self.load_profiles(window, cx);
                self.start_ip_form(window, cx);
                if !self.sample {
                    self.refresh_nics(false, window, cx);
                }
            }
            Page::Nic if !self.sample => self.refresh_nics(false, window, cx),
            Page::Capture => self.refresh_capture(window, cx),
            Page::Monitor => self.network.held.clear(),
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

    pub fn has_drafts(&self, cx: &App) -> bool {
        self.devices.has_draft(cx) || self.has_network_drafts(cx)
    }

    fn confirm_close(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.closing || window.has_active_dialog(cx) {
            return false;
        }
        if self.devices.saving || self.network.busy() || self.tools.starting_capture {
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
        let drafts = self.has_drafts(cx);
        if !running && !drafts {
            return true;
        }
        let message = match (running, drafts) {
            (true, true) => "実行中の処理が止まり、保存していない入力とキャプチャは消えます。",
            (true, false) => "実行中の処理が止まり、保存していないキャプチャは消えます。",
            _ => "保存していない入力は消えます。",
        };
        self.closing = true;
        let answer = window.prompt(
            PromptLevel::Warning,
            "Net-Kit を終了しますか？",
            Some(message),
            &["キャンセル", "終了"],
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

    pub fn nic_picker(
        &self,
        in_ip: bool,
        label: String,
        cx: &mut Context<Self>,
    ) -> impl IntoElement + use<> {
        let open = if in_ip {
            self.picking_ip_nic
        } else {
            self.picking_nic
        };
        let entity = cx.entity();
        let (accent, ring) = (cx.theme().accent, cx.theme().ring);
        let nics = self
            .nics
            .iter()
            .map(|nic| {
                let address = if nic.up {
                    nic.addresses
                        .first()
                        .map_or("IPアドレスなし".into(), |a| a.ip.to_string())
                } else {
                    "切断中".into()
                };
                let label = format!("{}　{address}", nic.name);
                (
                    nic.guid.clone(),
                    label,
                    Some(&nic.guid) == self.nic.as_ref(),
                )
            })
            .collect::<Vec<_>>();
        Popover::new(if in_ip {
            "ip-nic-popover"
        } else {
            "nic-popover"
        })
        .open(open)
        .on_open_change(cx.listener(move |view, open, _, cx| {
            if in_ip {
                view.picking_ip_nic = *open;
            } else {
                view.picking_nic = *open;
            }
            cx.notify();
        }))
        .trigger_style(StyleRefinement::default().w_full())
        .trigger(
            ui::control("nic-picker", label)
                .w_full()
                .when(open, |button| button.bg(accent).border_color(ring)),
        )
        .content(move |_, _, _| {
            let list = nics.iter().map(|(guid, label, selected)| {
                let (guid, entity) = (guid.clone(), entity.clone());
                // 選ぶ一覧の見た目を、宛先や送り先の一覧とそろえる
                ui::control(format!("select-nic-{guid}"), "")
                    .accessibility_label(label.clone())
                    .selected(*selected)
                    .when(*selected, |button| button.bg(accent).border_color(ring))
                    .child(
                        div()
                            .flex()
                            .justify_between()
                            .gap_4()
                            .w_full()
                            .child(label.clone())
                            .when(*selected, |row| row.child("選択中")),
                    )
                    .on_click(move |_, window, cx| {
                        entity.update(cx, |view, cx| {
                            view.nic = Some(guid.clone());
                            view.picking_nic = false;
                            view.picking_ip_nic = false;
                            view.start_ip_form(window, cx);
                            cx.notify();
                        });
                    })
            });
            div()
                .flex()
                .flex_col()
                .gap_1()
                .when(nics.is_empty(), |menu| {
                    menu.child("このPCにNICが見つかりません")
                })
                .children(list)
        })
    }

    /// 開いている詳細を閉じ、入力途中の値を捨てる
    fn close_pane(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match self.page {
            Page::Ledger => self.devices.discard(),
            Page::Monitor => self.network.discard_watch(),
            Page::Capture => self.close_packet_detail(),
            Page::Comm => self.tools.open_log = None,
            Page::Ip => self.reset_ip_form(window, cx),
            Page::Nic => self.network.open_nic = None,
            page => {
                if let Some(scan) = self.network.scans.get_mut(&page) {
                    scan.selected = None;
                }
            }
        }
        if matches!(self.page, Page::Ledger | Page::Monitor) {
            self.clear_status(self.page, cx);
        }
        ui::focus_table(window, cx);
        cx.notify();
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let stroke = &event.keystroke;
        let back = match stroke.key.as_str() {
            "escape" => return self.close_pane(window, cx),
            "z" if stroke.modifiers.control => !stroke.modifiers.shift,
            "y" if stroke.modifiers.control => false,
            _ => return,
        };
        match self.page {
            Page::Ledger => self.step_ledger(back, window, cx),
            Page::Monitor => self.step_watch(back, window, cx),
            Page::Ip => self.step_profile(back, window, cx),
            _ => {}
        }
    }

    fn sidebar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let nic = self
            .nics
            .iter()
            .find(|n| Some(&n.guid) == self.nic.as_ref());
        let label = nic
            .map_or("NICがありません", |n| n.name.as_str())
            .to_owned();
        let address = match nic {
            Some(nic) if !nic.up => "切断中".into(),
            Some(nic) => nic
                .addresses
                .first()
                .map_or("IPアドレスなし".into(), |a| a.ip.to_string()),
            None => String::new(),
        };
        div()
            .id("sidebar")
            .flex()
            .flex_col()
            .flex_none()
            .w(px(tokens::WIDTH_NAV))
            .h_full()
            .overflow_y_scroll()
            .p_4()
            .gap_2()
            .bg(cx.theme().sidebar)
            .border_r_1()
            .border_color(cx.theme().border)
            .child(
                div()
                    .text_size(px(tokens::TEXT_HEADING))
                    .font_weight(FontWeight::BOLD)
                    .child("Net-Kit"),
            )
            .child(
                div()
                    .text_color(cx.theme().muted_foreground)
                    .child("調査に使うNIC"),
            )
            .child(self.nic_picker(false, label, cx))
            .child(div().text_color(cx.theme().muted_foreground).child(address))
            .when(cfg!(any(windows, feature = "review")), |sidebar| {
                let admin = netkit_core::os::is_admin();
                sidebar.child(
                    ui::control(
                        "admin-restart",
                        if admin {
                            "管理者で実行中"
                        } else {
                            "管理者として起動"
                        },
                    )
                    .disabled(admin)
                    .on_click(cx.listener(|app, _, window, cx| app.restart_elevated(window, cx))),
                )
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
                            .h(px(tokens::HEIGHT_CONTROL))
                            .px_2()
                            .rounded(px(tokens::SPACING_1))
                            .child(page.title())
                            .when(active, |row| {
                                row.bg(highlight).font_weight(FontWeight::BOLD)
                            })
                            .hover(move |row| row.bg(if active { highlight } else { hover }));
                        let open = ui::row_callback(cx, move |view, _, window, cx| {
                            view.go(page, window, cx)
                        });
                        ui::activate(row, page.title(), cx.theme().ring, move |window, cx| {
                            open(0, window, cx)
                        })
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
            Page::Nic => self.nic_screen(window, cx),
        };
        let notice = self.notices.get(&self.page).cloned().or_else(|| {
            let message = match self.page {
                Page::Capture => self.tools.capture.as_ref()?.status().ended,
                Page::Monitor => self
                    .monitor_error
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .clone(),
                _ => None,
            };
            message.map(|message| Notice {
                message: message.into(),
                error: true,
            })
        });
        div()
            .relative()
            .flex()
            .size_full()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .font_family(cx.theme().font_family.clone())
            .text_size(px(tokens::TEXT_BODY))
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
                            .h(px(tokens::HEIGHT_BAR))
                            .flex_none()
                            .px_6()
                            .border_b_1()
                            .border_color(cx.theme().border)
                            .child(
                                div()
                                    .text_size(px(tokens::TEXT_HEADING))
                                    .font_weight(FontWeight::BOLD)
                                    .child(self.page.title()),
                            )
                            .child(
                                ui::icon_control(
                                    "theme",
                                    if self.dark {
                                        gpui_component::IconName::Sun
                                    } else {
                                        gpui_component::IconName::Moon
                                    },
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
                            .child(
                                div()
                                    .h(px(tokens::SPACING_6))
                                    .flex_none()
                                    .truncate()
                                    .when_some(notice, |row, notice| {
                                        let color = if notice.error {
                                            cx.theme().danger
                                        } else {
                                            cx.theme().muted_foreground
                                        };
                                        row.text_color(color).child(notice.message)
                                    }),
                            ),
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
