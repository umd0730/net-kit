//! 画像の審査のために、見本のデータを入れた画面を順に出す。撮るのは design/scripts/screens.mjs。
//! 1場面を描くたびに名前を出力し、標準入力の1行を待って次へ進む。
use crate::{
    app::{NetKit, Page},
    backend::ScanEvent,
    network::{apply_scan_event, asked},
    tools::Mode,
    ui,
};
use gpui::{Context, Window, px, size};
use gpui_component::WindowExt;
use netkit_core::{
    capture::Session,
    comm::Event,
    ipconfig::{Cidr, IpConfig},
    monitor::State,
    os::{Counters, Nic, NicAddress, Reply},
    scan::{ArpEvent, Owner, PingEvent, PortEvent},
    store::{Bucket, Device, Ledger, Outage, Profile, Sample, Watch},
};
use std::{net::Ipv4Addr, time::Duration};

/// 2027/01/22 10:00:00 JST
pub const NOW: i64 = 1_800_579_600_000;
const MINUTE: i64 = 60_000;
const HEIGHT: f32 = 864.;
const DEVICES: [[&str; 8]; 10] = [
    [
        "搬送ライン",
        "搬送 主幹PLC",
        "192.168.3.39",
        "28-E9-8E-01-20-3A",
        "三菱電機",
        "R08ENCPU",
        "1号盤",
        "",
    ],
    [
        "搬送ライン",
        "搬送 GOT",
        "192.168.3.18",
        "28-E9-8E-14-07-B1",
        "三菱電機",
        "GT2712-STBA",
        "操作盤A",
        "",
    ],
    [
        "搬送ライン",
        "入庫 バーコードリーダー",
        "192.168.3.51",
        "00-01-FC-5A-20-11",
        "キーエンス",
        "SR-2000",
        "入庫コンベヤ",
        "読取完了でTCP送信",
    ],
    [
        "搬送ライン",
        "出庫 バーコードリーダー",
        "192.168.3.52",
        "00-01-FC-5A-20-19",
        "キーエンス",
        "SR-2000",
        "出庫コンベヤ",
        "",
    ],
    [
        "搬送ライン",
        "搬送 サーボアンプ用 リモートI/Oユニット（増設2台目）",
        "192.168.3.61",
        "",
        "三菱電機",
        "NZ2GN2B1-32DT",
        "2号盤",
        "予備の接点あり",
    ],
    [
        "検査装置",
        "検査 PLC",
        "192.168.3.110",
        "00-00-0A-41-5C-02",
        "オムロン",
        "NX102-9000",
        "検査盤",
        "",
    ],
    [
        "検査装置",
        "外観検査 PC",
        "192.168.3.120",
        "84-A9-3E-10-7F-4C",
        "HP",
        "Z2 Mini G9",
        "検査室",
        "Windows 11 IoT",
    ],
    [
        "検査装置",
        "カメラコントローラー",
        "192.168.3.121",
        "00-01-FC-77-02-E0",
        "キーエンス",
        "XG-X2900",
        "検査室",
        "",
    ],
    [
        "充填機",
        "充填 PLC",
        "192.168.0.10",
        "",
        "キーエンス",
        "KV-8000",
        "充填機 本体",
        "別ネットワーク",
    ],
    [
        "充填機",
        "充填 タッチパネル",
        "",
        "",
        "",
        "",
        "充填機 本体",
        "IP未設定",
    ],
];

