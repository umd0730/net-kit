//! 台帳、CSV、メーカー検索。
use crate::{
    app::{Fields, NetKit, Page},
    tokens::*,
    ui,
};
use gpui::{prelude::*, *};
use gpui_component::Disableable;
use gpui_component::{
    ActiveTheme,
    input::{InputEvent, InputState},
};
use netkit_core::{
    Error, Result, addr, csvio, now_ms, oui,
    store::{Device, Ledger, LedgerChange},
};
use std::{
    collections::HashMap,
    rc::Rc,
    sync::atomic::{AtomicU64, Ordering},
};

const COLUMNS: &[ui::Col] = &[
    ui::col("設備", 1., 88.),
    ui::col("機器名", 2., 120.),
    ui::col("IPアドレス", 0.6, 116.),
    ui::col("MACアドレス", 0.6, 152.),
    ui::col("メーカー", 1., 88.),
    ui::col("型式", 1.2, 120.),
    ui::col("設置場所", 1., 104.),
    ui::col("備考", 1.4, 104.),
];
const KEYS: &[&str; 8] = &[
    "group", "name", "ip", "mac", "maker", "model", "place", "note",
];
const CSV_NAMES: &[&[&str]] = &[
    &["グループ", "設備名", "ライン", "group"],
    &["名称", "機器", "名前", "name", "device"],
    &["ip", "ipaddress", "ipv4"],
    &["mac", "macaddress"],
    &["メーカ", "製造元", "maker", "vendor"],
    &["型番", "形式", "model"],
    &["場所", "設置", "location"],
    &["メモ", "note", "remarks"],
];

pub struct Devices {
    pub ledger: Ledger,
    rows: Rc<Vec<ui::Cells>>,
    indices: Rc<Vec<usize>>,
    search: Entity<InputState>,
    _search: Subscription,
    editor: Option<Option<String>>,
    edit: Fields,
    /// 保存せずに別の行へ移ったときの、書きかけの値
    drafts: HashMap<Option<String>, [String; 8]>,
    /// 応答した機器で更新するときの、台帳と違うメーカー。どの機器のものかと一緒に持つ
    other_maker: Option<(Option<String>, &'static str)>,
    pub mac: Fields,
    mac_rows: Rc<Vec<ui::Cells>>,
    /// コピーする行
    mac_row: usize,
    undo: Vec<Ledger>,
    redo: Vec<Ledger>,
    pub saving: bool,
}

impl Devices {
    pub fn new(ledger: Ledger, window: &mut Window, cx: &mut Context<NetKit>) -> Self {
        let search = ui::input("", window, cx);
        let subscription =
            cx.subscribe_in(&search, window, |view, _, event: &InputEvent, _, cx| {
                if matches!(event, InputEvent::Change) {
                    view.devices.rebuild(cx);
                    cx.notify();
                }
            });
        let mut this = Self {
            ledger,
            search,
            _search: subscription,
            editor: None,
            edit: Fields::default(),
            drafts: HashMap::new(),
            other_maker: None,
            indices: Rc::default(),
            rows: Rc::default(),
            mac: Fields::default(),
            mac_rows: Rc::default(),
            mac_row: 0,
            undo: Vec::new(),
            redo: Vec::new(),
            saving: false,
        };
        this.rebuild(cx);
        this
    }

    /// 書きかけを捨てて閉じる
    pub fn discard(&mut self) {
        if let Some(id) = self.editor.take() {
            self.drafts.remove(&id);
        }
        self.other_maker = None;
    }

    pub fn has_draft(&self, cx: &App) -> bool {
        self.editor
            .as_ref()
            .is_some_and(|id| self.edit.values(*KEYS, cx) != self.saved(id))
            || self
                .drafts
                .iter()
                .any(|(id, values)| *values != self.saved(id))
    }

    fn saved(&self, id: &Option<String>) -> [String; 8] {
        self.ledger
            .devices
            .iter()
            .find(|device| Some(&device.id) == id.as_ref())
            .map(|device| values(device).map(str::to_owned))
            .unwrap_or_default()
    }

    /// 台帳が変わった後に、開いていた詳細を開き直す。書きかけがあれば残し、その機器が
    /// なくなっていれば新しい機器として残す。書きかけを残したら true
    fn reopen(
        &mut self,
        (id, typed): (Option<String>, Option<[String; 8]>),
        window: &mut Window,
        cx: &mut App,
    ) -> bool {
        let exists = id.is_none()
            || self
                .ledger
                .devices
                .iter()
                .any(|d| Some(&d.id) == id.as_ref());
        let kept = typed.is_some();
        if !exists && !kept {
            return false;
        }
        let values = typed.unwrap_or_else(|| self.saved(&id));
        self.editor = Some(id.filter(|_| exists));
        self.edit.put(*KEYS, values, window, cx);
        kept
    }

