//! 調査・監視・このPCのネットワーク設定。
use crate::{
    app::{Fields, NetKit, Page},
    backend::{Scan, ScanEvent},
    device::normalized,
    tokens::*,
    ui::{self, Tone},
};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, IconName, button::Button, input::InputEvent, switch::Switch,
    tooltip::Tooltip,
};
use netkit_core::{
    Error, Result, addr,
    ipconfig::{Cidr, IpConfig},
    monitor::State,
    now_ms,
    os::{self, Reply},
    scan,
    store::{Bucket, IpChange, Outage, Profile, Watch},
};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    net::Ipv4Addr,
    rc::Rc,
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
pub struct ScanState {
    pub fields: Fields,
    rows: BTreeMap<(Ipv4Addr, u16), ui::Cells>,
    pub pings: BTreeMap<Ipv4Addr, Vec<Reply>>,
    targets_changes: Option<Subscription>,
    stop: Option<CancellationToken>,
    method: &'static str,
    pub received: u32,
    /// 調べる宛先の数と、1つの宛先を調べる回数
    pub targets: u32,
    /// 調べた宛先、ポート、NIC。欄を書き換えた後も、結果がどの条件のものかを示す
    pub asked: SharedString,
    pub rounds: u32,
    /// 最後まで調べたか
    pub finished: bool,
    pub open_only: bool,
    /// NIC から決めて入れた宛先。NIC を替えたら入れ直す
    subnet: String,
    /// 詳細を開いた行。宛先と、同じ宛先の中で何番目か（ポート番号か、応答した機器の順）
    pub selected: Option<(Ipv4Addr, u16)>,
    /// 調べた範囲にある、このPCのIPアドレス。NICに2つ以上付いていることもある
    own: BTreeSet<Ipv4Addr>,
    /// 調べるのに使った、このPCのNICのMACアドレス
    pub own_mac: String,
    pub owners: BTreeMap<Ipv4Addr, Vec<scan::Owner>>,
}

/// 変更の前と後。追加は前が、削除は後がない
type Step<T> = (Option<T>, Option<T>);

/// Ctrl+Z で戻す操作
pub struct History<T> {
    undo: Vec<Step<T>>,
    redo: Vec<Step<T>>,
}

impl<T> Default for History<T> {
    fn default() -> Self {
        Self {
            undo: Vec::new(),
            redo: Vec::new(),
        }
    }
}

impl<T: Clone> History<T> {
    fn push(&mut self, step: Step<T>) {
        self.undo.push(step);
        self.redo.clear();
        if self.undo.len() > 20 {
            self.undo.remove(0);
        }
    }

    /// 次に戻す（やり直す）操作と、その結果あるべき値
    fn peek(&self, back: bool) -> Option<Step<T>> {
        let (before, after) = if back { &self.undo } else { &self.redo }.last()?.clone();
        Some(if back {
            (after, before)
        } else {
            (before, after)
        })
    }

    fn done(&mut self, back: bool) {
        let (from, to) = if back {
            (&mut self.undo, &mut self.redo)
        } else {
            (&mut self.redo, &mut self.undo)
        };
        to.extend(from.pop());
    }
}

const WATCH_KEYS: [&str; 6] = ["name", "host", "port", "interval", "timeout", "fails"];
const IP_KEYS: [&str; 6] = ["addresses", "gateways", "dns", "name", "group", "masks"];

/// 監視の入力欄の値
#[derive(Clone, PartialEq)]
struct WatchForm {
    values: [String; 6],
    tcp: bool,
    enabled: bool,
}

impl WatchForm {
    fn of(watch: Option<&Watch>) -> Self {
        match watch {
            Some(w) => Self {
                values: [
                    w.name.clone(),
                    w.host.to_string(),
                    if w.port > 0 {
                        w.port.to_string()
                    } else {
                        String::new()
                    },
                    w.interval_ms.to_string(),
                    w.timeout_ms.to_string(),
                    w.fails.to_string(),
                ],
                tcp: w.method == "tcp",
                enabled: w.enabled,
            },
            None => Self {
                values: ["", "", "", "1000", "1000", "3"].map(str::to_owned),
                tcp: false,
                enabled: true,
            },
        }
    }
}

/// IP設定の入力欄の値
#[derive(Clone, PartialEq)]
struct IpForm {
    values: [String; 6],
    masks: bool,
    fixed: bool,
    active: Option<i64>,
    device: Option<(Ipv4Addr, String)>,
}

impl IpForm {
    /// CIDRとサブネットマスクの表記の違いを除いて、値が同じか
    fn same_values(&self, other: &Self) -> bool {
        let plain = |form: &Self| {
            let mut form = form.clone();
            let mask_text = form.masks.then(|| normalized(&form.values[5]));
            if let Ok(addresses) = netkit_core::ipconfig::parse_addresses(
                &normalized(&form.values[0]),
                mask_text.as_deref(),
            ) {
                (form.values[0], form.values[5]) = format_addresses(&addresses, false);
                form.masks = false;
            }
            form
        };
        plain(self) == plain(other)
    }
}

/// 監視の画面で戻せるもの
#[derive(Clone)]
enum WatchItem {
    Edit(Watch),
    /// まとめて始めた、または止めた監視
    Switch(Vec<i64>, bool),
}

/// IP設定の画面で戻せるもの。欄の値を写す操作と、登録の変更を同じ順に戻す
#[derive(Clone)]
enum IpItem {
    Form(IpForm),
    Profile(Profile),
    Applied(Applied),
}

/// NICに適用した設定
#[derive(Clone, PartialEq)]
struct Applied {
    guid: String,
    config: IpConfig,
}

/// 適用してよいかを確かめている間の、変更の内容
pub struct Asking {
    guid: String,
    config: IpConfig,
    /// 履歴に残す設定名
    label: String,
    device: Option<String>,
    from_form: bool,
    /// 適用を元に戻す（true）か、やり直す（false）とき
    step: Option<bool>,
}

#[derive(Default)]
pub struct Network {
    pub states: Vec<State>,
    pub scans: HashMap<Page, ScanState>,
    watch: Fields,
    pub selected_watch: Option<i64>,
    editing_watch: bool,
    watch_enabled: bool,
    watch_tcp: bool,
    watch_steps: History<WatchItem>,
    /// 通信断の間に止めた監視。押した行が動かないよう、応答が戻るか画面を開き直すまで元の場所に残す
    pub held: HashSet<i64>,
    saving_watch: bool,
    /// 保存せずに別の行へ移ったときの、書きかけの値
    watch_drafts: HashMap<i64, WatchForm>,
    pub history: bool,
    pub buckets: Vec<Bucket>,
    pub outages: Vec<Outage>,
    pub ip: Fields,
    ip_fixed: bool,
    ip_touched: bool,
    ip_masks: bool,
    ip_device: Option<(Ipv4Addr, String)>,
    profiles: Vec<Profile>,
    ip_steps: History<IpItem>,
    /// NIC から写した値。手で変えていなければ、NIC を替えたときに入れ直す
    ip_base: Option<IpForm>,
    ip_changes: Vec<IpChange>,
    active_profile: Option<i64>,
    pub settings_history: bool,
    pub applying: bool,
    pub open_nic: Option<String>,
    /// 台帳から宛先を選ぶ一覧を開いているか
    pub picking_targets: bool,
    /// 適用してよいかを確かめている、NICと設定
    pub ip_asking: Option<Asking>,
    saving_profile: bool,
}

impl Network {
    pub fn busy(&self) -> bool {
        self.applying || self.saving_profile || self.saving_watch
    }

    pub fn has_runs(&self) -> bool {
        self.scans.values().any(|scan| scan.stop.is_some())
    }
    pub fn cancel_runs(&self) {
        for run in self.scans.values() {
            if let Some(stop) = &run.stop {
                stop.cancel();
            }
        }
    }
    fn ip_input(&self, cx: &App) -> IpForm {
        IpForm {
            values: self.ip.values(IP_KEYS, cx),
            fixed: self.ip_fixed,
            masks: self.ip_masks,
            active: self.active_profile,
            device: self.ip_device.clone(),
        }
    }

    /// 状態が変わったかを見分けるための一覧
    pub fn changes(&self) -> Vec<(i64, &'static str)> {
        self.states.iter().map(|s| (s.watch.id, s.state)).collect()
    }

    /// 書きかけを捨てて閉じる
    pub fn discard_watch(&mut self) {
        // 詳細を開いていなければ、ほかの書きかけに触れない
        if self.editing_watch {
            self.watch_drafts
                .remove(&self.selected_watch.unwrap_or_default());
        }
        self.close_watch();
    }

    /// 止まっている機器を先に並べた、今の状態
    fn sorted_states(&self) -> Vec<State> {
        let mut states = self.states.clone();
        states.sort_by_key(|state| {
            let id = state.watch.id;
            let held = state.state != "up" && self.held.contains(&id);
            (state.state != "down" && !held, id)
        });
        states
    }

    pub fn close_watch(&mut self) {
        self.editing_watch = false;
        self.selected_watch = None;
        self.buckets.clear();
    }
}

const NAME: ui::Col = ui::col("機器名", 2., 136.);
const ADDRESS: ui::Col = ui::col("IPアドレス", 0.6, 116.);
// 狭い幅で詳細を開いても、結果までは残す
const PING: &[ui::Col] = &[
    ADDRESS,
    ui::col("機器名", 2., 128.),
    ui::col("結果", 1., 88.),
    ui::col("応答", 0.5, 64.).right(),
    ui::col("平均（ms）", 0.6, 96.).right(),
    ui::col("最小（ms）", 0.6, 96.).right(),
    ui::col("最大（ms）", 0.6, 96.).right(),
];
const PORTS: &[ui::Col] = &[
    ADDRESS,
    NAME,
    ui::col("ポート", 0.4, 72.).right(),
    ui::col("状態", 1.4, 136.),
    ui::col("接続まで（ms）", 0.6, 120.).right(),
];
// 狭い幅で詳細を開いても、台帳との照合までは残す
const OWNERS: &[ui::Col] = &[
    ADDRESS,
    ui::col("機器名", 1.4, 128.),
    ui::col("台帳との照合", 0.6, 120.),
    ui::col("MACアドレス", 0.6, 152.),
    ui::col("メーカー", 2., 172.),
    ui::col("応答回数", 0.4, 88.).right(),
];
const WATCHES: &[ui::Col] = &[
    ui::col("状態", 0.2, 88.),
    ui::col("機器名", 3., 176.),
    ui::col("応答（ms）", 0.2, 96.).right(),
    ui::col("続いている時間", 0.4, 116.).right(),
    // 「PCのNIC切断」が狭い幅でも切れない幅
    ui::col("理由", 1., 120.),
    ADDRESS,
    ui::col("方法", 0.6, 88.),
];
/// 監視の行末の「開始」「停止」
const SWITCH_WIDTH: f32 = 88.;
const OUTAGES: &[ui::Col] = &[
    ui::col("通信断", 0.6, 148.),
    ui::col("機器名", 2., 180.),
    ui::col("復旧", 0.6, 148.),
    ui::col("止まった時間", 0.6, 100.).right(),
    ui::col("理由", 1.4, 112.),
    ADDRESS,
];
const PROFILES: &[ui::Col] = &[
    ui::col("設定名", 2., 144.),
    ui::col("IPアドレス", 1., 136.),
    ui::col("設備", 1., 88.),
];
// 狭い幅でも、選ぶと欄に入る「変更前」までは残す
const CHANGES: &[ui::Col] = &[
    ui::col("日時", 0.4, 128.),
    ui::col("NIC", 1., 104.),
    ui::col("変更前", 1., 136.),
    ui::col("変更後", 1., 136.),
    ui::col("設定名", 1., 136.),
];
const NICS: &[ui::Col] = &[
    ui::col("NIC", 1., 120.),
    ui::col("状態", 0.4, 72.),
    ui::col("IPアドレス", 0.8, 192.),
    ui::col("割り当て", 0.4, 80.),
    ui::col("エラーと破棄", 0.4, 112.).right(),
    ui::col("リンク速度", 0.4, 96.).right(),
    ui::col("説明", 2.4, 160.),
];

/// 1つの宛先への Ping を1行にまとめる
fn ping_row(ip: Ipv4Addr, name: SharedString, replies: &[Reply], count: u32) -> ui::Cells {
    let times = replies
        .iter()
        .filter_map(|reply| match reply {
            Reply::Ok { rtt, .. } => Some(*rtt),
            _ => None,
        })
        .collect::<Vec<_>>();
    let known = !name.is_empty();
    let bad = if known || !times.is_empty() {
        Tone::Bad
    } else {
        // 範囲を調べたときの、台帳にない空きアドレスは異常ではない
        Tone::Muted
    };
    let result = if times.len() == replies.len() {
        "応答あり".into()
    } else if !times.is_empty() {
        ui::toned("一部失敗", bad)
    } else {
        ui::toned(replies.last().map_or("待機中".into(), reply_text), bad)
    };
    let time = |value: Option<u32>| value.map_or("".into(), |value| format_ms(value).into());
    let average = (!times.is_empty()).then(|| {
        (times.iter().map(|time| u64::from(*time)).sum::<u64>() / times.len() as u64) as u32
    });
    vec![
        ip.to_string().into(),
        name.into(),
        result,
        format!("{}/{count}", times.len()).into(),
        time(average),
        time(times.iter().min().copied()),
        time(times.iter().max().copied()),
    ]
}

fn reply_text(reply: &Reply) -> String {
    match reply {
        Reply::Ok { .. } => "応答あり".into(),
        Reply::Timeout => "応答なし".into(),
        Reply::Unreachable { .. } => "到達不能".into(),
        Reply::Failed { message } => message.clone(),
    }
}

