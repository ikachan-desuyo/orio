import { useState } from 'preact/hooks'
import { SERVICES, TRUST_KINDS, TRUST_REACH, type ServiceId, type TrustKind, type TrustSettings } from '../shared.ts'
import { hub, phone, shell } from './api.ts'

/** スマホで見せる、今選んでいる内容 */
function Chosen({ trust }: { trust: TrustSettings }) {
  const none = <p class="check"><small>選んでいません</small></p>
  return (
    <div class="trust">
      <fieldset><legend>{SKIP_ALL_LABEL}</legend><p class="check">{trust.skipAll ? 'オン' : 'オフ'}<small>{SKIP_ALL_HINT}</small></p></fieldset>
      <fieldset><legend>任せるAI</legend>{trust.services.map((x) => <p class="check" key={x}>{SERVICES[x].label}<small>{TRUST_REACH[x]}</small></p>)}{!trust.services.length && none}</fieldset>
      <fieldset><legend>任せる操作</legend>{trust.kinds.map((x) => <p class="check" key={x}>{TRUST_KINDS[x].label}<small>{TRUST_KINDS[x].hint}</small></p>)}{!trust.kinds.length && none}</fieldset>
      <fieldset><legend>任せるフォルダー（中の階層も含みます）</legend>{trust.current && <p class="check">開いている作業フォルダー</p>}{trust.folders.map((x) => <p class="check" key={x}><code>{x}</code></p>)}{!trust.current && !trust.folders.length && none}</fieldset>
      {trust.kinds.includes('commands') && <fieldset><legend>Claude Codeで確かめずに動かすコマンド</legend>{trust.claudeRules.map((x) => <p class="check" key={x}><code>{x}</code></p>)}{!trust.claudeRules.length && none}</fieldset>}
    </div>
  )
}

const SKIP_ALL_LABEL = 'Orioの操作確認をすべて省略する'
const SKIP_ALL_HINT = 'ほかの選択が空でも、すべてのAIとOrio自身の確認を、その都度「今回だけ許可」として確かめずに進めます。削除、ほかのフォルダーの操作、Orioの再起動、料金が発生する操作も含みます。履歴には「共通設定で許可」と残ります。AIやOSのサンドボックス、AIからの質問、タスクどうしのやり取りが30回続いたときの停止は、これまでどおりです。'

/** 開いている作業フォルダーでの普段の開発を、なるべく止めない組み合わせ */
const EASY: { services: ServiceId[]; kinds: TrustKind[] } = { services: Object.keys(SERVICES) as ServiceId[], kinds: ['read', 'edit', 'auto', 'dev', 'image', 'orio'] }