    fn rebuild(&mut self, cx: &App) {
        let search = normalized(&self.search.read(cx).value());
        let matching = self
            .ledger
            .devices
            .iter()
            .enumerate()
            .filter(|(_, device)| {
                search.is_empty()
                    || values(device)
                        .iter()
                        .any(|value| normalized(value).contains(&search))
            });
        let (indices, rows) = matching
            .map(|(i, row)| (i, ui::cells(values(row).map(str::to_owned))))
            .unzip();
        self.indices = Rc::new(indices);
        self.rows = Rc::new(rows);
    }
}

enum Change {
    Edit,
    Import,
    Undo,
    Redo,
}

/// 貼り付けた文字を1件ずつに分ける。「28 E9 8E 01 20 3A」のような空白区切りは1件とみなす
fn mac_terms(input: &str) -> Vec<String> {
    let mut terms = Vec::new();
    for part in input.split(['\n', '\r', ',', '，', '、']) {
        let words = part.split_whitespace().collect::<Vec<_>>();
        let pair = |word: &&str| {
            let word = normalized(word);
            word.len() == 2 && word.bytes().all(|b| b.is_ascii_hexdigit())
        };
        let mut rest = words.as_slice();
        while let Some((first, tail)) = rest.split_first() {
            if rest.len() >= 6 && rest[..6].iter().all(pair) {
                terms.push(rest[..6].join(" "));
                rest = &rest[6..];
            } else if rest.len() == 3 && rest.iter().all(pair) {
                // メーカーを表す先頭の3組だけのとき
                terms.push(rest.join(" "));
                rest = &[];
            } else {
                terms.push((*first).to_owned());
                rest = tail;
            }
        }
    }
    terms
}

impl NetKit {
    pub fn ledger(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let state = &mut self.devices;
        let saving = state.saving;
        let (no_undo, no_redo) = (state.undo.is_empty(), state.redo.is_empty());
        let indices = state.indices.clone();
        let on_row = ui::row_callback(cx, move |view, row, window, cx| {
            if !view.devices.saving {
                let device = view.devices.ledger.devices[indices[row]].clone();
                view.edit_device(Some(device), window, cx);
            }
        });
        let controls = ui::bar()
            .child(ui::field("台帳を検索", &state.search, WIDTH_FIELD_MD, cx))
            .child(
                ui::primary("add", "機器を追加").disabled(saving).on_click(
                    cx.listener(|view, _, window, cx| view.edit_device(None, window, cx)),
                ),
            )
            .child(
                ui::control("import", "CSVを取り込む")
                    .disabled(saving)
                    .on_click(cx.listener(|view, _, window, cx| view.import_devices(window, cx))),
            )
            .child(
                ui::control(
                    "export",
                    if state.indices.len() < state.ledger.devices.len() {
                        format!(
                            "絞り込んだ{}件をCSVに保存",
                            ui::grouped(state.indices.len())
                        )
                    } else {
                        "CSVに保存".into()
                    },
                )
                .disabled(state.indices.is_empty() && !state.ledger.devices.is_empty())
                .on_click(cx.listener(|view, _, window, cx| {
                    let rows = std::iter::once(COLUMNS.iter().map(|c| c.name.to_owned()).collect())
                        .chain(view.devices.indices.iter().map(|index| {
                            let device = &view.devices.ledger.devices[*index];
                            values(device).map(str::to_owned).into()
                        }))
                        .collect();
                    view.save_csv(Page::Ledger, "機器台帳.csv", rows, window, cx);
                })),
            );
        let selected = state.editor.as_ref().and_then(|id| {
            state
                .indices
                .iter()
                .position(|index| Some(&state.ledger.devices[*index].id) == id.as_ref())
        });
        let devices = state
            .indices
            .iter()
            .map(|i| {
                let device = &state.ledger.devices[*i];
                (
                    device.ip.parse::<std::net::Ipv4Addr>().ok(),
                    device.name.clone(),
                )
            })
            .collect::<Vec<_>>();
        let open_ip = ui::row_callback(cx, move |app, index, window, cx| {
            if let (Some(ip), name) = &devices[index] {
                app.prepare_device_ip(*ip, name, window, cx);
            }
        });
        let valid = state
            .indices
            .iter()
            .map(|i| {
                state.ledger.devices[*i]
                    .ip
                    .parse::<std::net::Ipv4Addr>()
                    .is_ok()
            })
            .collect::<Vec<_>>();
        let compact = ui::room(window) < WIDTH_PANE + WIDTH_FIELD_LG + WIDTH_FIELD_MD;
        let action_width = if compact {
            WIDTH_FIELD_SM + 2. * SPACING_2
        } else {
            WIDTH_FIELD_MD
        };
        let table = ui::table("devices", COLUMNS, state.rows.clone())
            .click(on_row)
            .action(action_width, move |index| {
                let open = open_ip.clone();
                ui::control(
                    "device-use-ip",
                    if compact {
                        "PCのIP設定へ"
                    } else {
                        "PCのIP設定に使う"
                    },
                )
                .w_full()
                .disabled(!valid[index])
                .on_click(move |_, window, cx| {
                    cx.stop_propagation();
                    open(index, window, cx);
                })
            })
            .selected(selected)
            .pane(state.editor.is_some())
            .empty(if state.ledger.devices.is_empty() {
                "台帳は空です。機器を追加するか、CSVを取り込んでください"
            } else {
                "検索に当てはまる機器はありません"
            })
            .render(window, cx);
        let detail = state.editor.clone().map(|editing| {
            let editing_existing = editing.is_some();
            let other_maker = self
                .devices
                .other_maker
                .as_ref()
                .filter(|(id, _)| *id == editing)
                .map(|(_, vendor)| *vendor);
            let fields = &mut self.devices.edit;
            // IPアドレスがなければ、渡す宛先がない
            let reachable = fields.ip("ip", "", cx).is_ok();
            let form = ui::pane(
                "device-editor",
                if editing_existing {
                    "機器の詳細"
                } else {
                    "機器を追加"
                },
                ui::close("close-device", cx, |view, _, cx| {
                    view.devices.discard();
                    view.clear_status(Page::Ledger, cx);
                }),
                cx,
            );
            let mut inputs = ui::bar();
            for (key, col) in KEYS.iter().zip(COLUMNS) {
                let width = if matches!(*key, "maker" | "model" | "place" | "note") {
                    (ui::PANE_BODY - SPACING_2) / 2.
                } else {
                    ui::PANE_BODY
                };
                inputs = inputs.child(fields.field(key, col.name, "", width, window, cx));
                // メーカーと型式で1行なので、その行の下に出す
                if let Some(vendor) = other_maker.filter(|_| *key == "model") {
                    inputs = inputs.child(
                        div()
                            .w_full()
                            .text_color(cx.theme().warning)
                            .child(format!("応答した機器のメーカーは「{vendor}」です")),
                    );
                }
            }
            form.child(ui::on_enter(inputs, cx, |view, window, cx| {
                view.save_device(window, cx)
            }))
            .child(
                ui::bar()
                    .child(
                        ui::primary("save-device", "保存")
                            .disabled(saving)
                            .on_click(
                                cx.listener(|view, _, window, cx| view.save_device(window, cx)),
                            ),
                    )
                    .when(editing_existing, |bar| {
                        bar.child(
                            ui::control("delete-device", "削除")
                                .disabled(saving)
                                .on_click(cx.listener(|view, _, window, cx| {
                                    view.delete_device(window, cx)
                                })),
                        )
                        .child(
                            ui::control("device-pane-use-ip", "PCのIP設定に使う")
                                .disabled(!reachable)
                                .on_click(cx.listener(|view, _, window, cx| {
                                    let edit = &view.devices.edit;
                                    let name = edit.get("name", cx);
                                    if let Ok(ip) = edit.ip("ip", "IPアドレス", cx) {
                                        view.prepare_device_ip(ip, &name, window, cx);
                                    }
                                })),
                        )
                    }),
            )
            .when(editing_existing, |form| {
                form.child(ui::labeled(
                    "この機器を調べる",
                    ui::bar().children(
                        [Page::Ping, Page::Ports, Page::Capture, Page::Monitor]
                            .into_iter()
                            .map(|page| {
                                ui::control(format!("device-to-{}", page.title()), page.title())
                                    .disabled(!reachable)
                                    .on_click(cx.listener(move |view, _, window, cx| {
                                        let ip = view.devices.edit.get("ip", cx);
                                        let name = view.devices.edit.get("name", cx);
                                        view.use_device(page, ip, name, window, cx);
                                    }))
                            }),
                    ),
                ))
            })
        });
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap_3()
            .child(controls)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap_2()
                    .child(
                        div()
                            .flex_1()
                            .text_color(cx.theme().muted_foreground)
                            .child(format!("{}件", ui::grouped(self.devices.indices.len()))),
                    )
                    .child(ui::steps(
                        !saving && !no_undo,
                        !saving && !no_redo,
                        cx,
                        |view, back, window, cx| view.step_ledger(back, window, cx),
                    )),
            )
            .child(
                div()
                    .flex()
                    .flex_1()
                    .min_h_0()
                    .child(table)
                    .children(detail),
            )
    }