/// 応答した機器のMACアドレスを、台帳と比べる
/// own は、このPCのIPアドレスのときだけ、このPCのMACアドレスを渡す
fn compare(registered: Option<&String>, mac: &str, own: Option<&String>) -> ui::Cell {
    match registered {
        _ if own.is_some_and(|own| own == mac) => ui::toned("このPC", Tone::Muted),
        _ if own.is_some() => ui::toned("このPC以外", Tone::Bad),
        None => ui::toned("台帳にない", Tone::Muted),
        Some(registered) if registered.is_empty() => ui::toned("MAC未登録", Tone::Muted),
        Some(registered) if registered == mac => "一致".into(),
        Some(_) => ui::toned("台帳と違う機器", Tone::Bad),
    }
}

impl NetKit {
    pub fn use_device(
        &mut self,
        page: Page,
        ip: SharedString,
        name: SharedString,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match page {
            Page::Ping | Page::Ports => {
                self.network
                    .scans
                    .entry(page)
                    .or_default()
                    .fields
                    .set("targets", ip, window, cx);
            }
            Page::Capture => {
                self.tools.capture_fields.set("hosts", ip, window, cx);
            }
            Page::Monitor => {
                self.edit_watch(None, window, cx);
                self.network.watch.set("host", ip, window, cx);
                self.network.watch.set("name", name, window, cx);
            }
            _ => {}
        }
        self.go(page, window, cx);
    }

    /// 選んだ NIC と同じネットワークの範囲
    fn subnet(&self) -> String {
        self.nics
            .iter()
            .find(|nic| Some(&nic.guid) == self.nic.as_ref())
            .and_then(|nic| nic.addresses.first())
            .map_or(String::new(), |address| {
                // 広いネットワークでも、最初から調べるのは256台分までにする
                let prefix = address.prefix.clamp(24, 32);
                let network = u32::from(address.ip)
                    & u32::MAX.checked_shl(32 - u32::from(prefix)).unwrap_or(0);
                format!("{}/{prefix}", Ipv4Addr::from(network))
            })
    }

