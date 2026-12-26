import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** 標準の443番はほかのアプリがTailscale Serveで使っていることがあるので、分けて8443番にする */
export const HTTPS_PORT = 8443

function run(args: string[]): Promise<string> {
  const file = [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')].find((x) => fs.existsSync(x)) ?? 'tailscale'
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true, timeout: 20_000 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout)
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error('Tailscaleが見つかりません。'))
      reject(new Error(`Tailscaleの設定ができませんでした。${(stderr || stdout).trim()}`))
    })
  })
}

/** スマホから開く場所（https://PC名.….ts.net:8443） */
export async function publicOrigin(): Promise<string> {
  const status = JSON.parse(await run(['status', '--json']))
  const name = String(status.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase()
  if (status.BackendState !== 'Running' || !name) throw new Error('Tailscaleにつながっていません。Tailscaleを起動して、ログインしてください。')
  return `https://${name}:${HTTPS_PORT}`
}

/** 8443番の中継先。使われていなければ空 */
export async function currentTarget(): Promise<string> {
  const config = JSON.parse((await run(['serve', 'status', '--json'])) || '{}')
  if (!config.TCP?.[HTTPS_PORT]) return ''
  const web = Object.entries<any>(config.Web ?? {}).find(([name]) => name.endsWith(`:${HTTPS_PORT}`))
  return web?.[1]?.Handlers?.['/']?.Proxy ?? '別の設定'
}

export async function share(port: number) {
  const target = `http://127.0.0.1:${port}`
  const now = await currentTarget()
  if (now === target) return
  if (now) throw new Error(`Tailscaleの${HTTPS_PORT}番は、すでに別の用途（${now}）に使われています。`)
  await run(['serve', '--bg', `--https=${HTTPS_PORT}`, target])
}

export async function unshare(port: number) {
  // 自分が作った中継だけを外す
  if ((await currentTarget()) === `http://127.0.0.1:${port}`) await run(['serve', `--https=${HTTPS_PORT}`, 'off'])
}