type Prepare = fn(&mut NetKit, &mut Window, &mut Context<NetKit>);
/// どの画面も撮る3枚のほかに、開いて初めて見える面と、結果が出た状態を撮る
const STATES: &[(Page, &str, Prepare)] = &[
    (Page::Ledger, "詳細", |app, window, cx| {
        let device = app.devices.ledger.devices[4].clone();
        app.edit_device(Some(device), window, cx);
    }),
    (
        Page::Ledger,
        "管理者起動前の確認",
        |app, window, cx| {
            let device = app.devices.ledger.devices[0].clone();
            app.edit_device(Some(device), window, cx);
            app.confirm_restart_elevated(window, cx);
        },
    ),
    (Page::Ledger, "狭い幅の詳細", |app, window, cx| {
        let device = app.devices.ledger.devices[4].clone();
        app.edit_device(Some(device), window, cx);
    }),
    (
        Page::Ledger,
        "応答した別の機器で更新",
        |app, window, cx| {
            let owner = Owner {
                mac: "00-00-0A-77-9A-04".into(),
                vendor: Some("OMRON TATEISI ELECTRONICS CO."),
                count: 1,
            };
            app.register_arp(Ipv4Addr::new(192, 168, 3, 121), &owner, window, cx);
        },
    ),
    (Page::Ledger, "NICの切り替え", |app, _, _| {
        app.picking_nic = true
    }),
    (Page::Monitor, "設定", |app, window, cx| {
        let watch = app.network.states[2].watch.clone();
        app.edit_watch(Some(watch), window, cx);
        app.network.buckets = buckets();
    }),
    (
        Page::Monitor,
        "応答のない機器の設定",
        |app, window, cx| {
            let watch = app.network.states[3].watch.clone();
            app.edit_watch(Some(watch), window, cx);
            app.network.buckets = buckets();
            for bucket in &mut app.network.buckets {
                (bucket.ok, bucket.avg, bucket.min, bucket.max) = (0, None, None, None);
            }
        },
    ),
    (Page::Monitor, "狭い幅の設定", |app, window, cx| {
        let watch = app.network.states[2].watch.clone();
        app.edit_watch(Some(watch), window, cx);
        app.network.buckets = buckets();
    }),
    (Page::Monitor, "狭い幅のNIC切断", |app, _, _| {
        let state = &mut app.network.states[1];
        (state.state, state.reason) = ("down", Some("PCのNIC切断".into()));
    }),
    (Page::Monitor, "すべて停止した後", |app, _, _| {
        for state in &mut app.network.states {
            state.watch.enabled = false;
            (state.state, state.reason) = ("stopped", None);
        }
    }),
    (Page::Monitor, "監視を追加", |app, window, cx| {
        app.edit_watch(None, window, cx)
    }),
    (Page::Monitor, "通信断の記録", |app, _, _| {
        app.network.history = true
    }),
    (
        Page::Monitor,
        "狭い幅の通信断の記録",
        |app, _, _| app.network.history = true,
    ),
    (Page::Ping, "台帳から選ぶ", |app, window, cx| {
        scanned(app, Page::Ping, window, cx);
        app.network.picking_targets = true;
    }),
    (Page::Ping, "結果", |app, window, cx| {
        scanned(app, Page::Ping, window, cx)
    }),
    (Page::Ping, "宛先を変更した後", |app, window, cx| {
        scanned(app, Page::Ping, window, cx);
        app.network.scans.entry(Page::Ping).or_default().fields.set(
            "targets",
            "192.168.3.121",
            window,
            cx,
        );
    }),
    (Page::Ping, "宛先の詳細", |app, window, cx| {
        scanned(app, Page::Ping, window, cx);
        app.network.scans.entry(Page::Ping).or_default().selected =
            Some((Ipv4Addr::new(192, 168, 3, 51), 0));
    }),
    (Page::Ping, "狭い幅の詳細", |app, window, cx| {
        scanned(app, Page::Ping, window, cx);
        app.network.scans.entry(Page::Ping).or_default().selected =
            Some((Ipv4Addr::new(192, 168, 3, 51), 0));
    }),
    (Page::Arp, "結果", |app, window, cx| {
        scanned(app, Page::Arp, window, cx)
    }),
    (Page::Arp, "機器の詳細", |app, window, cx| {
        scanned(app, Page::Arp, window, cx);
        app.network.scans.entry(Page::Arp).or_default().selected =
            Some((Ipv4Addr::new(192, 168, 3, 77), 0));
    }),
    (Page::Arp, "狭い幅の詳細", |app, window, cx| {
        scanned(app, Page::Arp, window, cx);
        app.network.scans.entry(Page::Arp).or_default().selected =
            Some((Ipv4Addr::new(192, 168, 3, 77), 0));
    }),
    (Page::Arp, "NICを替えた後", |app, window, cx| {
        scanned(app, Page::Arp, window, cx);
        app.nic = Some("{A3}".into());
        let scan = app.network.scans.entry(Page::Arp).or_default();
        scan.fields.set("targets", "10.20.8.0/24", window, cx);
    }),
    (
        Page::Duplicate,
        "回数を変更した後",
        |app, window, cx| {
            scanned(app, Page::Duplicate, window, cx);
            let scan = app.network.scans.entry(Page::Duplicate).or_default();
            scan.fields.set("rounds", "10", window, cx);
        },
    ),
    (Page::Duplicate, "結果", |app, window, cx| {
        scanned(app, Page::Duplicate, window, cx)
    }),
    (Page::Duplicate, "機器の詳細", |app, window, cx| {
        scanned(app, Page::Duplicate, window, cx);
        app.network
            .scans
            .entry(Page::Duplicate)
            .or_default()
            .selected = Some((Ipv4Addr::new(192, 168, 3, 110), 0));
    }),
    (Page::Duplicate, "狭い幅の詳細", |app, window, cx| {
        scanned(app, Page::Duplicate, window, cx);
        app.network
            .scans
            .entry(Page::Duplicate)
            .or_default()
            .selected = Some((Ipv4Addr::new(192, 168, 3, 110), 0));
    }),
    (Page::Ports, "結果", |app, window, cx| {
        scanned(app, Page::Ports, window, cx)
    }),
    (
        Page::Ports,
        "開いているポートだけ",
        |app, window, cx| {
            scanned(app, Page::Ports, window, cx);
            app.network.scans.entry(Page::Ports).or_default().open_only = true;
        },
    ),
    (
        Page::Ports,
        "狭い幅でポートを変更した後",
        |app, window, cx| {
            scanned(app, Page::Ports, window, cx);
            let scan = app.network.scans.entry(Page::Ports).or_default();
            scan.fields.set("ports", "502, 44818", window, cx);
        },
    ),
    (Page::Capture, "種類の検索", |app, window, cx| {
        captured(app, window, cx);
        app.show_capture_picker(false, window, cx);
    }),
    (
        Page::Capture,
        "狭い幅のプロトコル検索",
        |app, window, cx| {
            captured(app, window, cx);
            app.show_capture_picker(true, window, cx);
        },
    ),
    (Page::Capture, "取得中", captured),
    (Page::Capture, "絞り込み後", |app, window, cx| {
        captured(app, window, cx);
        app.tools.capture_fields.set("ports", "9004", window, cx);
        app.apply_filter(window, cx);
    }),
    (Page::Capture, "パケットの詳細", |app, window, cx| {
        captured(app, window, cx);
        app.capture_detail(3, window, cx);
    }),
    (Page::Capture, "狭い幅の詳細", |app, window, cx| {
        captured(app, window, cx);
        app.capture_detail(3, window, cx);
    }),
    (Page::Comm, "送受信", |app, window, cx| {
        app.tools.session_id = 1;
        app.tools
            .comm_fields
            .set("host", "192.168.3.51", window, cx);
        let peer = String::from("192.168.3.51:9004");
        app.tools.receive(Event::Opened {
            id: 1,
            at: NOW,
            local: "192.168.3.100:51002".into(),
        });
        app.tools.receive(Event::Joined {
            id: 1,
            at: NOW + 4,
            peer: peer.clone(),
        });
        app.tools.receive(Event::Data {
            id: 1,
            at: NOW + 1_240,
            peer: peer.clone(),
            sent: true,
            hex: "02524541440d".into(),
        });
        app.tools.receive(Event::Data {
            id: 1,
            at: NOW + 1_262,
            peer,
            sent: false,
            hex: "0234393031323334353637383934030d0a".into(),
        });
    }),
    (Page::Comm, "TCP待受", |app, _, _| serve(app)),
    (Page::Comm, "狭い幅のUDP", |app, _, _| {
        app.tools.mode = Mode::Udp
    }),
    (Page::Comm, "記録の詳細", |app, _, _| {
        serve(app);
        app.tools.open_log = Some(3);
    }),
    (Page::Comm, "送り先を選ぶ", |app, _, _| {
        serve(app);
        app.tools.picking_peer = true;
    }),
    (Page::Nic, "詳細", |app, _, _| {
        app.network.open_nic = Some("{A1}".into())
    }),
    (Page::Nic, "切断中のNICの詳細", |app, _, _| {
        app.network.open_nic = Some("{A2}".into())
    }),
    (Page::Nic, "狭い幅の詳細", |app, _, _| {
        app.network.open_nic = Some("{A2}".into())
    }),
    (Page::Mac, "結果", looked_up),
    (Page::Mac, "狭い幅の結果", looked_up),
    (Page::Ip, "NICの切り替え", |app, _, _| {
        app.picking_ip_nic = true
    }),
    (
        Page::Ip,
        "狭い幅のサブネットマスク",
        |app, window, cx| {
            app.open_profile(
                &Profile {
                    id: 1,
                    group: "搬送ライン".into(),
                    name: "搬送ライン 調整用".into(),
                    config: fixed([192, 168, 3, 100]),
                },
                window,
                cx,
            );
            app.switch_ip_format(true, window, cx);
        },
    ),
    (Page::Ip, "DHCPを選んだとき", |app, window, cx| {
        app.open_profile(
            &Profile {
                id: 3,
                group: String::new(),
                name: "事務所（自動取得）".into(),
                config: dhcp(),
            },
            window,
            cx,
        );
    }),
    (Page::Ip, "DHCPに戻す確認", |app, window, cx| {
        app.nic = app
            .nics
            .iter()
            .find(|nic| nic.config.as_ref().is_some_and(|config| !config.dhcp))
            .map(|nic| nic.guid.clone());
        app.ask_dhcp(window, cx);
    }),
    (Page::Ip, "台帳からIPを変更", |app, window, cx| {
        let device = app.devices.ledger.devices[0].clone();
        app.prepare_device_ip(device.ip.parse().unwrap(), &device.name, window, cx);
        app.ask_ip(window, cx);
    }),
    (Page::Ip, "設定を呼び出す", |app, window, cx| {
        let profile = Profile {
            id: 2,
            group: "充填機".into(),
            name: "充填機 調整用".into(),
            config: fixed([192, 168, 0, 200]),
        };
        app.open_profile(&profile, window, cx);
    }),
    (Page::Ip, "適用前の確認", |app, window, cx| {
        let profile = Profile {
            id: 2,
            group: "充填機".into(),
            name: "充填機 調整用".into(),
            config: fixed([192, 168, 0, 200]),
        };
        app.open_profile(&profile, window, cx);
        app.ask_ip(window, cx);
    }),
    (
        Page::Ip,
        "適用を元に戻す確認",
        |app, window, cx| {
            app.record_applied("{A1}", dhcp(), fixed([192, 168, 3, 100]), None);
            app.step_profile(true, window, cx);
        },
    ),
    (Page::Ip, "変更の履歴", |app, _, _| {
        app.network.settings_history = true
    }),
];