    pub fn scan_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let page = self.page;
        let arp = matches!(page, Page::Arp | Page::Duplicate);
        let subnet = if arp { self.subnet() } else { String::new() };
        let names = self
            .devices
            .ledger
            .devices
            .iter()
            .filter_map(|device| {
                Some((
                    device.ip.parse().ok()?,
                    (device.name.clone().into(), device.mac.clone()),
                ))
            })
            .collect::<HashMap<Ipv4Addr, (SharedString, String)>>();
        let from_ledger = matches!(page, Page::Ping | Page::Ports)
            .then(|| self.target_picker(page, cx).into_any_element());
        let state = self.network.scans.entry(page).or_default();
        let fields = &mut state.fields;
        if arp && subnet != state.subnet {
            if fields.get("targets", cx) == state.subnet {
                fields.set("targets", subnet.clone(), window, cx);
            }
            state.subnet = subnet.clone();
        }
        let running = state.stop.is_some();
        // 次に調べる件数は欄に、調べ終えた件数と条件は結果に出す
        let entered = addr::parse_targets(&normalized(&fields.get("targets", cx)))
            .map_or(0, |list| list.len());
        let input = fields.entity("targets", window, cx);
        if state.targets_changes.is_none() {
            state.targets_changes =
                Some(
                    cx.subscribe_in(&input, window, |_, _, event: &InputEvent, _, cx| {
                        if matches!(event, InputEvent::Change) {
                            cx.notify();
                        }
                    }),
                );
        }
        let mut inputs = ui::bar().child(ui::field(
            format!("次の宛先 {}件（例 192.168.3.0/24）", ui::grouped(entered)),
            &input,
            WIDTH_FIELD_LG,
            cx,
        ));
        inputs = inputs.children(from_ledger);
        let numbers: &[_] = match page {
            Page::Ping => &[
                ("count", "送信回数", "4"),
                ("interval", "間隔（ms）", "1000"),
                ("timeout", "待ち時間（ms）", "1000"),
                ("size", "サイズ（バイト）", "32"),
            ],
            Page::Ports => &[
                ("ports", "ポート", "80, 443"),
                ("timeout", "待ち時間（ms）", "1000"),
            ],
            Page::Duplicate => &[("rounds", "問い合わせ回数", "5")],
            _ => &[],
        };
        for (key, label, default) in numbers {
            let width = if *key == "ports" {
                WIDTH_FIELD_MD
            } else {
                WIDTH_FIELD_SM
            };
            inputs = inputs.child(fields.field(key, label, default, width, window, cx));
        }
        let (start, empty) = match page {
            Page::Ping => (
                "送信を開始",
                "宛先を入れて送信すると、宛先ごとの応答時間が並びます",
            ),
            Page::Ports => (
                "確認を開始",
                "宛先とポートを入れて確認すると、開いているポートがわかります",
            ),
            Page::Arp => (
                "探索を開始",
                "探索すると、同じネットワークで応答した機器が並びます",
            ),
            _ => (
                "調査を開始",
                "調査すると、2台以上が使っているIPアドレスが並びます",
            ),
        };
        let columns = match page {
            Page::Ping => PING,
            Page::Ports => PORTS,
            // 1回しか問い合わせないので、応答回数は出さない
            Page::Arp => &OWNERS[..OWNERS.len() - 1],
            _ => OWNERS,
        };
        // 同じIPアドレスを別の機器も使っているときに、その機器を「このPC」と呼ばない
        let name = |ip: &Ipv4Addr, mac: Option<&str>| match names.get(ip) {
            // 重複しているときは、台帳の機器ではないほうに機器名を付けない
            Some((_, known))
                if page == Page::Duplicate
                    && !known.is_empty()
                    && mac.is_some_and(|mac| mac != known) =>
            {
                SharedString::default()
            }
            Some((name, _)) => name.clone(),
            None if state.own.contains(ip) && mac == Some(state.own_mac.as_str()) => {
                "このPC".into()
            }
            None => SharedString::default(),
        };
        let (at, rows): (Vec<_>, Vec<_>) = if page == Page::Ping {
            state
                .pings
                .iter()
                .map(|(ip, replies)| {
                    let row = ping_row(*ip, name(ip, None), replies, state.rounds);
                    ((*ip, 0), row)
                })
                .unzip()
        } else {
            state
                .rows
                .iter()
                .filter(|(_, row)| {
                    page != Page::Ports || !state.open_only || row[2].text == "開いている"
                })
                .map(|(at, row)| {
                    let ip = &at.0;
                    let mut row = row.clone();
                    let mac = arp.then(|| row[1].text.clone());
                    if let Some(mac) = &mac {
                        row.insert(
                            1,
                            compare(
                                names.get(ip).map(|d| &d.1),
                                mac,
                                state.own.contains(ip).then_some(&state.own_mac),
                            ),
                        );
                    } else if !names.contains_key(ip) && row[2].tone == Tone::Bad {
                        // 範囲を調べたときの、台帳にない空きアドレスは異常ではない
                        row[2].tone = Tone::Muted;
                    }
                    row.insert(1, name(ip, mac.as_deref()).into());
                    row.truncate(columns.len());
                    (*at, row)
                })
                .unzip()
        };
        let rows = Rc::new(rows);
        let targets = ui::grouped(state.targets);
        let ping_summary = (page == Page::Ping).then(|| {
            let answered = state
                .pings
                .values()
                .filter(|replies| {
                    replies
                        .iter()
                        .any(|reply| matches!(reply, Reply::Ok { .. }))
                })
                .count();
            let silent = state
                .pings
                .values()
                .filter(|replies| {
                    replies.len() == state.rounds as usize
                        && replies
                            .iter()
                            .all(|reply| !matches!(reply, Reply::Ok { .. }))
                })
                .count();
            let sent = state.pings.values().map(Vec::len).sum::<usize>();
            ui::summary(
                [
                    (
                        "測定対象",
                        format!("{}件", ui::grouped(state.targets)).into(),
                    ),
                    ("応答あり", format!("{}件", ui::grouped(answered)).into()),
                    (
                        "応答なし",
                        ui::toned(
                            format!("{}件", ui::grouped(silent)),
                            if silent > 0 { Tone::Bad } else { Tone::Plain },
                        ),
                    ),
                    (
                        "送信",
                        format!(
                            "{} / {}回",
                            ui::grouped(sent),
                            ui::grouped(state.targets * state.rounds)
                        )
                        .into(),
                    ),
                ],
                cx,
            )
        });
        let progress = match page {
            _ if state.targets == 0 => String::new(),
            Page::Ping => String::new(),
            Page::Ports => {
                let open = state
                    .rows
                    .values()
                    .filter(|row| row[2].text == "開いている");
                format!(
                    "開いている {}件　確認済み {} / {}件",
                    ui::grouped(open.count()),
                    ui::grouped(state.rows.len()),
                    ui::grouped(state.targets * state.rounds)
                )
            }
            Page::Arp => format!(
                "応答した機器 {}件　確認済み {} / {targets}件",
                ui::grouped(rows.len()),
                ui::grouped(state.received)
            ),
            _ => format!(
                "重複 {}件　{targets}件の宛先を {} / {}回 確認済み",
                ui::grouped(at.iter().map(|at| at.0).collect::<BTreeSet<_>>().len()),
                state.received / state.targets,
                state.rounds
            ),
        };
        let progress = match state.method {
            _ if page == Page::Ping => String::new(),
            "" => progress,
            method => format!("{progress}　{method}"),
        };
        let empty = match (page, running) {
            (_, true) => "調べています",
            (Page::Ports, _) if !state.rows.is_empty() && state.finished => {
                "開いているポートはありません"
            }
            (Page::Ports, _) if !state.rows.is_empty() => {
                "途中で止めました。止めるまでに開いているポートは見つかっていません"
            }
            (Page::Duplicate | Page::Arp, _) if state.targets > 0 && !state.finished => {
                "途中で止めました。止めるまでに見つかったものはありません"
            }
            (Page::Duplicate, _) if state.finished => {
                "調べた範囲に、重複しているIPアドレスは見つかりませんでした"
            }
            (Page::Arp, _) if state.finished => "調べた範囲に、応答した機器はありません",
            _ => empty,
        };
        let asked = Some(state.asked.clone())
            .filter(|asked| !asked.is_empty())
            .map(|asked| {
                let full = asked.clone();
                div()
                    .id("scan-asked")
                    .min_w_0()
                    .truncate()
                    .text_color(cx.theme().muted_foreground)
                    .tooltip(move |window, cx| Tooltip::new(full.clone()).build(window, cx))
                    .child(format!("調べた条件　{asked}"))
            });
        // 狭い幅では件数の横に入りきらないので、次の行に出す
        let narrow = matches!(page, Page::Ping | Page::Ports)
            && ui::room(window) < 2. * WIDTH_PANE + WIDTH_FIELD_LG;
        let (measured, beside, below) = match page {
            // 調べる前から場所を取り、結果が出ても表を動かさない
            _ if narrow => (None, None, Some(div().h(px(SPACING_6)).children(asked))),
            Page::Ping => (asked, None, None),
            _ => (None, asked, None),
        };
        let open_only = state.open_only;
        let export = rows.clone();
        let selected = state
            .selected
            .filter(|_| page != Page::Ports)
            .filter(|selected| at.contains(selected));
        let row = selected.and_then(|selected| at.iter().position(|at| *at == selected));
        let keys = at
            .iter()
            .map(|(ip, index)| u64::from(u32::from(*ip)) << 16 | u64::from(*index))
            .collect();
        let named = selected.map(|(ip, index)| {
            let owners = state.owners.get(&ip);
            let mac = owners.and_then(|owners| owners.get(usize::from(index)));
            (ip, name(&ip, mac.map(|owner| owner.mac.as_str())))
        });
        let detail = named.map(|(ip, name)| self.scan_detail(page, ip, name, cx));
        let select = ui::row_callback(cx, move |view, index, _, cx| {
            view.network.scans.entry(page).or_default().selected = Some(at[index]);
            cx.notify();
        });
        let form = ui::bar()
            .child(ui::on_enter(inputs, cx, move |view, window, cx| {
                view.start_scan(page, window, cx)
            }))
            .child(ui::primary("scan-start", start).disabled(running).on_click(
                cx.listener(move |view, _, window, cx| view.start_scan(page, window, cx)),
            ))
            .child(
                ui::control("scan-stop", "停止")
                    .disabled(!running)
                    .on_click(cx.listener(move |view, _, _, cx| {
                        if let Some(stop) = view
                            .network
                            .scans
                            .get(&page)
                            .and_then(|state| state.stop.as_ref())
                        {
                            stop.cancel();
                            view.status(page, "停止中", false, cx);
                        }
                    })),
            )
            .child(
                ui::control(
                    "scan-export",
                    if page == Page::Ports && open_only {
                        "開いているポートをCSVに保存"
                    } else {
                        "CSVに保存"
                    },
                )
                // 長いほうの言葉の幅を取っておき、絞り込んでも折り返しを変えない
                .when(page == Page::Ports, |button| {
                    button.w(px(WIDTH_FIELD_MD + SPACING_6))
                })
                .disabled(export.is_empty())
                .on_click(cx.listener(move |view, _, window, cx| {
                    let csv = std::iter::once(columns.iter().map(|c| c.name.to_owned()).collect())
                        .chain(
                            export
                                .iter()
                                .map(|row| row.iter().map(ToString::to_string).collect()),
                        )
                        .collect();
                    let part = if page == Page::Ports && open_only {
                        "開いているポートだけを "
                    } else {
                        ""
                    };
                    view.save_part(page, "調査結果.csv", csv, part, window, cx);
                })),
            );
        let id = match page {
            Page::Ping => "ping-results",
            Page::Ports => "port-results",
            Page::Arp => "arp-results",
            _ => "duplicate-results",
        };
        let mut table = ui::table(id, columns, rows)
            .keys(keys)
            .selected(row)
            .pane(detail.is_some())
            .empty(empty);
        if page != Page::Ports {
            table = table.click(select);
        }
        let table = table.render(window, cx);
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .gap_3()
            .child(form)
            .children(ping_summary.map(|summary| summary.children(measured)))
            .when(page != Page::Ping, |body| {
                body.child(
                    div()
                        .flex()
                        .items_center()
                        .gap_4()
                        .h(px(HEIGHT_CONTROL))
                        .when(page == Page::Ports, |line| {
                            line.child(ui::choice(
                                "port-view",
                                &[(false, "すべて"), (true, "開いているポートだけ")],
                                open_only,
                                true,
                                cx,
                                |view, open, _, _| {
                                    view.network.scans.entry(Page::Ports).or_default().open_only =
                                        open
                                },
                            ))
                        })
                        .child(
                            div()
                                .flex_none()
                                .text_color(cx.theme().muted_foreground)
                                .child(progress),
                        )
                        .children(beside),
                )
            })
            .children(below)
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(table)
                    .children(detail),
            )
    }

    /// 選んだ宛先の、1回ごとの応答か、応答した機器
    fn scan_detail(
        &self,
        page: Page,
        ip: Ipv4Addr,
        name: SharedString,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let state = &self.network.scans[&page];
        let address = ip.to_string();
        let device = self.devices.ledger.devices.iter().find(|d| d.ip == address);
        let known = device.is_some();
        let close = ui::close("close-scan-detail", cx, move |view, _, _| {
            view.network.scans.entry(page).or_default().selected = None;
        });
        let mut pane = ui::pane("scan-detail", ip.to_string(), close, cx);
        if !name.is_empty() {
            pane = pane.child(ui::fact("機器名", name, cx));
        } else {
            let label = if known {
                "台帳と違う機器"
            } else {
                "台帳にない"
            };
            pane = pane.child(ui::fact("機器名", ui::toned(label, Tone::Muted), cx));
        }
        if let Some(replies) = state.pings.get(&ip).filter(|_| page == Page::Ping) {
            pane = pane.children(replies.iter().enumerate().map(|(index, reply)| {
                // 一覧と同じく、台帳にない空きアドレスの応答なしは異常ではない
                let failed = if known || replies.iter().any(|r| matches!(r, Reply::Ok { .. })) {
                    Tone::Bad
                } else {
                    Tone::Muted
                };
                let value = match reply {
                    Reply::Ok { rtt, ttl } => format!("{} ms　TTL {ttl}", format_ms(*rtt)).into(),
                    Reply::Unreachable { from: Some(from) } => {
                        ui::toned(format!("到達不能（{from} から通知）"), failed)
                    }
                    reply => ui::toned(reply_text(reply), failed),
                };
                ui::fact(format!("{}回目", index + 1), value, cx)
            }));
        }
        let owners = state.owners.get(&ip).cloned().unwrap_or_default();
        if let Some(device) = device.filter(|_| page != Page::Ping) {
            pane = pane.child(ui::fact(
                "台帳のMACアドレス",
                if device.mac.is_empty() {
                    ui::toned("未登録", Tone::Muted)
                } else {
                    device.mac.clone().into()
                },
                cx,
            ));
        }
        if let Some(device) = device.filter(|d| page != Page::Ping && !d.maker.is_empty()) {
            pane = pane.child(ui::fact("台帳のメーカー", device.maker.clone(), cx));
        }
        let picked = state.selected.map_or(0, |(_, index)| usize::from(index));
        pane = pane.children(owners.iter().enumerate().map(|(index, owner)| {
            div()
                // 2台以上あるときは、一覧で選んだほうに同じ色を付ける
                .when(owners.len() > 1 && index == picked, |block| {
                    block.bg(cx.theme().accent)
                })
                .flex()
                .flex_col()
                .gap_1()
                .child(ui::fact("応答したMACアドレス", owner.mac.clone(), cx))
                .when(known || state.own.contains(&ip), |block| {
                    block.child(ui::fact(
                        "台帳との照合",
                        compare(
                            device.map(|d| &d.mac),
                            &owner.mac,
                            state.own.contains(&ip).then_some(&state.own_mac),
                        ),
                        cx,
                    ))
                })
                .child(ui::fact("メーカー", owner.vendor.unwrap_or("不明"), cx))
                .when(page == Page::Duplicate, |facts| {
                    facts.child(ui::fact("応答回数", format!("{}回", owner.count), cx))
                })
        }));
        let owner = owners.first().filter(|_| owners.len() == 1).cloned();
        // 台帳と同じなら、更新するものがない
        let same = device.is_some_and(|d| {
            owner.as_ref().is_some_and(|owner| {
                d.mac == owner.mac && (!d.maker.is_empty() || owner.vendor.is_none())
            })
        });
        pane.when_some(owner.filter(|_| !same), |pane, owner| {
            let button = if device.is_some_and(|d| d.mac == owner.mac) {
                ui::control("arp-register", "メーカーを台帳に入れる")
            } else if known {
                ui::primary("arp-register", "台帳を更新")
            } else {
                ui::primary("arp-register", "台帳に追加")
            };
            pane.child(ui::bar().child(button.on_click(
                cx.listener(move |view, _, window, cx| view.register_arp(ip, &owner, window, cx)),
            )))
        })
    }

    /// 台帳にある機器を、グループごとか1台ずつ選んで宛先に入れる
    fn target_picker(&self, page: Page, cx: &mut Context<Self>) -> impl IntoElement + use<> {
        let text = self
            .network
            .scans
            .get(&page)
            .map_or(SharedString::default(), |scan| {
                scan.fields.get("targets", cx)
            });
        // 範囲で入れた宛先も、選んでいるものとして印を付ける
        let entered = addr::parse_targets(&normalized(&text)).unwrap_or_default();
        let entered = entered
            .into_iter()
            .map(|ip| ip.to_string())
            .collect::<HashSet<_>>();
        let ledger = &self.devices.ledger;
        let mut choices = Vec::new();
        let mut targets = Vec::new();
        for group in &ledger.groups {
            let members = ledger
                .devices
                .iter()
                .filter(|d| d.group == *group)
                .filter_map(|d| Some((d, d.ip.parse::<Ipv4Addr>().ok()?)))
                .collect::<Vec<_>>();
            if members.is_empty() {
                continue;
            }
            let chosen = |ip: &String| entered.contains(ip);
            choices.push(ui::Choice {
                label: format!("{group}（{}台）", members.len()).into(),
                chosen: members.iter().all(|(d, _)| chosen(&d.ip)),
                heading: true,
            });
            targets.push(members.iter().map(|(_, ip)| *ip).collect::<Vec<_>>());
            for (device, ip) in members {
                choices.push(ui::Choice {
                    label: format!("{}　{}", device.ip, device.name).into(),
                    chosen: chosen(&device.ip),
                    heading: false,
                });
                targets.push(vec![ip]);
            }
        }
        ui::picker(
            "target-picker",
            "台帳から選ぶ",
            self.network.picking_targets,
            Anchor::TopLeft,
            choices,
            cx,
            |view, open| view.network.picking_targets = open,
            move |view, index, window, cx| {
                let fields = &mut view.network.scans.entry(page).or_default().fields;
                let text = toggle_targets(&fields.get("targets", cx), &targets[index]);
                fields.set("targets", text, window, cx);
                cx.notify();
            },
        )
    }

    fn start_scan(&mut self, page: Page, window: &mut Window, cx: &mut Context<Self>) {
        if self.sample {
            return;
        }
        let spec = (|| {
            let fields = &self.network.scans[&page].fields;
            let nic = self.nic_required()?;
            let targets = addr::parse_targets(&normalized(&fields.get("targets", cx)))
                .map_err(|error| fields.wrong("targets", error.message))?;
            match page {
                Page::Ping => Ok(Scan::Ping(scan::PingSpec {
                    targets,
                    nic,
                    count: fields.number("count", "送信回数", 1..=1000, "回", cx)?,
                    interval_ms: fields.number("interval", "間隔", 0..=60_000, " ms", cx)?,
                    timeout_ms: fields.number("timeout", "待ち時間", 50..=60_000, " ms", cx)?,
                    size: fields.number("size", "サイズ", 0..=1472, "バイト", cx)?,
                })),
                Page::Ports => Ok(Scan::Ports(scan::PortSpec {
                    targets,
                    nic,
                    ports: addr::parse_ports(&normalized(&fields.get("ports", cx)))
                        .map_err(|error| fields.wrong("ports", error.message))?,
                    timeout_ms: fields.number("timeout", "待ち時間", 50..=60_000, " ms", cx)?,
                })),
                _ => Ok(Scan::Arp(scan::ArpSpec {
                    targets,
                    nic,
                    rounds: if page == Page::Duplicate {
                        fields.number("rounds", "問い合わせ回数", 1..=100, "回", cx)?
                    } else {
                        1
                    },
                })),
            }
        })();
        let spec = match spec {
            Ok(spec) => spec,
            Err(error) => {
                self.network.scans[&page].fields.focus_wrong(window, cx);
                return self.error(page, error, cx);
            }
        };
        let (targets, rounds) = match &spec {
            Scan::Ping(spec) => (spec.targets.len(), spec.count),
            Scan::Ports(spec) => (spec.targets.len(), spec.ports.len() as u32),
            Scan::Arp(spec) => (spec.targets.len(), spec.rounds),
        };
        let (own_mac, nic_name) = (self.nics.iter())
            .find(|nic| Some(&nic.guid) == self.nic.as_ref())
            .map_or_else(Default::default, |nic| (nic.mac.clone(), nic.name.clone()));
        let stop = CancellationToken::new();
        let state = self
            .network
            .scans
            .get_mut(&page)
            .expect("画面の入力欄がある");
        if state.stop.is_some() {
            return;
        }
        state.stop = Some(stop.clone());
        state.asked = asked(page, &state.fields, &nic_name, cx);
        state.rows.clear();
        state.owners.clear();
        state.pings.clear();
        state.selected = None;
        state.own.clear();
        state.own_mac = own_mac;
        state.targets = targets as u32;
        state.rounds = rounds;
        state.finished = false;
        state.received = 0;
        state.method = "";
        self.status(page, "調査中", false, cx);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let task = self
            .backend
            .runtime
            .spawn(spec.run(stop.clone(), move |event| {
                let _ = tx.send(event);
            }));
        let executor = cx.background_executor().clone();
        cx.spawn_in(window, async move |this, cx| {
            while let Some(event) = rx.recv().await {
                executor.timer(Duration::from_millis(50)).await;
                let mut batch = vec![event];
                while let Ok(event) = rx.try_recv() {
                    batch.push(event);
                }
                if this
                    .update_in(cx, |view, _, cx| {
                        let state = view
                            .network
                            .scans
                            .get_mut(&page)
                            .expect("実行中の画面がある");
                        for event in batch {
                            apply_scan_event(state, event, page == Page::Duplicate);
                        }
                        if view.page == page {
                            cx.notify();
                        }
                    })
                    .is_err()
                {
                    stop.cancel();
                    return;
                }
            }
            let result = task
                .await
                .unwrap_or_else(|_| Err(Error::new("internal", "調査が途中で止まりました")));
            let _ = this.update_in(cx, |view, _, cx| {
                let state = view
                    .network
                    .scans
                    .get_mut(&page)
                    .expect("実行中の画面がある");
                state.stop = None;
                state.finished = result.is_ok() && !stop.is_cancelled();
                match result {
                    Ok(()) => view.status(
                        page,
                        if stop.is_cancelled() {
                            "停止しました"
                        } else {
                            "調査が完了しました"
                        },
                        false,
                        cx,
                    ),
                    Err(error) => view.error(page, error, cx),
                }
            });
        })
        .detach();
    }

    pub fn monitor(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let states = self.network.sorted_states();
        let count = |kind: &str| states.iter().filter(|s| s.state == kind).count();
        let (down, up, stopped) = (count("down"), count("up"), count("stopped"));
        // 始めたばかりで、まだ結果のない監視
        let waiting = states.len() - down - up - stopped;
        let show_history = self.network.history;
        let summary = ui::summary(
            [
                (
                    "通信断",
                    ui::toned(
                        format!("{down}件"),
                        if down > 0 { Tone::Bad } else { Tone::Plain },
                    ),
                ),
                ("応答あり", format!("{up}件").into()),
                ("応答待ち", format!("{waiting}件").into()),
                ("停止中", format!("{stopped}件").into()),
            ],
            cx,
        )
        .pr_0()
        .child(div().flex_1())
        .child(
            div().flex().flex_none().gap_2().children(
                [
                    ("watch-start-all", "すべて開始", true, stopped),
                    (
                        "watch-stop-all",
                        "すべて停止",
                        false,
                        states.len() - stopped,
                    ),
                ]
                .map(|(id, label, on, count)| {
                    ui::control(id, label)
                        .disabled(count == 0 || self.network.saving_watch)
                        .on_click(cx.listener(move |app, _, window, cx| {
                            let list = app.network.states.iter().map(|s| &s.watch);
                            let ids = list.filter(|w| w.enabled != on).map(|w| w.id).collect();
                            app.switch_watches(ids, on, None, window, cx);
                            ui::focus_table(window, cx);
                        }))
                }),
            ),
        );
        let left = ui::choice(
            "watch-view",
            &[(false, "監視一覧"), (true, "通信断の記録")],
            show_history,
            true,
            cx,
            |app, history, window, cx| {
                app.network.history = history;
                app.keep_watch_draft(cx);
                app.network.close_watch();
                app.load_watch_history(window, cx);
            },
        );
        let right = ui::bar()
            .child({
                let (steps, saving) = (&self.network.watch_steps, self.network.saving_watch);
                let (undo, redo) = (steps.peek(true), steps.peek(false));
                ui::steps(
                    !saving && undo.is_some(),
                    !saving && redo.is_some(),
                    cx,
                    |app, back, window, cx| app.step_watch(back, window, cx),
                )
            })
            .child(
                ui::control("watch-export", "記録をCSVに保存").on_click(cx.listener(
                    |app, _, window, cx| {
                        let store = app.backend.store.clone();
                        app.save_file(
                            Page::Monitor,
                            "通信断記録.csv",
                            window,
                            cx,
                            move |path| {
                                let mut rows =
                                    vec![OUTAGES.iter().map(|col| col.name.to_owned()).collect()];
                                rows.extend(store.outages(0, now_ms())?.iter().map(|row| {
                                    outage_cells(row).iter().map(ToString::to_string).collect()
                                }));
                                std::fs::write(&path, netkit_core::csvio::write(&rows)?)?;
                                Ok(format!("{} に保存しました", path.display()))
                            },
                        );
                    },
                )),
            )
            .child(ui::primary("watch-new", "監視を追加").on_click(cx.listener(
                |app, _, window, cx| {
                    app.network.history = false;
                    app.edit_watch(None, window, cx);
                },
            )));
        // 狭いときは、ボタンをまとめて次の行へ送る
        let bar = div()
            .flex()
            .flex_wrap()
            .justify_between()
            .gap_3()
            .child(left)
            .child(right);
        let open = self.network.editing_watch && !show_history;
        let table = if show_history {
            let rows = self.network.outages.iter().map(outage_cells).collect();
            ui::table("outages", OUTAGES, Rc::new(rows))
                .empty("通信断の記録はありません")
                .render(window, cx)
        } else {
            let selected = self.network.selected_watch;
            let row = states.iter().position(|s| Some(s.watch.id) == selected);
            let rows = states.iter().map(watch_cells).collect();
            let keys = states.iter().map(|s| s.watch.id as u64).collect();
            let watches = Rc::new(states.into_iter().map(|s| s.watch).collect::<Vec<_>>());
            let targets = watches.clone();
            let click = ui::row_callback(cx, move |app, index, window, cx| {
                app.edit_watch(Some(targets[index].clone()), window, cx);
                app.load_watch_history(window, cx);
            });
            let targets = watches.clone();
            let switch = ui::row_callback(cx, move |app, index, window, cx| {
                let watch = &targets[index];
                app.switch_watches(vec![watch.id], !watch.enabled, None, window, cx);
            });
            ui::table("watches", WATCHES, Rc::new(rows))
                .keys(keys)
                .click(click)
                .action(SWITCH_WIDTH, move |index| {
                    let (watch, switch) = (&watches[index], switch.clone());
                    let label = if watch.enabled { "停止" } else { "開始" };
                    ui::control("watch-switch-row", label)
                        .accessibility_label(format!("{}の監視を{label}", watch.name))
                        .w_full()
                        .on_click(move |_, window, cx| {
                            cx.stop_propagation();
                            switch(index, window, cx);
                        })
                })
                .selected(row)
                .pane(open)
                .empty("監視する機器を追加すると、通信が切れた時刻と復旧した時刻を記録します")
                .render(window, cx)
        };
        let pane = open.then(|| self.watch_pane(window, cx));
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_3()
            .child(summary)
            .child(bar)
            .child(div().flex().flex_1().min_h_0().child(table).children(pane))
    }

    fn watch_pane(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Stateful<Div> {
        const HALF: f32 = (FULL - SPACING_2) / 2.;
        const FULL: f32 = ui::PANE_BODY;
        let net = &mut self.network;
        let existing = net.selected_watch.is_some();
        let (enabled, tcp, saving) = (net.watch_enabled, net.watch_tcp, net.saving_watch);
        let running = net
            .states
            .iter()
            .find(|state| Some(state.watch.id) == net.selected_watch)
            .is_some_and(|state| state.watch.enabled);
        let state = net
            .states
            .iter()
            .find(|state| Some(state.watch.id) == net.selected_watch)
            .map(watch_cells);
        let fields = &mut net.watch;
        let inputs = ui::bar()
            .child(fields.field("name", "機器名", "", FULL, window, cx))
            .child(fields.field("host", "IPアドレス", "", FULL, window, cx))
            .child(
                ui::labeled(
                    "確かめ方",
                    ui::choice(
                        "watch-method",
                        &[(false, "Ping"), (true, "TCP接続")],
                        tcp,
                        true,
                        cx,
                        |app, tcp, _, _| app.network.watch_tcp = tcp,
                    ),
                )
                .w(px(HALF)),
            )
            .child(fields.field_if("port", "TCPポート", "", HALF, tcp, window, cx))
            .child(fields.field("interval", "間隔（ms）", "1000", HALF, window, cx))
            .child(fields.field("timeout", "待ち時間（ms）", "1000", HALF, window, cx))
            .child(fields.field(
                "fails",
                "続けて失敗したら通信断とする回数",
                "3",
                FULL,
                window,
                cx,
            ));
        ui::pane(
            "watch-pane",
            if existing {
                "監視の詳細"
            } else {
                "監視を追加"
            },
            Some(
                div()
                    .flex()
                    .flex_none()
                    .gap_2()
                    .when(existing, |buttons| {
                        let label = if running {
                            "監視を停止"
                        } else {
                            "監視を開始"
                        };
                        buttons.child(ui::control("watch-switch", label).on_click(cx.listener(
                            move |app, _, window, cx| {
                                if let Some(id) = app.network.selected_watch {
                                    app.switch_watches(vec![id], !running, None, window, cx);
                                }
                            },
                        )))
                    })
                    .children(ui::close("watch-cancel", cx, |app, _, cx| {
                        app.network.discard_watch();
                        app.clear_status(Page::Monitor, cx);
                    })),
            ),
            cx,
        )
        .when_some(state, |pane, cells| {
            let text = [&cells[0], &cells[4], &cells[3]]
                .into_iter()
                .map(|cell| cell.text.as_ref())
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join("　");
            pane.child(ui::fact("状態", ui::toned(text, cells[0].tone), cx))
                .child(self.response_chart(cx))
        })
        .child(ui::on_enter(inputs, cx, |app, window, cx| {
            app.save_watch(window, cx)
        }))
        // 登録した監視は、見出しの横のボタンですぐに始めて止める
        .when(!existing, |pane| {
            pane.child(
                Switch::new("watch-enabled")
                    .label("監視する")
                    .checked(enabled)
                    .on_click(cx.listener(|app, on, _, cx| {
                        app.network.watch_enabled = *on;
                        cx.notify();
                    })),
            )
        })
        .child(
            ui::bar()
                .child(
                    ui::primary("watch-save", "保存")
                        .disabled(saving)
                        .on_click(cx.listener(|app, _, window, cx| app.save_watch(window, cx))),
                )
                .when(existing, |bar| {
                    bar.child(
                        ui::control("watch-remove", "削除")
                            .disabled(saving)
                            .on_click(
                                cx.listener(|app, _, window, cx| app.remove_watch(window, cx)),
                            ),
                    )
                }),
        )
    }

    /// 直近1時間の、1分ごとの応答時間
    fn response_chart(&self, cx: &App) -> Div {
        const HEIGHT: f32 = 2. * HEIGHT_ROW;
        let buckets = &self.network.buckets;
        let now = now();
        let max = buckets
            .iter()
            .filter_map(|bucket| bucket.avg)
            .fold(1.0_f64, f64::max);
        let muted = cx.theme().muted_foreground;
        let (up, down) = (cx.theme().ring, cx.theme().danger);
        let first = now / 60_000 - 59;
        let minutes = (first..=first + 59)
            .map(|minute| buckets.iter().find(|bucket| bucket.at / 60_000 == minute))
            .collect::<Vec<_>>();
        let lost = minutes
            .iter()
            .flatten()
            .filter(|bucket| bucket.ok == 0)
            .count();
        let caption = if buckets.is_empty() {
            "記録はまだありません".to_owned()
        } else {
            let answered = buckets.iter().any(|bucket| bucket.avg.is_some());
            [
                answered.then(|| format!("最大 {:.2} ms", max / 1000.)),
                (lost > 0).then(|| format!("応答なし 合計{lost}分")),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("　")
        };
        // ui-original: 応答がなかった時刻だけを軸の下に置き、色が見えにくい場合も応答時間と位置で区別できるようにする。
        div()
            .flex()
            .flex_col()
            .gap_1()
            .child(
                div()
                    .flex()
                    .justify_between()
                    .child("応答時間")
                    .child(div().text_color(muted).child(caption)),
            )
            .child(
                div()
                    .flex()
                    .items_end()
                    .w_full()
                    .h(px(HEIGHT))
                    .border_b_1()
                    .border_color(cx.theme().input)
                    .children(minutes.iter().map(|bucket| {
                        let Some(time) = bucket.and_then(|bucket| bucket.avg) else {
                            return div().flex_1();
                        };
                        div()
                            .flex_1()
                            .border_r_1()
                            .border_color(cx.theme().background)
                            .bg(up)
                            .h(px(
                                (f64::from(HEIGHT) * time / max).max(f64::from(SPACING_1)) as f32,
                            ))
                    })),
            )
            .child(
                div()
                    .flex()
                    .h(px(SPACING_1))
                    .children(minutes.iter().map(|bucket| {
                        div()
                            .flex_1()
                            .when(bucket.is_some_and(|bucket| bucket.ok == 0), |tick| {
                                tick.h_full()
                                    .border_r_1()
                                    .border_color(cx.theme().background)
                                    .bg(down)
                            })
                    })),
            )
            .child(
                div()
                    .flex()
                    .justify_between()
                    .text_color(muted)
                    .child("1時間前")
                    .child("今"),
            )
    }

    pub fn edit_watch(
        &mut self,
        watch: Option<Watch>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.clear_status(Page::Monitor, cx);
        let kept = self.network.editing_watch && self.keep_watch_draft(cx);
        let net = &mut self.network;
        let id = watch.as_ref().map(|item| item.id);
        let draft = net.watch_drafts.remove(&id.unwrap_or_default());
        let message = if draft.is_some() {
            "保存していない書きかけの内容です。Esc で捨てて、保存した内容に戻せます"
        } else if kept {
            "前の行の書きかけを残しました。その行を開くと、続きから入力できます"
        } else {
            ""
        };
        let form = draft.unwrap_or_else(|| WatchForm::of(watch.as_ref()));
        net.selected_watch = id;
        net.watch_enabled = form.enabled;
        net.watch_tcp = form.tcp;
        net.editing_watch = true;
        net.buckets.clear();
        net.watch.put(WATCH_KEYS, form.values, window, cx);
        net.watch.focus("name", window, cx);
        if !message.is_empty() {
            self.status(Page::Monitor, message, false, cx);
        }
        cx.notify();
    }

    /// 保存していない入力があれば、行ごとに残す
    pub fn has_network_drafts(&self, cx: &App) -> bool {
        let net = &self.network;
        let watch_changed = net.editing_watch
            && self.watch_form(cx)
                != WatchForm::of(
                    self.watch_of(net.selected_watch.unwrap_or_default())
                        .as_ref(),
                );
        let current = net.ip_input(cx);
        let saved = if let Some(profile) = self
            .network
            .profiles
            .iter()
            .find(|p| Some(p.id) == current.active)
        {
            ip_form(&profile.config, Some(profile), current.masks)
        } else {
            self.nics
                .iter()
                .find(|n| Some(&n.guid) == self.nic.as_ref())
                .and_then(|n| n.config.as_ref())
                .map_or_else(
                    || IpForm {
                        values: Default::default(),
                        fixed: false,
                        masks: current.masks,
                        active: None,
                        device: None,
                    },
                    |config| ip_form(config, None, current.masks),
                )
        };
        watch_changed || !net.watch_drafts.is_empty() || (net.ip_touched && current != saved)
    }

    fn watch_form(&self, cx: &App) -> WatchForm {
        let net = &self.network;
        WatchForm {
            values: net.watch.values(WATCH_KEYS, cx),
            tcp: net.watch_tcp,
            // 登録した監視の開始と停止は、書きかけに含めない
            enabled: self
                .watch_of(net.selected_watch.unwrap_or_default())
                .map_or(net.watch_enabled, |watch| watch.enabled),
        }
    }

    fn keep_watch_draft(&mut self, cx: &App) -> bool {
        if !self.network.editing_watch {
            return false;
        }
        let id = self.network.selected_watch.unwrap_or_default();
        let saved = WatchForm::of(self.watch_of(id).as_ref());
        let form = self.watch_form(cx);
        let changed = form != saved;
        if changed {
            self.network.watch_drafts.insert(id, form);
        } else {
            self.network.watch_drafts.remove(&id);
        }
        changed
    }

    fn save_watch(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.sample {
            return;
        }
        let id = self.network.selected_watch.unwrap_or(0);
        let before = self.watch_of(id);
        let input = &self.network.watch;
        let watch = (|| {
            let tcp = self.network.watch_tcp;
            let host: Ipv4Addr = input.ip("host", "IPアドレス", cx)?;
            let name = input.get("name", cx).trim().to_owned();
            Ok(Watch {
                id,
                name: if name.is_empty() {
                    host.to_string()
                } else {
                    name
                },
                host,
                method: if tcp { "tcp" } else { "ping" }.into(),
                port: if tcp {
                    input.number("port", "TCPポート", 1..=65_535, "", cx)?
                } else {
                    0
                },
                nic: match &before {
                    Some(watch) => watch.nic.clone(),
                    None => self.nic_required()?,
                },
                interval_ms: input.number("interval", "間隔", 500..=3_600_000, " ms", cx)?,
                timeout_ms: input.number("timeout", "待ち時間", 100..=60_000, " ms", cx)?,
                fails: input.number("fails", "通信断とする回数", 1..=100, "回", cx)?,
                enabled: before
                    .as_ref()
                    .map_or(self.network.watch_enabled, |watch| watch.enabled),
            })
        })();
        match watch {
            Ok(watch) => self.put_watch(id, Some(watch), None, window, cx),
            Err(error) => {
                self.network.watch.focus_wrong(window, cx);
                self.error(Page::Monitor, error, cx);
            }
        }
    }

    fn remove_watch(&mut self, window: &Window, cx: &mut Context<Self>) {
        if let Some(id) = self.network.selected_watch {
            self.put_watch(id, None, None, window, cx);
        }
    }

    /// 監視の編集を1つ戻す、またはやり直す
    pub fn step_watch(&mut self, back: bool, window: &Window, cx: &mut Context<Self>) {
        let Some((from, to)) = self.network.watch_steps.peek(back) else {
            return;
        };
        if let Some(WatchItem::Switch(ids, on)) = to {
            return self.switch_watches(ids, on, Some(back), window, cx);
        }
        let watch = |item| match item {
            Some(WatchItem::Edit(watch)) => Some(watch),
            _ => None,
        };
        let (from, to) = (watch(from), watch(to));
        let id = from.or(to.clone()).map_or(0, |watch| watch.id);
        self.put_watch(id, to, Some(back), window, cx);
    }

    /// 監視をすぐに始める、または止める。開いている詳細と書きかけには触れない
    fn switch_watches(
        &mut self,
        ids: Vec<i64>,
        on: bool,
        step: Option<bool>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        if self.sample || ids.is_empty() || self.network.saving_watch {
            return;
        }
        self.network.saving_watch = true;
        let monitor = self.backend.monitor.clone();
        let wanted = ids.clone();
        self.background_async(
            Page::Monitor,
            window,
            cx,
            async move { monitor.enable(&wanted, on) },
            move |app, result, window, cx| {
                let net = &mut app.network;
                net.saving_watch = false;
                let states = match result {
                    Ok(states) => states,
                    Err(error) => return app.error(Page::Monitor, error, cx),
                };
                for state in &net.states {
                    match state.state {
                        "down" => net.held.insert(state.watch.id),
                        "up" => net.held.remove(&state.watch.id),
                        _ => continue,
                    };
                }
                net.states = states;
                let done = if on { "開始" } else { "停止" };
                let target = match ids.as_slice() {
                    [id] => net
                        .states
                        .iter()
                        .find(|state| state.watch.id == *id)
                        .map_or(String::new(), |state| state.watch.name.clone()),
                    _ => format!("{}件", ids.len()),
                };
                let message = match step {
                    Some(true) => format!("元に戻し、{target}の監視を{done}しました"),
                    Some(false) => format!("やり直し、{target}の監視を{done}しました"),
                    None => format!("{target}の監視を{done}しました"),
                };
                match step {
                    Some(back) => {
                        net.watch_steps.done(back);
                        ui::focus_table(window, cx);
                    }
                    None => net.watch_steps.push((
                        Some(WatchItem::Switch(ids.clone(), !on)),
                        Some(WatchItem::Switch(ids, on)),
                    )),
                }
                app.status(Page::Monitor, message, false, cx);
            },
        );
    }

    fn watch_of(&self, id: i64) -> Option<Watch> {
        self.network
            .states
            .iter()
            .find(|state| state.watch.id == id)
            .map(|state| state.watch.clone())
    }

    /// 監視を next にする。next がなければ消す。step は、戻す操作かやり直す操作のとき
    fn put_watch(
        &mut self,
        id: i64,
        next: Option<Watch>,
        step: Option<bool>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        // 保存が終わる前にもう一度押されても、同じ監視を2件作らない
        if std::mem::replace(&mut self.network.saving_watch, true) {
            return;
        }
        let before = self.watch_of(id);
        let known = self
            .network
            .states
            .iter()
            .map(|state| state.watch.id)
            .collect::<Vec<_>>();
        let monitor = self.backend.monitor.clone();
        let wanted = next.clone();
        self.background_async(
            Page::Monitor,
            window,
            cx,
            async move {
                match wanted {
                    Some(watch) => monitor.save(vec![watch]),
                    None => monitor.remove(&[id]),
                }
            },
            move |app, result, window, cx| {
                app.network.saving_watch = false;
                let states = match result {
                    Ok(states) => states,
                    Err(error) => return app.error(Page::Monitor, error, cx),
                };
                let next = next.map(|mut watch| {
                    if watch.id == 0 {
                        watch.id = states
                            .iter()
                            .map(|state| state.watch.id)
                            .find(|id| !known.contains(id))
                            .unwrap_or(0);
                    }
                    watch
                });
                // 戻す操作では、書きかけの内容を残す
                let kept = step.is_some() && app.keep_watch_draft(cx);
                let net = &mut app.network;
                let editing = net.selected_watch.unwrap_or_default();
                net.states = states;
                if kept {
                    net.close_watch();
                } else {
                    net.discard_watch();
                }
                // 戻して監視がなくなったら、新しい監視の書きかけにする
                // 新しい監視の書きかけが別にあれば、消さずに両方残す。やり直せば、その監視の書きかけも戻る
                let undone = next.is_none() && step.is_some();
                let hidden = undone
                    && net.watch_drafts.contains_key(&0)
                    && net.watch_drafts.contains_key(&id);
                let mut new = kept && editing == 0;
                if next.is_none()
                    && !hidden
                    && let Some(draft) = net.watch_drafts.remove(&id).filter(|_| undone)
                {
                    net.watch_drafts.insert(0, draft);
                    new = true;
                }
                let message = match (&next, step) {
                    (None, Some(_)) if hidden => {
                        "監視を取り消しました。やり直すと、この監視の書きかけも戻ります"
                    }
                    (None, Some(_)) if new => {
                        "監視を取り消しました。書きかけの内容は「監視を追加」に残しています"
                    }
                    (None, Some(_)) if kept => {
                        "監視を取り消しました。書きかけの内容は、その行を開くと続きから入力できます"
                    }
                    (_, Some(true)) if new => {
                        "元に戻しました。書きかけの内容は「監視を追加」に残しています"
                    }
                    (_, Some(false)) if new => {
                        "やり直しました。書きかけの内容は「監視を追加」に残しています"
                    }
                    (_, Some(true)) if kept => {
                        "元に戻しました。書きかけの内容は、その行を開くと続きから入力できます"
                    }
                    (_, Some(false)) if kept => {
                        "やり直しました。書きかけの内容は、その行を開くと続きから入力できます"
                    }
                    (_, Some(true)) => "元に戻しました",
                    (_, Some(false)) => "やり直しました",
                    (Some(_), None) => "監視を保存しました",
                    (None, None) => {
                        "監視を削除しました。Ctrl+Z で設定を元に戻せます（応答時間の記録は戻りません）"
                    }
                };
                match step {
                    Some(back) => net.watch_steps.done(back),
                    None => net
                        .watch_steps
                        .push((before.map(WatchItem::Edit), next.map(WatchItem::Edit))),
                }
                ui::focus_table(window, cx);
                app.status(Page::Monitor, message, false, cx);
            },
        );
    }

    pub fn load_watch_history(&self, window: &Window, cx: &Context<Self>) {
        let store = self.backend.store.clone();
        let id = self.network.selected_watch;
        self.background(
            Page::Monitor,
            window,
            cx,
            move || {
                let now = now_ms();
                let buckets = id
                    .map(|id| store.buckets(id, now - 3_600_000, now, 60_000))
                    .transpose()?
                    .unwrap_or_default();
                Ok((buckets, store.outages(0, now)?))
            },
            move |app, result, _, cx| match result {
                Ok((buckets, outages)) => {
                    if app.network.selected_watch == id {
                        app.network.buckets = buckets;
                    }
                    app.network.outages = outages;
                }
                Err(error) => app.error(Page::Monitor, error, cx),
            },
        );
    }

    /// announce は、読み直したことを知らせるか
    pub fn refresh_nics(&self, announce: bool, window: &Window, cx: &Context<Self>) {
        self.background(
            Page::Nic,
            window,
            cx,
            os::nics,
            move |app, result, window, cx| match result {
                Ok(list) => {
                    app.replace_nics(list);
                    app.start_ip_form(window, cx);
                    if announce {
                        let message = format!("{} に読み込みました", local(now_ms(), "%H:%M:%S"));
                        app.status(Page::Nic, message, false, cx);
                    } else {
                        app.clear_status(Page::Nic, cx);
                    }
                }
                Err(error) => app.error(Page::Nic, error, cx),
            },
        );
    }

    pub fn nic_screen(&self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let rows = self
            .nics
            .iter()
            .map(|n| {
                let address = nic_addresses(n)
                    .into_iter()
                    .next()
                    .unwrap_or(ui::toned("なし", Tone::Muted));
                let errors = n.counters.in_errors
                    + n.counters.out_errors
                    + n.counters.in_discards
                    + n.counters.out_discards;
                vec![
                    n.name.clone().into(),
                    if n.up {
                        "接続中".into()
                    } else {
                        ui::toned("切断中", Tone::Muted)
                    },
                    address,
                    assignment(n).into(),
                    ui::toned(
                        ui::grouped(errors),
                        if errors > 0 { Tone::Bad } else { Tone::Plain },
                    ),
                    if n.up {
                        speed(n).into()
                    } else {
                        ui::toned("切断中", Tone::Muted)
                    },
                    n.description.clone().into(),
                ]
            })
            .collect::<Vec<_>>();
        let open = self
            .network
            .open_nic
            .as_ref()
            .and_then(|guid| self.nics.iter().position(|n| &n.guid == guid));
        let guids = self.nics.iter().map(|n| n.guid.clone()).collect::<Vec<_>>();
        let select = ui::row_callback(cx, move |app, index, _, cx| {
            app.network.open_nic = Some(guids[index].clone());
            cx.notify();
        });
        let details = open.map(|index| {
            let n = &self.nics[index];
            let c = &n.counters;
            let list = |ips: &[Ipv4Addr]| {
                if ips.is_empty() {
                    ui::toned("なし", Tone::Muted)
                } else {
                    join_ips(ips).into()
                }
            };
            let mut addresses = nic_addresses(n);
            if addresses.is_empty() {
                addresses.push(ui::toned("なし", Tone::Muted));
            }
            let lost = |count: u64| {
                ui::toned(
                    ui::grouped(count),
                    if count > 0 { Tone::Bad } else { Tone::Plain },
                )
            };
            let guid = n.guid.clone();
            let (up, used) = (n.up, Some(&n.guid) == self.nic.as_ref());
            let close = ui::close("nic-close", cx, |app, _, _| app.network.open_nic = None);
            ui::pane("nic-detail", n.name.clone(), close, cx)
                .child(n.description.clone())
                .children(
                    addresses
                        .into_iter()
                        .map(|address| ui::fact("IPアドレス", address, cx)),
                )
                .child(ui::fact("割り当て", assignment(n), cx))
                .child(ui::fact("ゲートウェイ", list(&n.gateways), cx))
                .child(ui::fact("DNS", list(&n.dns), cx))
                .child(ui::fact("MACアドレス", n.mac.clone(), cx))
                .child(ui::fact(
                    "リンク速度",
                    if n.up {
                        speed(n).into()
                    } else {
                        ui::toned("切断中", Tone::Muted)
                    },
                    cx,
                ))
                .child(ui::fact("MTU", ui::grouped(n.mtu), cx))
                .child(ui::fact("受信", bytes(c.in_bytes), cx))
                .child(ui::fact("送信", bytes(c.out_bytes), cx))
                .child(ui::fact("受信エラー", lost(c.in_errors), cx))
                .child(ui::fact("送信エラー", lost(c.out_errors), cx))
                .child(ui::fact("受信の破棄", lost(c.in_discards), cx))
                .child(ui::fact("送信の破棄", lost(c.out_discards), cx))
                .when(!n.up, |pane| {
                    pane.child("切断中は調査できません。IP設定の変更はできます。")
                })
                .child(
                    ui::bar().child(
                        ui::primary(
                            "nic-use",
                            if !up {
                                "このNICのIP設定を開く"
                            } else if used {
                                "調査に使用中"
                            } else {
                                "調査に使う"
                            },
                        )
                        .disabled(up && used)
                        .on_click(cx.listener(
                            move |app, _, window, cx| {
                                app.nic = Some(guid.clone());
                                app.start_ip_form(window, cx);
                                if !up {
                                    app.go(Page::Ip, window, cx);
                                }
                                cx.notify();
                            },
                        )),
                    ),
                )
        });
        div()
            .flex()
            .flex_col()
            .gap_3()
            .flex_1()
            .min_h_0()
            .child(
                ui::bar().child(
                    ui::control("refresh-nics", "最新の状態を読み込む").on_click(
                        cx.listener(|app, _, window, cx| app.refresh_nics(true, window, cx)),
                    ),
                ),
            )
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(
                        ui::table("nics", NICS, Rc::new(rows))
                            .click(select)
                            .selected(open)
                            .pane(open.is_some())
                            .empty("このPCにNICが見つかりません")
                            .render(window, cx),
                    )
                    .children(details),
            )
    }

    pub fn load_profiles(&self, window: &Window, cx: &Context<Self>) {
        let store = self.backend.store.clone();
        self.background(
            Page::Ip,
            window,
            cx,
            move || Ok((store.profiles()?, store.ip_changes()?)),
            |app, result, _, cx| match result {
                #[cfg_attr(not(feature = "review"), allow(unused_mut))]
                Ok((profiles, mut changes)) => {
                    // 撮るたびに時刻が変わらないようにする
                    #[cfg(feature = "review")]
                    changes.iter_mut().for_each(|change| change.at = now());
                    app.network.profiles = profiles;
                    app.network.ip_changes = changes;
                }
                Err(error) => app.error(Page::Ip, error, cx),
            },
        );
    }

    pub fn prepare_device_ip(
        &mut self,
        ip: Ipv4Addr,
        name: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.go(Page::Ip, window, cx);
        let prefix = self
            .nics
            .iter()
            .find(|nic| Some(&nic.guid) == self.nic.as_ref())
            .and_then(|nic| {
                nic.addresses
                    .iter()
                    .filter(|a| addr::same_subnet(a.ip, ip, a.prefix))
                    .max_by_key(|a| a.prefix)
            })
            .map(|a| a.prefix.to_string())
            .unwrap_or_default();
        self.change_ip_form(
            IpForm {
                values: [
                    format!("{ip}/{prefix}"),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                ],
                masks: false,
                fixed: true,
                active: None,
                device: Some((ip, name.to_owned())),
            },
            window,
            cx,
        );
        self.network.ip.focus("addresses", window, cx);
    }

    pub fn ip_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        const FULL: f32 = ui::PANE_BODY;
        let current = self
            .nics
            .iter()
            .find(|n| Some(&n.guid) == self.nic.as_ref());
        let current_config = current.and_then(|n| n.config.clone());
        let addresses = current
            .map(|n| {
                nic_addresses(n)
                    .iter()
                    .map(ToString::to_string)
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "IPアドレスなし".into());
        let method = current.map_or("", assignment);
        let nic_name = current
            .map_or("NICがありません", |nic| nic.name.as_str())
            .to_owned();
        let nic_picker = self.nic_picker(true, nic_name, cx);
        let device = self
            .network
            .ip_device
            .as_ref()
            .map(|(ip, name)| format!("{name}（{ip}）"));
        let net = &mut self.network;
        net.ip_touched = true;
        let history = net.settings_history;
        let active_profile = net.active_profile;
        let applying = net.applying;
        let fixed = net.ip_fixed;
        let masks = net.ip_masks;
        let saving = net.saving_profile;
        let fields = &mut net.ip;
        let inputs = div()
            .flex()
            .flex_col()
            .gap_2()
            .child(ui::labeled(
                "割り当て",
                ui::choice(
                    "ip-mode",
                    &[(false, "DHCP"), (true, "固定")],
                    fixed,
                    !applying,
                    cx,
                    |app, fixed, _, _| app.network.ip_fixed = fixed,
                ),
            ))
            // DHCPの間も場所を残し、下の欄とボタンを動かさない
            .child(ui::choice(
                "ip-format",
                &[(false, "CIDR"), (true, "サブネットマスク")],
                masks,
                fixed && !applying,
                cx,
                |app, masks, window, cx| app.switch_ip_format(masks, window, cx),
            ))
            .child(fields.field_if(
                "addresses",
                if masks {
                    "IPアドレス"
                } else {
                    "IPアドレス（例 192.168.1.10/24）"
                },
                "",
                FULL,
                fixed,
                window,
                cx,
            ))
            .when(masks, |form| {
                form.child(fields.field_if(
                    "masks",
                    "サブネットマスク",
                    "",
                    FULL,
                    fixed && !applying,
                    window,
                    cx,
                ))
            })
            .child(fields.field_if("gateways", "ゲートウェイ", "", FULL, fixed, window, cx))
            .child(fields.field(
                "dns",
                if fixed {
                    "DNS"
                } else {
                    "DNS（空欄なら自動で取得）"
                },
                "",
                FULL,
                window,
                cx,
            ));
        let register = div()
            .flex()
            .flex_col()
            .gap_2()
            .child(fields.field("name", "設定名", "", FULL, window, cx))
            .child(fields.field("group", "設備", "", FULL, window, cx));
        let can_apply =
            cfg!(any(windows, feature = "review")) && current_config.is_some() && !applying;
        let pane =
            ui::pane("ip-pane", "変更後の設定", None::<Button>, cx)
                .when_some(device, |pane, device| {
                    pane.child(div().text_color(cx.theme().warning).child(format!(
                        "{device} と同じIPを使うと、同じネットワークでは重複します。"
                    )))
                })
                .child(ui::on_enter(inputs, cx, |app, window, cx| {
                    app.ask_ip(window, cx)
                }))
                .child(
                    ui::bar()
                        .child(
                            ui::primary("ip-apply", "IP設定を適用")
                                .disabled(!can_apply)
                                .on_click(cx.listener(|app, _, window, cx| app.ask_ip(window, cx))),
                        )
                        .child(
                            ui::control("ip-load", "現在の設定を写す")
                                .disabled(current_config.is_none())
                                .on_click(cx.listener(|app, _, window, cx| {
                                    app.load_current_ip(window, cx)
                                })),
                        ),
                )
                .child(ui::on_enter(register, cx, |app, window, cx| {
                    app.save_profile(app.network.active_profile.is_none(), window, cx)
                }))
                .child(
                    ui::bar()
                        .child(
                            ui::control("ip-new", "新規追加")
                                .icon(IconName::Plus)
                                .tooltip("今の欄の内容を、別の設定として登録")
                                .disabled(applying || saving)
                                .on_click(cx.listener(|app, _, window, cx| {
                                    app.save_profile(true, window, cx)
                                })),
                        )
                        .when(active_profile.is_some(), |bar| {
                            bar.child(
                                ui::control("ip-save", "登録を更新")
                                    .disabled(applying || saving)
                                    .on_click(cx.listener(|app, _, window, cx| {
                                        app.save_profile(false, window, cx)
                                    })),
                            )
                            .child(
                                ui::control("ip-remove", "削除")
                                    .disabled(applying || saving)
                                    .on_click(cx.listener(|app, _, window, cx| {
                                        app.remove_profile(window, cx)
                                    })),
                            )
                        }),
                );
        let pane = match &self.network.ip_asking {
            Some(asking) => self.ip_question(asking, cx),
            None => pane,
        };
        let table = if history {
            let changes = &self.network.ip_changes;
            let pairs = changes.iter().map(|c| c.before.clone()).collect::<Vec<_>>();
            let rows = changes
                .iter()
                .map(|c| {
                    ui::cells([
                        local(c.at, "%Y/%m/%d %H:%M"),
                        c.nic_name.clone(),
                        format_config(&c.before),
                        format_config(&c.after),
                        c.label.clone(),
                    ])
                })
                .collect();
            let click = ui::row_callback(cx, move |app, index, window, cx| {
                // 登録した設定とは別のものなので、登録の選択と名前は外す
                app.fill_ip(&pairs[index], None, window, cx);
            });
            ui::table("ip-changes", CHANGES, Rc::new(rows))
                .click(click)
                .empty("IP設定の変更はまだありません")
        } else {
            let profiles = self.network.profiles.clone();
            let rows = profiles
                .iter()
                .map(|p| {
                    let row =
                        ui::cells([p.name.clone(), format_config(&p.config), p.group.clone()]);
                    // 行のどこに重ねても、その設定で通信できる機器を出す
                    match self.devices_in_range(p) {
                        Some((title, lines)) => row
                            .into_iter()
                            .map(|cell| cell.tip(title.clone(), lines.clone()))
                            .collect(),
                        None => row,
                    }
                })
                .collect();
            let row = profiles.iter().position(|p| Some(p.id) == active_profile);
            let click = ui::row_callback(cx, move |app, index, window, cx| {
                app.open_profile(&profiles[index], window, cx);
            });
            ui::table("ip-profiles", PROFILES, Rc::new(rows))
                .click(click)
                .selected(row)
                .empty("右の欄に入れた設定に名前を付けて登録すると、次から選ぶだけで入ります")
        }
        .beside_pane()
        .render(window, cx);
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_4()
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .items_end()
                    .gap_2()
                    .child(
                        div()
                            .w(px(WIDTH_FIELD_MD))
                            .child(ui::labeled("設定を変えるNIC", nic_picker)),
                    )
                    .child(
                        div()
                            .flex()
                            .items_center()
                            .gap_2()
                            .h(px(HEIGHT_CONTROL))
                            .child(
                                div()
                                    .text_color(cx.theme().muted_foreground)
                                    .child("現在の設定"),
                            )
                            .child(div().font_weight(FontWeight::BOLD).child(addresses))
                            .child(method),
                    )
                    .child(
                        ui::control("ip-return-dhcp", "DHCPに戻す")
                            .disabled(
                                !can_apply
                                    || self.network.ip_asking.is_some()
                                    || current_config
                                        .as_ref()
                                        .is_some_and(|c| c.dhcp && c.dns_auto),
                            )
                            .on_click(cx.listener(|app, _, window, cx| app.ask_dhcp(window, cx))),
                    ),
            )
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .flex_1()
                            .min_w_0()
                            .gap_3()
                            .child(
                                div()
                                    .flex()
                                    .flex_wrap()
                                    .justify_between()
                                    .pr_2()
                                    .gap_2()
                                    .child(ui::choice(
                                        "ip-view",
                                        &[(false, "登録した設定"), (true, "変更の履歴")],
                                        history,
                                        true,
                                        cx,
                                        |app, history, _, _| app.network.settings_history = history,
                                    ))
                                    .child({
                                        let steps = &self.network.ip_steps;
                                        let (undo, redo) = (steps.peek(true), steps.peek(false));
                                        ui::steps(
                                            undo.is_some(),
                                            redo.is_some(),
                                            cx,
                                            |app, back, window, cx| {
                                                app.step_profile(back, window, cx)
                                            },
                                        )
                                    }),
                            )
                            .when(history, |list| {
                                list.child(
                                    div()
                                        .text_color(cx.theme().muted_foreground)
                                        .child("選ぶと、変更する前の設定が右の欄に入ります"),
                                )
                            })
                            .child(table),
                    )
                    .child(pane),
            )
    }

    /// 固定IPの設定と同じ範囲にある、台帳の機器。列で切れる設定名を含む見出しと、機器名とIPアドレスの組を返す
    fn devices_in_range(
        &self,
        profile: &Profile,
    ) -> Option<(SharedString, Vec<(SharedString, SharedString)>)> {
        let config = &profile.config;
        if config.dhcp || config.addresses.is_empty() {
            return None;
        }
        let ranges = config
            .addresses
            .iter()
            .map(|a| {
                let first = Ipv4Addr::from(u32::from(a.ip) & addr::mask(a.prefix));
                format!("{first}/{}", a.prefix)
            })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect::<Vec<_>>()
            .join(", ");
        let mut devices = self
            .devices
            .ledger
            .devices
            .iter()
            .filter_map(|device| Some((device.ip.parse::<Ipv4Addr>().ok()?, &device.name)))
            .filter(|(ip, _)| {
                config
                    .addresses
                    .iter()
                    .any(|a| addr::same_subnet(a.ip, *ip, a.prefix))
            })
            .collect::<Vec<_>>();
        devices.sort_by_key(|(ip, _)| *ip);
        let title = if devices.is_empty() {
            format!("{}　{ranges} の機器は台帳にありません", profile.name)
        } else {
            format!("{}　{ranges} の機器", profile.name)
        };
        let lines = devices
            .into_iter()
            .map(|(ip, name)| (name.clone().into(), ip.to_string().into()))
            .collect();
        Some((title.into(), lines))
    }

    pub fn open_profile(&mut self, profile: &Profile, window: &mut Window, cx: &mut Context<Self>) {
        self.fill_ip(&profile.config, Some(profile), window, cx);
    }

    /// 最初は、選んだ NIC の現在の設定を入れておく
    pub fn start_ip_form(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        // 確かめている間に別のNICへ替えたら、適用しない
        let asking = &mut self.network.ip_asking;
        if asking
            .take_if(|asking| Some(&asking.guid) != self.nic.as_ref())
            .is_some()
        {
            ui::focus_table(window, cx);
        }
        let config = self
            .nics
            .iter()
            .find(|nic| Some(&nic.guid) == self.nic.as_ref())
            .and_then(|nic| nic.config.clone());
        let net = &self.network;
        let untouched = net
            .ip_base
            .as_ref()
            .is_none_or(|base| base.same_values(&net.ip_input(cx)));
        if let Some(config) = config.filter(|_| untouched) {
            let form = ip_form(&config, None, self.network.ip_masks);
            self.network.ip_base = Some(form.clone());
            self.put_ip_form(form, window, cx);
        }
    }

    /// 選んでいるNICの現在の設定を欄に写す
    fn load_current_ip(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let nic = self
            .nics
            .iter()
            .find(|n| Some(&n.guid) == self.nic.as_ref());
        if let Some(config) = nic.and_then(|nic| nic.config.clone()) {
            self.fill_ip(&config, None, window, cx);
            // 写した値は手で変えたものではないので、NICを替えたら入れ直す
            self.network.ip_base = Some(ip_form(&config, None, self.network.ip_masks));
        }
    }

    /// 適用前の確認を閉じる。開いていなければ、打ちかけの値を現在の設定に戻す
    pub fn reset_ip_form(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.network.ip_asking.take().is_none() {
            self.load_current_ip(window, cx);
        }
    }

    fn put_ip_form(&mut self, form: IpForm, window: &mut Window, cx: &mut Context<Self>) {
        let net = &mut self.network;
        // 確かめている内容と欄の値を食い違わせない
        if net.ip_asking.take().is_some() {
            // 消える「キャンセル」にフォーカスを残すと、続けて押したキーが届かない
            ui::focus_table(window, cx);
        }
        net.ip_fixed = form.fixed;
        net.ip_masks = form.masks;
        net.ip_device = form.device;
        net.active_profile = form.active;
        net.ip.put(IP_KEYS, form.values, window, cx);
        cx.notify();
    }

    /// 設定を欄に写す。打ちかけの値は Ctrl+Z で戻せる
    fn fill_ip(
        &mut self,
        config: &IpConfig,
        profile: Option<&Profile>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.change_ip_form(ip_form(config, profile, self.network.ip_masks), window, cx);
    }

    fn change_ip_form(&mut self, after: IpForm, window: &mut Window, cx: &mut Context<Self>) {
        let net = &mut self.network;
        let before = net.ip_input(cx);
        if before != after {
            net.ip_steps.push((
                Some(IpItem::Form(before)),
                Some(IpItem::Form(after.clone())),
            ));
        }
        self.put_ip_form(after, window, cx);
    }

    fn save_profile(&mut self, create: bool, window: &mut Window, cx: &mut Context<Self>) {
        let config = match read_config(
            &self.network.ip,
            !self.network.ip_fixed,
            self.network.ip_masks,
            cx,
        ) {
            Ok(c) => c,
            Err(error) => {
                self.network.ip.focus_wrong(window, cx);
                return self.error(Page::Ip, error, cx);
            }
        };
        let fields = &self.network.ip;
        let name: String = fields.get("name", cx).trim().into();
        if name.is_empty() {
            fields.focus("name", window, cx);
            return self.status(Page::Ip, "設定名を入力してください", true, cx);
        }
        let group: String = fields.get("group", cx).trim().into();
        let same = |p: &Profile| p.name == name && p.group == group;
        if create && self.network.profiles.iter().any(same) {
            fields.focus("name", window, cx);
            return self.status(
                Page::Ip,
                "同じ設備に同じ名前の設定があります。設定名を変えてください",
                true,
                cx,
            );
        }
        let id = if create {
            0
        } else {
            self.network.active_profile.unwrap_or(0)
        };
        let profile = Profile {
            id,
            name,
            group,
            config,
        };
        self.put_profile(id, Some(profile), None, window, cx);
    }

    fn remove_profile(&mut self, window: &Window, cx: &mut Context<Self>) {
        if let Some(id) = self.network.active_profile {
            self.put_profile(id, None, None, window, cx);
        }
    }

    /// 登録した設定の編集を1つ戻す、またはやり直す
    pub fn step_profile(&mut self, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.network.applying {
            return;
        }
        match self.network.ip_steps.peek(back) {
            Some((_, Some(IpItem::Applied(Applied { guid, config })))) => {
                if !self.nics.iter().any(|nic| nic.guid == guid) {
                    return self.status(
                        Page::Ip,
                        "設定を変えたNICが見つかりません。NICをつないでからやり直してください",
                        true,
                        cx,
                    );
                }
                // 通信が止まるので、戻すときも変更前と変更後を確かめる
                self.confirm_ip(
                    Asking {
                        guid,
                        config,
                        label: if back { "元に戻す" } else { "やり直す" }.into(),
                        device: None,
                        from_form: false,
                        step: Some(back),
                    },
                    window,
                    cx,
                );
            }
            Some((_, Some(IpItem::Form(form)))) => {
                self.network.ip_steps.done(back);
                self.put_ip_form(form, window, cx);
            }
            Some((from, to)) => {
                let profile = |item| match item {
                    Some(IpItem::Profile(profile)) => Some(profile),
                    _ => None,
                };
                let (from, to) = (profile(from), profile(to));
                let id = from.or(to.clone()).map_or(0, |profile| profile.id);
                self.put_profile(id, to, Some(back), window, cx);
            }
            None => {}
        }
    }

    /// 登録した設定を next にする。next がなければ消す。step は、戻す操作かやり直す操作のとき
    fn put_profile(
        &mut self,
        id: i64,
        next: Option<Profile>,
        step: Option<bool>,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        // 保存が終わる前にもう一度押されても、同じ設定を2件作らない
        if std::mem::replace(&mut self.network.saving_profile, true) {
            return;
        }
        let before = self.network.profiles.iter().find(|p| p.id == id).cloned();
        let store = self.backend.store.clone();
        self.background(
            Page::Ip,
            window,
            cx,
            move || match next {
                Some(mut profile) => {
                    profile.id = store.save_profile(&profile)?;
                    Ok(Some(profile))
                }
                None => store.remove_profile(id).map(|()| None),
            },
            move |app, result, window, cx| {
                app.network.saving_profile = false;
                let next = match result {
                    Ok(next) => next,
                    Err(error) => return app.error(Page::Ip, error, cx),
                };
                let net = &mut app.network;
                net.active_profile = next.as_ref().map(|profile| profile.id);
                let message = match (&next, step) {
                    (_, Some(true)) => "元に戻しました",
                    (_, Some(false)) => "やり直しました",
                    (Some(_), None) if before.is_some() => "登録を更新しました",
                    (Some(_), None) => "設定を登録しました",
                    (None, None) => "登録を削除しました。Ctrl+Z で元に戻せます",
                };
                if step.is_some()
                    && let Some(profile) = &next
                {
                    app.put_ip_form(
                        ip_form(&profile.config, Some(profile), app.network.ip_masks),
                        window,
                        cx,
                    );
                }
                match step {
                    Some(back) => app.network.ip_steps.done(back),
                    None => app
                        .network
                        .ip_steps
                        .push((before.map(IpItem::Profile), next.map(IpItem::Profile))),
                }
                ui::focus_table(window, cx);
                app.load_profiles(window, cx);
                app.status(Page::Ip, message, false, cx);
            },
        );
    }

    /// 欄の設定を読み取り、適用してよいかを右の欄で確かめる
    pub fn ask_ip(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.network.applying {
            return;
        }
        let request = self.nic_required().and_then(|nic| {
            read_config(
                &self.network.ip,
                !self.network.ip_fixed,
                self.network.ip_masks,
                cx,
            )
            .map(|config| (nic, config))
        });
        match request {
            Ok((guid, config)) => {
                let label = self.network.ip.get("name", cx).to_string();
                let device = self
                    .network
                    .ip_device
                    .as_ref()
                    .filter(|(ip, _)| config.addresses.iter().any(|a| a.ip == *ip))
                    .map(|(ip, name)| format!("{name}（{ip}）"));
                self.confirm_ip(
                    Asking {
                        guid,
                        config,
                        label,
                        device,
                        from_form: true,
                        step: None,
                    },
                    window,
                    cx,
                );
            }
            Err(error) => {
                self.network.ip.focus_wrong(window, cx);
                self.error(Page::Ip, error, cx);
            }
        }
    }

    pub fn ask_dhcp(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.network.applying {
            return;
        }
        match self.nic_required() {
            Ok(guid) => self.confirm_ip(
                Asking {
                    guid,
                    config: IpConfig {
                        dhcp: true,
                        addresses: vec![],
                        gateways: vec![],
                        dns_auto: true,
                        dns: vec![],
                    },
                    label: "DHCPに戻す".into(),
                    device: None,
                    from_form: false,
                    step: None,
                },
                window,
                cx,
            ),
            Err(error) => self.error(Page::Ip, error, cx),
        }
    }

    fn confirm_ip(&mut self, asking: Asking, window: &mut Window, cx: &mut Context<Self>) {
        self.network.ip_asking = Some(asking);
        // 続けて Enter を押しても、適用されないようにする
        self.ip_cancel.focus(window, cx);
        self.clear_status(Page::Ip, cx);
    }

    pub(crate) fn switch_ip_format(
        &mut self,
        masks: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let mut form = self.network.ip_input(cx);
        if form.masks == masks {
            return;
        }
        match read_addresses(&self.network.ip, form.masks, cx) {
            Ok(addresses) => {
                (form.values[0], form.values[5]) = format_addresses(&addresses, masks);
                form.masks = masks;
                self.change_ip_form(form, window, cx);
                self.clear_status(Page::Ip, cx);
            }
            Err(_) if form.device.is_some() && form.values[0].ends_with('/') && masks => {
                form.values[0].pop();
                form.masks = true;
                self.change_ip_form(form, window, cx);
                self.clear_status(Page::Ip, cx);
            }
            Err(error) => {
                self.network.ip.focus_wrong(window, cx);
                self.error(Page::Ip, error, cx);
            }
        }
    }

    /// 変える前と後を並べ、どのNICの何が変わるかを見せる
    fn ip_question(&self, asking: &Asking, cx: &mut Context<Self>) -> Stateful<Div> {
        let Asking {
            guid,
            config,
            device,
            step,
            ..
        } = asking;
        let nic = self.nics.iter().find(|n| n.guid == *guid);
        let before = nic.and_then(|n| n.config.as_ref());
        let old = before.map(config_facts);
        let new = config_facts(config);
        let section = |title: &'static str, values: Option<&[String; 4]>| {
            div()
                .flex()
                .flex_col()
                .gap_1()
                .child(div().font_weight(FontWeight::BOLD).child(title))
                .children(
                    ["割り当て", "IPアドレス", "ゲートウェイ", "DNS"]
                        .into_iter()
                        .enumerate()
                        .map(|(index, label)| {
                            let value = values.map_or("不明", |values| values[index].as_str());
                            let same = old.as_ref().is_some_and(|old| old[index] == new[index]);
                            let tone = if same { Tone::Muted } else { Tone::Plain };
                            ui::fact(label, ui::toned(value.to_owned(), tone), cx)
                                .when(!same, |fact| fact.font_weight(FontWeight::BOLD))
                        }),
                )
        };
        let title = match step {
            Some(true) => "適用前のIP設定に戻しますか？",
            Some(false) => "IP設定をもう一度適用しますか？",
            None => "IP設定を適用しますか？",
        };
        ui::pane("ip-question", title, None::<Button>, cx)
            .child(ui::fact(
                "変更するNIC",
                nic.map_or("不明".to_owned(), |n| n.name.clone()),
                cx,
            ))
            .when_some(device.as_deref(), |pane, device| {
                pane.child(div().text_color(cx.theme().warning).child(format!(
                    "{device} と同じIPです。同じネットワークでは重複します。"
                )))
            })
            .child(section("変更前", old.as_ref()))
            .child(section("変更後", Some(&new)))
            .child("適用する間、このNICの通信が止まります。")
            .child(
                ui::bar()
                    .child(
                        ui::primary("ip-confirm", "適用")
                            .on_click(cx.listener(|app, _, window, cx| app.apply_ip(window, cx))),
                    )
                    .child(
                        ui::control("ip-cancel", "キャンセル")
                            .track_focus(&self.ip_cancel)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.network.ip_asking = None;
                                ui::focus_table(window, cx);
                                cx.notify();
                            })),
                    ),
            )
    }

    /// NICに適用した変更を、Ctrl+Z で戻せるようにする
    pub(crate) fn record_applied(
        &mut self,
        guid: &str,
        before: IpConfig,
        after: IpConfig,
        step: Option<bool>,
    ) {
        let item = |config| {
            IpItem::Applied(Applied {
                guid: guid.to_owned(),
                config,
            })
        };
        let steps = &mut self.network.ip_steps;
        match step {
            // 適用している間に別の操作が積まれていたら、新しい変更として残す
            Some(back)
                if matches!(
                    steps.peek(back),
                    Some((_, Some(IpItem::Applied(applied))))
                        if applied.guid == guid && applied.config == after
                ) =>
            {
                steps.done(back)
            }
            _ => steps.push((Some(item(before)), Some(item(after)))),
        }
    }

    fn apply_ip(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(asking) = self.network.ip_asking.take() else {
            return;
        };
        let Asking {
            guid,
            config,
            label,
            from_form,
            step,
            ..
        } = asking;
        ui::focus_table(window, cx);
        if self.sample {
            return;
        }
        let submitted = self.network.ip_input(cx);
        let (guid_applied, applied) = (guid.clone(), config.clone());
        let store = self.backend.store.clone();
        self.network.applying = true;
        self.status(Page::Ip, "IP設定を適用中", false, cx);
        self.background(
            Page::Ip,
            window,
            cx,
            move || {
                let nic = scan::find_nic(&guid)?;
                let before = nic
                    .config
                    .ok_or_else(|| Error::invalid("現在のIP設定を読み取れません"))?;
                crate::elevate::apply(&guid, &config)?;
                // ここから先の失敗では、適用した変更まで取り消せなくしない
                let logged = store
                    .add_ip_change(&guid, &nic.name, &label, &before, &config)
                    .is_ok();
                let mut list = os::nics();
                for _ in 0..25 {
                    if list.as_ref().is_ok_and(|list| {
                        list.iter().any(|n| {
                            n.guid == guid
                                && n.up
                                && (n.addresses.is_empty()
                                    || n.addresses.iter().any(|a| a.state == "checking"))
                        })
                    }) {
                        std::thread::sleep(Duration::from_millis(200));
                        list = os::nics();
                    } else {
                        break;
                    }
                }
                Ok((before, logged, list))
            },
            move |app, result, window, cx| {
                app.network.applying = false;
                match result {
                    Ok((before, logged, list)) => {
                        let read = list.is_ok();
                        if let Ok(list) = list {
                            app.replace_nics(list);
                        }
                        app.record_applied(&guid_applied, before, applied, step);
                        if from_form && app.network.ip_input(cx) == submitted {
                            app.network.ip_base = Some(submitted);
                            // 適用している間にNICを替えていたら、替えた先の設定を入れる
                            if app.nic.as_ref() != Some(&guid_applied) {
                                app.start_ip_form(window, cx);
                            }
                        } else if read && app.nic.as_ref() == Some(&guid_applied) {
                            // 欄を手で変えていなければ、新しい現在の設定に入れ直す
                            app.start_ip_form(window, cx);
                        }
                        app.load_profiles(window, cx);
                        let message = match step {
                            Some(true) => "適用前のIP設定に戻しました",
                            Some(false) => "IP設定をもう一度適用しました",
                            None => "IP設定を適用しました。Ctrl+Z で元に戻せます",
                        };
                        let missing = match (logged, read) {
                            (false, _) => "。変更の履歴には保存できませんでした",
                            (_, false) => "。現在の設定は読み込めませんでした",
                            _ => "",
                        };
                        app.status(
                            Page::Ip,
                            format!("{message}{missing}"),
                            !missing.is_empty(),
                            cx,
                        );
                    }
                    Err(error) => app.error(Page::Ip, error, cx),
                }
            },
        );
    }
}

