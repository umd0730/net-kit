//! 台帳、CSV、メーカー検索。
use crate::{
    app::{Fields, NetKit, Page},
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

const COLUMNS: &[(&str, f32)] = &[
    ("設備", 1.),
    ("機器名", 2.),
    ("IPアドレス", 1.15),
    ("MACアドレス", 1.45),
    ("メーカー", 1.05),
    ("型式", 1.),
    ("設置場所", 1.),
    ("備考", 1.),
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
    ledger: Ledger,
    rows: Rc<Vec<ui::Cells>>,
    indices: Rc<Vec<usize>>,
    search: Entity<InputState>,
    _search: Subscription,
    editor: Option<Option<String>>,
    edit: Fields,
    mac: Fields,
    mac_rows: Rc<Vec<ui::Cells>>,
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
            indices: Rc::default(),
            rows: Rc::default(),
            mac: Fields::default(),
            mac_rows: Rc::default(),
            undo: Vec::new(),
            redo: Vec::new(),
            saving: false,
        };
        this.rebuild(cx);
        this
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
    Undo,
    Redo,
}

impl NetKit {
    pub fn ledger(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let state = &mut self.devices;
        let saving = state.saving;
        let indices = state.indices.clone();
        let on_row = ui::row_callback(cx, move |view, row, window, cx| {
            if !view.devices.saving {
                let device = view.devices.ledger.devices[indices[row]].clone();
                view.edit_device(Some(device), window, cx);
            }
        });
        let controls = ui::bar()
            .child(ui::field("台帳を検索", &state.search, 240.))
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
            .child(ui::control("export", "CSVに保存").on_click(cx.listener(
                |view, _, window, cx| {
                    let rows = std::iter::once(COLUMNS.iter().map(|c| c.0.to_owned()).collect())
                        .chain(
                            view.devices
                                .ledger
                                .devices
                                .iter()
                                .map(|d| values(d).map(str::to_owned).into()),
                        )
                        .collect();
                    view.save_csv(Page::Ledger, "機器台帳.csv", rows, window, cx);
                },
            )))
            .child(
                ui::control("undo", "元に戻す")
                    .disabled(saving || state.undo.is_empty())
                    .on_click(cx.listener(|view, _, window, cx| {
                        if let Some(next) = view.devices.undo.last().map(copy_ledger) {
                            view.commit_ledger(next, Change::Undo, window, cx);
                        }
                    })),
            )
            .child(
                ui::control("redo", "やり直す")
                    .disabled(saving || state.redo.is_empty())
                    .on_click(cx.listener(|view, _, window, cx| {
                        if let Some(next) = view.devices.redo.last().map(copy_ledger) {
                            view.commit_ledger(next, Change::Redo, window, cx);
                        }
                    })),
            );
        let table = ui::table("devices", COLUMNS, state.rows.clone(), Some(on_row), cx);
        let detail = state.editor.clone().map(|editing| {
            let editing_existing = editing.is_some();
            let fields = &mut self.devices.edit;
            let mut form = div()
                .id("device-editor")
                .w(px(280.))
                .flex_none()
                .p_4()
                .gap_2()
                .flex()
                .flex_col()
                .overflow_y_scroll()
                .border_l_1()
                .border_color(cx.theme().border)
                .child(
                    div()
                        .font_weight(FontWeight::BOLD)
                        .child(if editing_existing {
                            "機器の詳細"
                        } else {
                            "機器を追加"
                        }),
                );
            for (key, (name, _)) in KEYS.iter().zip(COLUMNS) {
                form = form.child(fields.field(key, name, "", 248., window, cx));
            }
            form.child(
                ui::bar()
                    .child(
                        ui::primary("save-device", "保存")
                            .disabled(saving)
                            .on_click(
                                cx.listener(|view, _, window, cx| view.save_device(window, cx)),
                            ),
                    )
                    .child(ui::control("close-device", "閉じる").on_click(cx.listener(
                        |view, _, _, cx| {
                            view.devices.editor = None;
                            cx.notify();
                        },
                    )))
                    .when(editing_existing, |bar| {
                        bar.child(
                            ui::control("delete-device", "削除")
                                .disabled(saving)
                                .on_click(cx.listener(|view, _, window, cx| {
                                    view.delete_device(window, cx)
                                })),
                        )
                    }),
            )
            .when(editing_existing, |form| {
                form.child(
                    ui::bar().children(
                        [Page::Ping, Page::Ports, Page::Capture, Page::Monitor]
                            .into_iter()
                            .map(|page| {
                                ui::control(format!("device-to-{}", page.title()), page.title())
                                    .on_click(cx.listener(move |view, _, window, cx| {
                                        let ip = view.devices.edit.get("ip", cx);
                                        let name = view.devices.edit.get("name", cx);
                                        view.use_device(page, ip, name, window, cx);
                                    }))
                            }),
                    ),
                )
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
                    .text_color(cx.theme().muted_foreground)
                    .child(format!("{} 件", self.devices.indices.len())),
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
        let previous_vendor = device.as_ref().is_some_and(|d| !d.maker.is_empty());
        self.go(Page::Ledger, window, cx);
        self.edit_device(device, window, cx);
        self.devices.edit.set("ip", address, window, cx);
        self.devices.edit.set("mac", owner.mac.clone(), window, cx);
        if !previous_vendor {
            self.devices
                .edit
                .set("maker", owner.vendor.unwrap_or(""), window, cx);
        }
    }

    fn edit_device(&mut self, device: Option<Device>, window: &mut Window, cx: &mut Context<Self>) {
        let state = &mut self.devices;
        state.editor = Some(device.as_ref().map(|d| d.id.clone()));
        let values = device.as_ref().map(values).unwrap_or([""; 8]);
        for (key, value) in KEYS.iter().zip(values) {
            state.edit.set(key, value.to_owned(), window, cx);
        }
        state.edit.focus("name", window, cx);
        self.clear_status(Page::Ledger, cx);
    }

    fn save_device(&mut self, window: &Window, cx: &mut Context<Self>) {
        let state = &self.devices;
        let Some(id) = &state.editor else { return };
        let row = KEYS.map(|key| state.edit.get(key, cx).trim().to_owned());
        let mut device = make_device(id.clone().unwrap_or_else(new_id), row);
        if device.name.is_empty() {
            return self.status(Page::Ledger, "機器名を入力してください", true, cx);
        }
        let previous = state.ledger.devices.iter().find(|row| row.id == device.id);
        if !device.ip.is_empty() && previous.is_none_or(|row| row.ip != device.ip) {
            device.ip = normalized(&device.ip);
            if device.ip.parse::<std::net::Ipv4Addr>().is_err() {
                return self.status(Page::Ledger, "IPアドレスを確認してください", true, cx);
            }
        }
        if !device.mac.is_empty() && previous.is_none_or(|row| row.mac != device.mac) {
            let Some(mac) = addr::parse_mac(&device.mac) else {
                return self.status(Page::Ledger, "MACアドレスを確認してください", true, cx);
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

    fn commit_ledger(
        &mut self,
        next: Ledger,
        change: Change,
        window: &Window,
        cx: &mut Context<Self>,
    ) {
        if self.devices.saving {
            return;
        }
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
            move |view, result, _, cx| {
                view.devices.saving = false;
                match result {
                    Err(error) => view.error(Page::Ledger, error, cx),
                    Ok(()) => {
                        let state = &mut view.devices;
                        let previous = std::mem::replace(&mut state.ledger, next);
                        match change {
                            Change::Edit => {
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
                        state.rebuild(cx);
                        view.status(Page::Ledger, "台帳を保存しました", false, cx);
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
                                        view.commit_ledger(next, Change::Edit, window, cx);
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
        self.save_file(page, name, window, cx, move |path| {
            std::fs::write(&path, csvio::write(&rows)?)?;
            Ok(format!("{} に保存しました", path.display()))
        });
    }

    pub fn mac_screen(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Div {
        let form = ui::bar()
            .child(self.devices.mac.field(
                "mac",
                "MACアドレス（空白またはカンマで区切る）",
                "",
                400.,
                window,
                cx,
            ))
            .child(
                ui::primary("lookup-mac", "メーカーを検索").on_click(cx.listener(
                    |view, _, window, cx| {
                        let input = view.devices.mac.get("mac", cx);
                        let terms = input
                            .split(|c: char| c.is_whitespace() || c == ',' || c == '、')
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                            .collect::<Vec<_>>();
                        view.background(
                            Page::Mac,
                            window,
                            cx,
                            move || {
                                Ok(terms
                                    .iter()
                                    .map(|term| oui::lookup(term))
                                    .collect::<Vec<_>>())
                            },
                            |view, result, _, cx| match result {
                                Ok(rows) => {
                                    view.devices.mac_rows = Rc::new(
                                        rows.into_iter()
                                            .map(|row| {
                                                let status = match row.kind {
                                                    "invalid" => "MACアドレスとして読み取れません",
                                                    "local" => "ローカルアドレス",
                                                    "multicast" => "マルチキャスト",
                                                    "unknown" => "メーカー未登録",
                                                    _ => "",
                                                };
                                                ui::cells([
                                                    row.input,
                                                    row.mac.unwrap_or_default(),
                                                    row.vendor.unwrap_or(status).to_owned(),
                                                ])
                                            })
                                            .collect(),
                                    )
                                }
                                Err(error) => view.error(Page::Mac, error, cx),
                            },
                        );
                    },
                )),
            );
        div()
            .flex()
            .flex_col()
            .gap_3()
            .flex_1()
            .min_h_0()
            .child(form)
            .child(ui::table(
                "vendors",
                &[("入力", 1.), ("MACアドレス", 1.), ("メーカー", 2.)],
                self.devices.mac_rows.clone(),
                None,
                cx,
            ))
    }
}

fn new_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    format!(
        "gpui-{}-{}-{}",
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
            *cell == csv_key(COLUMNS[n].0)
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
            "追加 {added} 行、更新 {updated} 行、取り込み対象外 {skipped} 行。IP・MACの形式を確認する項目 {warnings} 件。空欄は台帳の値を保持します。"
        ),
    ))
}

#[cfg(test)]
mod tests {
    use super::{make_device, merge_csv};
    use netkit_core::store::Ledger;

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