pub fn ledger() -> Ledger {
    let devices = DEVICES.iter().enumerate().map(|(index, row)| {
        let [group, name, ip, mac, maker, model, place, note] = row.map(String::from);
        Device {
            id: format!("d{index}"),
            group,
            name,
            ip,
            mac,
            maker,
            model,
            place,
            note,
        }
    });
    Ledger {
        groups: ["搬送ライン", "検査装置", "充填機"]
            .map(String::from)
            .into(),
        devices: devices.collect(),
    }
}

pub fn run(window: &Window, cx: &Context<NetKit>) {
    let executor = cx.background_executor().clone();
    cx.spawn_in(window, async move |this, cx| {
        let only = std::env::var("NETKIT_REVIEW_SCREENS").unwrap_or_default();
        let wanted = |page: Page| only.is_empty() || only.split(',').any(|id| id == page.id());
        let base = |page| {
            [
                ("明", false, 1536.),
                ("暗", true, 1536.),
                ("狭い", false, 960.),
            ]
            .map(|(name, dark, width)| (page, name, dark, width, None))
        };
        let scenes = Page::all().filter(|page| wanted(*page)).flat_map(|page| {
            base(page)
                .into_iter()
                .chain(STATES.iter().filter(move |s| s.0 == page).map(|s| {
                    let narrow = s.1.starts_with("狭い");
                    let width = if narrow { 960. } else { 1536. };
                    (s.0, s.1, false, width, Some(s.2))
                }))
        });
        for (page, name, dark, width, prepare) in scenes {
            let shown = this.update_in(cx, |app, window, cx| {
                reset(app, window, cx);
                app.dark = dark;
                ui::set_theme(dark, Some(window), cx);
                window.resize(size(px(width), px(HEIGHT)));
                app.go(page, window, cx);
                if let Some(prepare) = prepare {
                    prepare(app, window, cx);
                }
                cx.notify();
            });
            if shown.is_err() {
                return;
            }
            executor.timer(Duration::from_millis(700)).await;
            println!("NETKIT_SCENE {} {name} {width}", page.id());
            let next = executor
                .spawn(async { std::io::stdin().read_line(&mut String::new()) })
                .await;
            if !matches!(next, Ok(count) if count > 0) {
                break;
            }
        }
        let _ = cx.update(|window, _| window.remove_window());
    })
    .detach();
}