    pub fn register_arp(
        &mut self,
        ip: std::net::Ipv4Addr,
        owner: &netkit_core::scan::Owner,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.devices.saving {
            return;
        }
        let address = ip.to_string();
        let device = self
            .devices
            .ledger
            .devices
            .iter()
            .find(|d| d.ip == address)
            .cloned();
        let replaced = device
            .as_ref()
            .is_some_and(|d| !d.mac.is_empty() && d.mac != owner.mac);
        self.go(Page::Ledger, window, cx);
        self.edit_device(device, window, cx);
        self.devices.other_maker = None;
        // 書きかけが残っていれば、その値と比べる
        let maker = self.devices.edit.get("maker", cx);
        self.devices.edit.set("ip", address, window, cx);
        self.devices.edit.set("mac", owner.mac.clone(), window, cx);
        if maker.is_empty() {
            self.devices
                .edit
                .set("maker", owner.vendor.unwrap_or(""), window, cx);
        } else if replaced {
            self.devices.other_maker = self
                .devices
                .editor
                .clone()
                .map(|id| (id, owner.vendor.unwrap_or("不明")));
        }
    }

    pub fn edit_device(
        &mut self,
        device: Option<Device>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.clear_status(Page::Ledger, cx);
        let state = &mut self.devices;
        let mut kept = false;
        if let Some(id) = state.editor.take() {
            let current = state.edit.values(*KEYS, cx);
            if current != state.saved(&id) {
                kept = true;
                state.drafts.insert(id, current);
            }
        }
        let id = device.as_ref().map(|d| d.id.clone());
        let draft = state.drafts.remove(&id);
        let restored = draft.is_some();
        let values = draft.unwrap_or_else(|| state.saved(&id));
        state.editor = Some(id);
        state.edit.put(*KEYS, values, window, cx);
        state.edit.focus("name", window, cx);
        if restored {
            self.status(
                Page::Ledger,
                "保存していない書きかけの内容です。Esc で捨てて、保存した内容に戻せます",
                false,
                cx,
            );
        } else if kept {
            self.status(
                Page::Ledger,
                "前の行の書きかけを残しました。その行を開くと、続きから入力できます",
                false,
                cx,
            );
        }
    }

