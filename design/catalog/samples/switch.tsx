import { useState } from "react"
import { Switch } from "@ui/choice"

export default function SwitchSample() {
  const [mail, setMail] = useState(true)
  const [remote, setRemote] = useState(false)
  const [waiting, setWaiting] = useState(false)
  // 装置の応答を待つ間は loading にし、結果が返ってから値を変える
  const changeRemote = (v: boolean) => { setWaiting(true); setTimeout(() => { setWaiting(false); setRemote(v) }, 1200) }
  return (
    <div className="w-pane divide-y divide-border">
      <Switch label="通信断をメールで知らせる" checked={mail} onChange={setMail} />
      <Switch label="遠隔からの起動を許可" checked={remote} loading={waiting} onChange={changeRemote} />
      <Switch label="保守の契約が必要な機能" checked={false} onChange={() => {}} disabled />
    </div>
  )
}