/// 前の場面の入力と結果を消し、見本のデータを入れ直す
fn reset(app: &mut NetKit, window: &mut Window, cx: &mut Context<NetKit>) {
    window.close_all_dialogs(cx);
    app.devices = crate::device::Devices::new(ledger(), window, cx);
    app.network = Default::default();
    app.tools = Default::default();
    app.nic = None;
    app.replace_nics(nics());
    app.network.states = states();
    app.network.outages = outages();
    let store = &app.backend.store;
    if store.profiles().is_ok_and(|list| list.is_empty()) {
        for (group, name, config) in [
            ("搬送ライン", "搬送ライン 調整用", fixed([192, 168, 3, 100])),
            ("充填機", "充填機 調整用", fixed([192, 168, 0, 200])),
            ("", "事務所（自動取得）", dhcp()),
        ] {
            let _ = store.save_profile(&Profile {
                id: 0,
                group: group.into(),
                name: name.into(),
                config,
            });
        }
        let _ = store.add_ip_change(
            "{A1}",
            "イーサネット",
            "充填機 調整用",
            &dhcp(),
            &fixed([192, 168, 0, 200]),
        );
        let _ = store.add_ip_change(
            "{A1}",
            "イーサネット",
            "搬送ライン 調整用",
            &fixed([192, 168, 0, 200]),
            &fixed([192, 168, 3, 100]),
        );
    }
}