/// 適用の前に見比べる、割り当て、IPアドレス、ゲートウェイ、DNS
fn config_facts(config: &IpConfig) -> [String; 4] {
    let or_none = |text: String| {
        if text.is_empty() {
            "なし".into()
        } else {
            text
        }
    };
    let auto = || "自動で取得".to_owned();
    [
        if config.dhcp { "DHCP" } else { "固定" }.into(),
        if config.dhcp {
            auto()
        } else {
            format_config(config)
        },
        if config.dhcp {
            auto()
        } else {
            or_none(join_ips(&config.gateways))
        },
        if config.dns_auto {
            auto()
        } else {
            or_none(join_ips(&config.dns))
        },
    ]
}

pub fn apply_scan_event(state: &mut ScanState, event: ScanEvent, duplicates: bool) {
    match event {
        ScanEvent::Ping(event) => state.pings.entry(event.ip).or_default().push(event.reply),
        ScanEvent::Port(event) => {
            let status = match (event.state, event.message) {
                ("open", _) => "開いている".into(),
                ("refused", _) => ui::toned("閉じている", Tone::Muted),
                ("timeout", _) => ui::toned("応答なし", Tone::Bad),
                ("unreachable", _) => ui::toned("到達不能", Tone::Bad),
                (_, Some(reason)) => ui::toned(format!("失敗（{reason}）"), Tone::Bad),
                (_, None) => ui::toned("失敗", Tone::Bad),
            };
            state.rows.insert(
                (event.ip, event.port),
                vec![
                    event.ip.to_string().into(),
                    event.port.to_string().into(),
                    status,
                    event.took.map_or(String::new(), format_ms).into(),
                ],
            );
        }
        ScanEvent::Arp(scan::ArpEvent::Method { method }) => {
            state.method = if method == "npcap" {
                ""
            } else {
                "Npcapなし（重複を見落とすことがあります）"
            }
        }
        ScanEvent::Arp(scan::ArpEvent::Progress { done, .. }) => {
            state.received = done;
        }
        ScanEvent::Arp(scan::ArpEvent::Found { ip, owners, own }) => {
            if duplicates && owners.len() < 2 {
                return;
            }
            let tone = if duplicates { Tone::Bad } else { Tone::Plain };
            // 1台を1行にして、どの機器の回数かを読めるようにする
            state.rows.retain(|(row, _), _| *row != ip);
            for (index, owner) in owners.iter().enumerate() {
                state.rows.insert(
                    (ip, index as u16),
                    vec![
                        ip.to_string().into(),
                        ui::toned(owner.mac.clone(), tone),
                        match owner.vendor {
                            Some(vendor) => vendor.into(),
                            None => ui::toned("不明", Tone::Muted),
                        },
                        owner.count.to_string().into(),
                    ],
                );
            }
            if own {
                state.own.insert(ip);
            }
            state.owners.insert(ip, owners);
        }
    }
}

