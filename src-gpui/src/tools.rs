//! キャプチャの一覧・詳細と TCP / UDP の通信記録。
use crate::{
    app::{Fields, NetKit, Page},
    backend,
    device::normalized,
    network::{clock, date},
    tokens::*,
    ui,
};
use gpui::{prelude::*, *};
use gpui_component::{ActiveTheme, Disableable};
use netkit_core::{
    Result, addr,
    capture::{self, Filter, Session},
    comm::{Event, Spec},
    now_ms, os, pcap,
};
use std::{
    collections::{BTreeSet, VecDeque},
    net::SocketAddr,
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
    pub detail: Option<capture::Detail>,
    offset: usize,
    /// 新しいパケットに合わせて、表示を移すか
    follow: bool,
    /// 次に描くときに、いちばん下へ送るか
    to_latest: bool,
    total: usize,
    reading: bool,
    promiscuous: bool,
    proto: &'static str,
    pub comm_fields: Fields,
    pub session_id: u32,
    comm_alive: bool,
    comm_opening: bool,
    comm_local: String,
    peers: BTreeSet<String>,
    comm_log: VecDeque<Log>,
    /// 記録した数。新しい行へ送るかを見分ける
    pub comm_count: usize,
    pub comm_omitted: usize,
    pub mode: Mode,
    hex: bool,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Client,
    Server,
    Udp,
}

/// 送り先の欄に入れると、接続中の相手すべてへ送る
const EVERYONE: &str = "全員";

impl Mode {
    fn value(self) -> &'static str {
        match self {
            Self::Client => "client",
            Self::Server => "server",
            Self::Udp => "udp",
        }
    }
}

/// 通信の記録の1行。データは、文字と16進数を切り替えられるように16進数のまま持つ
struct Log {
    at: i64,
    peer: String,
    kind: &'static str,
    data: Option<String>,
    text: String,
}

impl Log {
    fn cells(&self, hex: bool, time: fn(i64) -> String) -> ui::Cells {
        let data = self.data.as_deref().map_or(String::new(), |data| {
            if hex {
                data.as_bytes()
                    .chunks(2)
                    .map(String::from_utf8_lossy)
                    .collect::<Vec<_>>()
                    .join(" ")
                    .to_uppercase()
            } else {
                show_text(&crate::elevate::unhex(data).unwrap_or_default())
            }
        });
        let tone = match self.kind {
            "失敗" => ui::Tone::Bad,
            "送信" | "受信" => ui::Tone::Plain,
            _ => ui::Tone::Muted,
        };
        vec![
            time(self.at).into(),
            ui::toned(self.kind, tone),
            ui::toned(format!("{data}{}", self.text), tone),
            self.peer.clone().into(),
        ]
    }
}

const PACKETS: &[ui::Col] = &[
    ui::col("番号", 0.2, 72.).right(),
    ui::col("時刻", 0.4, 112.),
    ui::col("送信元", 0.8, 120.),
    ui::col("宛先", 0.8, 120.),
    ui::col("種類", 0.4, 88.),
    ui::col("概要", 2.4, 160.),
    ui::col("バイト", 0.2, 72.).right(),
];
const LOG: &[ui::Col] = &[
    ui::col("時刻", 0.2, 112.),
    ui::col("操作", 0.2, 64.),
    ui::col("データ", 4., 280.),
    ui::col("相手", 0.6, 168.),
];

const CONTROLS: [&str; 32] = [
    "NUL", "SOH", "STX", "ETX", "EOT", "ENQ", "ACK", "BEL", "BS", "TAB", "LF", "VT", "FF", "CR",
    "SO", "SI", "DLE", "DC1", "DC2", "DC3", "DC4", "NAK", "SYN", "ETB", "CAN", "EM", "SUB", "ESC",
    "FS", "GS", "RS", "US",
];

