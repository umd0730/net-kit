import { Button } from "@ui/button"
import { Banner } from "@ui/message"

export default function BannerSample() {
  return (
    <div className="w-full">
      <Banner tone="danger" action={<Button>再接続</Button>}>第2プレスとの通信が14:02から切れています。</Banner>
      <Banner tone="warning" action={<Button>変更を確認</Button>}>保存していない変更が3件あります。</Banner>
      <Banner>2026/12/28〜2027/01/04は棚卸しのため、在庫数を編集できません。</Banner>
    </div>
  )
}
