import type { Commit } from '../shared.ts'

/** まだコミットしていない変更を表す、仮の番号 */
export const WORKING = '*'

/** 1行の中の線。top は上端から丸まで、bottom は丸から下端まで、full は通り抜け */
export interface Edge { part: 'top' | 'bottom' | 'full'; from: number; to: number; color: number }
/** color が負なら、まだコミットしていない変更の線 */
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
    const color = hash === WORKING ? -1 : fresh || lanes[at]!.color < 0 ? colors++ : lanes[at]!.color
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

export interface TreeNode<T> { name: string; file?: T; children: TreeNode<T>[] }

/** ファイルをフォルダーごとにまとめる。中身がフォルダー1つだけのフォルダーは、1行につなげる */
export function tree<T extends { path: string }>(files: T[]): TreeNode<T>[] {
  const root: TreeNode<T> = { name: '', children: [] }
  for (const file of files) {
    const parts = file.path.split('/')
    let node = root
    for (const name of parts.slice(0, -1)) {
      let next = node.children.find((x) => !x.file && x.name === name)
      if (!next) node.children.push((next = { name, children: [] }))
      node = next
    }
    node.children.push({ name: parts.at(-1)!, file, children: [] })
  }
  const tidy = (nodes: TreeNode<T>[]): TreeNode<T>[] => nodes.map((node) => {
    let { name, children } = node
    while (!node.file && children.length === 1 && !children[0]!.file) { name += ` / ${children[0]!.name}`; children = children[0]!.children }
    return { ...node, name, children: tidy(children) }
  }).sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name, 'ja', { numeric: true }))
  return tidy(root.children)
}
