//! 調査・監視・このPCのネットワーク設定。
use crate::{
    app::{Fields, NetKit, Page},
    backend::{Scan, ScanEvent},
    device::normalized,
    ui,
};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use gpui_component::Disableable;
use netkit_core::{
    Error, Result, addr,
    ipconfig::{Cidr, IpConfig},
    now_ms,
    os::{self, Reply},
    scan,
    store::{Bucket, IpChange, Outage, Profile, Watch},
};
use std::{
    collections::{BTreeMap, HashMap},
    net::Ipv4Addr,
    rc::Rc,
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct ScanState {
    fields: Fields,
    rows: BTreeMap<(Ipv4Addr, u16), ui::Cells>,
    stop: Option<CancellationToken>,
    method: &'static str,
    received: u32,
    total: u32,
    registration: Option<(Ipv4Addr, scan::Owner)>,
    owners: BTreeMap<Ipv4Addr, Vec<scan::Owner>>,
}

#[derive(Default)]
pub struct Network {
    scans: HashMap<Page, ScanState>,
    watch: Fields,
    selected_watch: Option<i64>,
    editing_watch: bool,
    watch_enabled: bool,
    history: bool,
    buckets: Vec<Bucket>,
    outages: Vec<Outage>,
    ip: Fields,
    profiles: Vec<Profile>,
    ip_changes: Vec<IpChange>,
    active_profile: Option<i64>,
    settings_history: bool,
    pub applying: bool,
}

impl Network {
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

    pub fn scan_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let page = self.page;
        let arp = matches!(page, Page::Arp | Page::Duplicate);
        let state = self.network.scans.entry(page).or_default();
        let fields = &mut state.fields;
        let running = state.stop.is_some();
        let mut form = ui::bar().child(fields.field(
            "targets",
            "宛先（IPv4・範囲・CIDR）",
            if arp { "192.168.3.0/24" } else { "" },
            280.,
            window,
            cx,
        ));
        if page == Page::Ports {
            form = form.child(fields.field("ports", "ポート", "80, 443", 140., window, cx));
        }
        if page == Page::Ping {
            form = form
                .child(fields.field("count", "送信回数", "4", 84., window, cx))
                .child(fields.field("interval", "間隔（ms）", "1000", 100., window, cx))
                .child(fields.field("size", "サイズ（B）", "32", 92., window, cx));
        }
        if !arp {
            form = form.child(fields.field("timeout", "待ち時間（ms）", "1000", 120., window, cx));
        }
        if page == Page::Duplicate {
            form = form.child(fields.field("rounds", "問い合わせ回数", "5", 126., window, cx));
        }
        let start = match page {
            Page::Ping => "送信を開始",
            Page::Ports => "確認を開始",
            Page::Arp => "探索を開始",
            _ => "調査を開始",
        };
        let columns: &'static [(&str, f32)] = match page {
            Page::Ping => &[
                ("IPアドレス", 1.),
                ("番号", 0.5),
                ("応答", 2.),
                ("時間（ms）", 1.),
                ("TTL", 0.6),
            ],
            Page::Ports => &[
                ("IPアドレス", 1.),
                ("ポート", 0.6),
                ("状態", 1.),
                ("時間（ms）", 1.),
                ("理由", 2.),
            ],
            _ => &[
                ("IPアドレス", 1.),
                ("MACアドレス", 2.),
                ("メーカー", 2.),
                ("応答回数", 1.),
            ],
        };
        let rows = Rc::new(state.rows.values().cloned().collect::<Vec<_>>());
        let progress = if state.total > 0 {
            format!("{} / {} 件  {}", state.received, state.total, state.method)
        } else {
            format!("{} 件  {}", state.rows.len(), state.method)
        };
        let export = rows.clone();
        let arp_ips = state.rows.keys().map(|(ip, _)| *ip).collect::<Vec<_>>();
        let registration = state.registration.clone();
        let selection = (page == Page::Arp).then(|| {
            ui::row_callback(cx, move |view, index, _, cx| {
                let state = view.network.scans.entry(page).or_default();
                let ip = arp_ips[index];
                state.registration = state
                    .owners
                    .get(&ip)
                    .filter(|owners| owners.len() == 1)
                    .map(|owners| (ip, owners[0].clone()));
                cx.notify();
            })
        });
        form = form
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
                ui::control("scan-export", "CSVに保存")
                    .disabled(export.is_empty())
                    .on_click(cx.listener(move |view, _, window, cx| {
                        let csv = std::iter::once(columns.iter().map(|c| c.0.to_owned()).collect())
                            .chain(
                                export
                                    .iter()
                                    .map(|row| row.iter().map(ToString::to_string).collect()),
                            )
                            .collect();
                        view.save_csv(page, "調査結果.csv", csv, window, cx);
                    })),
            );
        if let Some((ip, owner)) = registration {
            let label = format!("{ip} を台帳に登録");
            form = form.child(ui::primary("arp-register", label).on_click(
                cx.listener(move |view, _, window, cx| view.register_arp(ip, &owner, window, cx)),
            ));
        }
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .gap_3()
            .child(form)
            .child(progress)
            .child(ui::table("scan-results", columns, rows, selection, cx))
    }

    fn start_scan(&mut self, page: Page, window: &Window, cx: &mut Context<Self>) {
        if self.benchmark {
            return;
        }
        let spec = (|| {
            let fields = &self.network.scans[&page].fields;
            let nic = self.nic_required()?;
            let targets = addr::parse_targets(&normalized(&fields.get("targets", cx)))?;
            match page {
                Page::Ping => Ok(Scan::Ping(scan::PingSpec {
                    targets,
                    nic,
                    count: fields.number("count", "送信回数", cx)?,
                    interval_ms: fields.number("interval", "送信間隔", cx)?,
                    timeout_ms: fields.number("timeout", "待ち時間", cx)?,
                    size: fields.number("size", "サイズ", cx)?,
                })),
                Page::Ports => Ok(Scan::Ports(scan::PortSpec {
                    targets,
                    nic,
                    ports: addr::parse_ports(&normalized(&fields.get("ports", cx)))?,
                    timeout_ms: fields.number("timeout", "待ち時間", cx)?,
                })),
                _ => Ok(Scan::Arp(scan::ArpSpec {
                    targets,
                    nic,
                    rounds: if page == Page::Duplicate {
                        fields.number("rounds", "問い合わせ回数", cx)?
                    } else {
                        1
                    },
                })),
            }
        })();
        let spec = match spec {
            Ok(spec) => spec,
            Err(error) => return self.error(page, error, cx),
        };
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
        state.rows.clear();
        state.owners.clear();
        state.registration = None;
        state.received = 0;
        state.total = 0;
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
                view.network
                    .scans
                    .get_mut(&page)
                    .expect("実行中の画面がある")
                    .stop = None;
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
        let states = self.backend.monitor.states();
        let net = &mut self.network;
        let selected = net.selected_watch;
        let rows = states
            .iter()
            .map(|state| {
                let rtt = state
                    .last
                    .and_then(|last| last.rtt)
                    .map_or("—".into(), |rtt| format!("{:.2}", rtt as f64 / 1000.));
                let status = match state.state {
                    "up" => "応答あり",
                    "down" => "通信断",
                    "stopped" => "停止",
                    _ => "応答待ち",
                };
                ui::cells([
                    state.watch.name.clone(),
                    state.watch.host.to_string(),
                    status.into(),
                    rtt,
                    state.reason.clone().unwrap_or_default(),
                ])
            })
            .collect::<Vec<_>>();
        let edit = net.editing_watch;
        let show_history = net.history;
        let mut view = div().flex_1().min_h_0().flex().flex_col().gap_3().child(
            ui::bar()
                .child(ui::primary("watch-new", "監視を追加").on_click(cx.listener(
                    |app, _, window, cx| {
                        app.edit_watch(None, window, cx);
                    },
                )))
                .child(
                    ui::control(
                        "watch-history",
                        if show_history {
                            "監視一覧"
                        } else {
                            "通信断の記録"
                        },
                    )
                    .on_click(cx.listener(|app, _, window, cx| {
                        app.network.history = !app.network.history;
                        app.load_watch_history(window, cx);
                        cx.notify();
                    })),
                )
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
                                    let mut rows = vec![
                                        "機器名,IPアドレス,通信断,復旧,理由"
                                            .split(',')
                                            .map(str::to_owned)
                                            .collect(),
                                    ];
                                    rows.extend(
                                        store.outages(0, now_ms())?.iter().map(outage_values),
                                    );
                                    std::fs::write(&path, netkit_core::csvio::write(&rows)?)?;
                                    Ok(format!("{} に保存しました", path.display()))
                                },
                            );
                        },
                    )),
                ),
        );
        if edit {
            let net = &mut self.network;
            let fields = &mut net.watch;
            let enabled = net.watch_enabled;
            view = view.child(
                ui::bar()
                    .child(fields.field("name", "名前", "", 156., window, cx))
                    .child(fields.field("host", "IPアドレス", "", 132., window, cx))
                    .child(fields.field("method", "方法（ping / tcp）", "ping", 130., window, cx))
                    .child(fields.field("port", "TCPポート", "0", 92., window, cx))
                    .child(fields.field("interval", "間隔（ms）", "1000", 100., window, cx))
                    .child(fields.field("timeout", "待ち時間（ms）", "1000", 120., window, cx))
                    .child(fields.field("fails", "通信断の判定回数", "3", 132., window, cx))
                    .child(
                        ui::control(
                            "watch-enabled",
                            if enabled {
                                "監視する"
                            } else {
                                "監視を停止"
                            },
                        )
                        .on_click(cx.listener(|app, _, _, cx| {
                            app.network.watch_enabled = !app.network.watch_enabled;
                            cx.notify();
                        })),
                    )
                    .child(
                        ui::primary("watch-save", "監視を保存")
                            .on_click(cx.listener(|app, _, window, cx| app.save_watch(window, cx))),
                    )
                    .child(ui::control("watch-cancel", "閉じる").on_click(cx.listener(
                        |app, _, _, cx| {
                            app.network.editing_watch = false;
                            cx.notify();
                        },
                    )))
                    .when(selected.is_some(), |bar| {
                        bar.child(ui::control("watch-remove", "監視を削除").on_click(
                            cx.listener(|app, _, window, cx| app.remove_watch(window, cx)),
                        ))
                    }),
            );
        }
        if show_history {
            view.child(ui::table(
                "outages",
                &[
                    ("機器名", 2.),
                    ("IPアドレス", 1.),
                    ("通信断", 1.),
                    ("復旧", 1.),
                    ("理由", 2.),
                ],
                Rc::new(
                    self.network
                        .outages
                        .iter()
                        .map(|row| ui::cells(outage_values(row)))
                        .collect(),
                ),
                None,
                cx,
            ))
        } else {
            let click = ui::row_callback(cx, move |app, index, window, cx| {
                app.edit_watch(Some(states[index].watch.clone()), window, cx);
                app.load_watch_history(window, cx);
            });
            view.child(ui::table(
                "watches",
                &[
                    ("機器名", 2.),
                    ("IPアドレス", 1.2),
                    ("状態", 1.),
                    ("応答（ms）", 1.),
                    ("理由", 2.),
                ],
                Rc::new(rows),
                Some(click),
                cx,
            ))
            .when(!self.network.buckets.is_empty(), |view| {
                let max = self
                    .network
                    .buckets
                    .iter()
                    .filter_map(|bucket| bucket.avg)
                    .fold(1.0_f64, f64::max);
                let up = cx.theme().accent_foreground;
                let down = cx.theme().danger;
                view.child(
                    div().child("直近1時間の応答時間").child(
                        div()
                            .flex()
                            .items_end()
                            .w_full()
                            .gap_1()
                            .h(px(72.))
                            .children(self.network.buckets.iter().map(|bucket| {
                                let height = bucket
                                    .avg
                                    .map_or(5., |time| (64. * time / max).max(2.) as f32);
                                div()
                                    .flex_1()
                                    .bg(if bucket.ok == 0 { down } else { up })
                                    .h(px(height))
                            })),
                    ),
                )
            })
        }
    }

    fn edit_watch(&mut self, watch: Option<Watch>, window: &mut Window, cx: &mut Context<Self>) {
        let net = &mut self.network;
        net.selected_watch = watch.as_ref().map(|item| item.id);
        net.watch_enabled = watch.as_ref().is_none_or(|item| item.enabled);
        net.editing_watch = true;
        net.buckets.clear();
        let values = match watch {
            Some(w) => [
                w.name,
                w.host.to_string(),
                w.method,
                w.port.to_string(),
                w.interval_ms.to_string(),
                w.timeout_ms.to_string(),
                w.fails.to_string(),
            ],
            None => [
                "".into(),
                "".into(),
                "ping".into(),
                "0".into(),
                "1000".into(),
                "1000".into(),
                "3".into(),
            ],
        };
        for (key, value) in [
            "name", "host", "method", "port", "interval", "timeout", "fails",
        ]
        .into_iter()
        .zip(values)
        {
            net.watch.set(key, value, window, cx);
        }
        cx.notify();
    }

    fn save_watch(&mut self, window: &Window, cx: &mut Context<Self>) {
        if self.benchmark {
            return;
        }
        let input = &self.network.watch;
        let watch = (|| {
            let method = input.get("method", cx).trim().to_ascii_lowercase();
            if method != "ping" && method != "tcp" {
                return Err(Error::invalid("方法は ping または tcp を入力してください"));
            }
            Ok(Watch {
                id: self.network.selected_watch.unwrap_or(0),
                name: input.get("name", cx).trim().into(),
                host: input.number("host", "IPアドレス", cx)?,
                method,
                port: input.number("port", "TCPポート", cx)?,
                nic: self.nic_required()?,
                interval_ms: input.number("interval", "間隔", cx)?,
                timeout_ms: input.number("timeout", "待ち時間", cx)?,
                fails: input.number("fails", "判定回数", cx)?,
                enabled: self.network.watch_enabled,
            })
        })();
        let watch = match watch {
            Ok(watch) => watch,
            Err(error) => return self.error(Page::Monitor, error, cx),
        };
        let monitor = self.backend.monitor.clone();
        self.background_async(
            Page::Monitor,
            window,
            cx,
            async move { monitor.save(vec![watch]) },
            |app, result, _, cx| match result {
                Ok(_) => {
                    app.network.editing_watch = false;
                    app.status(Page::Monitor, "監視を保存しました", false, cx);
                }
                Err(error) => app.error(Page::Monitor, error, cx),
            },
        );
    }

    fn remove_watch(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some(id) = self.network.selected_watch else {
            return;
        };
        let monitor = self.backend.monitor.clone();
        self.background_async(
            Page::Monitor,
            window,
            cx,
            async move { monitor.remove(&[id]) },
            |app, result, _, cx| match result {
                Ok(_) => {
                    app.network.editing_watch = false;
                    app.network.buckets.clear();
                }
                Err(error) => app.error(Page::Monitor, error, cx),
            },
        );
    }

    fn load_watch_history(&self, window: &Window, cx: &Context<Self>) {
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

    pub fn refresh_nics(&self, window: &Window, cx: &Context<Self>) {
        self.background(
            Page::Nic,
            window,
            cx,
            os::nics,
            |app, result, _, cx| match result {
                Ok(list) => app.replace_nics(list),
                Err(error) => app.error(Page::Nic, error, cx),
            },
        );
    }

    pub fn nic_screen(&self, cx: &mut Context<Self>) -> Div {
        let rows = self
            .nics
            .iter()
            .map(|n| {
                ui::cells([
                    n.name.clone(),
                    n.description.clone(),
                    if n.up {
                        "接続中".into()
                    } else {
                        "切断".into()
                    },
                    n.addresses
                        .iter()
                        .map(|a| format!("{}/{}", a.ip, a.prefix))
                        .collect::<Vec<_>>()
                        .join(", "),
                    n.mac.clone(),
                    format!("{:.0}", n.speed_in as f64 / 1_000_000.),
                ])
            })
            .collect();
        let guids = self.nics.iter().map(|n| n.guid.clone()).collect::<Vec<_>>();
        let select = ui::row_callback(cx, move |app, index, _, cx| {
            app.nic = Some(guids[index].clone());
            cx.notify();
        });
        let details = self
            .nics
            .iter()
            .find(|n| Some(&n.guid) == self.nic.as_ref())
            .map(|n| {
                let counters = &n.counters;
                div()
                    .flex()
                    .flex_col()
                    .gap_1()
                    .child(div().font_weight(FontWeight::BOLD).child(n.name.clone()))
                    .child(format!(
                        "MTU {}  /  受信 {} バイト  /  送信 {} バイト",
                        n.mtu, counters.in_bytes, counters.out_bytes
                    ))
                    .child(format!(
                        "エラー 受信 {}・送信 {}  /  破棄 受信 {}・送信 {}",
                        counters.in_errors,
                        counters.out_errors,
                        counters.in_discards,
                        counters.out_discards
                    ))
                    .child(format!(
                        "ゲートウェイ {}  /  DNS {}",
                        join_ips(&n.gateways),
                        join_ips(&n.dns)
                    ))
            });
        div()
            .flex()
            .flex_col()
            .gap_3()
            .flex_1()
            .min_h_0()
            .child(
                ui::bar().child(
                    ui::primary("refresh-nics", "NICを更新")
                        .on_click(cx.listener(|app, _, window, cx| app.refresh_nics(window, cx))),
                ),
            )
            .child(ui::table(
                "nics",
                &[
                    ("NIC", 1.4),
                    ("説明", 2.),
                    ("状態", 0.7),
                    ("IPアドレス", 1.3),
                    ("MAC", 1.3),
                    ("Mbps", 0.5),
                ],
                Rc::new(rows),
                Some(select),
                cx,
            ))
            .children(details)
    }

    pub fn load_profiles(&self, window: &Window, cx: &Context<Self>) {
        let store = self.backend.store.clone();
        self.background(
            Page::Ip,
            window,
            cx,
            move || Ok((store.profiles()?, store.ip_changes()?)),
            |app, result, _, cx| match result {
                Ok((profiles, changes)) => {
                    app.network.profiles = profiles;
                    app.network.ip_changes = changes;
                }
                Err(error) => app.error(Page::Ip, error, cx),
            },
        );
    }

    pub fn ip_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let current = self
            .nics
            .iter()
            .find(|n| Some(&n.guid) == self.nic.as_ref());
        let summary = current.map_or("NIC がありません".to_owned(), |n| {
            let addresses = n
                .addresses
                .iter()
                .map(|a| format!("{}/{}", a.ip, a.prefix))
                .collect::<Vec<_>>()
                .join(", ");
            format!("{}  ·  {}", n.name, addresses)
        });
        let net = &mut self.network;
        let history = net.settings_history;
        let active_profile = net.active_profile;
        let applying = net.applying;
        let profiles = net.profiles.clone();
        let current_config = current.and_then(|n| n.config.clone());
        let fields = &mut net.ip;
        let form = ui::bar()
            .child(fields.field("name", "設定名", "", 176., window, cx))
            .child(fields.field("group", "設備", "", 124., window, cx))
            .child(fields.field("mode", "方法（DHCP / 固定）", "DHCP", 134., window, cx))
            .child(fields.field("addresses", "IPv4 / プレフィックス", "", 210., window, cx))
            .child(fields.field("gateways", "ゲートウェイ", "", 145., window, cx))
            .child(fields.field("dns", "DNS（空欄で自動取得）", "", 172., window, cx));
        let can_apply = cfg!(windows) && current_config.is_some() && !applying;
        let buttons = ui::bar()
            .child(
                ui::control("ip-load", "現在の設定を読み込む")
                    .disabled(current_config.is_none())
                    .on_click(cx.listener(move |app, _, window, cx| {
                        if let Some(config) = &current_config {
                            app.fill_config(config, window, cx);
                        }
                    })),
            )
            .child(
                ui::control("ip-save", "設定を登録")
                    .disabled(applying)
                    .on_click(cx.listener(|app, _, window, cx| app.save_profile(window, cx))),
            )
            .child(
                ui::control("ip-new", "新しい設定")
                    .disabled(applying)
                    .on_click(cx.listener(|app, _, window, cx| {
                        app.network.active_profile = None;
                        app.network.ip.set("name", "", window, cx);
                        app.network.ip.set("group", "", window, cx);
                        cx.notify();
                    })),
            )
            .child(
                ui::control("ip-remove", "登録を削除")
                    .disabled(active_profile.is_none() || applying)
                    .on_click(cx.listener(|app, _, window, cx| app.remove_profile(window, cx))),
            )
            .child(
                ui::primary("ip-apply", "IP設定を適用")
                    .disabled(!can_apply)
                    .on_click(cx.listener(|app, _, window, cx| app.apply_ip(window, cx))),
            )
            .child(
                ui::control(
                    "ip-history",
                    if history {
                        "登録した設定"
                    } else {
                        "変更の履歴"
                    },
                )
                .on_click(cx.listener(|app, _, _, cx| {
                    app.network.settings_history = !app.network.settings_history;
                    cx.notify();
                })),
            );
        let table = if history {
            let pairs = self
                .network
                .ip_changes
                .iter()
                .map(|c| c.before.clone())
                .collect::<Vec<_>>();
            let rows = self
                .network
                .ip_changes
                .iter()
                .map(|c| {
                    ui::cells([
                        date(c.at),
                        c.nic_name.clone(),
                        c.label.clone(),
                        format_config(&c.before),
                        format_config(&c.after),
                    ])
                })
                .collect();
            let click = ui::row_callback(cx, move |app, index, window, cx| {
                app.fill_config(&pairs[index], window, cx);
            });
            ui::table(
                "ip-changes",
                &[
                    ("日時", 1.),
                    ("NIC", 1.),
                    ("設定名", 1.),
                    ("変更前", 2.),
                    ("変更後", 2.),
                ],
                Rc::new(rows),
                Some(click),
                cx,
            )
        } else {
            let rows = profiles
                .iter()
                .map(|p| ui::cells([p.group.clone(), p.name.clone(), format_config(&p.config)]))
                .collect();
            let click = ui::row_callback(cx, move |app, index, window, cx| {
                let profile = &profiles[index];
                app.network.active_profile = Some(profile.id);
                app.network.ip.set("name", profile.name.clone(), window, cx);
                app.network
                    .ip
                    .set("group", profile.group.clone(), window, cx);
                app.fill_config(&profile.config, window, cx);
            });
            ui::table(
                "ip-profiles",
                &[("設備", 1.), ("設定名", 2.), ("IP設定", 3.)],
                Rc::new(rows),
                Some(click),
                cx,
            )
        };
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_3()
            .child(div().child("現在の設定  ").child(summary))
            .child(form)
            .child(buttons)
            .child(table)
    }

    fn fill_config(&mut self, config: &IpConfig, window: &mut Window, cx: &mut Context<Self>) {
        let fields = &mut self.network.ip;
        fields.set(
            "mode",
            if config.dhcp { "DHCP" } else { "固定" },
            window,
            cx,
        );
        fields.set(
            "addresses",
            config
                .addresses
                .iter()
                .map(|a| format!("{}/{}", a.ip, a.prefix))
                .collect::<Vec<_>>()
                .join(", "),
            window,
            cx,
        );
        fields.set("gateways", join_ips(&config.gateways), window, cx);
        fields.set(
            "dns",
            if config.dns_auto {
                String::new()
            } else {
                join_ips(&config.dns)
            },
            window,
            cx,
        );
        cx.notify();
    }

    fn save_profile(&mut self, window: &Window, cx: &mut Context<Self>) {
        let config = match read_config(&self.network.ip, cx) {
            Ok(c) => c,
            Err(error) => return self.error(Page::Ip, error, cx),
        };
        let fields = &self.network.ip;
        let name: String = fields.get("name", cx).trim().into();
        if name.is_empty() {
            return self.status(Page::Ip, "設定名を入力してください", true, cx);
        }
        let profile = Profile {
            id: self.network.active_profile.unwrap_or(0),
            name,
            group: fields.get("group", cx).trim().into(),
            config,
        };
        let store = self.backend.store.clone();
        self.background(
            Page::Ip,
            window,
            cx,
            move || store.save_profile(&profile),
            |app, result, window, cx| match result {
                Ok(id) => {
                    app.network.active_profile = Some(id);
                    app.load_profiles(window, cx);
                }
                Err(error) => app.error(Page::Ip, error, cx),
            },
        );
    }

    fn remove_profile(&mut self, window: &Window, cx: &mut Context<Self>) {
        let Some(id) = self.network.active_profile else {
            return;
        };
        let store = self.backend.store.clone();
        self.background(
            Page::Ip,
            window,
            cx,
            move || store.remove_profile(id),
            |app, result, window, cx| match result {
                Ok(()) => {
                    app.network.active_profile = None;
                    app.load_profiles(window, cx);
                }
                Err(error) => app.error(Page::Ip, error, cx),
            },
        );
    }

    fn apply_ip(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.network.applying || self.benchmark {
            return;
        }
        let request = self
            .nic_required()
            .and_then(|nic| read_config(&self.network.ip, cx).map(|config| (nic, config)));
        let (guid, config) = match request {
            Ok(args) => args,
            Err(error) => return self.error(Page::Ip, error, cx),
        };
        let label = self.network.ip.get("name", cx).to_string();
        let name = self
            .nics
            .iter()
            .find(|n| n.guid == guid)
            .map_or("NIC", |n| &n.name);
        let question = format!(
            "{name} を {} に変更します。通信が一時的に止まります。",
            format_config(&config)
        );
        let answer = window.prompt(
            PromptLevel::Warning,
            "IP設定を適用しますか？",
            Some(&question),
            &["キャンセル", "適用"],
            cx,
        );
        self.network.applying = true;
        cx.spawn_in(window, async move |this, cx| {
            let answer = answer.await;
            let _ = this.update_in(cx, |app, window, cx| {
                if !matches!(answer, Ok(1)) {
                    app.network.applying = false;
                    cx.notify();
                    return;
                }
                let store = app.backend.store.clone();
                app.status(Page::Ip, "IP設定を適用中", false, cx);
                app.background(
                    Page::Ip,
                    window,
                    cx,
                    move || {
                        let nic = scan::find_nic(&guid)?;
                        let before = nic
                            .config
                            .ok_or_else(|| Error::invalid("現在のIP設定を読み取れません"))?;
                        crate::elevate::apply(&guid, &config)?;
                        store.add_ip_change(&guid, &nic.name, &label, &before, &config)?;
                        for _ in 0..25 {
                            let list = os::nics()?;
                            if list.iter().find(|n| n.guid == guid).is_none_or(|n| {
                                !n.up
                                    || (!n.addresses.is_empty()
                                        && n.addresses.iter().all(|a| a.state != "checking"))
                            }) {
                                return Ok(list);
                            }
                            std::thread::sleep(Duration::from_millis(200));
                        }
                        os::nics()
                    },
                    |app, result, window, cx| {
                        app.network.applying = false;
                        match result {
                            Ok(list) => {
                                app.replace_nics(list);
                                app.load_profiles(window, cx);
                                app.status(Page::Ip, "IP設定を適用しました", false, cx);
                            }
                            Err(error) => app.error(Page::Ip, error, cx),
                        }
                    },
                );
            });
        })
        .detach();
    }
}

