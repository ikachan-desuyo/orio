// GitHub Copilot CLI（copilot --acp --stdio）のにせもの。公式の決まり（ACP）の形を短くしたもの
import path from 'node:path'
import readline from 'node:readline'

const argv = process.argv.slice(2)
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const answers = new Map()
let prompt = 0, step = 0, next = 0, mode = 'agent', model = 'gpt-x'
const session = 'cop-1'
const tell = (update) => write({ method: 'session/update', params: { sessionId: session, update } })
const say = (text) => { for (const x of text.match(/[^]{1,3}/g)) tell({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: x } }) }
const end = (stopReason = 'end_turn') => write({ id: prompt, result: { stopReason } })
const opened = () => ({
  sessionId: session,
  modes: { currentModeId: mode, availableModes: [{ id: 'agent', name: 'Agent' }, { id: 'plan', name: 'Plan' }, { id: 'autopilot', name: 'Autopilot' }] },
  models: { currentModelId: model, availableModels: [{ modelId: 'gpt-x', name: 'GPT X' }, { modelId: 'claude-y', name: 'Claude Y' }] },
  configOptions: [{ id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'medium', options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }],
})
const ALL = [{ optionId: 'yes', kind: 'allow_once', name: 'Yes' }, { optionId: 'always', kind: 'allow_always', name: 'Always' }, { optionId: 'no', kind: 'reject_once', name: 'No' }]
const ask = (call, options = ALL) => new Promise((resolve) => {
  const id = String(++next)
  answers.set(id, resolve)
  write({ id, method: 'session/request_permission', params: { sessionId: session, toolCall: call, options } })
})

async function answer(text) {
  if (text.includes('進捗サンプル')) {
    const entries = ['調査', '実装', '確認'].map((content, i) => ({ content, status: ['completed', 'in_progress', 'pending'][i] }))
    tell({ sessionUpdate: 'plan', entries })
    if (text.includes('保留')) return
    say('完了')
  } else if (text.includes('様子')) say(`mode=${mode} model=${model} args=${argv.join(' ')}`)
  else if (text.includes('書き込んで')) {
    const call = { toolCallId: `w${++step}`, title: 'Edit x.txt', kind: 'edit', status: 'pending', locations: [{ path: path.resolve('x.txt') }], rawInput: { path: path.resolve('x.txt') }, content: [{ type: 'diff', path: path.resolve('x.txt'), oldText: 'a', newText: 'b' }] }
    tell({ sessionUpdate: 'tool_call', ...call })
    const { outcome } = await ask(call)
    tell({ sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: outcome.optionId === 'yes' || outcome.optionId === 'always' ? 'completed' : 'failed', rawOutput: outcome.optionId === 'no' ? 'The user rejected this tool call' : 'ok' })
    say(String(outcome.optionId ?? outcome.outcome))
  } else if (text.includes('いつもだけ')) {
    // 1回だけの許可が無く、許すといつまでも残る選択肢しかない確認
    const { outcome } = await ask({ toolCallId: `a${++step}`, title: 'ls', kind: 'execute', status: 'pending', rawInput: { command: 'ls' } }, ALL.filter((x) => x.kind !== 'allow_once'))
    say(String(outcome.optionId ?? outcome.outcome))
  } else if (text.includes('コマンド')) {
    // 「コマンド: 文面」で、動かすコマンドを選べる
    const line = text.split('コマンド: ')[1]?.trim() || 'rm -rf x'
    const call = { toolCallId: `c${++step}`, title: line, kind: 'execute', status: 'pending', rawInput: { command: line } }
    tell({ sessionUpdate: 'tool_call', ...call })
    const { outcome } = await ask(call)
    tell({ sessionUpdate: 'tool_call_update', toolCallId: call.toolCallId, status: outcome.optionId === 'yes' ? 'completed' : 'failed' })
    say(String(outcome.optionId ?? outcome.outcome))
  } else if (text.includes('終わらない')) return tell({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '…' } })
  else say('はい')
  end()
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (!method) return answers.get(id)?.(result)
  if (method === 'session/cancel') return end('cancelled')
  if (method === 'session/prompt') { prompt = id; return void answer(params.prompt.at(-1).text.replace(/^［念押し］[^\n]*\n\n/, '')) }
  if (method === 'initialize') return write({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } }, authMethods: [{ id: 'copilot-login' }] } })
  if (method === 'session/new' && process.env.FAKE_SIGNED_OUT) return write({ id, error: { code: -32000, message: 'Authentication required' } })
  if (method === 'session/load') { say('前の会話'); return write({ id, result: opened() }) }
  if (method === 'session/set_mode') mode = params.modeId
  if (method === 'session/set_model') model = params.modelId
  write({ id, result: method === 'session/new' ? opened() : {} })
}).on('close', () => process.exit())