/** 確かめずに進めてよい範囲。広げるのはPCの前だけで、スマホからは解除だけができる */
export function TrustPanel({ trust, onError }: { trust: TrustSettings; onError(error: unknown): void }) {
  const [rules, setRules] = useState(trust.claudeRules.join('\n'))
  const on = trust.skipAll || (trust.services.length > 0 && trust.kinds.length > 0 && (trust.current || trust.folders.length > 0))
  const easy = trust.current && EASY.services.every((x) => trust.services.includes(x)) && EASY.kinds.every((x) => trust.kinds.includes(x))
  const set = (patch: Partial<TrustSettings>) => hub.setTrust(patch).catch(onError)
  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x])
  const addFolder = async () => {
    const folder = await shell.pickFolder().catch(onError)
    if (folder) await set({ folders: [...trust.folders, folder] })
  }
  return (
    <>
      <h3>任せる範囲</h3>
      <p class="lead">選んだAI、フォルダー、操作の種類だけを、毎回は確かめずに進めます。削除・移動、範囲の外、通信や外部への送信、料金がかかるもの、権限の追加、AIの設定ファイルへの書き込みは確かめます。ただし「自動判定」を選ぶと、料金がかかるものを除いて、これらも公式ツールのAIが決めます。「普段の開発コマンドとGit管理」を選ぶと、通常の git push・pull・fetch も任せられます。強制プッシュや、Codex・Veniceからの個別の通信許可要求は確かめます。ただし「{SKIP_ALL_LABEL}」をオンにすると、これらもすべて確かめずに進みます。この設定はユーザーが変更できます。</p>
      {phone ? (
        <><div class="size">{on ? <><span>有効になっています</span><button class="sub" onClick={() => hub.clearTrust().catch(onError)}>すべて解除</button></> : <span>使っていません</span>}</div>
          <p class="lead">スマホでは、見ることと、すべて解除することだけができます。変更はPCの設定で行います。</p>
          {trust.skipAll && <p class="lead"><b>{SKIP_ALL_LABEL}がオンです。</b>削除、ほかのフォルダーの操作、Orioの再起動、料金が発生する操作も、確かめずに進みます。「すべて解除」でオフにできます。</p>}
          <Chosen trust={trust} /></>
      ) : (
        <div class="trust">
          <fieldset><legend>すべてのAIに共通</legend>
            <label class="check"><input type="checkbox" checked={trust.skipAll} onChange={() => set({ skipAll: !trust.skipAll })} />{SKIP_ALL_LABEL}<small>{SKIP_ALL_HINT}</small></label>
          </fieldset>
          {!easy && <><div class="size"><button class="go" onClick={() => set({ services: [...new Set([...trust.services, ...EASY.services])], kinds: [...new Set([...trust.kinds, ...EASY.kinds])], current: true })}>確認を減らす（まとめて選ぶ）</button></div><p class="lead">すべてのAIを選び、開いている作業フォルダーで普段使う操作をまとめて任せます。</p></>}
          <fieldset><legend>任せるAI</legend>{EASY.services.map((x) => (
            <label class="check" key={x}><input type="checkbox" checked={trust.services.includes(x)} onChange={() => set({ services: toggle(trust.services, x) })} />{SERVICES[x].label}<small>{TRUST_REACH[x]}</small></label>
          ))}</fieldset>
          <fieldset><legend>任せる操作</legend>{(Object.keys(TRUST_KINDS) as TrustKind[]).map((x) => (
            <label class="check" key={x} title={TRUST_KINDS[x].hint}><input type="checkbox" checked={trust.kinds.includes(x)} onChange={() => set({ kinds: toggle(trust.kinds, x) })} />{TRUST_KINDS[x].label}<small>{TRUST_KINDS[x].hint}</small></label>
          ))}</fieldset>
          <fieldset><legend>任せるフォルダー（中の階層も含みます）</legend>
            <label class="check"><input type="checkbox" checked={trust.current} onChange={() => set({ current: !trust.current })} />開いている作業フォルダー</label>
            {trust.folders.map((x) => (
              <div class="row" key={x}><code>{x}</code><button class="link" onClick={() => set({ folders: trust.folders.filter((y) => y !== x) })}>外す</button></div>
            ))}
            <button class="sub" onClick={() => { void addFolder() }}>フォルダーを足す</button>
            <small>親のフォルダーを選ぶと、その中のすべてが範囲になります。ドライブ全体とホームフォルダーは選べません。</small>
          </fieldset>
          {trust.kinds.includes('commands') && <fieldset><legend>Claude Codeで確かめずに動かすコマンド（1行に1つ）</legend>
            <textarea aria-label="コマンドの規則" rows={3} placeholder={'Bash(npm run test:*)\nBash(npm run build)'} value={rules} onInput={(e) => setRules(e.currentTarget.value)} />
            <small>Claude Code の公式の規則の形です。コマンドの名前から書き、* は最後にだけ付けられます。</small>
            <button class="sub" onClick={() => set({ claudeRules: rules.split('\n').map((x) => x.trim()).filter(Boolean) })}>規則を保存</button>
          </fieldset>}
          <div class="size"><span>{on ? '有効です' : '使っていません'}</span>{on && <button class="sub" onClick={() => { setRules(''); hub.clearTrust().catch(onError) }}>すべて解除</button>}</div>
        </div>
      )}
    </>
  )
}
