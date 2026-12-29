// codex app-server のまねをする。依頼文の言葉で動きを変える
import readline from 'node:readline'
const out = (x) => process.stdout.write(JSON.stringify(x) + '\n')
let approval = null
let stubborn = false
const sandboxes = []
let desk = null
const picks = []
let instructions = ''
let commandApprovals = [], commandDecisions = []
function requestCommandApproval() {
  const itemId = `cmd-${commandDecisions.length}`
  const request = commandApprovals.shift()
  if (!request) return say(JSON.stringify(commandDecisions))
  out({ id: itemId, method: 'item/commandExecution/requestApproval', params: { threadId: 't1', turnId: 'u1', itemId, ...request } })
}
/** 「道具:名前 {引数}」と書かれていたら、Orioの受け口を本当に呼ぶ */
async function useDesk(text) {
  const replies = []
  for (const [, name, input] of text.matchAll(/道具:(\w+) (\{.*?\})(?= 道具:|$)/gm)) {
    const response = await fetch(desk.url, { method: 'POST', headers: { ...desk.http_headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: JSON.parse(input) } }) })
    const { result } = JSON.parse(/^data: (.*)$/m.exec(await response.text())[1])
    replies.push(result.content[0].text)
  }
  say(replies.join('\n'))
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (typeof id === 'string' && id.startsWith('cmd-') && result) {
    commandDecisions.push(result.decision)
    return requestCommandApproval()
  }
  if (method === 'initialize') out({ id, result: {} })
  if (method === 'model/list') out({ id, result: { data: [{ model: 'm1', displayName: 'M1', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }, { model: 'm2', displayName: 'M2', isDefault: false, defaultReasoningEffort: 'high', supportedReasoningEfforts: [] }, { model: 'm3', hidden: true, supportedReasoningEfforts: [] }], nextCursor: null } })
  if (method === 'config/read') out({ id, result: { config: process.env.FAKE_CODEX_SUMMARY ? { model_reasoning_summary: process.env.FAKE_CODEX_SUMMARY } : {} } })
  if (method === 'account/rateLimits/read') out({ id, result: { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1000 }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: null } } } })
  if (method === 'thread/start' || method === 'thread/resume') { desk = params.config?.['mcp_servers.orio'] ?? null; instructions = params.developerInstructions ?? '' }
  if (method === 'thread/start') out({ id, result: { thread: { id: 't1' } } })
  if (method === 'thread/resume') out({ id, result: { thread: { id: params.threadId } } })
  if (method === 'turn/interrupt' && !stubborn) { out({ id, result: {} }); end('interrupted') }
  if (method === 'turn/start') {
    sandboxes.push(params.sandboxPolicy.type)
    const text = params.input[0].text
    picks.push(`${params.model ?? '-'}/${params.effort ?? '-'}`)
    if (text.includes('応じない') || text.includes('返事なし')) {
      stubborn = true
      out({ method: 'warning', params: { threadId: 't1', message: `pid ${process.pid}` } })
      if (text.includes('返事なし')) return
    }
    out({ id, result: { turn: { id: 'u1' } } })
    if (stubborn) return
    if (text.includes('モデルは')) return say(picks.join(' '))
    if (text.includes('指示は')) return say(instructions)
    // 送信サイズの上限を超えたときは、本文がHTMLのまま返ることがある
    if (text.includes('大きすぎ')) return out({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status: 'failed', items: [], error: { message: 'unexpected status 413 Payload Too Large: <html><head><title>413 Request Entity Too Large</title></head><body>nginx</body></html>' } } } })
    // 頼まれるたびに、頼み返し続ける
    if (text.includes('頼み合い')) return void useDesk(`道具:send_to_task ${JSON.stringify({ task: /番号 (\w{8})/.exec(text)[1], message: '頼み合い' })}`)
    if (text.includes('要約は')) return say(params.summary ?? 'なし')
    if (text.includes('判定は'))return say(params.approvalsReviewer ?? 'なし')
    if (text.startsWith('コマンド確認: ')) {
      commandApprovals = JSON.parse(text.slice('コマンド確認: '.length))
      commandDecisions = []
      return requestCommandApproval()
    }
    if (text.includes('道具:')) return void useDesk(text)
    if (text.includes('落ちて')) process.exit(3)
    if (text.includes('進捗サンプル')) {
      const plan = ['調査', '実装', '確認'].map((step, i) => ({ step, status: ['completed', 'inProgress', 'pending'][i] }))
      const report = (plan, turnId = 'u1') => out({ method: 'turn/plan/updated', params: { threadId: 't1', turnId, plan } })
      out({ method: 'turn/started', params: { threadId: 't1', turn: { id: 'u1' } } })
      report(plan)
      report([], 'old-turn')
      if (text.includes('保留')) return
      if (text.includes('空にする')) report([])
      return say('完了')
    }
    if (text.includes('待って')) return
    if (text.includes('images')) return say(`${params.input.filter((x) => x.type === 'localImage').length}枚`)
    if (text.includes('思考して')) {
      const note = (method, params) => out({ method, params: { threadId: 't1', turnId: 'u1', ...params } })
      note('item/started', { item: { type: 'reasoning', id: 'r1', summary: [], content: [] } })
      for (const [summaryIndex, delta] of [[0, '**計画**'], [0, 'を立てる'], [1, '確かめる']]) note('item/reasoning/summaryTextDelta', { itemId: 'r1', delta, summaryIndex })
      note('item/reasoning/textDelta', { itemId: 'r1', delta: '生の思考', contentIndex: 0 })
      note('item/completed', { item: { type: 'reasoning', id: 'r1', summary: ['**計画**を立てる', '確かめる'], content: [] } })
      // 要約の無い思考は、中身なしで時間だけ測る
      note('item/started', { item: { type: 'reasoning', id: 'r2', summary: [], content: [] } })
      note('item/completed', { item: { type: 'reasoning', id: 'r2', summary: [], content: [] } })
      return say('答え')
    }
    if (text.includes('書ける場所')) return say(JSON.stringify(params.sandboxPolicy.writableRoots ?? null))
    if (text.includes('変更を確認')) {
      const file = text.split('変更を確認 ')[1].trim()
      out({ method: 'item/started', params: { threadId: 't1', turnId: 'u1', item: { type: 'fileChange', id: 'f1', status: 'inProgress', changes: [{ path: file, kind: { type: file.endsWith('消す') ? 'delete' : 'update' }, diff: '+x' }] } } })
      return out({ id: 'a2', method: 'item/fileChange/requestApproval', params: { threadId: 't1', turnId: 'u1', itemId: 'f1' } })
    }
    if (text.includes('質問して')) return out({ id: 'q1', method: 'item/tool/requestUserInput', params: { threadId: 't1', turnId: 'u1', questions: [{ id: 'q', header: '選ぶ', question: 'どれにしますか', options: [{ label: 'A', description: '' }] }] } })
    if (text.includes('権限を足して')) return out({ id: 'p1', method: 'item/permissions/requestApproval', params: { threadId: 't1', turnId: 'u1', permissions: { fileSystem: { write: [params.cwd] } } } })
    if (text.includes('拡張の確認')) return out({ id: 'e1', method: 'mcpServer/elicitation/request', params: { threadId: 't1', serverName: 'other', message: '進めますか', ...(text.includes('URL') && { mode: 'url', url: 'https://example.test' }) } })
    if (text.includes('知らない問い合わせ')) return out({ id: 'x1', method: 'item/unknown/requestApproval', params: { threadId: 't1', turnId: 'u1' } })
    if (text.includes('確認して')) { approval = 'a1'; return out({ id: 'a1', method: 'item/commandExecution/requestApproval', params: { threadId: 't1', turnId: 'u1', itemId: 'c1', command: 'del C:\\other\\x.txt', cwd: params.cwd } }) }
    say('実行しました ' + sandboxes.join(','))
  }
  if (id === 'a1' && result) say('判断 ' + result.decision)
  if (id === 'a2' && result) say('変更 ' + result.decision)
  if (id === 'p1' && result) say('権限 ' + (result.scope ?? 'なし'))
  if (id === 'e1' && result) say('拡張 ' + result.action)
  if (id === 'x1') say('未対応 ' + (result ? 'ok' : 'error'))
  if (id === 'q1' && result) say('答え ' + JSON.stringify(result.answers))
})
function end(status = 'completed') { out({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status, items: [] } } }) }
// Veniceにつないでいるときだけ、使った量を知らせる。先に、前の回までの合計を送る
let used = 5000
function spend() {
  if (!process.env.VENICE_API_KEY) return
  const send = (turnId, last) => out({ method: 'thread/tokenUsage/updated', params: { threadId: 't1', turnId, tokenUsage: { total: { inputTokens: used, cachedInputTokens: 0, outputTokens: 0 }, last: { inputTokens: last, cachedInputTokens: 0, outputTokens: 0 } } } })
  send('old', 5000)
  used += 1000
  send('u1', 1000)
}
function say(text) {
  spend()
  for (const delta of text.match(/[\s\S]{1,3}/g)) out({ method: 'item/agentMessage/delta', params: { threadId: 't1', turnId: 'u1', itemId: 'm1', delta } })
  out({ method: 'item/completed', params: { threadId: 't1', turnId: 'u1', item: { type: 'agentMessage', id: 'm1', text } } })
  end()
}
