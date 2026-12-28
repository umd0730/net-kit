//! キャプチャの一覧・詳細と TCP / UDP の通信記録。
use crate::{
    app::{Fields, NetKit, Page},
    backend,
    device::normalized,
    network::date,
    ui,
};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use gpui_component::Disableable;
use netkit_core::{
    Error, Result, addr,
    capture::{self, Filter, Session},
    comm::{Event, Spec},
    now_ms, os, pcap,
};
use std::{
    collections::{BTreeSet, VecDeque},
    rc::Rc,
    sync::Arc,
};

const BATCH: usize = 200;

#[derive(Default)]
pub struct Tools {
    pub capture_fields: Fields,
    pub capture: Option<Arc<Session>>,
    pub starting_capture: bool,
    pub capture_saved: bool,
    filter: Filter,
    capture_rows: Vec<capture::Row>,
    detail: Option<capture::Detail>,
    offset: usize,
    total: usize,
    reading: bool,
    promiscuous: bool,
    comm_fields: Fields,
    session_id: u32,
    comm_alive: bool,
    comm_opening: bool,
    comm_local: String,
    peers: BTreeSet<String>,
    comm_log: VecDeque<ui::Cells>,
    pub comm_omitted: usize,
    mode: Mode,
    hex: bool,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum Mode {
    #[default]
    Client,
    Server,
    Udp,
}

impl Mode {
    fn value(self) -> &'static str {
        match self {
            Self::Client => "client",
            Self::Server => "server",
            Self::Udp => "udp",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Client => "TCP接続",
            Self::Server => "TCP待受",
            Self::Udp => "UDP",
        }
    }
}

impl Tools {
    pub fn receive(&mut self, event: Event) {
        let (id, at, peer, kind, text) = match event {
            Event::Opened { id, at, local } => (id, at, local, "開始", String::new()),
            Event::Joined { id, at, peer } => (id, at, peer, "接続", String::new()),
            Event::Left {
                id,
                at,
                peer,
                message,
            } => (id, at, peer, "切断", message.unwrap_or_default()),
            Event::Data {
                id,
                at,
                peer,
                sent,
                hex,
            } => {
                let kind = if sent { "送信" } else { "受信" };
                let preview = hex.get(..hex.len().min(512)).unwrap_or_default();
                let text = crate::elevate::unhex(preview).map_or(String::new(), |bytes| {
                    if self.hex {
                        preview.to_owned()
                    } else {
                        String::from_utf8_lossy(&bytes).into_owned()
                    }
                });
                let tail = if preview.len() < hex.len() { "…" } else { "" };
                (id, at, peer, kind, format!("{text}{tail}"))
            }
            Event::Failed { id, at, message } => (id, at, String::new(), "失敗", message),
            Event::Closed { id, at, message } => {
                (id, at, String::new(), "終了", message.unwrap_or_default())
            }
        };
        if self.session_id != id {
            return;
        }
        match kind {
            "開始" => {
                self.comm_alive = true;
                self.comm_opening = false;
                self.comm_local.clone_from(&peer);
            }
            "接続" => {
                self.peers.insert(peer.clone());
            }
            "切断" => {
                self.peers.remove(&peer);
            }
            "受信" if self.mode == Mode::Udp && self.comm_alive => {
                if self.peers.len() < 256 {
                    self.peers.insert(peer.clone());
                }
            }
            "終了" => {
                self.comm_alive = false;
                self.comm_opening = false;
                self.peers.clear();
            }
            _ => {}
        }
        if self.comm_log.len() == 2000 {
            self.comm_log.pop_front();
        }
        self.comm_log
            .push_back(ui::cells([date(at), peer, kind.into(), text]));
    }

    pub fn end_comm(&self, comm: &netkit_core::comm::Comm) {
        comm.close(self.session_id);
    }
}

