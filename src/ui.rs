//! 表、入力欄、操作帯の寸法は design/tokens.css に合わせる。
use crate::tokens::*;
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, Theme, ThemeMode,
    button::{Button, ButtonGroup, ButtonVariants},
    input::{Input, InputState},
    popover::Popover,
    searchable_list::{SearchableListDelegate, SearchableListItem},
    select::{Select, SelectState},
    tooltip::Tooltip,
};
use std::{cell::Cell as Slot, collections::HashMap, fmt, rc::Rc};

/// 文字の意味。色だけに頼らず、必ず言葉でも区別する
#[derive(Clone, Copy, Default, PartialEq)]
pub enum Tone {
    #[default]
    Plain,
    Muted,
    Bad,
}

#[derive(Clone, Default)]
pub struct Cell {
    pub text: SharedString,
    pub tone: Tone,
    tip: Option<Rc<Tip>>,
}

/// 重ねたときに、見出しの下へ1行ずつ出す中身
struct Tip {
    title: SharedString,
    lines: Vec<(SharedString, SharedString)>,
}

impl Cell {
    pub fn tip(mut self, title: SharedString, lines: Vec<(SharedString, SharedString)>) -> Self {
        self.tip = Some(Rc::new(Tip { title, lines }));
        self
    }
}

impl<T: Into<SharedString>> From<T> for Cell {
    fn from(text: T) -> Self {
        Self {
            text: text.into(),
            tone: Tone::Plain,
            tip: None,
        }
    }
}

impl fmt::Display for Cell {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.text)
    }
}

pub fn toned(text: impl Into<SharedString>, tone: Tone) -> Cell {
    Cell {
        text: text.into(),
        tone,
        tip: None,
    }
}

pub type Cells = Vec<Cell>;
pub type RowClick = Rc<dyn Fn(usize, &mut Window, &mut App)>;

