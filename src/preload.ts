import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from './bridge.ts'

const bridge: Bridge = {
  invoke: (target, method, args) => ipcRenderer.invoke('orio', target, method, args),
  onEvent: (listener) => { ipcRenderer.on('event', (_, event) => listener(event)) },
  onOpenFolder: (listener) => { ipcRenderer.on('openFolder', (_, folder) => listener(folder)) },
  onTerminal: (listener) => {
    const handler = (_: unknown, id: string, data: string | null) => listener(id, data)
    ipcRenderer.on('terminal', handler)
    return () => { ipcRenderer.off('terminal', handler) }
  },
  pathOf: (file) => webUtils.getPathForFile(file),
}
contextBridge.exposeInMainWorld('orio', bridge)