fn dhcp() -> IpConfig {
    IpConfig {
        dhcp: true,
        addresses: vec![],
        gateways: vec![],
        dns_auto: true,
        dns: vec![],
    }
}

fn fixed(ip: [u8; 4]) -> IpConfig {
    IpConfig {
        dhcp: false,
        addresses: vec![Cidr {
            ip: ip.into(),
            prefix: 24,
        }],
        gateways: vec![],
        dns_auto: false,
        dns: vec![],
    }
}

fn nics() -> Vec<Nic> {
    let nic = |guid: &str,
               name: &str,
               description: &str,
               mac: &str,
               up,
               speed,
               address: Option<([u8; 4], u8)>,
               config| Nic {
        guid: guid.into(),
        index: 12,
        name: name.into(),
        description: description.into(),
        mac: mac.into(),
        kind: "ethernet",
        physical: true,
        up,
        speed_in: speed,
        speed_out: speed,
        mtu: 1500,
        addresses: address
            .into_iter()
            .map(|(ip, prefix)| NicAddress {
                ip: ip.into(),
                prefix,
                state: "ok",
            })
            .collect(),
        gateways: vec![],
        dns: vec![],
        dhcp_server: None,
        config: Some(config),
        counters: Counters {
            in_bytes: 8_412_004_122,
            out_bytes: 1_204_551_020,
            in_errors: u64::from(!up) * 14,
            ..Default::default()
        },
    };
    let mut wifi = nic(
        "{A3}",
        "Wi-Fi",
        "Intel(R) Wi-Fi 6E AX211 160MHz",
        "F4-26-79-03-7C-5D",
        true,
        866_700_000,
        Some(([10, 20, 8, 141], 22)),
        dhcp(),
    );
    wifi.gateways = vec![Ipv4Addr::new(10, 20, 8, 1)];
    wifi.dns = vec![Ipv4Addr::new(10, 20, 0, 10), Ipv4Addr::new(10, 20, 0, 11)];
    vec![
        nic(
            "{A1}",
            "イーサネット",
            "Intel(R) Ethernet Connection (17) I219-LM",
            "3C-52-82-5E-11-A0",
            true,
            1_000_000_000,
            Some(([192, 168, 3, 100], 24)),
            fixed([192, 168, 3, 100]),
        ),
        nic(
            "{A2}",
            "イーサネット 2",
            "ASIX USB to Gigabit Ethernet Family Adapter",
            "00-0E-C6-81-4F-22",
            false,
            0,
            None,
            fixed([192, 168, 1, 200]),
        ),
        wifi,
    ]
}

