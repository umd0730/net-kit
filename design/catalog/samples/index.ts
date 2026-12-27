/**
 * 部品の見本の一覧。1ファイルが1つの見本で、そのまま画面へ写して使える。
 * アプリの「部品見本」は、ここに並べた順に、動く見本とコードを並べて見せる。
 */
export interface SampleInfo {
  /** design/catalog/samples の中のファイル名 */
  file: string
  name: string
  /** 使う場面 */
  use: string
  /** 横幅いっぱいに置く */
  wide?: boolean
  /** 全面を使うため、別の画面で開くもの */
  open?: string
}

export const samples = {
  controls: [
    { file: "button", name: "Button / IconButton", use: "操作を実行する。最も大事な1つだけを primary にする" },
    { file: "copy-button", name: "CopyButton", use: "コピーする。終わったことを、押したボタン自身で示す" },
    { file: "hold-button", name: "HoldButton", use: "周りに影響する操作を、長押しで確定する" },
    { file: "menu", name: "SplitButton / Menu", use: "いつもの操作を1回で。似た操作は矢印から選ぶ" },
    { file: "popover", name: "Popover", use: "その場で終わる選択や入力を、押した場所のすぐ下に開く" },
    { file: "check-list", name: "Checkbox / CheckList", use: "いくつでも選ぶ。行のどこを押してもよい" },
    { file: "choice-list", name: "ChoiceList", use: "1つだけ選ぶ。違いを読み比べるとき" },
    { file: "switch", name: "Switch", use: "切り替えた瞬間に効く設定" },
    { file: "segmented", name: "Segmented / Tabs", use: "Segmented は値を、Tabs は見せ方を切り替える" },
    { file: "toast", name: "useToast / HistoryButtons", use: "先に実行し、終わってから戻せるようにする" },
    { file: "dialog", name: "Dialog", use: "戻せない操作だけ、実行する前に確認する" },
    { file: "commands", name: "useActions / Kbd", use: "画面でできる操作を、名前とキーで呼び出せるようにする" },
  ],
  inputs: [
    { file: "input", name: "Input / NumberInput / Select など", use: "1つの値を入れる" },
    { file: "field", name: "Field / FieldGrid", use: "項目名の行数やエラーの有無が違っても、入力欄の高さがそろう" },
    { file: "stepper", name: "Stepper", use: "個数や回数を1つずつ合わせる。押し続けると連続して変わる" },
    { file: "slider", name: "Slider", use: "量を見比べながら動かす。縦線は比べる値" },
    { file: "scrub", name: "scrub / RollingNumber", use: "項目名を左右に引いて値を変える。変わった桁だけが動く" },
    { file: "combobox", name: "Combobox", use: "候補が10件を超えるとき、打って探す。なければその場で足す" },
    { file: "tag-input", name: "TagInput", use: "数が決まっていない値。Excelの列を貼り付けると分かれて入る" },
    { file: "date-field", name: "DateField / PeriodPicker", use: "打っても、選んでもよい。期間はよく使う範囲を先に並べる" },
    { file: "search-input", name: "SearchInput", use: "一覧を絞る。/ で移動、Esc で消す" },
    { file: "inline-edit", name: "InlineEdit", use: "読む時間のほうが長い文章。押すとその場で直せる" },
    { file: "file-drop", name: "FileDrop", use: "落とす、押して選ぶ、貼り付ける。失敗したファイルだけ送り直せる" },
  ],
  info: [
    { file: "details", name: "Details", use: "1件の属性。書き写す値は押してコピーする" },
    { file: "section", name: "Section", use: "画面や詳細の中の区画。枠ではなく、見出しと余白で分ける" },
    { file: "steps", name: "Steps", use: "決まった順に進む仕事の現在地" },
    { file: "tree", name: "Tree", use: "親子のある一覧。矢印キーだけで開閉と移動ができる" },
    { file: "activity", name: "ActivityList", use: "1件についてのやり取りと、値の変化の記録" },
    { file: "disclosure", name: "Disclosure", use: "普段は見なくてよい内容。たたんだままでも要点が読める" },
    { file: "progress", name: "Progress", use: "3秒以上かかり、件数がわかる処理" },
    { file: "banner", name: "Banner", use: "続いている状態を、直るまで画面の上端に出す" },
    { file: "message", name: "LoadingMessage / ErrorMessage / EmptyMessage", use: "領域ごとの状態。理由と次の操作を書く", wide: true },
  ],
  display: [
    { file: "grid", name: "Grid", use: "2項目以上を比べる一覧。Excelと同じ操作で、選ぶ、入力する、貼り付ける", wide: true },
    { file: "grid-list", name: "Grid（見るだけの一覧）", use: "行のどこを押しても開く。印は、遅れなどの例外だけに付ける", wide: true },
    { file: "grid-states", name: "Grid の読み込み、失敗、0件", use: "見出しは残し、行の場所に状態を出す", wide: true },
    { file: "filter", name: "SearchInput / FilterBar / CountLink", use: "一覧や図を絞る。対応が必要なものは、件数を押して絞る", wide: true },
    { file: "bulk-bar", name: "BulkBar", use: "選んだものへまとめて行う操作。選ぶと下に現れる", wide: true },
    { file: "inspector", name: "Inspector", use: "一覧や図を見たまま、1件の詳細を右に開く", wide: true },
    { file: "timeline", name: "Timeline / useTimeView", use: "状態の移り変わり。並んだ行が同じ時間軸を共有する" },
    { file: "signal-chart", name: "SignalChart", use: "測定値と管理値の関係。緑の面の中にあれば正常" },
    { file: "range-meter", name: "RangeMeter", use: "今の値が、管理値の範囲のどこにあるか" },
    { file: "range-chart", name: "RangeChart", use: "月ごとの実績と比較。押すか引いて期間を選ぶ" },
  ],
  andon: [
    { file: "andon-tile", name: "AndonTile", use: "1台分の状態を、背景の色で示す" },
    { file: "andon-screen", name: "AndonScreen", use: "掲示する画面の土台。余白とナビを置かず、全面を使う", open: "catalog-screen" },
    { file: "andon-button", name: "AndonButton", use: "手袋のまま押す、設備のそばの操作" },
  ],
} satisfies Record<string, SampleInfo[]>
