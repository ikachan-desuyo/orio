// Geminiの公式ツール（agy acp）のにせもの。実際のやり取りを短くしたもの
import path from 'node:path'
import readline from 'node:readline'

const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const answers = new Map()
let prompt = 0, step = 0, session = 's1', next = 0, mode = ''
const tell = (update) => write({ method: 'session/update', params: { sessionId: session, update } })
const say = (text) => { const messageId = `step-${++step}`; for (const x of text.match(/[^]{1,3}/g)) tell({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: x }, messageId }) }
const end = (stopReason = 'end_turn') => write({ id: prompt, result: { stopReason } })
const file = (name) => ({ rawInput: { Path: path.resolve(name) }, locations: [{ path: `/${path.resolve(name)}` }] })

/** Orioが続きの会話の先頭に付けるルールの念押しは、依頼の中身として読まない。「念押しは」と聞かれたら返す */
let reminded = ''
const unremind = (text) => { const found = /^(［念押し］[^\n]*)\n\n/.exec(text); reminded = found?.[1] ?? ''; return found ? text.slice(found[0].length) : text }

async function answer(text) {
  if (text.includes('念押しは')) say(reminded || 'なし')
  else if (text.includes('進め方は')) say(mode || 'なし')
  else if (text.includes('進捗サンプル')) {
    const entries = ['調査', '実装', '確認'].map((content, i) => ({ content, status: ['completed', 'in_progress', 'pending'][i] }))
    tell({ sessionUpdate: 'plan', entries })
    if (text.includes('保留')) return
    if (text.includes('空にする')) tell({ sessionUpdate: 'plan', entries: [] })
    say('完了')
  } else if (text.includes('教えて')) {
    tell({ sessionUpdate: 'tool_call', toolCallId: 'r', name: 'read_file', kind: 'read', status: 'in_progress', title: 'File a.txt', ...file('a.txt') })
    tell({ sessionUpdate: 'tool_call_update', toolCallId: 'r', kind: 'read', status: 'completed', rawOutput: 'hello' })
    say('答え')
  } else if (text.includes('いつもだけ')) {
    // 1回だけの許可が無く、許すといつまでも残る選択肢しかない確認
    const call = { toolCallId: `a${++step}`, name: 'run_command', kind: 'execute', title: 'ls', rawInput: { CommandLine: 'ls' } }
    tell({ sessionUpdate: 'tool_call', status: 'pending', ...call })
    const id = String(++next)
    const { outcome } = await new Promise((resolve) => { answers.set(id, resolve); write({ id, method: 'session/request_permission', params: { sessionId: session, toolCall: call, options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'deny', kind: 'reject_once' }] } }) })
    say(String(outcome.optionId ?? outcome.outcome))
  } else if (text.includes('選択肢なし')) {
    const call = { toolCallId: `n${++step}`, name: 'run_command', kind: 'execute', title: 'ls', rawInput: { CommandLine: 'ls' } }
    const id = String(++next)
    const { outcome } = await new Promise((resolve) => { answers.set(id, resolve); write({ id, method: 'session/request_permission', params: { sessionId: session, toolCall: call, options: [{ optionId: 'deny', kind: 'reject_once' }] } }) })
    say(String(outcome.optionId ?? outcome.outcome))
  } else if (text.includes('コマンド')) {
    // 「コマンド: 文面 @ 場所」で、動かすコマンドと場所を選べる
    const [line = 'rm -rf x', cwd] = (text.split('コマンド: ')[1] ?? '').split(' @ ').map((x) => x.trim()).filter(Boolean)
    const call = { toolCallId: `c${++step}`, name: 'run_command', kind: 'execute', title: line, rawInput: { CommandLine: line, ...(cwd && { Cwd: cwd }) } }
    tell({ sessionUpdate: 'tool_call', status: 'pending', ...call })
    const id = String(++next)
    const { outcome } = await new Promise((resolve) => { answers.set(id, resolve); write({ id, method: 'session/request_permission', params: { sessionId: session, toolCall: call, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } }) })
    tell({ sessionUpdate: 'tool_call_update', ...call, ...(outcome.optionId === 'allow' ? { status: 'completed', rawOutput: 'ok' } : { status: 'failed', rawOutput: 'user denied permission to run command' }) })
    say(outcome.optionId)
  } else if (text.includes('作業場所')) say(process.argv.slice(2).join(' ') || 'なし')
  else if (text.includes('編集して:')) {
    const name = text.split('編集して: ')[1].trim()
    const call = { toolCallId: `e${++step}`, name: 'write_file', kind: 'edit', title: `File ${name}`, ...file(name) }
    tell({ sessionUpdate: 'tool_call', status: 'pending', ...call })
    const id = String(++next)
    const { outcome } = await new Promise((resolve) => { answers.set(id, resolve); write({ id, method: 'session/request_permission', params: { sessionId: session, toolCall: call, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } }) })
    tell({ sessionUpdate: 'tool_call_update', ...call, status: outcome.optionId === 'allow' ? 'completed' : 'failed' })
    say(outcome.optionId)
  } else if (text.includes('検索して:')) {
    const place = text.split('検索して: ')[1].trim()
    const call = { toolCallId: `g${++step}`, name: 'grep_search', kind: 'search', title: 'Search', ...(place === '不明' ? { rawInput: { Query: 'x' } } : file(place)) }
    tell({ sessionUpdate: 'tool_call', status: 'pending', ...call })
    const id = String(++next)
    const { outcome } = await new Promise((resolve) => { answers.set(id, resolve); write({ id, method: 'session/request_permission', params: { sessionId: session, toolCall: call, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } }) })
    tell({ sessionUpdate: 'tool_call_update', ...call, status: outcome.optionId === 'allow' ? 'completed' : 'failed' })
    say(outcome.optionId)
  } else if (text.includes('思考して')) {
    for (const x of ['まず', 'a.txt を', '読む']) tell({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: x } })
    tell({ sessionUpdate: 'tool_call', toolCallId: 'r', name: 'read_file', kind: 'read', status: 'completed', title: 'File a.txt', ...file('a.txt') })
    tell({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '次に答える' } })
    say('答え')
  } else if (text.includes('考えたまま')) tell({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '途中' } })
  else if (text.includes('終わらない')) return tell({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '…' } })
  else say('はい')
  end()
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (!method) return answers.get(id)?.(result)
  if (method === 'session/cancel') return end('cancelled')
  if (method === 'session/prompt') { prompt = id; return void answer(unremind(params.prompt.at(-1).text)) }
  if (method === 'session/resume') { session = params.sessionId; say('前の会話') }
  if (method === 'session/set_mode') mode = params.modeId
  write({ id, result: method === 'session/new' ? { sessionId: session } : {} })
}).on('close', () => process.exit())