/// 画面とCSVに出す日時。このPCの時刻で表す
pub fn date(ms: i64) -> String {
    local(ms, "%Y/%m/%d %H:%M:%S")
}

/// 日付と、1/1000秒までの時刻
pub fn moment(ms: i64) -> String {
    local(ms, "%Y/%m/%d %H:%M:%S%.3f")
}

/// 通信の順序がわかるように、1/1000秒まで出す
pub fn clock(ms: i64) -> String {
    local(ms, "%H:%M:%S%.3f")
}

fn local(ms: i64, format: &str) -> String {
    jiff::Timestamp::from_millisecond(ms).map_or(String::new(), |time| {
        time.to_zoned_datetime(jiff::tz::TimeZone::system())
            .strftime(format)
            .to_string()
    })
}

/// 調べた条件。長い宛先が切れても残るよう、NICとポートを先に書く
pub fn asked(page: Page, fields: &Fields, nic: &str, cx: &App) -> SharedString {
    let value = |key| normalized(&fields.get(key, cx)).trim().to_owned();
    let targets = value("targets");
    match page {
        Page::Ports => format!("{nic}　ポート {}　宛先 {targets}", value("ports")),
        _ => format!("{nic}　{targets}"),
    }
    .into()
}

/// 宛先の欄を、カンマと空白で区切る
fn split_targets(text: &str) -> Vec<String> {
    normalized(text)
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | '、'))
        .filter(|target| !target.is_empty())
        .map(str::to_owned)
        .collect()
}