/// 制御文字を <STX> の形で見せる。そのまま送信欄に入れても同じデータになる
fn show_text(bytes: &[u8]) -> String {
    let mut text = String::new();
    for c in String::from_utf8_lossy(bytes).chars() {
        match c {
            '\u{7f}' => text.push_str("<DEL>"),
            c if (c as usize) < CONTROLS.len() => {
                text.push('<');
                text.push_str(CONTROLS[c as usize]);
                text.push('>');
            }
            c => text.push(c),
        }
    }
    text
}

/// 送信欄の文字をデータにする。<STX> と <0x1F> の形は1バイトに直す
fn read_text(text: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        let named = rest.strip_prefix('<').and_then(|tail| {
            let (name, tail) = tail.split_once('>')?;
            let byte = if let Some(digits) = name.strip_prefix("0x") {
                (digits.len() == 2 && digits.bytes().all(|b| b.is_ascii_hexdigit()))
                    .then(|| u8::from_str_radix(digits, 16).ok())??
            } else if name == "DEL" {
                0x7f
            } else {
                CONTROLS.iter().position(|control| *control == name)? as u8
            };
            Some((byte, tail))
        });
        if let Some((byte, tail)) = named {
            bytes.push(byte);
            rest = tail;
        } else {
            let (head, tail) = rest.split_at(c.len_utf8());
            bytes.extend(head.as_bytes());
            rest = tail;
        }
    }
    bytes
}

