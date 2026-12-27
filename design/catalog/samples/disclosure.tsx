import { Details, Disclosure } from "@ui/details"

export default function DisclosureSample() {
  return (
    <div className="w-dialog max-w-full">
      <Disclosure id="sample-net" title="通信" summary="192.168.10.21:5007 / 1秒ごと">
        <Details items={[
          { name: "アドレス", value: "192.168.10.21:5007", copy: "192.168.10.21:5007" },
          { name: "間隔", value: "1秒" },
          { name: "応答なしとみなす時間", value: "10秒" },
        ]} />
      </Disclosure>
      <Disclosure id="sample-keep" title="保存" summary="13か月"><p>13か月を過ぎた値は、1分ごとの平均だけを残します。</p></Disclosure>
    </div>
  )
}