/// 宛先の欄に ips を足す。すべて入っていれば外す
fn toggle_targets(text: &str, ips: &[Ipv4Addr]) -> String {
    let covers = |target: &str, ip: &Ipv4Addr| {
        addr::parse_targets(target).is_ok_and(|list| list.contains(ip))
    };
    let mut targets = split_targets(text);
    let missing = ips
        .iter()
        .filter(|ip| !targets.iter().any(|target| covers(target, ip)))
        .collect::<Vec<_>>();
    if missing.is_empty() {
        for ip in ips {
            targets = targets
                .iter()
                .flat_map(|target| without(target, *ip))
                .collect();
        }
    } else {
        targets.extend(missing.into_iter().map(ToString::to_string));
    }
    targets.join(", ")
}

/// 宛先の書き方の1つから ip を外す。範囲の途中なら、前と後ろの範囲に分ける
fn without(target: &str, ip: Ipv4Addr) -> Vec<String> {
    let list = addr::parse_targets(target).unwrap_or_default();
    let Some(at) = list.iter().position(|item| *item == ip) else {
        return vec![target.to_owned()];
    };
    [&list[..at], &list[at + 1..]]
        .into_iter()
        .filter_map(|part| match part {
            [] => None,
            [one] => Some(one.to_string()),
            [first, .., last] if first.octets()[..3] == last.octets()[..3] => {
                Some(format!("{first}-{}", last.octets()[3]))
            }
            [first, .., last] => Some(format!("{first}-{last}")),
        })
        .collect()
}

