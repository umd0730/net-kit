//! キャプチャの一覧・詳細と TCP / UDP の通信記録。
use crate::{
    app::{Fields, NetKit, Page},
    backend,
    device::normalized,
    network::{clock, moment},
    tokens::*,
    ui,
};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, IndexPath, WindowExt,
    dialog::DialogEntrance,
    searchable_list::{
        SearchableListChange, SearchableListDelegate, SearchableListItem, SearchableVec,
    },
    select::{SelectEvent, SelectState},
};
use netkit_core::{
    Result, addr,
    capture::{self, Filter, PacketKind, Session},
    comm::{Event, Spec},
    now_ms, os,
    packet::{Proto, SERVICES, service},
    pcap,
};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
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
    /// 絞り込みの条件を変えてから、件数がまだ出ていないか
    counting: bool,
    promiscuous: bool,
    capture_selects: Option<CaptureSelects>,
    detail_request: Option<usize>,
    pub comm_fields: Fields,
    pub session_id: u32,
    comm_alive: bool,
    comm_opening: bool,
    comm_local: String,
    peers: BTreeSet<String>,
    comm_log: VecDeque<Log>,
    /// 記録に残しているデータの大きさ
    comm_size: usize,
    /// 詳細を開いた記録の番号
    pub open_log: Option<usize>,
    /// 送り先の一覧を開いているか
    pub picking_peer: bool,
    /// 切れたばかりの相手
    left: Vec<String>,
    /// 記録した数。新しい行へ送るかを見分ける
    pub comm_count: usize,
    pub comm_omitted: usize,
    pub mode: Mode,
    format: DataFormat,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Client,
    Server,
    Udp,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
enum DataFormat {
    #[default]
    Utf8,
    Ascii,
    Hex,
    Bin,
}

struct CaptureSelects {
    protocol: Entity<SelectState<SearchableVec<FilterChoice<&'static str>>>>,
    kind: Entity<SelectState<KindChoices>>,
    _subscriptions: [Subscription; 2],
}

#[derive(Clone)]
struct FilterChoice<T> {
    label: SharedString,
    value: T,
}

impl<T: Clone + PartialEq> SearchableListItem for FilterChoice<T> {
    type Value = T;

    fn title(&self) -> SharedString {
        self.label.clone()
    }

    fn value(&self) -> &T {
        &self.value
    }
}

struct KindChoices {
    all: Vec<FilterChoice<PacketKind>>,
    matched: SearchableVec<FilterChoice<PacketKind>>,
    selected_port: Option<u16>,
}

impl KindChoices {
    fn new() -> Self {
        let mut names = BTreeMap::<_, Vec<_>>::new();
        for &(port, name) in SERVICES {
            names.entry(name).or_default().push(port.to_string());
        }
        for label in [
            "ARP",
            "ICMP",
            "ICMPv6",
            "TCP",
            "UDP",
            "IPv4",
            "IPv6",
            "PROFINET",
            "EtherCAT",
            "CC-Link IE",
            "LLDP",
            "LLC",
            "IGMP",
            "その他",
        ] {
            names.entry(label).or_default();
        }
        let all = std::iter::once(FilterChoice {
            label: "すべて".into(),
            value: PacketKind::All,
        })
        .chain(names.into_iter().map(|(name, ports)| FilterChoice {
            label: if ports.is_empty() {
                name.into()
            } else {
                format!("{name}（{}）", ports.join(", ")).into()
            },
            value: PacketKind::Label(name.into()),
        }))
        .collect::<Vec<_>>();
        Self {
            matched: SearchableVec::new(all.clone()),
            all,
            selected_port: None,
        }
    }
}

impl SearchableListDelegate for KindChoices {
    type Item = FilterChoice<PacketKind>;

    fn items_count(&self, section: usize) -> usize {
        self.matched.items_count(section)
    }

    fn item(&self, path: IndexPath) -> Option<&Self::Item> {
        self.matched.item(path)
    }

    fn position<T: PartialEq>(&self, value: &T) -> Option<IndexPath>
    where
        Self::Item: SearchableListItem<Value = T>,
    {
        self.matched.position(value)
    }