/// 押せる行にする。label は読み上げに使う名前
pub fn activate(
    row: Stateful<Div>,
    label: impl Into<SharedString>,
    focus_color: Hsla,
    action: impl Fn(&mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    let action = Rc::new(action);
    let click = action.clone();
    row.role(Role::Button)
        .aria_label(label)
        .focusable()
        .tab_stop(true)
        .cursor_pointer()
        .focus_visible(move |style| style.border_1().border_color(focus_color))
        .on_click(move |event, window, cx| {
            // キーで押したときは、下の on_key_down が受け取る
            if !matches!(event, ClickEvent::Keyboard(_)) {
                click(window, cx);
            }
        })
        .on_key_down(move |event, window, cx| {
            match event.keystroke.key.as_str() {
                "enter" | "space" => action(window, cx),
                _ => return,
            }
            cx.stop_propagation();
        })
}

pub fn cells(values: impl IntoIterator<Item = impl Into<Cell>>) -> Cells {
    values.into_iter().map(Into::into).collect()
}

pub fn set_theme(dark: bool, window: Option<&mut Window>, cx: &mut App) {
    Theme::change(
        if dark {
            ThemeMode::Dark
        } else {
            ThemeMode::Light
        },
        window,
        cx,
    );
    let theme = Theme::global_mut(cx);
    theme.font_family = if cfg!(windows) {
        "BIZ UDPGothic"
    } else {
        "Noto Sans CJK JP"
    }
    .into();
    // 余白と文字の大きさを rem で決める部品に、ブラウザと同じ基準を渡す
    theme.font_size = px(TEXT_HEADING);
    let color = |shade: Shade| shade.get(dark);
    theme.background = color(COLOR_SURFACE);
    theme.sidebar = color(COLOR_BG);
    theme.foreground = color(COLOR_TEXT);
    theme.muted = color(COLOR_HOVER);
    theme.muted_foreground = color(COLOR_TEXT_MUTED);
    theme.border = color(COLOR_BORDER);
    theme.input = color(COLOR_BORDER_CONTROL);
    theme.ring = color(COLOR_BRAND);
    theme.caret = color(COLOR_TEXT);
    theme.selection = color(COLOR_SELECTED);
    theme.popover = color(COLOR_RAISED);
    theme.popover_foreground = color(COLOR_TEXT);
    theme.overlay = color(COLOR_SCRIM);
    theme.primary = color(COLOR_PRIMARY);
    theme.primary_hover = color(COLOR_PRIMARY_HOVER);
    theme.primary_active = color(COLOR_PRIMARY_ACTIVE);
    theme.primary_foreground = color(COLOR_ON_PRIMARY);
    theme.button_primary = color(COLOR_PRIMARY);
    theme.button_primary_hover = color(COLOR_PRIMARY_HOVER);
    theme.button_primary_active = color(COLOR_PRIMARY_ACTIVE);
    theme.button_primary_foreground = color(COLOR_ON_PRIMARY);
    theme.accent = color(COLOR_SELECTED);
    theme.accent_foreground = color(COLOR_TEXT);
    theme.list_active = color(COLOR_SELECTED);
    theme.list_active_border = color(COLOR_BRAND);
    theme.list_hover = color(COLOR_HOVER);
    theme.danger = color(COLOR_DANGER);
    theme.warning = color(COLOR_WARNING);
}

pub fn control(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Button {
    Button::new(id).outline().h(px(HEIGHT_CONTROL)).label(label)
}

pub fn icon_control(
    id: &'static str,
    icon: gpui_component::IconName,
    label: &'static str,
) -> Button {
    Button::new(id)
        .outline()
        .icon(icon)
        .accessibility_label(label)
        .tooltip(label)
        .w(px(HEIGHT_CONTROL))
        .h(px(HEIGHT_CONTROL))
}

pub fn summary<const N: usize>(metrics: [(&'static str, Cell); N], cx: &App) -> Div {
    div()
        .flex_none()
        .flex()
        .items_center()
        .h(px(HEIGHT_BAR))
        .px_2()
        .gap_6()
        .border_b_1()
        .border_color(cx.theme().border)
        .children(metrics.into_iter().map(|(label, value)| {
            div()
                .flex()
                .flex_none()
                .items_baseline()
                .gap_2()
                .child(div().text_color(cx.theme().muted_foreground).child(label))
                .child(
                    div()
                        .text_color(tone(value.tone, cx))
                        .text_size(px(TEXT_HEADING))
                        .font_weight(FontWeight::BOLD)
                        .child(value.text),
                )
        }))
}

pub fn search_select<D: SearchableListDelegate>(
    id: &'static str,
    label: &'static str,
    placeholder: &'static str,
    width: f32,
    state: &Entity<SelectState<D>>,
) -> Div
where
    <D::Item as SearchableListItem>::Value: Clone + PartialEq,
{
    labeled(
        label,
        Select::new(state)
            .id(id)
            .accessibility_label(label)
            .search_placeholder(placeholder)
            .menu_width(px(width.max(WIDTH_FIELD_MD) + 2. * SPACING_6))
            .menu_max_h(px(WIDTH_FIELD_LG))
            .placeholder("すべて")
            .empty(|_, cx| {
                div()
                    .p_2()
                    .text_color(cx.theme().muted_foreground)
                    .child("一致する候補がありません")
            })
            .w(px(width))
            .h(px(HEIGHT_CONTROL)),
    )
}

pub fn packet_mark(proto: netkit_core::packet::Proto, cx: &App) -> Hsla {
    use netkit_core::packet::Proto;
    let color = match proto {
        Proto::Arp => COLOR_PACKET_ARP,
        Proto::Icmp => COLOR_PACKET_ICMP,
        Proto::Tcp => COLOR_PACKET_TCP,
        Proto::Udp => COLOR_PACKET_UDP,
        Proto::Other => COLOR_TEXT_MUTED,
    };
    color.get(cx.theme().mode.is_dark())
}

pub fn primary(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Button {
    Button::new(id).primary().h(px(HEIGHT_CONTROL)).label(label)
}

pub fn bar() -> Div {
    div().flex().flex_wrap().items_end().gap_2()
}

pub fn input(
    value: impl Into<SharedString>,
    window: &mut Window,
    cx: &mut App,
) -> Entity<InputState> {
    cx.new(|cx| InputState::new(window, cx).default_value(value))
}

/// 入力欄のまとまり。欄の中で Enter を押すと、主な操作を実行する
pub fn on_enter<T: 'static>(
    group: Div,
    cx: &Context<T>,
    action: impl Fn(&mut T, &mut Window, &mut Context<T>) + 'static,
) -> Div {
    group.on_key_down(cx.listener(move |view, event: &KeyDownEvent, window, cx| {
        if event.keystroke.key == "enter" {
            cx.stop_propagation();
            action(view, window, cx);
        }
    }))
}

pub fn field(
    label: impl Into<SharedString>,
    input: &Entity<InputState>,
    width: f32,
    cx: &App,
) -> Div {
    field_if(label, input, width, true, cx)
}

/// 使わない間も場所を空けておく入力欄
pub fn field_if(
    label: impl Into<SharedString>,
    input: &Entity<InputState>,
    width: f32,
    enabled: bool,
    cx: &App,
) -> Div {
    let label = label.into();
    labeled(
        label.clone(),
        Input::new(input)
            .aria_label(label)
            .h(px(HEIGHT_CONTROL))
            .w_full()
            .when(!enabled, |input| input.bg(cx.theme().sidebar))
            .disabled(!enabled),
    )
    .w(px(width))
}

pub fn labeled(label: impl Into<SharedString>, control: impl IntoElement) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .child(div().whitespace_nowrap().child(label.into()))
        .child(control)
}

/// 決まった中から1つを選ぶ
pub fn choice<T: Copy + PartialEq + 'static, V: 'static>(
    id: &'static str,
    options: &'static [(T, &'static str)],
    current: T,
    enabled: bool,
    cx: &Context<V>,
    change: impl Fn(&mut V, T, &mut Window, &mut Context<V>) + 'static,
) -> ButtonGroup {
    let (accent, ring) = (cx.theme().accent, cx.theme().ring);
    ButtonGroup::new(id)
        .outline()
        .children(options.iter().map(|(value, label)| {
            let chosen = *value == current;
            // 変えられない間も、選んでいるものは読めるようにする
            control(*label, *label)
                .selected(chosen)
                .when(chosen, |button| button.bg(accent).border_color(ring))
                .disabled(!enabled && !chosen)
        }))
        .on_click(cx.listener(move |view, chosen: &Vec<usize>, window, cx| {
            if let Some((value, _)) = chosen.first().and_then(|index| options.get(*index))
                && enabled
                && *value != current
            {
                change(view, *value, window, cx);
                cx.notify();
            }
        }))
}

/// 右側に開く詳細の、余白と境界線を除いた幅
pub const PANE_BODY: f32 = WIDTH_PANE - 2. * SPACING_4 - 1.;

/// 右側に開く詳細。閉じるボタンは、中身の長さによらず見出しの横に置く
pub fn pane(
    id: &'static str,
    title: impl Into<SharedString>,
    close: Option<impl IntoElement>,
    cx: &App,
) -> Stateful<Div> {
    div()
        .id(id)
        .w(px(WIDTH_PANE))
        .flex_none()
        .px_4()
        .gap_3()
        .flex()
        .flex_col()
        .overflow_y_scroll()
        .border_l_1()
        .border_color(cx.theme().border)
        .child(
            div()
                .flex()
                .flex_none()
                .items_center()
                .justify_between()
                .gap_2()
                .min_h(px(HEIGHT_CONTROL))
                .child(
                    div()
                        .min_w_0()
                        .font_weight(FontWeight::BOLD)
                        .child(title.into()),
                )
                .children(close),
        )
}

/// 詳細を閉じるボタン
pub fn close<T: 'static>(
    id: &'static str,
    cx: &Context<T>,
    action: impl Fn(&mut T, &mut Window, &mut Context<T>) + 'static,
) -> Option<Button> {
    Some(
        control(id, "閉じる")
            .flex_none()
            .on_click(cx.listener(move |view, _, window, cx| {
                action(view, window, cx);
                focus_table(window, cx);
                cx.notify();
            })),
    )
}

