// Muse Code（muse serve）のにせもの。Muse Session Protocol の形を短くしたもの
import readline from 'node:readline'

const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const note = (method, params) => write({ method, params })
let ready = false, session = 'muse-1', profile = '', mode = '', n = 0
const decisions = new Map()
const v7 = (x) => /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)

async function turn(turnId, text) {
  const say = (body) => {
    const itemId = `m${++n}`
    note('item/started', { sessionId: session, item: { itemId, kind: 'agentMessage', status: 'inProgress', revision: 1, turnId, text: '' } })
    for (const x of body.match(/[^]{1,3}/g)) note('item/delta', { sessionId: session, itemId, delta: x })
    note('item/completed', { sessionId: session, item: { itemId, kind: 'agentMessage', status: 'completed', revision: 2, turnId, text: body } })
  }
  const ask = (subject, choices) => new Promise((resolve) => {
    const approvalId = `a${++n}`
    decisions.set(approvalId, resolve)
    note('approval/requested', { sessionId: session, approvalId, itemId: `t${n}`, turnId, toolName: subject.toolName ?? 'shell', rawArgs: JSON.stringify({ command: subject.command }), subject, currentRequirementId: { approvalId, sourceIndex: 0 }, availableChoices: choices, judgeEscalated: false, protectedWrite: false })
  })
  const choices = [
    { choiceId: 'allow_once', decision: 'allow', scope: 'once', label: 'Allow once' },
    { choiceId: 'allow_session', decision: 'allow', scope: 'session', label: 'Allow for this session' },
    { choiceId: 'allow_always', decision: 'allow', scope: 'localPersistent', label: 'Always allow in this workspace' },
    { choiceId: 'reject', decision: 'reject', scope: 'once', label: 'Reject' },
  ]
  if (text.includes('進捗サンプル')) {
    const items = ['調査', '実装', '取りやめ', '確認'].map((text, i) => ({ text, status: ['completed', 'inProgress', 'cancelled', 'pending'][i] }))
    note('session/todoListChanged', { sessionId: session, revision: 1, items })
    if (text.includes('保留')) return
    say('完了')
  } else if (text.includes('様子')) say(`profile=${profile} mode=${mode}`)
  else if (text.includes('コマンド')) {
    // 「コマンド: 文面」で、動かすコマンドを選べる
    const line = text.split('コマンド: ')[1]?.trim() || 'rm -rf x'
    note('item/started', { sessionId: session, item: { itemId: 't1', kind: 'toolCall', status: 'inProgress', revision: 1, turnId, tool: 'shell', args: { command: line } } })
    const picked = await ask({ kind: 'shell', command: line }, choices)
    note('item/completed', { sessionId: session, item: { itemId: 't1', kind: 'toolCall', status: picked === 'reject' ? 'declined' : 'completed', revision: 2, turnId, tool: 'shell', visibleOutput: picked === 'reject' ? '' : 'ok' } })
    say(picked)
  } else if (text.includes('書き込んで')) {
    const picked = await ask({ kind: 'fileAccess', access: 'write', path: 'x.txt', toolName: 'write_file' }, choices)
    say(picked)
  } else if (text.includes('会話中だけ')) {
    // 1回だけの許可が無い確認
    const picked = await ask({ kind: 'shell', command: 'ls' }, choices.filter((x) => x.scope !== 'once' || x.decision === 'reject'))
    say(String(picked))
  } else if (text.includes('断れない')) {
    const picked = await ask({ kind: 'shell', command: 'ls' }, [choices[0]])
    say(String(picked))
  } else if (text.includes('ログインなし')) return note('turn/completed', { sessionId: session, turnId, terminal: 'failed', error: { message: 'No credentials: sign in with muse' } })
  else if (text.includes('終わらない')) return
  else say('はい')
  note('turn/completed', { sessionId: session, turnId, terminal: 'completed', finishReason: 'stop' })
}

const turns = new Map()
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  const reply = (result) => write({ id, result })
  const fail = (code, message) => write({ id, error: { code, message } })
  if (method === 'initialize') return reply({ serverInfo: { name: 'muse', version: '1.5' }, schema: { fingerprint: 'x' }, experimentalApi: !!params.capabilities?.experimentalApi, grantedCapabilities: [] })
  if (method === 'initialized') return void (ready = true)
  if (!ready) return fail(-32600, 'not initialized')
  if (params?.commandId !== undefined && !v7(params.commandId)) return fail(-32602, 'commandId must be UUIDv7')
  if (method === 'permissionProfile/list') return reply({ profiles: [{ profileId: 'ask', label: 'Ask me' }, { profileId: 'auto-review', label: 'Auto-review' }, { profileId: 'unrestricted', label: 'Unrestricted' }, { profileId: 'read-only', label: 'Read-only' }] })
  if (method === 'model/list') return reply({ models: [{ modelId: 'muse-spark-1.2', displayLabel: 'Muse Spark 1.2', isDefault: true, isActive: false, reasoningEffortVariants: ['low', 'medium', 'high'], defaultReasoningEffort: 'high', contextLimit: null, cost: null, description: null, outputLimit: null, profileId: null, providerId: 'meta', releaseDate: null }] })
  if (method === 'account/read') return reply({ kind: process.env.FAKE_MUSE_ACCOUNT ?? 'browserSession', displayLabel: 'someone' })
  if (method === 'session/start') {
    if (params.config?.mcpServers && process.env.FAKE_MUSE_NO_MCP) return fail(-32602, 'bad config')
    profile = params.permissionProfile; mode = params.approvalMode
    return reply({ session: { sessionId: session } })
  }
  if (method === 'session/resume') { profile = params.permissionProfile; session = params.sessionId; return reply({ session: { sessionId: session } }) }
  if (method === 'session/setApprovalMode') { mode = params.mode; return reply({}) }
  if (method === 'turn/start') {
    const turnId = `turn-${++n}`
    reply({ status: 'accepted', turnId })
    turns.set(turnId, true)
    // Orioが続きの会話の先頭に付けるルールの念押しは、依頼の中身として読まない
    return void turn(turnId, params.input.at(-1).text.replace(/^［念押し］[^\n]*\n\n/, ''))
  }
  if (method === 'turn/cancel') { reply({}); return note('turn/completed', { sessionId: session, turnId: params.turnId, terminal: 'cancelled' }) }
  if (method === 'approval/decide') {
    if (!params.requirementId || params.requirementId.approvalId !== params.approvalId) return fail(-32053, 'stale')
    reply({ terminal: true })
    return decisions.get(params.approvalId)?.(params.choiceId)
  }
  fail(-32601, `unknown ${method}`)
}).on('close', () => process.exit())
