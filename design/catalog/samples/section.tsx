import { Section } from "@ui/layout/page"
import { Button } from "@ui/button"
import { Details } from "@ui/details"

export default function SectionSample() {
  return (
    <div className="flex w-dialog max-w-full flex-col gap-6">
      <Section title="仕様" actions={<Button variant="quiet">編集</Button>}>
        <Details items={[{ name: "型式", value: "LGX25-2R-640" }, { name: "材質", value: "S50C" }]} />
      </Section>
      <Section title="納入">
        <Details items={[{ name: "手配先", value: "東和機工" }, { name: "納期", value: "2027/01/22" }]} />
      </Section>
    </div>
  )
}