/// 押すと開き、並んだ中から選ぶ一覧。選んだものには印が付く
pub struct Choice {
    pub label: SharedString,
    pub chosen: bool,
    /// 見出しを兼ねる行
    pub heading: bool,
}

#[expect(clippy::too_many_arguments)]
pub fn picker<T: 'static>(
    id: &'static str,
    label: impl Into<SharedString>,
    open: bool,
    anchor: Anchor,
    choices: Vec<Choice>,
    cx: &mut Context<T>,
    toggle: impl Fn(&mut T, bool) + 'static,
    pick: impl Fn(&mut T, usize, &mut Window, &mut Context<T>) + 'static,
) -> Div {
    const ROWS: usize = 10;
    let count = choices.len();
    let choices = Rc::new(choices);
    let pick = row_callback(cx, pick);
    let (accent, ring) = (cx.theme().accent, cx.theme().ring);
    let (cursor, scroll) = cx
        .default_global::<Tables>()
        .pickers
        .entry(id)
        .or_default()
        .clone();
    let keys = (cursor.clone(), scroll.clone(), pick.clone());
    let popover = Popover::new(id)
        .open(open)
        .anchor(anchor)
        .on_open_change(cx.listener({
            let (cursor, scroll) = (cursor.clone(), scroll.clone());
            move |view, open, _, cx| {
                cursor.set(0);
                scroll.scroll_to_item(0, ScrollStrategy::Top);
                toggle(view, *open);
                cx.notify();
            }
        }))
        .trigger(
            control(SharedString::from(format!("{id}-open")), label)
                .disabled(count == 0)
                .when(open, |button| button.bg(accent).border_color(ring)),
        )
        .content(move |_, _, _| {
            let (choices, pick, cursor) = (choices.clone(), pick.clone(), cursor.clone());
            // ui-original: 台帳や接続の数が増えても、見えている行だけを描いて選べるようにする。
            uniform_list("choices", count, move |range, _, cx| {
                let (accent, ring) = (cx.theme().accent, cx.theme().ring);
                let hover = cx.theme().list_hover;
                range
                    .map(|index| {
                        let choice = &choices[index];
                        let (pick, at) = (pick.clone(), cursor.clone());
                        let name = choice.label.clone();
                        div()
                            .id(index)
                            .role(Role::Button)
                            .aria_label(choice.label.clone())
                            .w_full()
                            .flex()
                            .items_center()
                            .gap_2()
                            .h(px(HEIGHT_CONTROL))
                            .px_2()
                            .rounded(px(SPACING_1))
                            .border_1()
                            .border_color(transparent_black())
                            .cursor_pointer()
                            .when(choice.chosen, |row| row.bg(accent))
                            .when(!choice.chosen, |row| row.hover(move |s| s.bg(hover)))
                            .when(index == cursor.get(), |row| row.border_color(ring))
                            .when(choice.heading, |row| row.font_weight(FontWeight::BOLD))
                            .child(
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .truncate()
                                    .child(choice.label.clone()),
                            )
                            .when(choice.chosen, |row| row.child("選択中"))
                            .tooltip(move |window, cx| Tooltip::new(name.clone()).build(window, cx))
                            .on_click(move |_, window, cx| {
                                at.set(index);
                                pick(index, window, cx);
                            })
                    })
                    .collect::<Vec<_>>()
            })
            .track_scroll(&scroll)
            // 30文字を超える機器名も最後まで読める幅
            .w(px(WIDTH_FIELD_LG + WIDTH_FIELD_MD))
            .h(px(HEIGHT_CONTROL * count.min(ROWS) as f32))
        });
    // 一覧の中のキー操作を、入力欄の Enter や表の矢印として扱わせない
    div()
        .on_key_down(move |event, window, cx| {
            let (cursor, scroll, pick) = &keys;
            let key = event.keystroke.key.as_str();
            let last = count.saturating_sub(1);
            let next = match key {
                "up" if open => cursor.get().saturating_sub(1),
                "down" if open => (cursor.get() + 1).min(last),
                "home" if open => 0,
                "end" if open => last,
                "enter" | "space" => {
                    if open {
                        pick(cursor.get().min(last), window, cx);
                    }
                    return cx.stop_propagation();
                }
                _ => return,
            };
            cursor.set(next);
            scroll.scroll_to_item(next, ScrollStrategy::Nearest);
            window.refresh();
            cx.stop_propagation();
        })
        .child(popover)
}