fn now() -> i64 {
    #[cfg(feature = "review")]
    return crate::review::NOW;
    #[cfg(not(feature = "review"))]
    now_ms()
}

/// マイクロ秒を、ミリ秒の文字にする
fn format_ms(us: u32) -> String {
    format!("{:.2}", f64::from(us) / 1000.)
}

fn span(ms: i64) -> String {
    let seconds = ms.max(0) / 1000;
    match seconds {
        0..60 => format!("{seconds}秒"),
        60..3600 => format!("{}分", seconds / 60),
        3600..86400 => format!("{}時間{}分", seconds / 3600, seconds % 3600 / 60),
        _ => format!("{}日{}時間", seconds / 86400, seconds % 86400 / 3600),
    }
}

fn scaled(value: u64, base: f64, units: &[&str]) -> String {
    let (mut value, mut unit) = (value as f64, 0);
    while value >= base && unit + 1 < units.len() {
        value /= base;
        unit += 1;
    }
    let text = format!("{value:.1}");
    format!("{} {}", text.trim_end_matches(".0"), units[unit])
}

fn bytes(value: u64) -> String {
    scaled(value, 1024., &["バイト", "KB", "MB", "GB", "TB"])
}

fn speed(nic: &os::Nic) -> String {
    if nic.up {
        scaled(nic.speed_in, 1000., &["bps", "kbps", "Mbps", "Gbps"])
    } else {
        String::new()
    }
}

