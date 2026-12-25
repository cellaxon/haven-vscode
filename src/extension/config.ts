// `haven.*` 설정 읽기. 기본값은 package.json의 contributes.configuration과 같아야 한다
// (test/manifest.test.ts가 확인한다).

import * as vscode from 'vscode'
import { resolveLocale, type Locale } from '../shared/i18n'
import type { Palette } from '../shared/model'
import type { Settings } from '../shared/protocol'

export const SECTION = 'haven'

export interface Config {
  wslcPath: string
  session: string
  refreshSeconds: number
  groupLabels: string[]
  groupByDefault: boolean
  palette: Palette
  language: 'auto' | Locale
  notifyUnhealthy: boolean
  notifyUnexpectedExit: boolean
  shell: string
  logTail: number
  revealEnv: boolean
  /** Docker Engine을 함께 볼 WSL 배포판 */
  dockerEngines: string[]
}

export function readConfig(): Config {
  const c = vscode.workspace.getConfiguration(SECTION)
  const labels = c.get<string[]>('groupLabels', ['com.docker.compose.project'])
  const language = c.get<string>('language', 'auto')
  return {
    wslcPath: c.get<string>('wslcPath', '').trim(),
    session: c.get<string>('session', '').trim(),
    refreshSeconds: Math.min(300, Math.max(2, c.get<number>('refreshInterval', 5))),
    groupLabels: Array.isArray(labels) ? labels.map((l) => String(l).trim()).filter(Boolean) : [],
    groupByDefault: c.get<boolean>('groupByDefault', true),
    // 기본은 VS Code 테마를 따른다(편집기·탐색기 옆에서 어울리게). Haven 색은 고른 경우에만.
    palette: c.get<string>('appearance.palette', 'vscode') === 'haven' ? 'haven' : 'vscode',
    language: language === 'ko' || language === 'en' ? language : 'auto',
    notifyUnhealthy: c.get<boolean>('notifications.unhealthy', true),
    notifyUnexpectedExit: c.get<boolean>('notifications.unexpectedExit', true),
    shell: c.get<string>('terminal.shell', '/bin/sh').trim() || '/bin/sh',
    logTail: Math.min(100_000, Math.max(10, c.get<number>('logs.tail', 500))),
    revealEnv: c.get<boolean>('details.revealEnvironment', false),
    dockerEngines: (c.get<string[]>('dockerEngines', []) ?? []).map((d) => String(d).trim()).filter(Boolean),
  }
}

export function effectiveLocale(config: Config): Locale {
  return resolveLocale(config.language, vscode.env.language)
}

export function webviewSettings(config: Config): Settings {
  return {
    locale: effectiveLocale(config),
    palette: config.palette,
    groupLabels: config.groupLabels,
    groupByDefault: config.groupByDefault,
  }
}