/// 矢印キーで上下に送れる欄にする。入力欄やボタンのない、読むだけの長い詳細で使う
pub fn readable(
    area: Stateful<Div>,
    id: &'static str,
    scroll: Option<&UniformListScrollHandle>,
    cx: &mut App,
) -> Stateful<Div> {
    let focus = cx.focus_handle().tab_stop(true);
    let (focus, own) = cx
        .default_global::<Tables>()
        .readers
        .entry(id)
        .or_insert_with(|| (focus, ScrollHandle::new()))
        .clone();
    let handle = match scroll {
        Some(list) => list.0.borrow().base_handle.clone(),
        None => own.clone(),
    };
    let (ring, tint) = (cx.theme().ring, cx.theme().list_hover);
    area.track_focus(&focus)
        .when(scroll.is_none(), |area| area.track_scroll(&own))
        .focus_visible(move |style| style.border_color(ring).bg(tint))
        .on_key_down(move |event, window, cx| {
            let page = handle.bounds().size.height - px(HEIGHT_ROW);
            let (now, end) = (handle.offset(), handle.max_offset().y);
            let y = match event.keystroke.key.as_str() {
                "up" => now.y + px(HEIGHT_ROW),
                "down" => now.y - px(HEIGHT_ROW),
                "pageup" => now.y + page,
                "pagedown" => now.y - page,
                "home" => px(0.),
                "end" => -end,
                _ => return,
            };
            handle.set_offset(point(now.x, y.min(px(0.)).max(-end)));
            window.refresh();
            cx.stop_propagation();
        })
}

/// 一覧の位置を覚えておくもの
pub fn list_scroll(id: &'static str, cx: &mut App) -> UniformListScrollHandle {
    let pickers = &mut cx.default_global::<Tables>().pickers;
    pickers.entry(id).or_default().1.clone()
}

/// 元に戻す、やり直す
pub fn steps<T: 'static>(
    can_undo: bool,
    can_redo: bool,
    cx: &Context<T>,
    step: impl Fn(&mut T, bool, &mut Window, &mut Context<T>) + 'static,
) -> Div {
    let step = Rc::new(step);
    let buttons = [
        ("undo", "元に戻す", true, can_undo),
        ("redo", "やり直す", false, can_redo),
    ];
    bar().children(buttons.map(|(id, label, back, enabled)| {
        let step = step.clone();
        control(id, label)
            .disabled(!enabled)
            .on_click(cx.listener(move |view, _, window, cx| step(view, back, window, cx)))
    }))
}

/// 見出しと値の1行
pub fn fact(label: impl Into<SharedString>, value: impl Into<Cell>, cx: &App) -> Div {
    let value = value.into();
    div()
        .flex()
        .justify_between()
        .gap_3()
        .child(
            div()
                .flex_none()
                .text_color(cx.theme().muted_foreground)
                .child(label.into()),
        )
        .child(
            div()
                .min_w_0()
                .text_right()
                .text_color(tone(value.tone, cx))
                .child(value.text),
        )
}