/// 切断中は、つないだときに使う固定のIPアドレスを見せる
fn nic_addresses(nic: &os::Nic) -> Vec<ui::Cell> {
    if !nic.addresses.is_empty() {
        return nic
            .addresses
            .iter()
            .map(|a| format!("{}/{}", a.ip, a.prefix).into())
            .collect();
    }
    let set = nic.config.iter().flat_map(|config| &config.addresses);
    set.map(|a| ui::toned(format!("{}/{}（未使用）", a.ip, a.prefix), Tone::Muted))
        .collect()
}

fn assignment(nic: &os::Nic) -> &'static str {
    match &nic.config {
        Some(config) if config.dhcp => "DHCP",
        Some(_) => "固定",
        None => "不明",
    }
}

fn watch_cells(state: &State) -> ui::Cells {
    let watch = &state.watch;
    let (status, tone) = match state.state {
        "up" => ("応答あり", Tone::Plain),
        "down" => ("通信断", Tone::Bad),
        "stopped" => ("停止中", Tone::Muted),
        _ => ("応答待ち", Tone::Muted),
    };
    vec![
        ui::toned(status, tone),
        ui::toned(watch.name.clone(), tone),
        state
            .last
            .filter(|_| state.state == "up")
            .and_then(|last| last.rtt)
            .map_or(String::new(), format_ms)
            .into(),
        state
            .since
            .filter(|_| state.state != "stopped")
            .map_or(String::new(), |since| span(now() - since))
            .into(),
        ui::toned(state.reason.clone().unwrap_or_default(), tone),
        watch.host.to_string().into(),
        if watch.method == "tcp" {
            format!("TCP {}", watch.port)
        } else {
            "Ping".into()
        }
        .into(),
    ]
}

fn outage_cells(row: &Outage) -> ui::Cells {
    let end = row.up_at.or(row.stopped_at);
    vec![
        date(row.down_at).into(),
        row.name.clone().into(),
        match (row.up_at, row.stopped_at) {
            (Some(at), _) => date(at).into(),
            (None, Some(_)) => ui::toned("監視を停止", Tone::Muted),
            (None, None) => ui::toned("継続中", Tone::Bad),
        },
        span(end.unwrap_or_else(now) - row.down_at).into(),
        row.reason.clone().into(),
        row.host.clone().into(),
    ]
}

fn format_addresses(addresses: &[Cidr], masks: bool) -> (String, String) {
    let addresses_text = addresses
        .iter()
        .map(|a| {
            if masks {
                a.ip.to_string()
            } else {
                format!("{}/{}", a.ip, a.prefix)
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    let masks_text = if masks {
        join_ips(
            &addresses
                .iter()
                .map(|a| addr::mask_addr(a.prefix))
                .collect::<Vec<_>>(),
        )
    } else {
        String::new()
    };
    (addresses_text, masks_text)
}

fn ip_form(config: &IpConfig, profile: Option<&Profile>, masks: bool) -> IpForm {
    let (addresses, masks_text) = format_addresses(&config.addresses, masks);
    let dns = if config.dns_auto {
        String::new()
    } else {
        join_ips(&config.dns)
    };
    IpForm {
        masks,
        device: None,
        values: [
            addresses,
            join_ips(&config.gateways),
            dns,
            profile.map_or(String::new(), |p| p.name.clone()),
            profile.map_or(String::new(), |p| p.group.clone()),
            masks_text,
        ],
        fixed: !config.dhcp,
        active: profile.map(|p| p.id),
    }
}

fn join_ips(ips: &[Ipv4Addr]) -> String {
    ips.iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(", ")
}

fn format_config(config: &IpConfig) -> String {
    if config.dhcp {
        "DHCP".into()
    } else {
        config
            .addresses
            .iter()
            .map(|a| format!("{}/{}", a.ip, a.prefix))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

fn read_addresses(fields: &Fields, masks: bool, cx: &App) -> Result<Vec<Cidr>> {
    let addresses = normalized(&fields.get("addresses", cx));
    let mask_text = masks.then(|| normalized(&fields.get("masks", cx)));
    netkit_core::ipconfig::parse_addresses(&addresses, mask_text.as_deref())
        .map_err(|(key, message)| fields.wrong(key, message))
}

fn read_config(fields: &Fields, dhcp: bool, masks: bool, cx: &App) -> Result<IpConfig> {
    let parse_ips = |key, label| -> Result<Vec<Ipv4Addr>> {
        normalized(&fields.get(key, cx))
            .split(|c: char| c.is_whitespace() || c == ',')
            .filter(|w| !w.is_empty())
            .map(|w| {
                w.parse().map_err(|_| {
                    fields.wrong(key, format!("{label}は 192.168.1.1 の形で入力してください"))
                })
            })
            .collect()
    };
    let addresses = if dhcp {
        Vec::new()
    } else {
        read_addresses(fields, masks, cx)?
    };
    let dns = parse_ips("dns", "DNS")?;
    let config = IpConfig {
        dhcp,
        addresses,
        gateways: if dhcp {
            Vec::new()
        } else {
            parse_ips("gateways", "ゲートウェイ")?
        },
        dns_auto: dhcp && dns.is_empty(),
        dns,
    };
    // 欄を1つずつ足して確かめ、直す欄がわかるようにする
    let without_dns = IpConfig {
        dns: Vec::new(),
        ..config.clone()
    };
    let addresses_only = IpConfig {
        gateways: Vec::new(),
        ..without_dns.clone()
    };
    for (key, part) in [
        ("addresses", &addresses_only),
        ("gateways", &without_dns),
        ("dns", &config),
    ] {
        part.validate()
            .map_err(|error| fields.wrong(key, error.message))?;
    }
    Ok(config)
}

#[cfg(test)]
mod tests {
    use super::{Cidr, IpConfig, Ipv4Addr, ip_form, toggle_targets};
    #[test]
    fn changing_the_notation_keeps_the_same_values() {
        let config = IpConfig {
            dhcp: false,
            addresses: vec![Cidr {
                ip: Ipv4Addr::new(192, 168, 3, 100),
                prefix: 24,
            }],
            gateways: vec![],
            dns_auto: true,
            dns: vec![],
        };
        let (cidr, mask) = (ip_form(&config, None, false), ip_form(&config, None, true));
        assert!(cidr != mask && cidr.same_values(&mask));
        let mut other = mask.clone();
        other.values[5] = "255.255.0.0".into();
        assert!(!cidr.same_values(&other));
        // DHCPではIPアドレスが空でも、表記だけの違いは同じ値とみなす
        let dhcp = IpConfig {
            dhcp: true,
            addresses: vec![],
            ..config
        };
        assert!(ip_form(&dhcp, None, false).same_values(&ip_form(&dhcp, None, true)));
    }

    #[test]
    fn choosing_from_the_ledger_edits_the_targets() {
        let ip = |last| std::net::Ipv4Addr::new(192, 168, 3, last);
        assert_eq!(toggle_targets("", &[ip(5)]), "192.168.3.5");
        let text = toggle_targets("192.168.3.1-9", &[ip(5), ip(20)]);
        assert_eq!(text, "192.168.3.1-9, 192.168.3.20");
        let text = toggle_targets(&text, &[ip(5), ip(20)]);
        assert_eq!(text, "192.168.3.1-4, 192.168.3.6-9");
        assert_eq!(
            toggle_targets("192.168.3.1、192.168.3.2", &[ip(1)]),
            "192.168.3.2"
        );
        // 読み取れない書きかけは残す
        assert_eq!(toggle_targets("192.168", &[ip(1)]), "192.168, 192.168.3.1");
    }
}
