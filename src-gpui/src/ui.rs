//! 表、入力欄、操作帯の寸法は design/ui/styles/tokens.css に合わせる。
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Theme, ThemeMode,
    button::{Button, ButtonVariants},
    input::{Input, InputState},
};
use std::rc::Rc;

pub type Cells = Vec<SharedString>;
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
        .focus_visible(move |style| style.bg(focus_color))
        .on_click(move |_, window, cx| click(window, cx))
        .on_key_down(move |event, window, cx| {
            if matches!(event.keystroke.key.as_str(), "enter" | "space") {
                cx.stop_propagation();
                action(window, cx);
            }
        })
}

pub fn cells(values: impl IntoIterator<Item = impl Into<SharedString>>) -> Cells {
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
        "Yu Gothic UI"
    } else {
        "Noto Sans CJK JP"
    }
    .into();
    theme.font_size = px(14.);
    let (bg, surface, hover, selected, border, text, muted, primary) = if dark {
        (
            0x0e0d0c, 0x171615, 0x272625, 0x1c2d41, 0x2c2b2a, 0xededec, 0xa9a8a6, 0xebebe9,
        )
    } else {
        (
            0xf5f5f4, 0xffffff, 0xf1f0ef, 0xe2efff, 0xe7e6e5, 0x1c1b1a, 0x5e5d5b, 0x20201f,
        )
    };
    theme.background = rgb(surface).into();
    theme.sidebar = rgb(bg).into();
    theme.foreground = rgb(text).into();
    theme.muted_foreground = rgb(muted).into();
    theme.border = rgb(border).into();
    theme.input = rgb(if dark { 0x838281 } else { 0x858482 }).into();
    theme.primary = rgb(primary).into();
    theme.primary_foreground = rgb(surface).into();
    theme.accent = rgb(selected).into();
    theme.list_active = rgb(selected).into();
    theme.list_hover = rgb(hover).into();
}

pub fn control(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Button {
    Button::new(id).outline().h(px(32.)).label(label)
}

pub fn primary(id: impl Into<ElementId>, label: impl Into<SharedString>) -> Button {
    Button::new(id).primary().h(px(32.)).label(label)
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

pub fn field(label: &'static str, input: &Entity<InputState>, width: f32) -> Div {
    div()
        .flex()
        .flex_col()
        .gap_1()
        .w(px(width))
        .child(label)
        .child(Input::new(input).h(px(32.)).w_full())
}

fn line(row: impl IntoIterator<Item = SharedString>, cols: &'static [(&'static str, f32)]) -> Div {
    div()
        .flex()
        .items_center()
        .w_full()
        .h(px(36.))
        .children(row.into_iter().zip(cols).map(|(text, (_, weight))| {
            div()
                .min_w_0()
                .flex_basis(px(0.))
                .flex_grow(*weight)
                .px_2()
                .truncate()
                .child(text)
        }))
}

pub fn table(
    id: &'static str,
    cols: &'static [(&'static str, f32)],
    rows: Rc<Vec<Cells>>,
    click: Option<RowClick>,
    cx: &App,
) -> Div {
    let border = cx.theme().border;
    let hover = cx.theme().list_hover;
    let muted = cx.theme().muted_foreground;
    let focus = cx.theme().accent;
    let count = rows.len();
    // ui-original: 可視範囲の行だけを描画して、取得件数に関係なくスクロールできるようにする。
    div()
        .flex_1()
        .min_h_0()
        .flex()
        .flex_col()
        .border_1()
        .border_color(border)
        .child(
            line(
                cols.iter().map(|(label, _)| SharedString::from(*label)),
                cols,
            )
            .flex_none()
            .font_weight(FontWeight::BOLD)
            .border_b_1()
            .border_color(border),
        )
        .when(count == 0, |this| {
            this.child(
                div()
                    .py_8()
                    .px_4()
                    .text_color(muted)
                    .child("表示する項目がありません"),
            )
        })
        .when(count != 0, |this| {
            this.child(
                uniform_list(id, count, move |range, _, _| {
                    range
                        .map(|index| {
                            line(rows[index].iter().cloned(), cols)
                                .id(index)
                                .border_b_1()
                                .border_color(border)
                                .when_some(click.clone(), |row, click| {
                                    activate(
                                        row.hover(move |s| s.bg(hover)),
                                        focus,
                                        move |window, cx| {
                                            click(index, window, cx);
                                        },
                                    )
                                })
                        })
                        .collect::<Vec<_>>()
                })
                .flex_1()
                .min_h_0()
                .w_full(),
            )
        })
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