    fn perform_search(&mut self, query: &str, _: &mut Window, _: &mut App) -> Task<()> {
        let query = normalized(query);
        let query = query.trim();
        let port = if query.is_empty() {
            self.selected_port
        } else {
            query.parse().ok()
        };
        let mut matched = self
            .all
            .iter()
            .filter(|item| item.matches(query))
            .cloned()
            .collect::<Vec<_>>();
        if let Some(port) = port {
            matched.insert(
                usize::from(query.is_empty()),
                FilterChoice {
                    label: match service(port) {
                        Some(name) => format!("ポート {port}（{name}）").into(),
                        None => format!("ポート {port}").into(),
                    },
                    value: PacketKind::Port(port),
                },
            );
        }
        self.matched = SearchableVec::new(matched);
        Task::ready(())
    }

    fn on_will_change(
        &mut self,
        selection: &mut Vec<(IndexPath, Self::Item)>,
        changes: &[SearchableListChange],
    ) {
        // 変更前の番号は検索前の一覧に属する。検索後の番号は選んだ候補にだけ使う。
        selection.clear();
        if let Some((index, item)) = changes.iter().find_map(|change| match change {
            SearchableListChange::Select { index } => {
                self.item(*index).cloned().map(|item| (*index, item))
            }
            _ => None,
        }) {
            self.selected_port = match item.value {
                PacketKind::Port(port) => Some(port),
                _ => None,
            };
            selection.push((index, item));
        }
    }
}

/// 送り先の欄に入れると、接続中の相手すべてへ送る
const EVERYONE: &str = "すべての相手";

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

/// 記録に残す行の数と、データの大きさ（16進数の文字数）
const LOG_ROWS: usize = 2_000;
const LOG_SIZE: usize = 64 << 20;

/// 16進数を2桁ずつ区切る
fn spaced(hex: &str) -> String {
    hex.as_bytes()
        .chunks(2)
        .map(String::from_utf8_lossy)
        .collect::<Vec<_>>()
        .join(" ")
        .to_uppercase()
}

impl Log {
    fn data(&self, format: DataFormat, limit: usize) -> String {
        let Some(data) = &self.data else {
            return String::new();
        };
        let shown = data.get(..data.len().min(limit)).unwrap_or_default();
        let mut text = match format {
            DataFormat::Hex => spaced(shown),
            DataFormat::Utf8 => show_text(&crate::elevate::unhex(shown).unwrap_or_default()),
            DataFormat::Ascii => crate::elevate::unhex(shown)
                .unwrap_or_default()
                .into_iter()
                .map(|byte| {
                    if byte.is_ascii() {
                        show_text(&[byte])
                    } else {
                        format!("<0x{byte:02X}>")
                    }
                })
                .collect(),
            DataFormat::Bin => crate::elevate::unhex(shown)
                .unwrap_or_default()
                .into_iter()
                .map(|byte| format!("{byte:08b}"))
                .collect::<Vec<_>>()
                .join(" "),
        };
        if data.len() > limit {
            text.push('…');
        }
        text
    }