pub fn tone(tone: Tone, cx: &App) -> Hsla {
    match tone {
        Tone::Plain => cx.theme().foreground,
        Tone::Muted => cx.theme().muted_foreground,
        Tone::Bad => cx.theme().danger,
    }
}

pub struct Col {
    pub name: &'static str,
    weight: f32,
    min: f32,
    right: bool,
}

/// 列。weight は余った幅の分け方、min は中身が読める最小の幅
pub const fn col(name: &'static str, weight: f32, min: f32) -> Col {
    Col {
        name,
        weight,
        min,
        right: false,
    }
}

impl Col {
    /// 数の列。桁をそろえる
    pub const fn right(mut self) -> Self {
        self.right = true;
        self
    }
}

/// 詳細を閉じているときの幅 full で列を割り付け、いま使える幅 room に入る列だけを返す。
/// 詳細を開いても前の列の位置は動かず、最後の列が残りの幅を使う
fn layout(cols: &[Col], full: f32, room: f32) -> Vec<f32> {
    let mut used = 0.;
    let shown = cols
        .iter()
        .take_while(|col| {
            used += col.min;
            used <= full
        })
        .count()
        .max(1);
    let cols = &cols[..shown.min(cols.len())];
    let least = cols.iter().map(|col| col.min).sum::<f32>();
    let weight = cols.iter().map(|col| col.weight).sum::<f32>();
    let extra = (full - least).max(0.);
    let mut widths = Vec::new();
    let mut start = 0.;
    for col in cols {
        if !widths.is_empty() && start + col.min > room {
            break;
        }
        let width = col.min + extra * col.weight / weight;
        widths.push(width);
        start += width;
    }
    let before = widths[..widths.len() - 1].iter().sum::<f32>();
    // 右にそろえた列は、広げると数の位置が動くので元の幅のままにする
    let right = cols[widths.len() - 1].right;
    if let Some(last) = widths.last_mut() {
        let rest = room - before;
        *last = if right { last.min(rest) } else { rest };
    }
    widths
}

fn tip_lines(tip: &Tip) -> Div {
    const ROWS: usize = 20;
    let rest = tip.lines.len().saturating_sub(ROWS);
    div()
        .flex()
        .flex_col()
        .gap_1()
        .child(div().font_weight(FontWeight::BOLD).child(tip.title.clone()))
        .children(tip.lines.iter().take(ROWS).map(|(name, value)| {
            div()
                .flex()
                .justify_between()
                .gap_4()
                .child(name.clone())
                .child(value.clone())
        }))
        .when(rest > 0, |list| list.child(format!("ほか {rest}件")))
}

fn line(row: &[Cell], cols: &[Col], widths: &[f32], cx: &App) -> Div {
    div()
        .flex()
        .items_center()
        .w_full()
        .h(px(HEIGHT_ROW))
        .children(row.iter().zip(cols).zip(widths).enumerate().map(
            |(index, ((cell, col), width))| {
                let text = cell.text.clone();
                let last = index + 1 == widths.len() && !col.right;
                div()
                    .id(index)
                    .min_w_0()
                    .when(last, |cell| cell.flex_1())
                    .when(!last, |cell| cell.flex_none().w(px(*width)))
                    .px_2()
                    .truncate()
                    .when(col.right, |cell| cell.text_right())
                    .text_color(tone(cell.tone, cx))
                    .child(cell.text.clone())
                    .map(|element| match cell.tip.clone() {
                        Some(tip) => element.tooltip(move |window, cx| {
                            let tip = tip.clone();
                            Tooltip::element(move |_, _| tip_lines(&tip)).build(window, cx)
                        }),
                        None if text.chars().count() > 5 => element.tooltip(move |window, cx| {
                            Tooltip::new(text.clone()).build(window, cx)
                        }),
                        None => element,
                    })
            },
        ))
}

/// 表ごとに覚えておく位置
pub struct TableState {
    focus: FocusHandle,
    scroll: UniformListScrollHandle,
    /// 矢印キーで選んでいる行
    cursor: Slot<usize>,
    /// 矢印キーで選んでいる行の中身。上に行が増えても、同じ機器やパケットを指し続ける
    at: Slot<Option<u64>>,
    /// 前に描いたときに選ばれていた行の中身
    selected: Slot<Option<u64>>,
    /// 前に描いたときの、記録の数と、いちばん下を見ていたか
    revision: Slot<usize>,
    /// 前に描いた行の数
    drawn: Slot<usize>,
    /// 前に見たときの表の高さ
    height: Slot<Pixels>,
    /// 前に見たときに、いちばん下にいたか
    end: Slot<bool>,
}

