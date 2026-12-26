import type { DrawEngine } from '../shared.ts'

type Names = [comfy: string, webui: string, ...aliases: string[]]

const SAMPLERS: Names[] = [
  ['euler', 'Euler', 'k_euler'],
  ['euler_ancestral', 'Euler a', 'k_euler_a', 'k_euler_ancestral'],
  ['heun', 'Heun', 'k_heun'],
  ['lms', 'LMS', 'k_lms'],
  ['dpm_2', 'DPM2', 'k_dpm_2'],
  ['dpm_2_ancestral', 'DPM2 a', 'k_dpm_2_a'],
  ['dpm_fast', 'DPM fast', 'k_dpm_fast'],
  ['dpm_adaptive', 'DPM adaptive', 'k_dpm_ad'],
  ['dpmpp_2s_ancestral', 'DPM++ 2S a', 'k_dpmpp_2s_a'],
  ['dpmpp_2m', 'DPM++ 2M', 'k_dpmpp_2m'],
  ['dpmpp_sde', 'DPM++ SDE', 'k_dpmpp_sde'],
  ['dpmpp_2m_sde', 'DPM++ 2M SDE', 'k_dpmpp_2m_sde'],
  ['dpmpp_2m_sde_heun', 'DPM++ 2M SDE Heun', 'k_dpmpp_2m_sde_heun'],
  ['dpmpp_3m_sde', 'DPM++ 3M SDE', 'k_dpmpp_3m_sde'],
  ['ddim', 'DDIM'],
  ['uni_pc', 'UniPC'],
  ['lcm', 'LCM', 'k_lcm'],
  ['', 'DDIM CFG++', 'ddim_cfgpp'],
  ['', 'PLMS'],
  ['', 'Restart'],
]

const SCHEDULERS: Names[] = [
  ['normal', 'Normal'],
  ['simple', 'Simple'],
  ['sgm_uniform', 'SGM Uniform'],
  ['karras', 'Karras'],
  ['exponential', 'Exponential'],
  ['ddim_uniform', 'DDIM'],
  ['beta', 'Beta'],
  ['kl_optimal', 'KL Optimal'],
  ['', 'Automatic', 'auto'],
  ['', 'Uniform'],
  ['', 'Polyexponential'],
  ['', 'Align Your Steps'],
]

const nameKey = (text: string) => text.toLowerCase().replace(/[\s_-]+/g, '').replace(/\+\+/g, 'pp')

function convert(names: Names[], engine: DrawEngine, value: string): string {
  const key = nameKey(value)
  const pair = names.find((names) => names.some((name) => name && nameKey(name) === key))
  return pair?.[engine === 'comfy' ? 0 : 1] || value.trim()
}

export const samplerName = (engine: DrawEngine, value: string) => convert(SAMPLERS, engine, value)
export const schedulerName = (engine: DrawEngine, value: string) => convert(SCHEDULERS, engine, value)