fn apply_scan_event(state: &mut ScanState, event: ScanEvent, duplicates: bool) {
    match event {
        ScanEvent::Ping(event) => {
            let (status, ms, ttl) = match event.reply {
                Reply::Ok { rtt, ttl } => (
                    "応答あり".into(),
                    format!("{:.2}", rtt as f64 / 1000.),
                    ttl.to_string(),
                ),
                Reply::Timeout => ("応答なし".into(), "—".into(), "—".into()),
                Reply::Unreachable { from } => (
                    format!("到達不能 {}", from.map_or(String::new(), |a| a.to_string())),
                    "—".into(),
                    "—".into(),
                ),
                Reply::Failed { message } => (message, "—".into(), "—".into()),
            };
            state.rows.insert(
                (event.ip, event.seq as u16),
                ui::cells([event.ip.to_string(), event.seq.to_string(), status, ms, ttl]),
            );
        }
        ScanEvent::Port(event) => {
            let status = match event.state {
                "open" => "開いている",
                "refused" => "閉じている",
                "timeout" => "応答なし",
                "unreachable" => "到達不能",
                _ => "失敗",
            };
            state.rows.insert(
                (event.ip, event.port),
                ui::cells([
                    event.ip.to_string(),
                    event.port.to_string(),
                    status.into(),
                    event
                        .took
                        .map_or("—".into(), |t| format!("{:.2}", t as f64 / 1000.)),
                    event.message.unwrap_or_default(),
                ]),
            );
        }
        ScanEvent::Arp(scan::ArpEvent::Method { method }) => {
            state.method = if method == "npcap" {
                "Npcap"
            } else {
                "Windows の応答は1回につき1台"
            }
        }
        ScanEvent::Arp(scan::ArpEvent::Progress { done, total }) => {
            state.received = done;
            state.total = total;
        }
        ScanEvent::Arp(scan::ArpEvent::Found { ip, owners, own }) => {
            if duplicates && owners.len() < 2 {
                return;
            }
            let mac = owners
                .iter()
                .map(|o| o.mac.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            let vendor = owners
                .iter()
                .map(|o| o.vendor.unwrap_or("未登録"))
                .collect::<Vec<_>>()
                .join(", ");
            let count = owners
                .iter()
                .map(|o| o.count.to_string())
                .collect::<Vec<_>>()
                .join(", ");
            state.rows.insert(
                (ip, 0),
                ui::cells([
                    if own {
                        format!("{ip}（このPC）")
                    } else {
                        ip.to_string()
                    },
                    mac,
                    vendor,
                    count,
                ]),
            );
            if !duplicates {
                if state
                    .registration
                    .as_ref()
                    .is_some_and(|(selected, _)| *selected == ip)
                {
                    state.registration = (owners.len() == 1).then(|| (ip, owners[0].clone()));
                }
                state.owners.insert(ip, owners);
            }
        }
    }
}

pub fn date(ms: i64) -> String {
    jiff::Timestamp::from_millisecond(ms)
        .map_or("—".into(), |time| time.strftime("%F %T UTC").to_string())
}

fn outage_values(row: &Outage) -> Vec<String> {
    vec![
        row.name.clone(),
        row.host.clone(),
        date(row.down_at),
        row.up_at.or(row.stopped_at).map_or("継続中".into(), date),
        row.reason.clone(),
    ]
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

fn read_config(fields: &Fields, cx: &App) -> Result<IpConfig> {
    let parse_ips = |key, label| -> Result<Vec<Ipv4Addr>> {
        normalized(&fields.get(key, cx))
            .split(|c: char| c.is_whitespace() || c == ',')
            .filter(|w| !w.is_empty())
            .map(|w| {
                w.parse()
                    .map_err(|_| Error::invalid(format!("{label}を確認してください")))
            })
            .collect()
    };
    let dhcp = match fields.get("mode", cx).trim().to_ascii_lowercase().as_str() {
        "dhcp" => true,
        "固定" => false,
        _ => return Err(Error::invalid("方法は DHCP または 固定 を入力してください")),
    };
    let addresses = if dhcp {
        Vec::new()
    } else {
        normalized(&fields.get("addresses", cx))
            .split(|c: char| c.is_whitespace() || c == ',')
            .filter(|w| !w.is_empty())
            .map(|w| {
                let invalid = || {
                    Error::invalid("IPv4/プレフィックスを確認してください（例 192.168.1.10/24）")
                };
                let (ip, prefix) = w.split_once('/').ok_or_else(invalid)?;
                Ok(Cidr {
                    ip: ip.parse().map_err(|_| invalid())?,
                    prefix: prefix.parse().map_err(|_| invalid())?,
                })
            })
            .collect::<Result<Vec<_>>>()?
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
    config.validate()?;
    Ok(config)
}