impl TableState {
    /// いちばん下を見ているか。行がなかったか、送る必要がないときも true
    fn at_end(&self) -> bool {
        // 行がない間は一覧を描かず、前の一覧の位置が残るので見ない
        if self.drawn.get() == 0 {
            return true;
        }
        let (offset, end, height, waiting) = {
            let list = self.scroll.0.borrow();
            let base = &list.base_handle;
            (
                base.offset().y,
                base.max_offset().y,
                base.bounds().size.height,
                list.deferred_scroll_to_item.is_some(),
            )
        };
        // 送る指示をまだ描いていない間は、前の判定を使う
        if waiting && self.end.get() {
            return true;
        }
        // 表の高さが変わったのは利用者が送ったためではないので、下にいたなら下へ送り直す
        if self.height.replace(height) != height && self.end.get() {
            self.to_end();
            return true;
        }
        // 拡大率によっては端数が丸められ、いちばん下でもわずかに届かない
        let at_end = end <= px(0.) || -offset + px(1.) >= end;
        self.end.set(at_end);
        at_end
    }

    fn to_end(&self) {
        self.end.set(true);
        self.scroll.scroll_to_bottom();
    }
}

#[derive(Default)]
struct Tables {
    states: HashMap<&'static str, Rc<TableState>>,
    pickers: HashMap<&'static str, (Rc<Slot<usize>>, UniformListScrollHandle)>,
    readers: HashMap<&'static str, (FocusHandle, ScrollHandle)>,
    last: Option<Rc<TableState>>,
}

impl Global for Tables {}

/// いちばん下を見ているか
pub fn at_end(id: &'static str, cx: &mut App) -> bool {
    let tables = cx.default_global::<Tables>();
    tables.states.get(id).is_none_or(|table| table.at_end())
}

/// いちばん下の行へ送る
pub fn scroll_to_end(id: &'static str, cx: &mut App) {
    if let Some(table) = cx.default_global::<Tables>().states.get(id) {
        table.to_end();
    }
}

/// 左の一覧と余白を除いた、画面の中身の幅
pub fn room(window: &Window) -> f32 {
    f32::from(window.viewport_size().width) - WIDTH_NAV - 2. * SPACING_6
}

/// 詳細を開くと、前から count 列が表に入らなくなる幅か
pub fn cramped(cols: &[Col], count: usize, window: &Window) -> bool {
    cols.iter().take(count).map(|col| col.min).sum::<f32>() > room(window) - WIDTH_PANE
}

/// その行を選んでいる行にして、見える所まで送る
pub fn reveal(id: &'static str, row: usize, cx: &mut App) {
    if let Some(table) = cx.default_global::<Tables>().states.get(id) {
        table.cursor.set(row);
        table.at.set(None);
        table.scroll.scroll_to_item(row, ScrollStrategy::Nearest);
    }
}

/// 詳細を閉じた後に、見ていた行から続けられるようにする
pub fn focus_table(window: &mut Window, cx: &mut App) {
    if let Some(table) = cx.default_global::<Tables>().last.clone() {
        table.focus.focus(window, cx);
    }
}

pub struct Table {
    id: &'static str,
    cols: &'static [Col],
    rows: Rc<Vec<Cells>>,
    click: Option<RowClick>,
    selected: Option<usize>,
    empty: SharedString,
    pane: bool,
    beside: bool,
    follow: Option<(usize, bool)>,
    keys: Option<Rc<Vec<u64>>>,
    moved: Option<RowClick>,
    action: Option<(f32, Rc<dyn Fn(usize) -> Button>)>,
    row_marks: Vec<Hsla>,
}

pub fn table(id: &'static str, cols: &'static [Col], rows: Rc<Vec<Cells>>) -> Table {
    Table {
        id,
        cols,
        rows,
        click: None,
        selected: None,
        empty: "まだありません".into(),
        pane: false,
        beside: false,
        follow: None,
        keys: None,
        moved: None,
        action: None,
        row_marks: Vec::new(),
    }
}

impl Table {
    pub fn click(mut self, click: RowClick) -> Self {
        self.click = Some(click);
        self
    }

    pub fn selected(mut self, row: Option<usize>) -> Self {
        self.selected = row;
        self
    }

    /// 1行もないときの言葉
    pub fn empty(mut self, text: impl Into<SharedString>) -> Self {
        self.empty = text.into();
        self
    }

    /// 右側に詳細を開いているか
    pub fn pane(mut self, open: bool) -> Self {
        self.pane = open;
        self
    }

    /// 右側に、いつも別の欄がある画面で使う
    pub fn beside_pane(mut self) -> Self {
        self.beside = true;
        self
    }

    /// 行が増えたり並びが変わったりしても、同じ行だとわかる値
    pub fn keys(mut self, keys: Vec<u64>) -> Self {
        self.keys = Some(Rc::new(keys));
        self
    }