    fn save_device(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let state = &self.devices;
        let Some(id) = &state.editor else { return };
        let row = KEYS.map(|key| state.edit.get(key, cx).trim().to_owned());
        let mut device = make_device(id.clone().unwrap_or_else(new_id), row);
        if device.name.is_empty() {
            {
                state.edit.focus("name", window, cx);
                return self.status(Page::Ledger, "機器名を入力してください", true, cx);
            }
        }
        let previous = state.ledger.devices.iter().find(|row| row.id == device.id);
        if !device.ip.is_empty() && previous.is_none_or(|row| row.ip != device.ip) {
            device.ip = normalized(&device.ip);
            if device.ip.parse::<std::net::Ipv4Addr>().is_err() {
                state.edit.focus("ip", window, cx);
                return self.status(
                    Page::Ledger,
                    "IPアドレスは 192.168.1.10 の形で入力してください",
                    true,
                    cx,
                );
            }
        }
        if !device.mac.is_empty() && previous.is_none_or(|row| row.mac != device.mac) {
            let Some(mac) = addr::parse_mac(&device.mac) else {
                state.edit.focus("mac", window, cx);
                return self.status(
                    Page::Ledger,
                    "MACアドレスは 00-01-FC-5A-20-11 の形で入力してください",
                    true,
                    cx,
                );
            };
            device.mac = addr::format_mac(&mac);
        }
        let mut next = copy_ledger(&state.ledger);
        add_group(&mut next.groups, &device.group);
        if let Some(previous) = next.devices.iter_mut().find(|d| d.id == device.id) {
            *previous = device;
        } else {
            next.devices.push(device);
        }
        self.commit_ledger(next, Change::Edit, window, cx);
    }

    fn delete_device(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(Some(id)) = &self.devices.editor {
            let mut next = copy_ledger(&self.devices.ledger);
            next.devices.retain(|device| &device.id != id);
            self.commit_ledger(next, Change::Edit, window, cx);
        }
    }