    /// limit は、データを何桁まで出すか
    fn cells(&self, format: DataFormat, limit: usize, time: fn(i64) -> String) -> ui::Cells {
        let data = self.data(format, limit);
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
    ui::col("種類", 0.4, 120.),
    ui::col("概要", 2.4, 160.),
    ui::col("バイト", 0.2, 72.).right(),
];
// 狭い幅で詳細を開いても、送信元、宛先、種類を見比べられるようにする。番号と日時は詳細に出る
const PACKETS_NARROW: &[ui::Col] = &[
    ui::col("送信元", 0.1, 120.),
    ui::col("宛先", 0.1, 120.),
    ui::col("種類", 0.1, 128.),
    ui::col("時刻", 0.1, 104.),
    ui::col("概要", 2.4, 144.),
    ui::col("バイト", 0.2, 72.).right(),
];
const LOG: &[ui::Col] = &[
    ui::col("時刻", 0.2, 112.),
    ui::col("操作", 0.2, 64.),
    ui::col("データ", 4., 176.),
    ui::col("相手", 0.6, 168.),
];
// 詳細を開いても、どの相手との通信かを見分けられるようにする
const LOG_WIDE: &[ui::Col] = &[
    ui::col("時刻", 0.2, 112.),
    ui::col("操作", 0.2, 64.),
    ui::col("相手", 0.6, 168.),
    ui::col("データ", 4., 176.),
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

/// 先頭が <STX> の形の制御文字なら、その長さ
fn control_len(text: &str) -> Option<usize> {
    let (name, _) = text.strip_prefix('<')?.split_once('>')?;
    (name == "DEL" || CONTROLS.contains(&name)).then_some(name.len() + 2)
}

/// 詳細の欄に収まる長さで折り返す
fn wrapped(text: &str) -> Vec<String> {
    // 半角の文字数で数える
    const WIDTH: usize = 32;
    let mut lines = vec![String::new()];
    let mut used = 0;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        // <ETX> のような制御文字は、途中で分けない
        let size = control_len(rest).unwrap_or(c.len_utf8());
        let (piece, tail) = rest.split_at(size);
        rest = tail;
        let width = piece
            .chars()
            .map(|c| if c.is_ascii() { 1 } else { 2 })
            .sum::<usize>();
        if used + width > WIDTH {
            lines.push(String::new());
            used = 0;
        }
        used += width;
        if let Some(line) = lines.last_mut() {
            line.push_str(piece);
        }
    }
    lines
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
                data = Some(hex);
                (id, at, peer, kind, String::new())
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
                self.left.push(peer.clone());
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
        self.comm_size += data.as_ref().map_or(0, String::len);
        while self.comm_log.len() >= LOG_ROWS || self.comm_size > LOG_SIZE {
            let Some(old) = self.comm_log.pop_front() else {
                break;
            };
            self.comm_size -= old.data.map_or(0, |data| data.len());
        }
        self.comm_log.push_back(Log {
            at,
            peer,
            kind,
            data,
            text,
        });
    }

    /// 記録から消した古い行の数。残っている最初の行の番号でもある
    fn dropped(&self) -> usize {
        self.comm_count - self.comm_log.len()
    }

    pub fn end_comm(&self, comm: &netkit_core::comm::Comm) {
        comm.close(self.session_id);
    }
}

impl NetKit {
    fn setup_capture_selects(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.tools.capture_selects.is_some() {
            return;
        }
        let protocols = [
            ("", "すべて"),
            ("arp", "ARP"),
            ("icmp", "ICMP / ICMPv6"),
            ("tcp", "TCP"),
            ("udp", "UDP"),
            ("other", "その他"),
        ];
        let protocol = cx.new(|cx| {
            SelectState::new(
                SearchableVec::new(
                    protocols
                        .map(|(value, label)| FilterChoice {
                            label: label.into(),
                            value,
                        })
                        .to_vec(),
                ),
                Some(IndexPath::default()),
                window,
                cx,
            )
            .searchable(true)
        });
        let kind = cx.new(|cx| {
            SelectState::new(KindChoices::new(), Some(IndexPath::default()), window, cx)
                .searchable(true)
        });
        let protocol_subscription = cx.subscribe_in(
            &protocol,
            window,
            |app, _, _: &SelectEvent<_>, window, cx| {
                app.apply_filter(window, cx);
            },
        );
        let kind_subscription =
            cx.subscribe_in(&kind, window, |app, _, _: &SelectEvent<_>, window, cx| {
                app.apply_filter(window, cx);
            });
        self.tools.capture_selects = Some(CaptureSelects {
            protocol,
            kind,
            _subscriptions: [protocol_subscription, kind_subscription],
        });
    }

