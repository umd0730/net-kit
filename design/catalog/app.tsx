import { Component, LayoutGrid, Monitor, PanelsTopLeft, SlidersHorizontal, Table2, TextCursorInput } from "lucide-react"
import type { AppDef } from "@ui/layout/shell"
import { SamplePage } from "./sample"
import { samples } from "./samples"
import AndonSamplePage from "./samples/andon-screen"
import { ButtonStates, CheckboxStates, InputStates } from "./states"

const ControlsPage = () => <SamplePage title="ボタンと選択" items={samples.controls} states={{ button: <ButtonStates />, "check-list": <CheckboxStates /> }} />
const InputsPage = () => <SamplePage title="入力" items={samples.inputs} states={{ input: <InputStates /> }} />
const InfoPage = () => <SamplePage title="情報の表示" items={samples.info} />
const DisplayPage = () => <SamplePage title="表と図" items={samples.display} />
const AndonCatalogPage = () => <SamplePage title="現場表示" items={samples.andon} />

/** 部品見本。npm run catalog で単独に開く */
export const catalog: AppDef = {
  id: "catalog", name: "部品見本", icon: <Component aria-hidden />, pages: [
    { id: "catalog-controls", name: "ボタンと選択", icon: <SlidersHorizontal aria-hidden />, component: ControlsPage },
    { id: "catalog-inputs", name: "入力", icon: <TextCursorInput aria-hidden />, component: InputsPage },
    { id: "catalog-info", name: "情報の表示", icon: <PanelsTopLeft aria-hidden />, component: InfoPage },
    { id: "catalog-display", name: "表と図", icon: <Table2 aria-hidden />, component: DisplayPage },
    { id: "catalog-andon", name: "現場表示", icon: <Monitor aria-hidden />, component: AndonCatalogPage },
    { id: "catalog-screen", name: "現場の画面", icon: <LayoutGrid aria-hidden />, component: AndonSamplePage, field: true },
  ],
}