fn states() -> Vec<State> {
    [
        (0, "up", 912, None),
        (1, "up", 1_430, None),
        (2, "up", 2_120, None),
        (3, "down", 0, Some("応答なし")),
        (5, "up", 1_104, None),
        (6, "stopped", 0, None),
    ]
    .into_iter()
    .map(|(row, state, rtt, reason)| {
        let id = row as i64 + 1;
        State {
            watch: Watch {
                id,
                name: DEVICES[row][1].into(),
                host: DEVICES[row][2].parse().unwrap(),
                method: if row == 2 { "tcp" } else { "ping" }.into(),
                port: if row == 2 { 9004 } else { 0 },
                nic: "{A1}".into(),
                interval_ms: 1000,
                timeout_ms: 1000,
                fails: 3,
                enabled: state != "stopped",
            },
            state,
            // 通信断の記録と食い違わないようにする
            since: Some(NOW - [120, 189, 19, 7, 0, 120, 0][row] * MINUTE),
            last: (state != "stopped").then_some(Sample {
                watch: id,
                at: NOW,
                rtt: (rtt > 0).then_some(rtt),
            }),
            reason: reason.map(String::from),
        }
    })
    .collect()
}

fn buckets() -> Vec<Bucket> {
    (0..60)
        .map(|index| {
            let broken = (39..41).contains(&index);
            let average = 1_900. + f64::from(index * 37 % 11) * 90.;
            Bucket {
                at: NOW - (60 - i64::from(index)) * MINUTE,
                sent: 60,
                ok: if broken { 0 } else { 60 },
                avg: (!broken).then_some(average),
                min: (!broken).then_some(1_500),
                max: (!broken).then_some(3_400),
            }
        })
        .collect()
}

