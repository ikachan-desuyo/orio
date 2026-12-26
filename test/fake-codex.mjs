// codex app-server のまねをする。依頼文の言葉で動きを変える
import readline from 'node:readline'
const out = (x) => process.stdout.write(JSON.stringify(x) + '\n')
let approval = null
let stubborn = false
const sandboxes = []
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialize') out({ id, result: {} })
  if (method === 'thread/start') out({ id, result: { thread: { id: 't1' } } })
  if (method === 'thread/resume') out({ id, result: { thread: { id: params.threadId } } })
  if (method === 'turn/interrupt' && !stubborn) { out({ id, result: {} }); end('interrupted') }
  if (method === 'turn/start') {
    sandboxes.push(params.sandboxPolicy.type)
    const text = params.input[0].text
    if (text.includes('応じない') || text.includes('返事なし')) {
      stubborn = true
      out({ method: 'warning', params: { threadId: 't1', message: `pid ${process.pid}` } })
      if (text.includes('返事なし')) return
    }
    out({ id, result: { turn: { id: 'u1' } } })
    if (stubborn) return
    if (text.includes('落ちて')) process.exit(3)
    if (text.includes('待って')) return
    if (text.includes('images')) return say(`[[ANSWER]]\n${params.input.filter((x) => x.type === 'localImage').length}枚`)
    if (text.includes('段階です')) return say(text.includes('変えて') ? '[[PLAN]]\n計画の本文' : text.includes('印なし') ? 'ふつうの文' : '[[ANSWER]]\n答え')
    if (text.includes('確認して')) { approval = 'a1'; return out({ id: 'a1', method: 'item/commandExecution/requestApproval', params: { threadId: 't1', turnId: 'u1', itemId: 'c1', command: 'del C:\\other\\x.txt', cwd: params.cwd } }) }
    say('実行しました ' + sandboxes.join(','))
  }
  if (id === 'a1' && result) say('判断 ' + result.decision)
})
function end(status = 'completed') { out({ method: 'turn/completed', params: { threadId: 't1', turn: { id: 'u1', status, items: [] } } }) }
function say(text) {
  for (const delta of text.match(/[\s\S]{1,3}/g)) out({ method: 'item/agentMessage/delta', params: { threadId: 't1', turnId: 'u1', itemId: 'm1', delta } })
  out({ method: 'item/completed', params: { threadId: 't1', turnId: 'u1', item: { type: 'agentMessage', id: 'm1', text } } })
  end()
}
