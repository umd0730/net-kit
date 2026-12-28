//! 表、入力欄、操作帯の寸法は design/ui/styles/tokens.css に合わせる。
use crate::tokens::*;
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Disableable, Selectable, Theme, ThemeMode,
    button::{Button, ButtonGroup, ButtonVariants},
    input::{Input, InputState},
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
}

impl<T: Into<SharedString>> From<T> for Cell {
    fn from(text: T) -> Self {
        Self {
            text: text.into(),
            tone: Tone::Plain,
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
    }
}

pub type Cells = Vec<Cell>;
pub type RowClick = Rc<dyn Fn(usize, &mut Window, &mut App)>;

pub fn activate(
    row: Stateful<Div>,
    focus_color: Hsla,
    action: impl Fn(&mut Window, &mut App) + 'static,
) -> Stateful<Div> {
    let action = Rc::new(action);
    let click = action.clone();
    row.role(Role::Button)
        .focusable()
        .tab_stop(true)
        .cursor_pointer()
        .focus_visible(move |style| style.border_1().border_color(focus_color))
        .on_click(move |_, window, cx| click(window, cx))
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

pub fn field(label: &'static str, input: &Entity<InputState>, width: f32, cx: &App) -> Div {
    field_if(label, input, width, true, cx)
}

/// 使わない間も場所を空けておく入力欄
pub fn field_if(
    label: &'static str,
    input: &Entity<InputState>,
    width: f32,
    enabled: bool,
    cx: &App,
) -> Div {
    labeled(
        label,
        Input::new(input)
            .h(px(HEIGHT_CONTROL))
            .w_full()
            .when(!enabled, |input| input.bg(cx.theme().sidebar))
            .disabled(!enabled),
    )
    .w(px(width))
}

pub fn labeled(label: &'static str, control: impl IntoElement) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .child(div().whitespace_nowrap().child(label))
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

/// 右側に開く詳細
pub fn pane(id: &'static str, title: impl Into<SharedString>, cx: &App) -> Stateful<Div> {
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
        .child(div().font_weight(FontWeight::BOLD).child(title.into()))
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

fn line(row: &[Cell], cols: &[Col], cx: &App) -> Div {
    div()
        .flex()
        .items_center()
        .w_full()
        .h(px(HEIGHT_ROW))
        .children(
            row.iter()
                .zip(cols)
                .enumerate()
                .map(|(index, (cell, col))| {
                    let text = cell.text.clone();
                    div()
                        .id(index)
                        .min_w(px(col.min))
                        .flex_basis(px(col.min))
                        .flex_grow(col.weight)
                        .px_2()
                        .truncate()
                        .when(col.right, |cell| cell.text_right())
                        .text_color(tone(cell.tone, cx))
                        .child(cell.text.clone())
                        .when(text.chars().count() > 5, |cell| {
                            cell.tooltip(move |window, cx| {
                                Tooltip::new(text.clone()).build(window, cx)
                            })
                        })
                }),
        )
}

/// 表ごとに覚えておく位置
pub struct TableState {
    focus: FocusHandle,
    scroll: UniformListScrollHandle,
    /// 矢印キーで選んでいる行
    cursor: Slot<usize>,
    /// 前に描いたときに選ばれていた行
    selected: Slot<Option<usize>>,
    /// 前に描いたときの、記録の数と、いちばん下を見ていたか
    revision: Slot<usize>,
    /// 前に描いた行の数
    drawn: Slot<usize>,
}

impl TableState {
    /// いちばん下を見ているか。行がなかったか、送る必要がないときも true
    fn at_end(&self) -> bool {
        // 行がない間は一覧を描かず、前の一覧の位置が残るので見ない
        if self.drawn.get() == 0 {
            return true;
        }
        let list = self.scroll.0.borrow();
        let (offset, end) = (list.base_handle.offset().y, list.base_handle.max_offset().y);
        // 拡大率によっては端数が丸められ、いちばん下でもわずかに届かない
        end <= px(0.) || -offset + px(1.) >= end
    }
}

#[derive(Default)]
struct Tables {
    states: HashMap<&'static str, Rc<TableState>>,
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
        table.scroll.scroll_to_bottom();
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
    follow: Option<(usize, bool)>,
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
        follow: None,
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

    /// revision が増えたとき、いちばん下を見ていれば新しい行へ送る。always なら、どこを見ていても送る
    pub fn follow(mut self, revision: usize, always: bool) -> Self {
        self.follow = Some((revision, always));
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
                selected: Slot::new(None),
                revision: Slot::new(0),
                drawn: Slot::new(0),
            });
            cx.global_mut::<Tables>()
                .states
                .insert(self.id, state.clone());
            state
        };
        cx.global_mut::<Tables>().last = Some(state.clone());
        if let Some((revision, always)) = self.follow {
            let at_end = state.at_end();
            if state.revision.replace(revision) != revision && (always || at_end) {
                state.scroll.scroll_to_bottom();
                state.cursor.set(self.rows.len().saturating_sub(1));
            }
        }

        let border = cx.theme().border;
        let hover = cx.theme().list_hover;
        let accent = cx.theme().accent;
        let ring = cx.theme().ring;
        let room = f32::from(window.viewport_size().width)
            - WIDTH_NAV
            - 2. * SPACING_6
            - if self.pane { WIDTH_PANE } else { 0. };
        // 入りきらない後ろの列は出さない。残りの列の文字を読めるようにする
        let mut used = 0.;
        let shown = self
            .cols
            .iter()
            .take_while(|col| {
                used += col.min;
                used <= room
            })
            .count()
            .max(1);
        let cols = &self.cols[..shown];
        let Self {
            rows,
            click,
            selected,
            ..
        } = self;
        let count = rows.len();
        state.drawn.set(count);
        // 選択が変わったときだけ合わせ、詳細を開いたまま矢印で次の行へ進めるようにする
        if state.selected.replace(selected) != selected
            && let Some(row) = selected
        {
            state.cursor.set(row);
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
            .track_focus(&state.focus)
            .on_key_down({
                let (state, click) = (state.clone(), click.clone());
                move |event, window, cx| {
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
                    state.scroll.scroll_to_item(next, ScrollStrategy::Nearest);
                    window.refresh();
                    cx.stop_propagation();
                }
            })
            .child(
                line(&header, cols, cx)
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
                                line(&rows[index], cols, cx)
                                    .id(index)
                                    .border_b_1()
                                    .border_color(border)
                                    .when(selected == Some(index), |row| row.bg(accent))
                                    .when(focused && index == cursor, |row| {
                                        row.border_1().border_color(ring)
                                    })
                                    .when_some(click.clone(), |row, click| {
                                        let state = state.clone();
                                        row.role(Role::Button)
                                            .cursor_pointer()
                                            .when(selected != Some(index), |row| {
                                                row.hover(move |s| s.bg(hover))
                                            })
                                            .on_click(move |_, window, cx| {
                                                state.cursor.set(index);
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