fn outages() -> Vec<Outage> {
    [
        (3, 7, None, "応答なし"),
        (2, 21, Some(2), "接続拒否"),
        (3, 55, Some(6), "応答なし"),
        (1, 190, Some(1), "PCのNIC切断"),
    ]
    .into_iter()
    .enumerate()
    .map(|(id, (row, ago, minutes, reason))| {
        let down_at = NOW - ago * MINUTE;
        Outage {
            id: id as i64,
            watch: row as i64 + 1,
            name: DEVICES[row][1].into(),
            host: DEVICES[row][2].into(),
            down_at,
            up_at: minutes.map(|n: i64| down_at + n * MINUTE),
            stopped_at: None,
            reason: reason.into(),
        }
    })
    .collect()
}

fn scanned(app: &mut NetKit, page: Page, window: &mut Window, cx: &mut Context<NetKit>) {
    if matches!(page, Page::Ping | Page::Ports) {
        let fields = &mut app.network.scans.entry(page).or_default().fields;
        fields.set(
            "targets",
            if page == Page::Ping {
                "192.168.3.18, 192.168.3.39, 192.168.3.51-52, 192.168.3.110"
            } else {
                "192.168.3.18, 192.168.3.39, 192.168.3.52"
            },
            window,
            cx,
        );
        fields.set("ports", "80, 5007", window, cx);
    }
    let nic = app.nics[0].name.clone();
    let state = app.network.scans.entry(page).or_default();
    if matches!(page, Page::Arp | Page::Duplicate) {
        state.fields.set("targets", "192.168.3.0/24", window, cx);
        state.fields.set("rounds", "5", window, cx);
    }
    state.asked = asked(page, &state.fields, &nic, cx);
    let ip = |last| Ipv4Addr::new(192, 168, 3, last);
    (state.targets, state.rounds) = match page {
        Page::Ping => (5, 4),
        Page::Ports => (3, 2),
        Page::Arp => (254, 1),
        _ => (254, 5),
    };
    state.finished = true;
    state.own_mac = "3C-52-82-5E-11-A0".into();
    match page {
        Page::Ping => {
            for (last, rtt) in [(39, 912), (18, 1_430), (51, 2_120), (52, 0), (110, 1_104)] {
                for seq in 1..=4 {
                    let reply = if rtt == 0 || last == 51 && seq == 3 {
                        Reply::Timeout
                    } else {
                        Reply::Ok {
                            rtt: rtt + seq * 37,
                            ttl: 64,
                        }
                    };
                    apply_scan_event(
                        state,
                        ScanEvent::Ping(PingEvent {
                            ip: ip(last),
                            seq,
                            at: NOW,
                            reply,
                        }),
                        false,
                    );
                }
            }
        }
        Page::Ports => {
            for (last, port, result) in [
                (39, 80, "refused"),
                (39, 5007, "open"),
                (18, 80, "open"),
                (18, 5007, "refused"),
                (52, 80, "timeout"),
                (52, 5007, "timeout"),
            ] {
                apply_scan_event(
                    state,
                    ScanEvent::Port(PortEvent {
                        ip: ip(last),
                        port,
                        state: result,
                        took: (result == "open").then_some(1_240),
                        message: None,
                    }),
                    false,
                );
            }
        }
        _ => {
            let owner = |mac: &str, vendor, count| Owner {
                mac: mac.into(),
                vendor,
                count,
            };
            for (last, mut owners) in [
                (
                    39,
                    vec![owner(
                        "28-E9-8E-01-20-3A",
                        Some("Mitsubishi Electric Corporation"),
                        5,
                    )],
                ),
                (
                    110,
                    vec![
                        owner(
                            "00-00-0A-41-5C-02",
                            Some("OMRON TATEISI ELECTRONICS CO."),
                            5,
                        ),
                        owner("B8-27-EB-10-22-31", Some("Raspberry Pi Foundation"), 4),
                    ],
                ),
                (
                    121,
                    vec![owner("00-01-FC-77-9A-04", Some("Keyence Corporation"), 5)],
                ),
                (77, vec![owner("9A-3F-11-20-C8-01", None, 5)]),
                (
                    100,
                    vec![owner("3C-52-82-5E-11-A0", Some("Hewlett Packard"), 5)],
                ),
            ] {
                if page == Page::Arp {
                    owners.truncate(1);
                    owners[0].count = 1;
                }
                apply_scan_event(
                    state,
                    ScanEvent::Arp(ArpEvent::Found {
                        ip: ip(last),
                        owners,
                        own: last == 100,
                    }),
                    page == Page::Duplicate,
                );
            }
            apply_scan_event(
                state,
                ScanEvent::Arp(ArpEvent::Progress {
                    done: state.targets * state.rounds,
                    total: state.targets * state.rounds,
                }),
                false,
            );
        }
    }
}