    /// 台帳の編集を1つ戻す、またはやり直す
    pub fn step_ledger(&mut self, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        let (from, change) = if back {
            (&self.devices.undo, Change::Undo)
        } else {
            (&self.devices.redo, Change::Redo)
        };
        if let Some(next) = from.last().map(copy_ledger) {
            self.commit_ledger(next, change, window, cx);
        }
    }

    fn commit_ledger(
        &mut self,
        next: Ledger,
        change: Change,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.devices.saving {
            return;
        }
        let removed = matches!(change, Change::Edit)
            && next.devices.len() < self.devices.ledger.devices.len();
        let Ledger { groups, devices } = &self.devices.ledger;
        let old = devices
            .iter()
            .map(|row| (row.id.as_str(), row))
            .collect::<HashMap<_, _>>();
        let mut order = Vec::with_capacity(next.devices.len());
        let mut upsert = Vec::new();
        let mut old = old;
        for row in &next.devices {
            if old.remove(row.id.as_str()) != Some(row) {
                upsert.push(row.clone());
            }
            order.push(row.id.clone());
        }
        let remove = old.into_keys().map(str::to_owned).collect::<Vec<_>>();
        if upsert.is_empty()
            && remove.is_empty()
            && groups == &next.groups
            && devices.iter().map(|d| &d.id).eq(order.iter())
        {
            match change {
                Change::Edit => {
                    self.devices.discard();
                    ui::focus_table(window, cx);
                    self.status(Page::Ledger, "変更はありません", false, cx);
                }
                _ => self.status(
                    Page::Ledger,
                    "取り込んだ内容は、今の台帳と同じです",
                    false,
                    cx,
                ),
            }
            return;
        }
        let update = LedgerChange {
            groups: next.groups.clone(),
            upsert,
            remove,
            order,
        };
        let store = self.backend.store.clone();
        self.devices.saving = true;
        self.status(Page::Ledger, "保存中", false, cx);
        self.background(
            Page::Ledger,
            window,
            cx,
            move || store.save_ledger(&update),
            move |view, result, window, cx| {
                view.devices.saving = false;
                match result {
                    Err(error) => view.error(Page::Ledger, error, cx),
                    Ok(()) => {
                        let state = &mut view.devices;
                        let added = matches!(change, Change::Edit)
                            && next.devices.len() > state.ledger.devices.len();
                        // 詳細を閉じるのは、その機器を保存したか削除したときだけにする
                        let typing = match (&change, &state.editor) {
                            (Change::Edit, _) | (_, None) => None,
                            (_, Some(id)) => {
                                let typed = state.edit.values(*KEYS, cx);
                                Some((id.clone(), (typed != state.saved(id)).then_some(typed)))
                            }
                        };
                        let previous = std::mem::replace(&mut state.ledger, next);
                        match change {
                            Change::Edit | Change::Import => {
                                state.undo.push(previous);
                                state.redo.clear();
                            }
                            Change::Undo => {
                                state.undo.pop();
                                state.redo.push(previous);
                            }
                            Change::Redo => {
                                state.redo.pop();
                                state.undo.push(previous);
                            }
                        }
                        if state.undo.len() > 20 {
                            state.undo.remove(0);
                        }
                        state.editor = None;
                        state.other_maker = None;
                        state.rebuild(cx);
                        let kept = typing.is_some_and(|typing| state.reopen(typing, window, cx));
                        ui::focus_table(window, cx);
                        // 追加した機器は最後に入る。検索で絞っているときは、表に出ないことがある
                        let row = (state.indices.iter())
                            .position(|index| index + 1 == state.ledger.devices.len());
                        if let Some(row) = row.filter(|_| added) {
                            ui::reveal("devices", row, cx);
                        }
                        let message = match change {
                            Change::Edit if added && row.is_none() => {
                                "台帳に追加しました。いまの検索に当てはまらないため、表には出ていません"
                            }
                            Change::Edit if removed => "機器を削除しました。Ctrl+Z で元に戻せます",
                            Change::Edit => "台帳を保存しました",
                            Change::Import if kept => {
                                "CSVを取り込みました。書きかけの内容は、まだ保存していません"
                            }
                            Change::Import => "CSVを取り込みました。Ctrl+Z で元に戻せます",
                            Change::Undo if kept => {
                                "元に戻しました。書きかけの内容は、まだ保存していません"
                            }
                            Change::Undo => "元に戻しました",
                            Change::Redo if kept => {
                                "やり直しました。書きかけの内容は、まだ保存していません"
                            }
                            Change::Redo => "やり直しました",
                        };
                        view.status(Page::Ledger, message, false, cx);
                    }
                }
            },
        );
    }

