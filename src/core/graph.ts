import type { Commit } from '../shared.ts'

/** 1行の中の線。top は上端から丸まで、bottom は丸から下端まで、full は通り抜け */
export interface Edge { part: 'top' | 'bottom' | 'full'; from: number; to: number; color: number }
export interface GraphRow {
  at: number; color: number; edges: Edge[]
  /** この行の下へ続く線 */
  after: { at: number; color: number }[]
}

/** 新しい順（子が必ず親より前）のコミットに、枝分かれの線の位置を割り当てる */
export function layout(commits: Pick<Commit, 'hash' | 'parents'>[]): GraphRow[] {
  // 各列が、次にどのコミットへつながるか
  const lanes: ({ next: string; color: number } | null)[] = []
  let colors = 0
  const free = () => { const at = lanes.indexOf(null); return at < 0 ? lanes.length : at }
  return commits.map(({ hash, parents }) => {
    const edges: Edge[] = []
    let at = lanes.findIndex((x) => x?.next === hash)
    const fresh = at < 0
    if (fresh) at = free()
    const color = fresh ? colors++ : lanes[at]!.color
    lanes.forEach((lane, i) => {
      if (!lane) return
      if (lane.next !== hash) { edges.push({ part: 'full', from: i, to: i, color: lane.color }); return }
      edges.push({ part: 'top', from: i, to: at, color: lane.color })
      lanes[i] = null
    })
    lanes[at] = null
    parents.forEach((parent, i) => {
      let to = i === 0 ? at : lanes.findIndex((x) => x?.next === parent)
      if (to < 0) to = free()
      const lane = (lanes[to] ??= { next: parent, color: i === 0 ? color : colors++ })
      edges.push({ part: 'bottom', from: at, to, color: lane.color })
    })
    while (lanes.length && !lanes.at(-1)) lanes.pop()
    return { at, color, edges, after: lanes.flatMap((x, i) => (x ? [{ at: i, color: x.color }] : [])) }
  })
}