    /// 矢印などのキーで行を移ったとき
    pub fn moved(mut self, moved: RowClick) -> Self {
        self.moved = Some(moved);
        self
    }

    /// revision が増えたとき、いちばん下を見ていれば新しい行へ送る。always なら、どこを見ていても送る
    pub fn follow(mut self, revision: usize, always: bool) -> Self {
        self.follow = Some((revision, always));
        self
    }

    pub fn action(mut self, width: f32, render: impl Fn(usize) -> Button + 'static) -> Self {
        self.action = Some((width, Rc::new(render)));
        self
    }

    pub fn row_marks(mut self, marks: Vec<Hsla>) -> Self {
        self.row_marks = marks;
        self
    }

    pub fn render(self, window: &mut Window, cx: &mut App) -> Div {
        let state = if let Some(state) = cx.default_global::<Tables>().states.get(self.id) {
            state.clone()
        } else {
            let state = Rc::new(TableState {
                focus: cx.focus_handle().tab_stop(true),
                scroll: UniformListScrollHandle::new(),
                cursor: Slot::new(0),
                at: Slot::new(None),
                selected: Slot::new(None),
                revision: Slot::new(0),
                drawn: Slot::new(0),
                height: Slot::new(px(0.)),
                end: Slot::new(true),
            });
            cx.global_mut::<Tables>()
                .states
                .insert(self.id, state.clone());
            state
        };
        cx.global_mut::<Tables>().last = Some(state.clone());
        if let Some((revision, always)) = self.follow {
            let at_end = state.at_end();
            // 矢印で前の行を読んでいる間は、新しい行へ移さない
            let reading = state.focus.is_focused(window) && state.at.get().is_some();
            if state.revision.replace(revision) != revision && (always || at_end && !reading) {
                state.to_end();
                state.cursor.set(self.rows.len().saturating_sub(1));
                state.at.set(None);
            }
        }

        let border = cx.theme().border;
        let hover = cx.theme().list_hover;
        let accent = cx.theme().accent;
        let ring = cx.theme().ring;
        let following = self.follow.is_some();
        let action_width = self.action.as_ref().map_or(0., |(width, _)| *width);
        let full = room(window) - action_width - if self.beside { WIDTH_PANE } else { 0. };
        // 入りきらない後ろの列は出さない。残りの列の文字を読めるようにする
        let widths = layout(
            self.cols,
            full,
            // 詳細を開いている間、行末の操作は詳細の側に置く
            full + if self.pane {
                action_width - WIDTH_PANE
            } else {
                0.
            },
        );
        let (action, action_width) = if self.pane {
            (None, 0.)
        } else {
            (self.action.clone(), action_width)
        };
        let cols = &self.cols[..widths.len()];
        let Self {
            rows,
            click,
            selected,
            keys,
            moved,
            row_marks,
            ..
        } = self;
        let count = rows.len();
        state.drawn.set(count);
        let key = move |row: usize| match &keys {
            Some(keys) => keys.get(row).copied(),
            None => Some(row as u64),
        };
        // 1行もない表には、枠を付ける行がないので Tab で止まらない
        let focus = state.focus.clone().tab_stop(count > 0);
        if let Some(at) = state.at.get()
            && key(state.cursor.get()) != Some(at)
            && let Some(row) = (0..count).find(|row| key(*row) == Some(at))
        {
            state.cursor.set(row);
        }
        // 選択が変わったときだけ合わせ、詳細を開いたまま矢印で次の行へ進めるようにする
        let chosen = selected.and_then(&key);
        if state.selected.replace(chosen) != chosen
            && let Some(row) = selected
        {
            state.cursor.set(row);
            state.at.set(chosen);
        }
        let cursor = state.cursor.get().min(count.saturating_sub(1));
        let focused = state.focus.is_focused(window);
        let header = cols.iter().map(|col| col.name.into()).collect::<Cells>();
        let scroll = state.scroll.clone();
        // ui-original: 見えている行だけを描き、取得した件数が増えてもスクロールを遅くしない。
        div()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .flex()
            .flex_col()
            .track_focus(&focus)
            .on_key_down({
                let (state, click, key) = (state.clone(), click.clone(), key.clone());
                move |event, window, cx| {
                    if !state.focus.is_focused(window) {
                        return;
                    }
                    let page = 10;
                    let last = count.saturating_sub(1);
                    let next = match event.keystroke.key.as_str() {
                        "up" => cursor.saturating_sub(1),
                        "down" => (cursor + 1).min(last),
                        "pageup" => cursor.saturating_sub(page),
                        "pagedown" => (cursor + page).min(last),
                        "home" => 0,
                        "end" => last,
                        "enter" | "space" => {
                            if let Some(click) = click.as_ref().filter(|_| count > 0) {
                                click(cursor, window, cx);
                            }
                            return cx.stop_propagation();
                        }
                        _ => return,
                    };
                    state.cursor.set(next);
                    // いちばん下の行へ戻ったら、また新しい行に合わせて送る
                    let latest = following && next == last;
                    state.at.set(key(next).filter(|_| !latest));
                    state.scroll.scroll_to_item(next, ScrollStrategy::Nearest);
                    if let Some(moved) = &moved {
                        moved(next, window, cx);
                    }
                    window.refresh();
                    cx.stop_propagation();
                }
            })
            .child(
                div()
                    .flex()
                    .child(line(&header, cols, &widths, cx).flex_1().min_w_0())
                    .child(div().w(px(action_width)).flex_none())
                    .flex_none()
                    .font_weight(FontWeight::BOLD)
                    .border_b_1()
                    .border_color(border),
            )
            .when(count == 0, |this| {
                this.child(
                    div()
                        .py_8()
                        .px_2()
                        .text_color(cx.theme().muted_foreground)
                        .child(self.empty),
                )
            })
            .when(count != 0, |this| {
                this.child(
                    uniform_list(self.id, count, move |range, _, cx| {
                        range
                            .map(|index| {
                                div()
                                    .flex()
                                    .items_center()
                                    .relative()
                                    .id(index)
                                    .w_full()
                                    .h(px(HEIGHT_ROW))
                                    .child(line(&rows[index], cols, &widths, cx).flex_1().min_w_0())
                                    // ui-original: パケットの種類を、背景の選択色を変えずに行頭の印で見分けられるようにする。
                                    .when_some(row_marks.get(index).copied(), |row, color| {
                                        row.child(
                                            div()
                                                .absolute()
                                                .left_0()
                                                .top_0()
                                                .bottom_0()
                                                .w(px(SPACING_1))
                                                .bg(color),
                                        )
                                    })
                                    .when_some(action.as_ref(), |row, (width, render)| {
                                        row.child(
                                            div()
                                                .id("row-action")
                                                .flex_none()
                                                .w(px(*width))
                                                .px_2()
                                                .on_click(|_, _, cx| cx.stop_propagation())
                                                .child(render(index)),
                                        )
                                    })
                                    .border_b_1()
                                    .border_color(border)
                                    .when(selected == Some(index), |row| row.bg(accent))
                                    .when(focused && index == cursor, |row| {
                                        row.border_1().border_color(ring)
                                    })
                                    .when_some(click.clone(), |row, click| {
                                        let (state, at) = (state.clone(), key(index));
                                        let texts =
                                            rows[index].iter().map(|cell| cell.text.as_ref());
                                        let label = texts
                                            .filter(|text| !text.is_empty())
                                            .collect::<Vec<_>>()
                                            .join("、");
                                        row.role(Role::Button)
                                            .aria_label(label)
                                            .cursor_pointer()
                                            .when(selected != Some(index), |row| {
                                                row.hover(move |s| s.bg(hover))
                                            })
                                            .on_click(move |_, window, cx| {
                                                state.cursor.set(index);
                                                state.at.set(at);
                                                state.focus.focus(window, cx);
                                                click(index, window, cx);
                                            })
                                    })
                            })
                            .collect::<Vec<_>>()
                    })
                    .track_scroll(&scroll)
                    .flex_1()
                    .min_h_0()
                    .w_full(),
                )
            })
    }
}