    fn import_devices(&mut self, window: &Window, cx: &Context<Self>) {
        let pick = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: false,
            prompt: Some("台帳のCSVを開く".into()),
        });
        cx.spawn_in(window, async move |this, cx| {
            let choice = pick.await;
            let _ = this.update_in(cx, |view, window, cx| {
                let path = match choice {
                    Ok(Ok(Some(paths))) => paths.into_iter().next(),
                    Ok(Ok(None)) => None,
                    _ => {
                        view.status(Page::Ledger, "CSVを選べませんでした", true, cx);
                        None
                    }
                };
                let Some(path) = path else { return };
                if view.devices.saving {
                    return;
                }
                let current = copy_ledger(&view.devices.ledger);
                view.devices.saving = true;
                view.background(
                    Page::Ledger,
                    window,
                    cx,
                    move || {
                        if std::fs::metadata(&path)?.len() > 20 << 20 {
                            return Err(Error::invalid("20 MBを超えるCSVは読み込めません"));
                        }
                        merge_csv(current, csvio::parse(&std::fs::read(path)?)?)
                    },
                    |view, result, window, cx| match result {
                        Ok((next, summary)) => {
                            let answer = window.prompt(
                                PromptLevel::Info,
                                "CSVを台帳に取り込みますか？",
                                Some(&summary),
                                &["キャンセル", "取り込む"],
                                cx,
                            );
                            cx.spawn_in(window, async move |this, cx| {
                                let answer = answer.await;
                                let _ = this.update_in(cx, |view, window, cx| {
                                    view.devices.saving = false;
                                    if matches!(answer, Ok(1)) {
                                        view.commit_ledger(next, Change::Import, window, cx);
                                    }
                                    cx.notify();
                                });
                            })
                            .detach();
                        }
                        Err(error) => {
                            view.devices.saving = false;
                            view.error(Page::Ledger, error, cx);
                        }
                    },
                );
            });
        })
        .detach();
    }

    pub fn save_csv(
        &self,
        page: Page,
        name: &'static str,
        rows: Vec<Vec<String>>,
        window: &Window,
        cx: &Context<Self>,
    ) {
        self.save_part(page, name, rows, "", window, cx);
    }

    /// part は、絞り込んだ一部だけを保存したことを知らせる言葉
    pub fn save_part(
        &self,
        page: Page,
        name: &'static str,
        rows: Vec<Vec<String>>,
        part: &'static str,
        window: &Window,
        cx: &Context<Self>,
    ) {
        self.save_file(page, name, window, cx, move |path| {
            std::fs::write(&path, csvio::write(&rows)?)?;
            Ok(format!("{part}{} に保存しました", path.display()))
        });
    }

    pub fn lookup_macs(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let view = self;
        let input = view.devices.mac.get("mac", cx);
        let terms = mac_terms(&input);
        view.background(
            Page::Mac,
            window,
            cx,
            move || {
                Ok(terms
                    .iter()
                    .map(|term| {
                        // 日本語入力では、区切りのハイフンが長音や別の横線になることがある
                        let clean = normalized(term)
                            .replace(['−', '‐', '‑', '–', 'ー'], "-")
                            .to_uppercase();
                        // 見比べられるよう、打ったままの文字も出す
                        oui::Lookup {
                            input: term.clone(),
                            ..oui::lookup(&clean)
                        }
                    })
                    .collect::<Vec<_>>())
            },
            |view, result, _, cx| match result {
                Ok(rows) => {
                    view.devices.mac_row = 0;
                    view.clear_status(Page::Mac, cx);
                    view.devices.mac_rows = Rc::new(
                        rows.into_iter()
                            .map(|row| {
                                let status = match row.kind {
                                    "invalid" => "読み取れません（6桁か12桁の16進数）",
                                    "local" => "端末が決めたアドレス（メーカー不明）",
                                    "multicast" => "一斉送信用のアドレス",
                                    "unknown" => "メーカー不明（登録が見つかりません）",
                                    _ => "",
                                };
                                ui::cells([
                                    // メーカーがないときは、理由を淡い文字で出す
                                    row.vendor.map_or_else(
                                        || {
                                            ui::toned(
                                                status,
                                                if row.kind == "invalid" {
                                                    ui::Tone::Bad
                                                } else {
                                                    ui::Tone::Muted
                                                },
                                            )
                                        },
                                        ui::Cell::from,
                                    ),
                                    row.mac.unwrap_or_default().into(),
                                    row.input.into(),
                                ])
                            })
                            .collect(),
                    )
                }
                Err(error) => view.error(Page::Mac, error, cx),
            },
        );
    }

    pub fn mac_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        const VENDORS: &[ui::Col] = &[
            ui::col("メーカー", 2., 200.),
            ui::col("MACアドレス", 0.6, 152.),
            ui::col("入力", 1., 152.),
        ];
        let input = self.devices.mac.field(
            "mac",
            "MACアドレス（空白かカンマで区切ると、まとめて調べられます）",
            "",
            2. * WIDTH_FIELD_LG,
            window,
            cx,
        );
        let rows = self.devices.mac_rows.clone();
        let chosen = rows.get(self.devices.mac_row);
        let copy = |id: &'static str, label: &'static str, text: Option<SharedString>| {
            ui::control(id, label)
                .disabled(text.is_none())
                .on_click(cx.listener(move |view, _, _, cx| {
                    if let Some(text) = &text {
                        cx.write_to_clipboard(ClipboardItem::new_string(text.to_string()));
                        view.status(Page::Mac, format!("「{text}」をコピーしました"), false, cx);
                    }
                }))
        };
        let copies = [
            copy(
                "copy-vendor",
                "メーカーをコピー",
                chosen
                    .map(|row| &row[0])
                    .filter(|cell| cell.tone == ui::Tone::Plain)
                    .map(|cell| cell.text.clone()),
            ),
            copy(
                "copy-mac",
                "MACアドレスをコピー",
                chosen
                    .map(|row| row[1].text.clone())
                    .filter(|text| !text.is_empty()),
            ),
        ];
        let select = ui::row_callback(cx, |view, row, _, cx| {
            view.devices.mac_row = row;
            cx.notify();
        });
        // 枠のある行と、コピーする行をいつも同じにする
        let moved = select.clone();
        let selected = (!rows.is_empty()).then_some(self.devices.mac_row);
        div()
            .flex()
            .flex_col()
            .gap_3()
            .flex_1()
            .min_h_0()
            .child(
                ui::bar()
                    .child(ui::on_enter(input, cx, |view, window, cx| {
                        view.lookup_macs(window, cx)
                    }))
                    .child(
                        ui::primary("lookup-mac", "メーカーを検索").on_click(
                            cx.listener(|view, _, window, cx| view.lookup_macs(window, cx)),
                        ),
                    ),
            )
            .child(ui::bar().children(copies))
            .child(
                ui::table("vendors", VENDORS, rows)
                    .click(select)
                    .moved(moved)
                    .selected(selected)
                    .empty("MACアドレスを入れて検索すると、メーカーが並びます。先頭の6桁だけでも調べられます")
                    .render(window, cx),
            )
    }
}