    #[cfg(feature = "review")]
    pub fn show_capture_picker(&self, protocol: bool, window: &Window, cx: &Context<Self>) {
        let executor = cx.background_executor().clone();
        cx.spawn_in(window, async move |this, cx| {
            executor.timer(std::time::Duration::from_millis(250)).await;
            let _ = this.update_in(cx, |app, window, cx| {
                let selects = app.tools.capture_selects.as_ref().unwrap();
                let focus = if protocol {
                    selects.protocol.read(cx).focus_handle(cx)
                } else {
                    selects.kind.read(cx).focus_handle(cx)
                };
                focus.focus(window, cx);
                focus.dispatch_action(
                    cx.build_action("ui::SelectDown", None).unwrap().as_ref(),
                    window,
                    cx,
                );
            });
        })
        .detach();
    }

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
            proto: self
                .tools
                .capture_selects
                .as_ref()
                .and_then(|selects| selects.protocol.read(cx).selected_value().copied())
                .unwrap_or("")
                .into(),
            kind: self
                .tools
                .capture_selects
                .as_ref()
                .and_then(|selects| selects.kind.read(cx).selected_value())
                .cloned()
                .unwrap_or_default(),
        })
    }

    pub fn capture_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        // 上へ送って読み始めたら、新しいパケットへの移動を止める
        if self.tools.to_latest {
            // 読み込み中は、まだ前の行を表示している
            if !self.tools.reading {
                self.tools.to_latest = false;
                ui::scroll_to_end("packets", cx);
            }
        } else if self.tools.follow && !ui::at_end("packets", cx) {
            self.tools.follow = false;
        }
        self.setup_capture_selects(window, cx);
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
        let counting = tools.counting;
        let follow = tools.follow;
        let promiscuous = tools.promiscuous;
        let selects = tools.capture_selects.as_ref().unwrap();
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
            .child(ui::search_select(
                "cap-proto",
                "表示するプロトコル",
                "プロトコル名",
                WIDTH_FIELD_SM,
                &selects.protocol,
            ))
            .child(ui::search_select(
                "cap-kind",
                "表示する種類",
                "種類名またはポート番号",
                WIDTH_FIELD_MD,
                &selects.kind,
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
                ui::control("capture-close", "結果を閉じる")
                    .disabled(!have_session)
                    .on_click(cx.listener(|app, _, window, cx| app.close_capture(window, cx))),
            )
            .child(
                ui::control(
                    "capture-save",
                    if !filtered {
                        "PCAPに保存".into()
                    } else if counting {
                        "絞り込んだパケットをPCAPに保存".into()
                    } else {
                        format!("絞り込んだ{}件をPCAPに保存", ui::grouped(total))
                    },
                )
                .disabled(!have_session || status.packets == 0 || filtered && total == 0)
                .on_click(cx.listener(|app, _, window, cx| app.export_capture(window, cx))),
            );
        if cfg!(windows) && !os::is_admin() && pcap::version().is_none() {
            actions = actions.child(
                ui::control("capture-elevate", "管理者として開き直す")
                    .on_click(cx.listener(|app, _, window, cx| app.restart_elevated(window, cx))),
            );
        }
        let muted = cx.theme().muted_foreground;
        let state = if starting {
            "準備中"
        } else if status.running {
            "取得中"
        } else if have_session {
            "停止"
        } else {
            "待機中"
        };
        let stats = ui::summary(
            [
                ("状態", state.into()),
                ("取得", format!("{}件", ui::grouped(status.packets)).into()),
                (
                    "表示",
                    if counting {
                        "集計中".into()
                    } else {
                        format!("{}件", ui::grouped(total)).into()
                    },
                ),
                (
                    "取りこぼし",
                    ui::toned(
                        format!("{}件", ui::grouped(status.dropped)),
                        if status.dropped > 0 {
                            ui::Tone::Bad
                        } else {
                            ui::Tone::Plain
                        },
                    ),
                ),
            ],
            cx,
        );
        let marks = self
            .tools
            .capture_rows
            .iter()
            .map(|row| ui::packet_mark(row.proto, cx))
            .collect();
        // 番号の列まで出すと、詳細を開いたときに宛先が入らない幅
        let slim = ui::cramped(PACKETS, 5, window);
        let rows = self
            .tools
            .capture_rows
            .iter()
            .map(|row| {
                let mut cells = ui::cells([
                    row.no.to_string(),
                    clock(row.at / 1000),
                    row.src.clone(),
                    row.dst.clone(),
                    match row.proto {
                        Proto::Tcp if row.label != "TCP" => format!("TCP / {}", row.label),
                        Proto::Udp if row.label != "UDP" => format!("UDP / {}", row.label),
                        _ => row.label.into(),
                    },
                    row.info.clone(),
                    row.len.to_string(),
                ]);
                if slim {
                    cells.remove(0);
                    // 時刻を種類の後ろへ移す
                    cells[..4].rotate_left(1);
                }
                cells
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
        let keys = ids.iter().map(|no| *no as u64).collect();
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
                    ui::close("close-detail", cx, |app, _, _| app.close_packet_detail()),
                    cx,
                )
                .child(ui::fact("日時", moment(detail.row.at / 1000), cx))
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
                                let bytes = spaced(&String::from_utf8_lossy(line));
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
            });
        let detail = detail.map(|pane| ui::readable(pane, "packet-detail", None, cx));
        let last = (offset + BATCH).min(total);
        let mut table = ui::table(
            "packets",
            if slim { PACKETS_NARROW } else { PACKETS },
            Rc::new(rows),
        )
        .keys(keys)
        .row_marks(marks)
        .click(click)
        // 矢印で読み始めたときも、新しいパケットへの移動を止める
        .moved(ui::row_callback(cx, |app, _, _, cx| {
            app.tools.follow = false;
            cx.notify();
        }))
        .selected(selected)
        .pane(detail.is_some())
        .empty(if counting {
            "絞り込んでいます"
        } else if have_session && status.packets > 0 {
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
            .child(actions)
            .child(stats)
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
    pub(crate) fn apply_filter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.tools.capture.is_none() {
            return;
        }
        match self.capture_filter(cx) {
            Ok(filter) => {
                if self.tools.filter != filter {
                    // 絞り込みに当てはまらないパケットの詳細を残さない
                    self.close_packet_detail();
                    self.tools.capture_rows.clear();
                    self.tools.total = 0;
                    self.tools.counting = true;
                }
                self.tools.filter = filter;
                self.tools.offset = 0;
                self.clear_status(Page::Capture, cx);
                self.refresh_capture(window, cx);
            }
            Err(error) => {
                self.tools.capture_fields.focus_wrong(window, cx);
                self.error(Page::Capture, error, cx);
            }
        }
    }

    fn start_capture(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.sample || self.tools.capture.is_some() || self.tools.starting_capture {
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
            "captures/{}-{}.pcap",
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
                tools.counting = false;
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

    pub fn capture_detail(&mut self, packet: usize, window: &Window, cx: &Context<Self>) {
        let Some(session) = self.tools.capture.clone() else {
            return;
        };
        let current = session.clone();
        self.tools.detail_request = Some(packet);
        self.background(
            Page::Capture,
            window,
            cx,
            move || session.detail(packet),
            move |app, result, _, cx| {
                if app.tools.detail_request != Some(packet)
                    || !app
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

    pub fn close_packet_detail(&mut self) {
        self.tools.detail = None;
        self.tools.detail_request = None;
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
        self.tools.counting = false;
        self.tools.capture_rows.clear();
        self.close_packet_detail();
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

    pub fn restart_elevated(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.closing || window.has_active_dialog(cx) || !self.can_restart_elevated(cx) {
            return;
        }
        if self.has_drafts(cx) {
            self.confirm_restart_elevated(window, cx);
        } else {
            self.launch_elevated(window, cx);
        }
    }

    pub fn confirm_restart_elevated(&self, window: &mut Window, cx: &mut Context<Self>) {
        let app = cx.entity().downgrade();
        window.open_dialog(cx, move |dialog, _, _| {
            let app = app.clone();
            dialog
                .title("管理者として開き直しますか？")
                .child("保存していない入力は消えます。")
                .entrance(DialogEntrance::None)
                .overlay_closable(false)
                .close_button(false)
                .on_ok(|_, _, _| false)
                .footer(
                    ui::bar()
                        .child(
                            ui::control("restart-cancel", "キャンセル")
                                .on_click(|_, window, cx| window.close_dialog(cx)),
                        )
                        .child(ui::primary("restart-confirm", "開き直す").on_click(
                            move |_, window, cx| {
                                window.close_dialog(cx);
                                _ = app.update(cx, |app, cx| {
                                    if app.can_restart_elevated(cx) {
                                        app.launch_elevated(window, cx);
                                    }
                                });
                            },
                        )),
                )
        });
    }

    fn can_restart_elevated(&mut self, cx: &mut Context<Self>) -> bool {
        if self.devices.saving
            || self.network.busy()
            || self.tools.starting_capture
            || self.tools.comm_opening
            || self.backend.monitor.running() != 0
            || self.backend.comm.running() != 0
            || self.network.has_runs()
            || self.tools.capture.is_some()
        {
            self.status(
                self.page,
                "実行中の処理を止め、取得結果を閉じてから開き直してください",
                true,
                cx,
            );
            return false;
        }
        true
    }

    fn launch_elevated(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.sample {
            return;
        }
        let page = self.page;
        let args = [
            "--restarted".into(),
            std::process::id().to_string(),
            self.backend.dir.display().to_string(),
        ];
        self.closing = true;
        self.background(
            page,
            window,
            cx,
            move || os::restart_elevated(&args),
            move |app, result, window, cx| match result {
                Ok(()) => {
                    window.remove_window();
                }
                Err(error) => {
                    app.closing = false;
                    app.error(page, error, cx);
                }
            },
        );
    }

    pub fn comm_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let tools = &mut self.tools;
        let mode = tools.mode;
        let connected = tools.comm_alive;
        let busy = connected || tools.comm_opening;
        let format = tools.format;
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
        let dropped = tools.dropped();
        // 狭い幅では、どの方式でも2行にする。方式を替えても下の表が動かない
        let narrow = ui::room(window) < 2. * WIDTH_FIELD_LG + WIDTH_FIELD_MD;
        let connection = ui::bar()
            .when(narrow, |bar| bar.flex_col().items_start())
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
            .child(
                ui::bar()
                    .child(ui::on_enter(inputs, cx, |app, window, cx| {
                        app.start_comm(window, cx)
                    }))
                    .child(
                        ui::bar()
                            .child(ui::primary("comm-start", start).disabled(busy).on_click(
                                cx.listener(|app, _, window, cx| app.start_comm(window, cx)),
                            ))
                            .child(ui::control("comm-stop", "終了").disabled(!busy).on_click(
                                cx.listener(|app, _, _, cx| {
                                    app.tools.end_comm(&app.backend.comm);
                                    cx.notify();
                                }),
                            )),
                    ),
            );
        let mut outgoing = ui::bar();
        let tools = &mut self.tools;
        if mode != Mode::Client {
            outgoing = outgoing
                .child(tools.comm_fields.field(
                    "peer",
                    "送り先（IPアドレス:ポート）",
                    "",
                    WIDTH_FIELD_MD,
                    window,
                    cx,
                ))
                .child(self.peer_picker(cx));
        }
        let tools = &mut self.tools;
        outgoing = outgoing.child(tools.comm_fields.field(
            "data",
            match format {
                DataFormat::Utf8 | DataFormat::Ascii => "送るデータ（例 <STX>READ<ETX>）",
                DataFormat::Hex => "送るデータ（例 02 30 31 03）",
                DataFormat::Bin => "送るデータ（例 00000010 00110000）",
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
                &[
                    (DataFormat::Utf8, "UTF-8"),
                    (DataFormat::Ascii, "ASCII"),
                    (DataFormat::Hex, "HEX"),
                    (DataFormat::Bin, "BIN"),
                ],
                format,
                true,
                cx,
                |app, format, _, _| app.tools.format = format,
            ))
            .child(
                ui::primary("comm-send", "送信")
                    .disabled(!connected)
                    .on_click(cx.listener(|app, _, window, cx| app.send_comm(window, cx))),
            );
        let first = self.tools.dropped();
        let keys = (first..self.tools.comm_count).map(|no| no as u64).collect();
        let selected = self
            .tools
            .open_log
            .and_then(|no| no.checked_sub(first))
            .filter(|row| *row < self.tools.comm_log.len());
        let detail = selected.map(|row| self.log_detail(&self.tools.comm_log[row], cx));
        let open = ui::row_callback(cx, move |app, row, _, cx| {
            app.tools.open_log = Some(first + row);
            cx.notify();
        });
        let slim = ui::cramped(LOG_WIDE, 4, window);
        let rows = Rc::new(
            self.tools
                .comm_log
                .iter()
                .map(|log| {
                    let mut cells = log.cells(format, 512, clock);
                    if !slim {
                        cells.swap(2, 3);
                    }
                    cells
                })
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
                        // 件数が増えても折り返さず、表が動かないようにする
                        div()
                            .flex()
                            .flex_1()
                            .min_w_0()
                            .overflow_hidden()
                            .whitespace_nowrap()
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
                            })
                            .when(dropped > 0, |line| {
                                line.child(
                                    div().text_color(cx.theme().muted_foreground).child(format!(
                                        "古い記録 {}件を消しました",
                                        ui::grouped(dropped)
                                    )),
                                )
                            }),
                    )
                    .child(
                        ui::control("comm-export", "記録をCSVに保存")
                            .disabled(rows.is_empty())
                            .on_click(cx.listener(|app, _, window, cx| {
                                let format = app.tools.format;
                                let rows = std::iter::once(
                                    LOG.iter().map(|col| col.name.to_owned()).collect(),
                                )
                                .chain(app.tools.comm_log.iter().map(|log| {
                                    log.cells(format, usize::MAX, moment)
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
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(
                        ui::table("comm-log", if slim { LOG } else { LOG_WIDE }, rows)
                            .keys(keys)
                            .click(open)
                            .selected(selected)
                            .pane(detail.is_some())
                            .follow(self.tools.comm_count, false)
                            .empty(
                                "相手とつなぐと、送ったデータと受け取ったデータが時刻の順に並びます",
                            )
                            .render(window, cx),
                    )
                    .children(detail),
            )
            .child(send)
    }

    /// つながっている相手から送り先を選ぶ
    fn peer_picker(&self, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let entered = self.tools.comm_fields.get("peer", cx);
        let everyone = self.tools.mode == Mode::Server && self.tools.peers.len() > 1;
        let names = everyone
            .then(|| EVERYONE.to_owned())
            .into_iter()
            .chain(self.tools.peers.iter().cloned())
            .collect::<Vec<_>>();
        let choices = names
            .iter()
            .map(|name| ui::Choice {
                label: name.clone().into(),
                chosen: entered == name.as_str(),
                heading: false,
            })
            .collect();
        ui::picker(
            "peer-picker",
            "送り先を選ぶ",
            self.tools.picking_peer,
            // 画面の下にあるので、上へ開く
            Anchor::BottomLeft,
            choices,
            cx,
            |app, open| app.tools.picking_peer = open,
            move |app, index, window, cx| {
                let name = names[index].clone();
                app.tools.comm_fields.set("peer", name, window, cx);
                app.tools.picking_peer = false;
                app.clear_status(Page::Comm, cx);
            },
        )
    }

    /// 選んでいた送り先が切れたら、古い値を残さない
    pub fn forget_peer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let left = std::mem::take(&mut self.tools.left);
        let fields = &mut self.tools.comm_fields;
        if self.tools.mode != Mode::Server || !left.contains(&fields.get("peer", cx).to_string()) {
            return;
        }
        fields.set("peer", "", window, cx);
        // 自分で終えたときは、相手が切ったと知らせない
        if !self.tools.comm_alive {
            return;
        }
        self.status(
            Page::Comm,
            "送り先の相手が切断しました。送り先を選び直してください",
            true,
            cx,
        );
    }

    /// 1つの記録の、途中で切らないデータ
    fn log_detail(&self, log: &Log, cx: &mut Context<Self>) -> Stateful<Div> {
        let format = self.tools.format;
        let data = log.data(format, usize::MAX);
        let size = log.data.as_ref().map_or(0, |data| data.len() / 2);
        let scroll = ui::list_scroll("comm-data", cx);
        let lines = Rc::new(match &log.data {
            Some(data) if format == DataFormat::Hex => data
                .as_bytes()
                .chunks(16)
                .map(|line| spaced(&String::from_utf8_lossy(line)))
                .collect(),
            _ => wrapped(&data),
        });
        let pane =
            ui::pane(
                "comm-detail",
                format!("{}の記録", log.kind),
                ui::close("close-log", cx, |app, _, _| app.tools.open_log = None),
                cx,
            )
            .child(ui::fact("日時", moment(log.at), cx))
            .when(!log.peer.is_empty(), |pane| {
                pane.child(ui::fact("相手", log.peer.clone(), cx))
            })
            .when(!log.text.is_empty(), |pane| pane.child(log.text.clone()))
            .when(log.data.is_some(), |pane| {
                pane.child(ui::fact(
                    "大きさ",
                    format!("{} バイト", ui::grouped(size)),
                    cx,
                ))
                .child(
                    ui::bar().child(ui::control("copy-log", "データをコピー").on_click(
                        cx.listener(move |app, _, _, cx| {
                            cx.write_to_clipboard(ClipboardItem::new_string(data.clone()));
                            app.status(Page::Comm, "データをコピーしました", false, cx);
                        }),
                    )),
                )
                .child(
                    // ui-original: 6万バイトのデータでも遅くならないよう、見えている行だけを描く。
                    uniform_list("comm-data", lines.len(), move |range, _, _| {
                        range
                            .map(|index| div().whitespace_nowrap().child(lines[index].clone()))
                            .collect::<Vec<_>>()
                    })
                    .track_scroll(&scroll)
                    .flex_1()
                    .min_h_0(),
                )
            });
        ui::readable(pane, "comm-detail", Some(&scroll), cx)
    }

    fn start_comm(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sample || self.tools.comm_alive || self.tools.comm_opening {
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
        self.tools.left.clear();
        let id = self.tools.session_id;
        let comm = self.backend.comm.clone();
        self.clear_status(Page::Comm, cx);
        self.background_async(
            Page::Comm,
            window,
            cx,
            async move { comm.open(id, spec).await },
            move |app, result, _, cx| {
                if let Err(error) = result {
                    // 止めた後に始めた、次の接続の状態は変えない
                    if app.tools.session_id == id {
                        app.tools.comm_opening = false;
                    }
                    if error.code == "cancelled" {
                        app.status(Page::Comm, error.message, false, cx);
                    } else {
                        app.error(Page::Comm, error, cx);
                    }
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
        let data = match self.tools.format {
            DataFormat::Utf8 => read_text(&text),
            DataFormat::Ascii => {
                if !text.is_ascii() {
                    input.focus("data", window, cx);
                    return self.status(
                        Page::Comm,
                        "ASCIIの文字か <0xA0> の形で入力してください",
                        true,
                        cx,
                    );
                }
                read_text(&text)
            }
            format => {
                let (radix, message) = match format {
                    DataFormat::Hex => (16, "16進数を2桁ずつ入力してください"),
                    _ => (2, "2進数を8桁ずつ入力してください"),
                };
                match netkit_core::comm::parse_bytes(&normalized(&text), radix) {
                    Some(data) => data,
                    None => {
                        input.focus("data", window, cx);
                        return self.status(Page::Comm, message, true, cx);
                    }
                }
            }
        };
        let peer = normalized(&input.get("peer", cx)).trim().to_owned();
        let peers = &self.tools.peers;
        let peer = match self.tools.mode {
            Mode::Client => String::new(),
            Mode::Server if peer == EVERYONE => String::new(),
            Mode::Server if peer.is_empty() && peers.len() > 1 => {
                input.focus("peer", window, cx);
                let message = "2台以上とつながっています。送り先を選んでください";
                return self.status(Page::Comm, message, true, cx);
            }
            Mode::Server if !peer.is_empty() && !peers.contains(&peer) => {
                input.focus("peer", window, cx);
                let message = format!(
                    "{peer} とはつながっていません。「送り先を選ぶ」から選び直してください"
                );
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
    use super::{DataFormat, LOG_ROWS, Mode, Tools, read_text, show_text, wrapped};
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
    fn long_data_is_kept_and_old_rows_are_counted() {
        let mut tools = Tools {
            session_id: 1,
            mode: Mode::Server,
            ..Tools::default()
        };
        let data = |hex: String| Event::Data {
            id: 1,
            at: 0,
            peer: "peer".into(),
            sent: false,
            hex,
        };
        tools.receive(data("41".repeat(300)));
        let log = &tools.comm_log[0];
        assert_eq!(
            log.data(DataFormat::Utf8, 512),
            format!("{}…", "A".repeat(256))
        );
        assert_eq!(log.data(DataFormat::Utf8, usize::MAX), "A".repeat(300));
        for _ in 0..LOG_ROWS {
            tools.receive(data("42".into()));
        }
        assert_eq!((tools.comm_log.len(), tools.dropped()), (LOG_ROWS, 1));
        assert_eq!(tools.comm_size, 2 * LOG_ROWS);
        assert_eq!(
            wrapped(&"あ".repeat(17)),
            ["あ".repeat(16), "あ".to_owned()]
        );
        assert_eq!(
            wrapped(&format!("{}<ETX>", "A".repeat(29))),
            ["A".repeat(29), "<ETX>".to_owned()]
        );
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