/// 3桁ごとに区切る
pub fn grouped(value: impl TryInto<u64>) -> String {
    let digits = value.try_into().unwrap_or(0).to_string();
    let mut text = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

pub fn row_callback<T: 'static>(
    cx: &Context<T>,
    callback: impl Fn(&mut T, usize, &mut Window, &mut Context<T>) + 'static,
) -> RowClick {
    let entity = cx.entity().downgrade();
    Rc::new(move |index, window, cx| {
        let _ = entity.update(cx, |view, cx| callback(view, index, window, cx));
    })
}

#[cfg(test)]
mod tests {
    use super::{Col, col, layout};

    #[test]
    fn opening_the_pane_keeps_leading_columns() {
        const COLS: &[Col] = &[
            col("a", 1., 100.),
            col("b", 2., 100.),
            col("c", 1., 100.),
            col("d", 1., 100.),
        ];
        let closed = layout(COLS, 900., 900.);
        assert_eq!(closed, [200., 300., 200., 200.]);
        // 3列目の途中までしか入らないので、3列目が残りを使う
        assert_eq!(layout(COLS, 900., 620.), [200., 300., 120.]);
        assert_eq!(layout(COLS, 900., 590.), [200., 390.]);
        // 右にそろえた列が最後に残っても、数の位置は動かない
        const NUMBERS: &[Col] = &[
            col("a", 1., 100.),
            col("b", 1., 100.).right(),
            col("c", 1., 100.),
        ];
        assert_eq!(layout(NUMBERS, 600., 480.), [200., 200.]);
        // どんなに狭くても1列は出す
        assert_eq!(layout(COLS, 50., 50.), [50.]);
    }
}