impl NetKit {
    fn capture_filter(&self, cx: &App) -> Result<Filter> {
        let fields = &self.tools.capture_fields;
        let hosts = normalized(&fields.get("hosts", cx));
        let ports = normalized(&fields.get("ports", cx));
        let proto = normalized(&fields.get("proto", cx)).trim().to_owned();
        if !matches!(proto.as_str(), "" | "arp" | "icmp" | "tcp" | "udp") {
            return Err(Error::invalid(
                "プロトコルは ARP、ICMP、TCP、UDP のいずれかを入力してください",
            ));
        }
        Ok(Filter {
            hosts: if hosts.trim().is_empty() {
                Vec::new()
            } else {
                addr::parse_targets(&hosts)?
            },
            ports: if ports.trim().is_empty() {
                Vec::new()
            } else {
                addr::parse_ports(&ports)?
            },
            proto,
        })
    }

    pub fn capture_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let tools = &mut self.tools;
        let status = tools
            .capture
            .as_ref()
            .map(|session| session.status())
            .unwrap_or_default();
        let have_session = tools.capture.is_some();
        let starting = tools.starting_capture;
        let offset = tools.offset;
        let total = tools.total;
        let promiscuous = tools.promiscuous;
        let mut form = ui::bar()
            .child(
                tools
                    .capture_fields
                    .field("hosts", "IPアドレス", "", 168., window, cx),
            )
            .child(
                tools
                    .capture_fields
                    .field("ports", "ポート", "", 104., window, cx),
            )
            .child(
                tools
                    .capture_fields
                    .field("proto", "プロトコル", "", 108., window, cx),
            )
            .child(
                ui::control(
                    "cap-mode",
                    if promiscuous {
                        "全フレーム"
                    } else {
                        "このPC宛て"
                    },
                )
                .disabled(have_session || starting)
                .on_click(cx.listener(|app, _, _, cx| {
                    app.tools.promiscuous = !app.tools.promiscuous;
                    cx.notify();
                })),
            )
            .child(
                ui::primary("start-capture", "取得を開始")
                    .disabled(starting || have_session || !cfg!(windows))
                    .on_click(cx.listener(|app, _, window, cx| app.start_capture(window, cx))),
            )
            .child(
                ui::control("stop-capture", "停止")
                    .disabled(!status.running)
                    .on_click(cx.listener(|app, _, _, cx| {
                        if let Some(session) = &app.tools.capture {
                            session.stop();
                            cx.notify();
                        }
                    })),
            )
            .child(
                ui::control("capture-filter", "絞り込み")
                    .disabled(!have_session)
                    .on_click(
                        cx.listener(|app, _, window, cx| match app.capture_filter(cx) {
                            Ok(filter) => {
                                app.tools.filter = filter;
                                app.tools.offset = 0;
                                app.refresh_capture(window, cx);
                            }
                            Err(error) => app.error(Page::Capture, error, cx),
                        }),
                    ),
            )
            .child(
                ui::control("capture-save", "PCAPに保存")
                    .disabled(!have_session || status.packets == 0)
                    .on_click(cx.listener(|app, _, window, cx| app.export_capture(window, cx))),
            )
            .child(
                ui::control("capture-close", "取得結果を閉じる")
                    .disabled(!have_session)
                    .on_click(cx.listener(|app, _, window, cx| app.close_capture(window, cx))),
            );
        if cfg!(windows) && !os::is_admin() && pcap::version().is_none() {
            form = form.child(
                ui::control("capture-elevate", "管理者として開き直す")
                    .on_click(cx.listener(|app, _, window, cx| app.restart_elevated(window, cx))),
            );
        }
        let stats = format!(
            "{}  ·  取得 {} 件  ·  表示 {} 件  ·  取りこぼし {} 件",
            if status.running {
                "取得中"
            } else if have_session {
                "停止"
            } else {
                "待機中"
            },
            status.packets,
            total,
            status.dropped
        );
        let rows = self
            .tools
            .capture_rows
            .iter()
            .map(|row| {
                ui::cells([
                    row.no.to_string(),
                    date(row.at / 1000),
                    row.src.clone(),
                    row.dst.clone(),
                    row.label.into(),
                    row.len.to_string(),
                    row.info.clone(),
                ])
            })
            .collect();
        let ids = self
            .tools
            .capture_rows
            .iter()
            .map(|row| row.no)
            .collect::<Vec<_>>();
        let click = ui::row_callback(cx, move |app, index, window, cx| {
            app.capture_detail(ids[index], window, cx)
        });
        let detail =
            self.tools.detail.as_ref().map(|detail| {
                div()
                    .id("packet-detail")
                    .flex_none()
                    .w(px(280.))
                    .p_4()
                    .border_l_1()
                    .border_color(cx.theme().border)
                    .overflow_y_scroll()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        div()
                            .font_weight(FontWeight::BOLD)
                            .child(format!("パケット {}", detail.row.no)),
                    )
                    .child(
                        ui::control("close-detail", "詳細を閉じる").on_click(cx.listener(
                            |app, _, _, cx| {
                                app.tools.detail = None;
                                cx.notify();
                            },
                        )),
                    )
                    .children(detail.layers.iter().map(|layer| {
                        div()
                            .child(
                                div()
                                    .font_weight(FontWeight::BOLD)
                                    .child(layer.name.clone()),
                            )
                            .children(layer.fields.iter().map(|field| {
                                div().child(format!("{} {}", field.name, field.value))
                            }))
                    }))
                    .child(div().child("バイト列"))
                    .children(detail.hex.as_bytes().chunks(32).map(|line| {
                        div().child(
                            line.chunks(2)
                                .map(|byte| String::from_utf8_lossy(byte))
                                .collect::<Vec<_>>()
                                .join(" "),
                        )
                    }))
                    .when(detail.truncated, |pane| {
                        pane.child("以降のバイトは省略されています")
                    })
            });
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_3()
            .child(form)
            .child(stats)
            .children(status.ended)
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(ui::table(
                        "packets",
                        &[
                            ("番号", 0.5),
                            ("日時", 1.6),
                            ("送信元", 1.1),
                            ("宛先", 1.1),
                            ("種類", 0.65),
                            ("バイト", 0.55),
                            ("概要", 2.),
                        ],
                        Rc::new(rows),
                        Some(click),
                        cx,
                    ))
                    .children(detail),
            )
            .child(
                ui::bar()
                    .child(
                        ui::control("capture-prev", "前の200件")
                            .disabled(offset == 0)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.tools.offset = app.tools.offset.saturating_sub(BATCH);
                                app.refresh_capture(window, cx);
                            })),
                    )
                    .child(
                        ui::control("capture-next", "次の200件")
                            .disabled(offset + BATCH >= total)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.tools.offset += BATCH;
                                app.refresh_capture(window, cx);
                            })),
                    ),
            )
    }

    fn start_capture(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.benchmark || self.tools.capture.is_some() || self.tools.starting_capture {
            return;
        }
        let (nic, filter) = match self
            .nic_required()
            .and_then(|nic| self.capture_filter(cx).map(|filter| (nic, filter)))
        {
            Ok(request) => request,
            Err(error) => return self.error(Page::Capture, error, cx),
        };
        let path = self.backend.data_path(&format!(
            "captures-gpui/{}-{}.pcap",
            std::process::id(),
            now_ms()
        ));
        let promiscuous = self.tools.promiscuous;
        self.tools.filter = filter.clone();
        self.tools.starting_capture = true;
        self.status(Page::Capture, "取得の準備中", false, cx);
        self.background(
            Page::Capture,
            window,
            cx,
            move || backend::start_capture(&path, &nic, &filter, promiscuous),
            |app, result, window, cx| {
                app.tools.starting_capture = false;
                match result {
                    Ok(session) => {
                        app.tools.capture = Some(session);
                        app.tools.capture_saved = false;
                        app.clear_status(Page::Capture, cx);
                        app.refresh_capture(window, cx);
                    }
                    Err(error) => app.error(Page::Capture, error, cx),
                }
            },
        );
    }

    pub fn refresh_capture(&mut self, window: &Window, cx: &Context<Self>) {
        let Some(session) = self.tools.capture.clone() else {
            return;
        };
        if self.tools.reading {
            return;
        }
        let offset = self.tools.offset;
        let filter = self.tools.filter.clone();
        let requested = filter.clone();
        let session_id = session.clone();
        self.tools.reading = true;
        self.background(
            Page::Capture,
            window,
            cx,
            move || session.page(&filter, offset, BATCH),
            move |app, result, window, cx| {
                let tools = &mut app.tools;
                tools.reading = false;
                if !tools
                    .capture
                    .as_ref()
                    .is_some_and(|session| Arc::ptr_eq(session, &session_id))
                {
                    return;
                }
                if tools.offset != offset || tools.filter != requested {
                    app.refresh_capture(window, cx);
                    return;
                }
                match result {
                    Ok(page) => {
                        tools.total = page.total;
                        tools.capture_rows = page.rows;
                    }
                    Err(error) => app.error(Page::Capture, error, cx),
                }
            },
        );
    }

    fn capture_detail(&self, packet: usize, window: &Window, cx: &Context<Self>) {
        let Some(session) = self.tools.capture.clone() else {
            return;
        };
        let current = session.clone();
        self.background(
            Page::Capture,
            window,
            cx,
            move || session.detail(packet),
            move |app, result, _, cx| {
                if !app
                    .tools
                    .capture
                    .as_ref()
                    .is_some_and(|session| Arc::ptr_eq(session, &current))
                {
                    return;
                }
                match result {
                    Ok(detail) => app.tools.detail = Some(detail),
                    Err(error) => app.error(Page::Capture, error, cx),
                }
            },
        );
    }

    fn close_capture(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(session) = self.tools.capture.as_ref() else {
            return;
        };
        let status = session.status();
        if status.packets == 0 && !status.running || self.tools.capture_saved && !status.running {
            self.clear_capture(cx);
            return;
        }
        let answer = window.prompt(
            PromptLevel::Warning,
            "取得結果を閉じますか？",
            Some("取得を停止し、保存していないパケットを破棄します。"),
            &["キャンセル", "閉じる"],
            cx,
        );
        cx.spawn_in(window, async move |this, cx| {
            if matches!(answer.await, Ok(1)) {
                let _ = this.update_in(cx, |app, _, cx| app.clear_capture(cx));
            }
        })
        .detach();
    }

    fn clear_capture(&mut self, cx: &mut Context<Self>) {
        if let Some(session) = self.tools.capture.take() {
            session.stop();
        }
        self.tools.capture_rows.clear();
        self.tools.detail = None;
        self.tools.total = 0;
        self.tools.offset = 0;
        self.clear_status(Page::Capture, cx);
    }

    fn export_capture(&mut self, window: &Window, cx: &Context<Self>) {
        let Some(session) = self.tools.capture.clone() else {
            return;
        };
        let filter = self.tools.filter.clone();
        let start = std::env::current_dir().unwrap_or_default();
        let pick = cx.prompt_for_new_path(&start, Some("キャプチャ.pcap"));
        let current = session.clone();
        cx.spawn_in(window, async move |this, cx| {
            let result = pick.await;
            let _ = this.update_in(cx, |app, window, cx| match result {
                Ok(Ok(Some(path))) => app.background(
                    Page::Capture,
                    window,
                    cx,
                    move || {
                        let n = session.export(&path, &filter)?;
                        Ok((n, format!("{n} 件を {} に保存しました", path.display())))
                    },
                    move |app, result, _, cx| match result {
                        Ok((count, message)) => {
                            if app.tools.capture.as_ref().is_some_and(|session| {
                                let status = session.status();
                                Arc::ptr_eq(session, &current)
                                    && !status.running
                                    && status.packets == count
                            }) {
                                app.tools.capture_saved = true;
                            }
                            app.status(Page::Capture, message, false, cx);
                        }
                        Err(error) => app.error(Page::Capture, error, cx),
                    },
                ),
                Ok(Ok(None)) => {}
                _ => app.status(Page::Capture, "保存先を選べませんでした", true, cx),
            });
        })
        .detach();
    }

    fn restart_elevated(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.backend.monitor.running() != 0
            || self.backend.comm.running() != 0
            || self.network.has_runs()
            || self.tools.capture.is_some()
        {
            self.status(
                Page::Capture,
                "監視、調査、通信、取得結果を閉じてから開き直してください",
                true,
                cx,
            );
            return;
        }
        let args = [
            "--restarted".into(),
            std::process::id().to_string(),
            self.backend.dir.display().to_string(),
        ];
        self.background(
            Page::Capture,
            window,
            cx,
            move || os::restart_elevated(&args),
            |app, result, window, cx| match result {
                Ok(()) => {
                    window.remove_window();
                }
                Err(error) => app.error(Page::Capture, error, cx),
            },
        );
    }

    pub fn comm_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let tools = &mut self.tools;
        let mode = tools.mode;
        let connected = tools.comm_alive;
        let busy = connected || tools.comm_opening;
        let local = tools.comm_local.clone();
        let hex = tools.hex;
        let start = if mode == Mode::Server {
            "待ち受けを開始"
        } else {
            "接続を開始"
        };
        let mut connection = ui::bar().children(
            [Mode::Client, Mode::Server, Mode::Udp]
                .into_iter()
                .map(|choice| {
                    ui::control(format!("comm-mode-{}", choice.value()), choice.label())
                        .disabled(busy || choice == mode)
                        .on_click(cx.listener(move |app, _, _, cx| {
                            app.tools.mode = choice;
                            cx.notify();
                        }))
                }),
        );
        if mode != Mode::Server {
            connection = connection
                .child(
                    tools
                        .comm_fields
                        .field("host", "相手のIPアドレス", "", 168., window, cx),
                )
                .child(
                    tools
                        .comm_fields
                        .field("port", "相手のポート", "9004", 108., window, cx),
                );
        }
        if mode != Mode::Client {
            connection = connection.child(tools.comm_fields.field(
                "local",
                "待ち受けるポート",
                "5000",
                134.,
                window,
                cx,
            ));
        }
        connection = connection
            .child(
                ui::primary("comm-start", start)
                    .disabled(busy)
                    .on_click(cx.listener(|app, _, window, cx| app.start_comm(window, cx))),
            )
            .child(
                ui::control("comm-stop", "終了")
                    .disabled(!connected)
                    .on_click(cx.listener(|app, _, _, cx| {
                        app.tools.end_comm(&app.backend.comm);
                        cx.notify();
                    })),
            );
        let send = ui::bar()
            .child(
                tools
                    .comm_fields
                    .field("peer", "送り先（IP:ポート）", "", 186., window, cx),
            )
            .child(
                tools
                    .comm_fields
                    .field("data", "送るデータ", "", 280., window, cx),
            )
            .child(
                ui::control("comm-format", if hex { "HEX" } else { "文字" }).on_click(cx.listener(
                    |app, _, _, cx| {
                        app.tools.hex = !app.tools.hex;
                        cx.notify();
                    },
                )),
            )
            .child(
                ui::primary("comm-send", "送信")
                    .disabled(!connected)
                    .on_click(cx.listener(|app, _, window, cx| app.send_comm(window, cx))),
            );
        let peers = tools
            .peers
            .iter()
            .take(8)
            .map(|peer| {
                let peer = peer.clone();
                ui::control(format!("comm-peer-{peer}"), peer.clone()).on_click(cx.listener(
                    move |app, _, window, cx| {
                        app.tools.comm_fields.set("peer", peer.clone(), window, cx);
                        cx.notify();
                    },
                ))
            })
            .collect::<Vec<_>>();
        let rows = Rc::new(tools.comm_log.iter().cloned().collect::<Vec<_>>());
        let mut state = if connected {
            format!("接続中  {local}")
        } else if busy {
            "接続中…".into()
        } else {
            "待機中".into()
        };
        if tools.comm_omitted > 0 {
            state.push_str(&format!(
                "  ·  混雑で記録できなかったデータ {} 件",
                tools.comm_omitted
            ));
        }
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_3()
            .child(connection)
            .child(state)
            .child(send)
            .when(!peers.is_empty(), |view| {
                view.child(ui::bar().children(peers))
            })
            .child(ui::table(
                "comm-log",
                &[("時刻", 1.4), ("相手", 1.3), ("操作", 0.6), ("データ", 3.)],
                rows,
                None,
                cx,
            ))
            .child(ui::bar().child(
                ui::control("comm-export", "表示中の記録をCSVに保存").on_click(cx.listener(
                    |app, _, window, cx| {
                        let rows = std::iter::once(
                            ["時刻", "相手", "操作", "データ"].map(str::to_owned).into(),
                        )
                        .chain(
                            app.tools
                                .comm_log
                                .iter()
                                .map(|r| r.iter().map(ToString::to_string).collect()),
                        )
                        .collect();
                        app.save_csv(Page::Comm, "通信記録.csv", rows, window, cx);
                    },
                )),
            ))
    }

    fn start_comm(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.benchmark || self.tools.comm_alive || self.tools.comm_opening {
            return;
        }
        let spec = (|| -> Result<Spec> {
            let fields = &self.tools.comm_fields;
            let mode = self.tools.mode;
            let host = if mode == Mode::Server
                || mode == Mode::Udp && fields.get("host", cx).trim().is_empty()
            {
                None
            } else {
                Some(fields.number("host", "相手のIPアドレス", cx)?)
            };
            let port = if host.is_some() {
                fields.number("port", "相手のポート", cx)?
            } else {
                0
            };
            if host.is_some() && port == 0 {
                return Err(Error::invalid("相手のポートは 1〜65535 を入力してください"));
            }
            Ok(Spec {
                mode: mode.value().into(),
                nic: self.nic.clone().unwrap_or_default(),
                host,
                port,
                local_port: if mode == Mode::Client {
                    0
                } else {
                    fields.number("local", "待ち受けるポート", cx)?
                },
            })
        })();
        let spec = match spec {
            Ok(spec) => spec,
            Err(error) => return self.error(Page::Comm, error, cx),
        };
        self.tools.comm_opening = true;
        self.tools.session_id = self.tools.session_id.wrapping_add(1);
        self.tools.comm_local.clear();
        self.tools.peers.clear();
        let id = self.tools.session_id;
        let comm = self.backend.comm.clone();
        self.clear_status(Page::Comm, cx);
        self.background_async(
            Page::Comm,
            window,
            cx,
            async move { comm.open(id, spec).await },
            |app, result, _, cx| {
                if let Err(error) = result {
                    app.tools.comm_opening = false;
                    app.error(Page::Comm, error, cx);
                }
            },
        );
    }

    fn send_comm(&mut self, window: &Window, cx: &mut Context<Self>) {
        if !self.tools.comm_alive {
            return;
        }
        let input = &self.tools.comm_fields;
        let text = input.get("data", cx);
        let data = if self.tools.hex {
            let cleaned = text
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect::<String>();
            let Some(bytes) = crate::elevate::unhex(&cleaned) else {
                return self.status(Page::Comm, "16進数を2桁ずつ入力してください", true, cx);
            };
            bytes
        } else {
            text.as_bytes().to_vec()
        };
        let peer = input.get("peer", cx).trim().to_owned();
        let peer = if peer.is_empty() && self.tools.peers.len() == 1 {
            self.tools.peers.first().cloned().unwrap_or_default()
        } else {
            peer
        };
        let comm = self.backend.comm.clone();
        let id = self.tools.session_id;
        self.background_async(
            Page::Comm,
            window,
            cx,
            async move { comm.send(id, &peer, data).await },
            |app, result, _, cx| {
                if let Err(error) = result {
                    app.error(Page::Comm, error, cx);
                }
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::Tools;
    use crate::comm_events::CommEvents;
    use netkit_core::comm::Event;

    #[test]
    fn closing_after_a_burst_allows_a_new_session() {
        let mut tools = Tools {
            session_id: 1,
            comm_opening: true,
            ..Tools::default()
        };
        let (send, mut events) = CommEvents::channel(1);
        send(Event::Opened {
            id: 1,
            at: 0,
            local: "127.0.0.1:5000".into(),
        });
        for _ in 0..2 {
            send(Event::Data {
                id: 1,
                at: 0,
                peer: "peer".into(),
                sent: false,
                hex: "ff".into(),
            });
        }
        send(Event::Failed {
            id: 1,
            at: 0,
            message: "相手のUDPポートが開いていません".into(),
        });
        send(Event::Closed {
            id: 1,
            at: 0,
            message: None,
        });

        while let Some(event) = events.try_recv() {
            let closed = matches!(event, Event::Closed { .. });
            tools.receive(event);
            assert_eq!(tools.comm_alive, !closed);
            assert!(!tools.comm_opening);
        }
        assert_eq!(events.omitted(), 1);
        assert!(!tools.comm_alive);
        assert!(!tools.comm_opening);

        tools.session_id = 2;
        tools.comm_opening = true;
        tools.receive(Event::Opened {
            id: 2,
            at: 0,
            local: "127.0.0.1:5001".into(),
        });
        assert!(tools.comm_alive);
        assert!(!tools.comm_opening);
    }
}
