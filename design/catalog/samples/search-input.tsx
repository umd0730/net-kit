import { useState } from "react"
import { SearchInput } from "@ui/input"

export default function SearchInputSample() {
  const [query, setQuery] = useState("第2工場")
  return <SearchInput label="設備名で絞り込む" value={query} onChange={setQuery} />
}