fn looked_up(app: &mut NetKit, window: &mut Window, cx: &mut Context<NetKit>) {
    app.devices.mac.set(
        "mac",
        "28:e9:8e:01:20:3a 0001fc 9A-3F-11-20-C8-01 12-34",
        window,
        cx,
    );
    app.lookup_macs(window, cx);
}

fn captured(app: &mut NetKit, window: &mut Window, cx: &mut Context<NetKit>) {
    let path = std::env::temp_dir().join(format!("net-kit-review-{}.pcap", std::process::id()));
    // Ethernet
    let Ok(session) = Session::create(&path, 1, "npcap") else {
        return;
    };
    for index in 0..60u16 {
        let (from, to, sport, dport) = [
            (100, 39, 51002, 5007),
            (39, 100, 5007, 51002),
            (51, 39, 9004, 61022),
        ][usize::from(index % 3)];
        let mut frame = vec![
            0x28, 0xe9, 0x8e, 0x01, 0x20, 0x3a, 0x3c, 0x52, 0x82, 0x5e, 0x11, 0xa0, 0x08, 0x00,
        ];
        frame.extend([
            0x45,
            0,
            0,
            52,
            0,
            index as u8,
            0x40,
            0,
            128,
            if index % 3 == 2 { 17 } else { 6 },
            0,
            0,
            192,
            168,
            3,
            from,
            192,
            168,
            3,
            to,
        ]);
        frame.extend(u16::to_be_bytes(sport));
        frame.extend(u16::to_be_bytes(dport));
        if index % 3 == 2 {
            frame.extend([0, 32, 0, 0]);
            frame.extend([0; 12]);
        } else {
            frame.extend([
                0,
                0,
                1,
                index as u8,
                0,
                0,
                2,
                0,
                0x50,
                0x18,
                0x20,
                0,
                0,
                0,
                0,
                0,
            ]);
        }
        frame.extend(b"\x02490123456\x03");
        frame.push(0);
        let _ = session.push(
            NOW * 1000 + i64::from(index) * 41_377,
            frame.len() as u32,
            &frame,
        );
    }
    app.tools.capture = Some(session);
    app.refresh_capture(window, cx);
}

/// 2台がつないできた TCP の待ち受け
fn serve(app: &mut NetKit) {
    app.tools.mode = Mode::Server;
    app.tools.session_id = 1;
    let [reader, other] = ["192.168.3.51:9004", "192.168.3.52:9004"].map(String::from);
    let (id, at) = (1, NOW);
    let data = |after, peer: &String, sent, hex: &str| Event::Data {
        id,
        at: at + after,
        peer: peer.clone(),
        sent,
        hex: hex.into(),
    };
    for event in [
        Event::Opened {
            id,
            at,
            local: "192.168.3.100:5000".into(),
        },
        Event::Joined {
            id,
            at: at + 40,
            peer: reader.clone(),
        },
        Event::Joined {
            id,
            at: at + 52,
            peer: other.clone(),
        },
        data(
            60,
            &reader,
            false,
            &format!("02{}03", "34393031323334353637383934".repeat(24)),
        ),
        data(90, &reader, true, "024f4b030d0a"),
        data(1_310, &other, false, "023439303132333435363739303103"),
    ] {
        app.tools.receive(event);
    }
}