fn new_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "device-{}-{}-{}",
        std::process::id(),
        now_ms(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

fn copy_ledger(source: &Ledger) -> Ledger {
    Ledger {
        groups: source.groups.clone(),
        devices: source.devices.clone(),
    }
}

fn values(device: &Device) -> [&str; 8] {
    [
        &device.group,
        &device.name,
        &device.ip,
        &device.mac,
        &device.maker,
        &device.model,
        &device.place,
        &device.note,
    ]
}

fn make_device(
    id: String,
    [group, name, ip, mac, maker, model, place, note]: [String; 8],
) -> Device {
    let group = if group.is_empty() {
        "設備なし".into()
    } else {
        group
    };
    Device {
        id,
        group,
        name,
        ip,
        mac,
        maker,
        model,
        place,
        note,
    }
}

fn add_group(groups: &mut Vec<String>, group: &str) {
    if !groups.iter().any(|item| item == group) {
        groups.push(group.into());
    }
}

pub fn normalized(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{3000}' => ' ',
            '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xfee0).unwrap_or(c),
            _ => c,
        })
        .flat_map(char::to_lowercase)
        .collect()
}

fn merge_csv(mut ledger: Ledger, rows: Vec<Vec<String>>) -> Result<(Ledger, String)> {
    let csv_key = |text: &str| {
        normalized(text).replace(|c: char| c.is_whitespace() || matches!(c, '_' | '-'), "")
    };
    let header = rows
        .first()
        .ok_or_else(|| Error::invalid("CSVに見出しがありません"))?;
    let header: Vec<_> = header.iter().map(|s| csv_key(s)).collect();
    let position = std::array::from_fn::<_, 8, _>(|n| {
        header.iter().position(|cell| {
            *cell == csv_key(COLUMNS[n].name)
                || CSV_NAMES[n].iter().any(|alias| *cell == csv_key(alias))
        })
    });
    if position[1].is_none() && position[2].is_none() {
        return Err(Error::invalid(
            "1行目に「機器名」か「IPアドレス」の見出しがありません",
        ));
    }
    let mut next_id = ledger
        .devices
        .iter()
        .enumerate()
        .map(|(index, device)| ((device.group.clone(), device.name.clone()), index))
        .collect::<HashMap<_, _>>();
    let (mut added, mut updated, mut skipped, mut warnings) = (0, 0, 0, 0);
    for row in &rows[1..] {
        if row.iter().all(|s| s.trim().is_empty()) {
            continue;
        }
        let mut fields = position.map(|p| {
            p.and_then(|i| row.get(i))
                .map_or(String::new(), |s| s.trim().into())
        });
        fields[2] = normalized(&fields[2]);
        if fields[1].is_empty() {
            fields[1] = fields[2].clone();
        }
        if fields[1].is_empty() {
            skipped += 1;
            continue;
        }
        if !fields[2].is_empty() && fields[2].parse::<std::net::Ipv4Addr>().is_err() {
            warnings += 1;
        }
        if !fields[3].is_empty() {
            if let Some(mac) = addr::parse_mac(&fields[3]) {
                fields[3] = addr::format_mac(&mac);
            } else {
                warnings += 1;
            }
        }
        if position[0].is_none() {
            if let Some(device) = ledger.devices.iter().find(|d| d.name == fields[1]) {
                fields[0] = device.group.clone();
            }
        }
        let mut next = make_device(new_id(), fields);
        add_group(&mut ledger.groups, &next.group);
        let key = (next.group.clone(), next.name.clone());
        if let Some(&index) = next_id.get(&key) {
            let prior = &ledger.devices[index];
            next = make_device(
                prior.id.clone(),
                std::array::from_fn(|col| {
                    let candidate = values(&next)[col];
                    (if candidate.is_empty() {
                        values(prior)[col]
                    } else {
                        candidate
                    })
                    .to_owned()
                }),
            );
            if &next != prior {
                updated += 1;
                ledger.devices[index] = next;
            }
        } else {
            added += 1;
            next_id.insert(key, ledger.devices.len());
            ledger.devices.push(next);
        }
    }
    Ok((
        ledger,
        format!(
            "追加 {added}行、更新 {updated}行、機器名もIPアドレスもなく取り込まない行 {skipped}行。形式を読み取れないIPアドレスとMACアドレス {warnings}件。CSVが空欄のところは、台帳の値を残します。"
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::{mac_terms, make_device, merge_csv};
    use netkit_core::store::Ledger;

    #[test]
    fn mac_terms_join_spaced_pairs() {
        assert_eq!(
            mac_terms("28 E9 8E 01 20 3A\n28-E9-8E 00:01:FC:5A:20:11、28 E9 8E"),
            [
                "28 E9 8E 01 20 3A",
                "28-E9-8E",
                "00:01:FC:5A:20:11",
                "28 E9 8E"
            ]
        );
        assert_eq!(
            netkit_core::oui::lookup("28 E9 8E 01 20 3A").mac.as_deref(),
            Some("28-E9-8E-01-20-3A")
        );
    }

    #[test]
    fn imports_existing_equipment_without_clearing_blank_columns() {
        let ledger = Ledger {
            groups: vec!["設備A".into()],
            devices: vec![make_device(
                "existing".into(),
                [
                    "設備A",
                    "PLC",
                    "192.168.1.2",
                    "",
                    "メーカーA",
                    "",
                    "",
                    "備考",
                ]
                .map(str::to_owned),
            )],
        };
        let csv = [
            ["NAME", "IP address", "備考"],
            ["PLC", "１９２．１６８．１．３", ""],
        ]
        .into_iter()
        .map(|row| row.map(str::to_owned).to_vec())
        .collect();
        let (next, _) = merge_csv(ledger, csv).unwrap();
        assert_eq!(next.devices.len(), 1);
        let row = &next.devices[0];
        assert_eq!(row.id, "existing");
        assert_eq!(row.group, "設備A");
        assert_eq!(row.ip, "192.168.1.3");
        assert_eq!(row.note, "備考");
    }

    #[test]
    fn csv_with_unknown_headers_cannot_change_the_ledger() {
        let row = vec![vec!["別のデータ".into()]];
        assert!(merge_csv(Ledger::default(), row).is_err());
    }
}
