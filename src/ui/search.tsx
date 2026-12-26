import { useEffect, useMemo, useState } from 'preact/hooks'
import type { SearchHit, SearchResult } from '../shared.ts'
import { hub } from './api.ts'

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** 開いているフォルダーの、すべてのファイルから文字を探す */
export function SearchPane({ folder, text, onText, onOpen }: { folder: string; text: string; onText(text: string): void; onOpen(path: string, line: number): void }) {
  const [result, setResult] = useState<{ text: string; value: SearchResult } | null>(null)
  useEffect(() => {
    if (!text.trim()) { setResult(null); return }
    let current = true
    const timer = setTimeout(() => {
      hub.search(folder, text).catch((e: Error): SearchResult => ({ hits: [], note: e.message })).then((value) => { if (current) setResult({ text, value }) })
    }, 350)
    return () => { current = false; clearTimeout(timer) }
  }, [folder, text])
  const groups = useMemo(() => {
    const all = new Map<string, SearchHit[]>()
    for (const hit of result?.value.hits ?? []) all.set(hit.path, [...(all.get(hit.path) ?? []), hit])
    return [...all]
  }, [result])
  const line = (hit: SearchHit) => {
    const size = result!.text.length
    return <>{hit.text.slice(0, hit.at)}<mark>{hit.text.slice(hit.at, hit.at + size)}</mark>{hit.text.slice(hit.at + size)}</>
  }
  return (
    <>
      <input id="search" class="find-all" type="search" aria-label="ファイルの中から探す" placeholder="ファイルの中から探す" value={text} onInput={(e) => onText(e.currentTarget.value)} />
      <div class="scroll">
        {result && <p class="hits">{result.value.hits.length ? `${groups.length}個のファイルに${result.value.hits.length}件` : !result.value.note && '見つかりません。'}{result.value.note && ` ${result.value.note}`}</p>}
        {groups.map(([path, hits]) => (
          <details key={path} open><summary title={path}><b>{nameOf(path)}</b><span>{path.slice(0, -nameOf(path).length - 1)}</span></summary>
            {hits.map((x) => <button key={x.line} class="hit" title={`${path}:${x.line}`} onClick={() => onOpen(path, x.line)}><small>{x.line}</small>{line(x)}</button>)}
          </details>
        ))}
      </div>
    </>
  )
}