impl Tools {
    pub fn receive(&mut self, event: Event) {
        let mut data = None;
        let (id, at, peer, kind, text) = match event {
            Event::Opened { id, at, local } => {
                if self.session_id == id {
                    self.comm_local.clone_from(&local);
                }
                (id, at, String::new(), "開始", format!("このPC {local}"))
            }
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
                data = Some(hex.get(..hex.len().min(512)).unwrap_or_default().to_owned());
                let tail = if hex.len() > 512 { "…" } else { "" };
                (id, at, peer, kind, tail.into())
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
        self.comm_count += 1;
        if self.comm_log.len() == 2000 {
            self.comm_log.pop_front();
        }
        self.comm_log.push_back(Log {
            at,
            peer,
            kind,
            data,
            text,
        });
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
        Ok(Filter {
            hosts: if hosts.trim().is_empty() {
                Vec::new()
            } else {
                addr::parse_targets(&hosts).map_err(|error| fields.wrong("hosts", error.message))?
            },
            ports: if ports.trim().is_empty() {
                Vec::new()
            } else {
                addr::parse_ports(&ports).map_err(|error| fields.wrong("ports", error.message))?
            },
            proto: self.tools.proto.into(),
        })
    }

    pub fn capture_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        // 上へ送って読み始めたら、新しいパケットへの移動を止める
        if self.tools.to_latest {
            self.tools.to_latest = false;
            ui::scroll_to_end("packets", cx);
        } else if self.tools.follow && !ui::at_end("packets", cx) {
            self.tools.follow = false;
        }
        let tools = &mut self.tools;
        let status = tools
            .capture
            .as_ref()
            .map(|session| session.status())
            .unwrap_or_default();
        let have_session = tools.capture.is_some();
        let filtered = tools.filter != Filter::default();
        let starting = tools.starting_capture;
        let offset = tools.offset;
        let total = tools.total;
        let follow = tools.follow;
        let (promiscuous, proto) = (tools.promiscuous, tools.proto);
        let inputs = ui::bar()
            .child(tools.capture_fields.field(
                "hosts",
                "表示するIPアドレス",
                "",
                WIDTH_FIELD_MD,
                window,
                cx,
            ))
            .child(tools.capture_fields.field(
                "ports",
                "表示するポート",
                "",
                WIDTH_FIELD_SM,
                window,
                cx,
            ));
        let filters = ui::bar()
            .child(ui::labeled(
                "受け取る範囲",
                ui::choice(
                    "cap-mode",
                    &[(false, "このPCの通信"), (true, "流れてくる通信すべて")],
                    promiscuous,
                    !status.running && !starting,
                    cx,
                    |app, all, _, _| app.tools.promiscuous = all,
                ),
            ))
            .child(ui::on_enter(inputs, cx, |app, window, cx| {
                app.apply_filter(window, cx)
            }))
            .child(ui::labeled(
                "表示するプロトコル",
                ui::choice(
                    "cap-proto",
                    &[
                        ("", "すべて"),
                        ("arp", "ARP"),
                        ("icmp", "ICMP"),
                        ("tcp", "TCP"),
                        ("udp", "UDP"),
                    ],
                    proto,
                    true,
                    cx,
                    |app, proto, window, cx| {
                        app.tools.proto = proto;
                        app.apply_filter(window, cx);
                    },
                ),
            ))
            .child(
                ui::control("capture-filter", "絞り込む")
                    .disabled(!have_session)
                    .on_click(cx.listener(|app, _, window, cx| app.apply_filter(window, cx))),
            );
        let can_start = cfg!(any(windows, feature = "review")) && !starting && !status.running;
        let mut actions = ui::bar()
            .child(
                ui::primary("start-capture", "取得を開始")
                    .disabled(!can_start)
                    .on_click(cx.listener(|app, _, window, cx| app.ask_capture(window, cx))),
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
                ui::control("capture-save", "PCAPに保存")
                    .disabled(!have_session || status.packets == 0)
                    .on_click(cx.listener(|app, _, window, cx| app.export_capture(window, cx))),
            )
            .child(
                ui::control("capture-close", "結果を閉じる")
                    .disabled(!have_session)
                    .on_click(cx.listener(|app, _, window, cx| app.close_capture(window, cx))),
            );
        if cfg!(windows) && !os::is_admin() && pcap::version().is_none() {
            actions = actions.child(
                ui::control("capture-elevate", "管理者として開き直す")
                    .on_click(cx.listener(|app, _, window, cx| app.restart_elevated(window, cx))),
            );
        }
        let muted = cx.theme().muted_foreground;
        let state = if status.running {
            "取得中"
        } else if have_session {
            "停止"
        } else {
            "待機中"
        };
        let stats = div()
            .flex()
            .items_center()
            .gap_4()
            .h(px(HEIGHT_CONTROL))
            .child(div().font_weight(FontWeight::BOLD).child(state))
            .when(have_session, |line| {
                line.child(format!("取得 {}件", ui::grouped(status.packets)))
                    .when(filtered, |line| {
                        line.child(format!("絞り込み後 {}件", ui::grouped(total)))
                    })
            })
            .when(status.dropped > 0, |line| {
                line.child(
                    div()
                        .text_color(cx.theme().danger)
                        .child(format!("取りこぼし {}件", ui::grouped(status.dropped))),
                )
            })
            .children(status.ended);
        let rows = self
            .tools
            .capture_rows
            .iter()
            .map(|row| {
                ui::cells([
                    row.no.to_string(),
                    clock(row.at / 1000),
                    row.src.clone(),
                    row.dst.clone(),
                    row.label.into(),
                    row.info.clone(),
                    row.len.to_string(),
                ])
            })
            .collect();
        let ids = self
            .tools
            .capture_rows
            .iter()
            .map(|row| row.no)
            .collect::<Vec<_>>();
        let selected = self
            .tools
            .detail
            .as_ref()
            .and_then(|detail| ids.iter().position(|no| *no == detail.row.no));
        let click = ui::row_callback(cx, move |app, index, window, cx| {
            // 見ている行が流れていかないよう、新しいパケットへの移動を止める
            app.tools.follow = false;
            app.capture_detail(ids[index], window, cx)
        });
        let detail =
            self.tools.detail.as_ref().map(|detail| {
                ui::pane(
                    "packet-detail",
                    format!("{}番のパケット", detail.row.no),
                    cx,
                )
                .child(ui::fact("日時", date(detail.row.at / 1000), cx))
                .children(detail.layers.iter().map(|layer| {
                    div()
                        .child(
                            div()
                                .font_weight(FontWeight::BOLD)
                                .child(layer.name.clone()),
                        )
                        .children(
                            layer
                                .fields
                                .iter()
                                .map(|field| ui::fact(field.name, field.value.clone(), cx)),
                        )
                }))
                .child(
                    div()
                        .child(
                            div()
                                .font_weight(FontWeight::BOLD)
                                .child("データ（16進数）"),
                        )
                        .children(detail.hex.as_bytes().chunks(16).enumerate().map(
                            |(row, line)| {
                                let bytes = line
                                    .chunks(2)
                                    .map(String::from_utf8_lossy)
                                    .collect::<Vec<_>>()
                                    .join(" ")
                                    .to_uppercase();
                                ui::fact(format!("{:04X}", row * 8), bytes, cx)
                            },
                        ))
                        .when(detail.truncated, |pane| {
                            pane.child(
                                div()
                                    .text_color(muted)
                                    .child("この後のデータは省略しています"),
                            )
                        }),
                )
                .child(ui::bar().child(
                    ui::control("close-detail", "閉じる").on_click(cx.listener(
                        |app, _, window, cx| {
                            app.tools.detail = None;
                            ui::focus_table(window, cx);
                            cx.notify();
                        },
                    )),
                ))
            });
        let last = (offset + BATCH).min(total);
        let mut table = ui::table("packets", PACKETS, Rc::new(rows))
            .click(click)
            .selected(selected)
            .pane(detail.is_some())
            .empty(if have_session && status.packets > 0 {
                "絞り込みに当てはまるパケットはありません"
            } else if have_session {
                "パケットを待っています"
            } else {
                "取得を開始すると、選んだNICを通るパケットが並びます"
            });
        if follow {
            table = table.follow(total, true);
        }
        let table = table.render(window, cx);
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_3()
            .child(filters)
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_center()
                    .gap_4()
                    .child(actions)
                    .child(stats),
            )
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(table)
                    .children(detail),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        ui::control("capture-prev", "前の200件")
                            .disabled(offset == 0)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.tools.follow = false;
                                app.tools.offset = app.tools.offset.saturating_sub(BATCH);
                                app.refresh_capture(window, cx);
                            })),
                    )
                    .child(
                        ui::control("capture-next", "次の200件")
                            .disabled(offset + BATCH >= total)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.tools.follow = false;
                                app.tools.offset += BATCH;
                                app.refresh_capture(window, cx);
                            })),
                    )
                    .child(
                        ui::control("capture-latest", "最新を表示")
                            .disabled(total == 0 || follow)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.tools.follow = true;
                                app.tools.to_latest = true;
                                app.refresh_capture(window, cx);
                                cx.notify();
                            })),
                    )
                    .when(total > 0, |line| {
                        line.child(div().text_color(muted).child(format!(
                            "{}〜{}件目を表示{}",
                            ui::grouped(offset + 1),
                            ui::grouped(last),
                            if follow && status.running {
                                "（新しいパケットに合わせて移動）"
                            } else {
                                ""
                            }
                        )))
                    }),
            )
    }

    /// 前の結果が残っているときは、捨ててよいかを確かめてから取り直す
    fn ask_capture(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // 絞り込みの欄が読み取れないまま取り始めない
        if let Err(error) = self.capture_filter(cx) {
            self.tools.capture_fields.focus_wrong(window, cx);
            return self.error(Page::Capture, error, cx);
        }
        let unsaved = !self.tools.capture_saved
            && (self.tools.capture.as_ref()).is_some_and(|session| session.status().packets > 0);
        if !unsaved {
            self.clear_capture(cx);
            return self.start_capture(window, cx);
        }
        let answer = window.prompt(
            PromptLevel::Warning,
            "前の取得結果を破棄して、取り直しますか？",
            Some("保存していないパケットがあります。残す場合は、先にPCAPに保存してください。"),
            &["キャンセル", "破棄して取得"],
            cx,
        );
        cx.spawn_in(window, async move |this, cx| {
            if matches!(answer.await, Ok(1)) {
                let _ = this.update_in(cx, |app, window, cx| {
                    app.clear_capture(cx);
                    app.start_capture(window, cx);
                });
            }
        })
        .detach();
    }

    /// 取得中か取得した結果があれば、入力した条件で絞り込む。なければ、次の取得で使う
    fn apply_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.tools.capture.is_none() {
            return;
        }
        match self.capture_filter(cx) {
            Ok(filter) => {
                self.tools.filter = filter;
                self.tools.offset = 0;
                self.clear_status(Page::Capture, cx);
                self.refresh_capture(window, cx);
            }
            Err(error) => self.error(Page::Capture, error, cx),
        }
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
        self.tools.follow = true;
        self.tools.to_latest = true;
        self.tools.starting_capture = true;
        self.status(Page::Capture, "取得の準備中", false, cx);
        self.background(
            Page::Capture,
            window,
            cx,
            // すべて取っておき、条件は表示だけに使う。条件を後から広げても抜けが出ない
            move || backend::start_capture(&path, &nic, &Filter::default(), promiscuous),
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
        let (offset, follow) = (self.tools.offset, self.tools.follow);
        let filter = self.tools.filter.clone();
        let requested = filter.clone();
        let session_id = session.clone();
        self.tools.reading = true;
        self.background(
            Page::Capture,
            window,
            cx,
            move || {
                let offset = if follow {
                    let total = session.page(&filter, 0, 0)?.total;
                    total.saturating_sub(BATCH)
                } else {
                    offset
                };
                Ok((offset, session.page(&filter, offset, BATCH)?))
            },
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
                if tools.offset != offset || tools.follow != follow || tools.filter != requested {
                    app.refresh_capture(window, cx);
                    return;
                }
                match result {
                    Ok((offset, page)) => {
                        tools.offset = offset;
                        tools.total = page.total;
                        tools.capture_rows = page.rows;
                    }
                    Err(error) => app.error(Page::Capture, error, cx),
                }
            },
        );
    }

    pub fn capture_detail(&self, packet: usize, window: &Window, cx: &Context<Self>) {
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
        self.tools.follow = false;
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
                        Ok((
                            n,
                            format!("{}件を {} に保存しました", ui::grouped(n), path.display()),
                        ))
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
        let hex = tools.hex;
        let start = match mode {
            Mode::Client => "接続を開始",
            Mode::Server => "待ち受けを開始",
            Mode::Udp => "通信を開始",
        };
        let fields = &mut tools.comm_fields;
        let mut inputs = ui::bar();
        if mode != Mode::Server {
            inputs = inputs
                .child(fields.field_if(
                    "host",
                    "相手のIPアドレス",
                    "",
                    WIDTH_FIELD_MD,
                    !busy,
                    window,
                    cx,
                ))
                .child(fields.field_if(
                    "port",
                    "相手のポート",
                    "9004",
                    WIDTH_FIELD_SM,
                    !busy,
                    window,
                    cx,
                ));
        }
        if mode != Mode::Client {
            inputs = inputs.child(fields.field_if(
                "local",
                "待ち受けるポート",
                "5000",
                WIDTH_FIELD_SM,
                !busy,
                window,
                cx,
            ));
        }
        let state = if connected {
            let names = tools.peers.iter().cloned().collect::<Vec<_>>().join("、");
            match mode {
                Mode::Client => ui::Cell::from(format!("{names} に接続中")),
                Mode::Server if names.is_empty() => {
                    format!("{} で接続を待っています", tools.comm_local).into()
                }
                Mode::Server => format!(
                    "{} で待ち受け中　接続 {}台",
                    tools.comm_local,
                    tools.peers.len()
                )
                .into(),
                Mode::Udp => format!("{} で通信中", tools.comm_local).into(),
            }
        } else if busy {
            "接続しています".into()
        } else {
            ui::toned("未接続", ui::Tone::Muted)
        };
        let omitted = tools.comm_omitted;
        let connection = ui::bar()
            .child(ui::choice(
                "comm-mode",
                &[
                    (Mode::Client, "TCP接続"),
                    (Mode::Server, "TCP待受"),
                    (Mode::Udp, "UDP"),
                ],
                mode,
                !busy,
                cx,
                |app, mode, _, _| app.tools.mode = mode,
            ))
            .child(ui::on_enter(inputs, cx, |app, window, cx| {
                app.start_comm(window, cx)
            }))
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
        let mut outgoing = ui::bar();
        let tools = &mut self.tools;
        if mode != Mode::Client {
            outgoing = outgoing.child(tools.comm_fields.field(
                "peer",
                "送り先（IPアドレス:ポート）",
                "",
                WIDTH_FIELD_MD,
                window,
                cx,
            ));
        }
        outgoing = outgoing.child(tools.comm_fields.field(
            "data",
            if hex {
                "送るデータ（例 02 30 31 03）"
            } else {
                "送るデータ（例 <STX>READ<ETX>）"
            },
            "",
            WIDTH_FIELD_LG,
            window,
            cx,
        ));
        let send = ui::bar()
            .child(ui::on_enter(outgoing, cx, |app, window, cx| {
                app.send_comm(window, cx)
            }))
            .child(ui::choice(
                "comm-format",
                &[(false, "文字"), (true, "16進数")],
                hex,
                true,
                cx,
                |app, hex, _, _| app.tools.hex = hex,
            ))
            .child(
                ui::primary("comm-send", "送信")
                    .disabled(!connected)
                    .on_click(cx.listener(|app, _, window, cx| app.send_comm(window, cx))),
            );
        let peers = (mode != Mode::Client).then(|| {
            // 相手が増えても下の送信欄が動かないよう、いないときも1行分を空けておく
            let line = div()
                .flex()
                .items_center()
                .gap_2()
                .h(px(HEIGHT_CONTROL))
                .overflow_hidden()
                .child(if self.tools.peers.is_empty() {
                    "相手がつながると、ここから送り先を選べます"
                } else {
                    "送り先を選ぶ"
                });
            let everyone = mode == Mode::Server && self.tools.peers.len() > 1;
            line.when(everyone, |line| {
                line.child(ui::control("comm-everyone", EVERYONE).on_click(cx.listener(
                    |app, _, window, cx| {
                        app.tools.comm_fields.set("peer", EVERYONE, window, cx);
                        cx.notify();
                    },
                )))
            })
            .children(self.tools.peers.iter().take(8).map(|peer| {
                let peer = peer.clone();
                ui::control(format!("comm-peer-{peer}"), peer.clone()).on_click(cx.listener(
                    move |app, _, window, cx| {
                        app.tools.comm_fields.set("peer", peer.clone(), window, cx);
                        cx.notify();
                    },
                ))
            }))
        });
        let rows = Rc::new(
            self.tools
                .comm_log
                .iter()
                .map(|log| log.cells(hex, clock))
                .collect::<Vec<_>>(),
        );
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_3()
            .child(connection)
            .child(
                div()
                    .flex()
                    .items_center()
                    .justify_between()
                    .gap_4()
                    .child(
                        div()
                            .flex()
                            .gap_4()
                            .child(
                                div()
                                    .font_weight(FontWeight::BOLD)
                                    .text_color(ui::tone(state.tone, cx))
                                    .child(state.text),
                            )
                            .when(omitted > 0, |line| {
                                line.child(
                                    div()
                                        .text_color(cx.theme().danger)
                                        .child(format!("混雑で記録できなかったデータ {omitted}件")),
                                )
                            }),
                    )
                    .child(
                        ui::control("comm-export", "記録をCSVに保存")
                            .disabled(rows.is_empty())
                            .on_click(cx.listener(|app, _, window, cx| {
                                let hex = app.tools.hex;
                                let rows = std::iter::once(
                                    LOG.iter().map(|col| col.name.to_owned()).collect(),
                                )
                                .chain(app.tools.comm_log.iter().map(|log| {
                                    log.cells(hex, date)
                                        .iter()
                                        .map(ToString::to_string)
                                        .collect()
                                }))
                                .collect();
                                app.save_csv(Page::Comm, "通信記録.csv", rows, window, cx);
                            })),
                    ),
            )
            .child(
                ui::table("comm-log", LOG, rows)
                    .follow(self.tools.comm_count, false)
                    .empty("相手とつなぐと、送ったデータと受け取ったデータが時刻の順に並びます")
                    .render(window, cx),
            )
            .children(peers)
            .child(send)
    }

    fn start_comm(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.benchmark || self.tools.comm_alive || self.tools.comm_opening {
            return;
        }
        let spec = (|| -> Result<Spec> {
            let fields = &self.tools.comm_fields;
            let mode = self.tools.mode;
            // UDP は 0 にすると、空いているポートを使う
            let low = u32::from(mode == Mode::Server);
            let host = if mode == Mode::Server
                || mode == Mode::Udp && fields.get("host", cx).trim().is_empty()
            {
                None
            } else {
                Some(fields.ip("host", "相手のIPアドレス", cx)?)
            };
            let port = if host.is_some() {
                fields.number("port", "相手のポート", 1..=65_535, "", cx)?
            } else {
                0
            };
            Ok(Spec {
                mode: mode.value().into(),
                nic: self.nic.clone().unwrap_or_default(),
                host,
                port,
                local_port: if mode == Mode::Client {
                    0
                } else {
                    fields.number("local", "待ち受けるポート", low..=65_535, "", cx)?
                },
            })
        })();
        let spec = match spec {
            Ok(spec) => spec,
            Err(error) => {
                self.tools.comm_fields.focus_wrong(window, cx);
                return self.error(Page::Comm, error, cx);
            }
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

    fn send_comm(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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
                input.focus("data", window, cx);
                return self.status(Page::Comm, "16進数を2桁ずつ入力してください", true, cx);
            };
            bytes
        } else {
            read_text(&text)
        };
        let peer = input.get("peer", cx).trim().to_owned();
        let peers = &self.tools.peers;
        let peer = match self.tools.mode {
            Mode::Client => String::new(),
            Mode::Server if peer == EVERYONE => String::new(),
            Mode::Server if peer.is_empty() && peers.len() > 1 => {
                input.focus("peer", window, cx);
                let message = "2台以上とつながっています。送り先を選んでください";
                return self.status(Page::Comm, message, true, cx);
            }
            Mode::Udp if !peer.is_empty() && peer.parse::<SocketAddr>().is_err() => {
                input.focus("peer", window, cx);
                let message = "送り先は 192.168.1.10:5000 の形で入力してください";
                return self.status(Page::Comm, message, true, cx);
            }
            // 接続先を決めて始めた UDP は、送り先が空ならその相手へ送る
            Mode::Udp if !input.get("host", cx).trim().is_empty() => peer,
            _ if peer.is_empty() && peers.len() == 1 => peers.first().cloned().unwrap_or_default(),
            _ => peer,
        };
        self.clear_status(Page::Comm, cx);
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
    use super::{Tools, read_text, show_text};
    use crate::comm_events::CommEvents;
    use netkit_core::comm::Event;

    #[test]
    fn control_characters_round_trip() {
        let data = b"\x02READ \xe6\xb8\xa9\x03\r\n\x7f";
        let text = show_text(data);
        assert_eq!(text, "<STX>READ 温<ETX><CR><LF><DEL>");
        assert_eq!(read_text(&text), data);
        assert_eq!(read_text("<0x1F><b><0x+1>"), b"\x1f<b><0x+1>");
    }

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
