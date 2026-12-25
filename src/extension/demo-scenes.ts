// 데모 장면: 안내서·홈페이지 화면을 찍을 때 HAVEN_DEMO_SCENE으로 고른 화면을 차려 놓는다.
// HAVEN_DEMO=1일 때만 쓰인다. 찍는 스크립트(scripts/capture.ps1)가 장면마다 VS Code를 새로 띄운다.

import * as vscode from 'vscode'
import type { ActivityEntry, Page, TransferEntry } from '../shared/model'
import type { DetailTab, FormKind } from '../shared/protocol'
import type { ComposeRunner } from './compose-runner'
import type { Store } from './store'

const now = Date.UTC(2026, 10, 27, 0, 45)

export function demoActivity(): ActivityEntry[] {
  const at = (min: number) => now - min * 60_000
  return [
    { time: at(180), type: 'started', category: 'container', subject: 'blog-db-1', image: 'postgres:16-alpine' },
    { time: at(179), type: 'healthy', category: 'container', subject: 'blog-db-1' },
    { time: at(178), type: 'exited', category: 'container', subject: 'blog-migrate-1', image: 'node:22-alpine', code: 0 },
    { time: at(120), type: 'imagePulled', category: 'image', subject: 'shop/api:1.4.2' },
    { time: at(119), type: 'volumeCreated', category: 'volume', subject: 'shop_uploads' },
    { time: at(118), type: 'started', category: 'container', subject: 'shop-api-1', image: 'shop/api:1.4.2', count: 3 },
    { time: at(25), type: 'started', category: 'container', subject: 'notebook', image: 'python:3.12-slim' },
    { time: at(9), type: 'exited', category: 'container', subject: 'nightly-backup', image: 'alpine:3.20', code: 1 },
    { time: at(2), type: 'unhealthy', category: 'container', subject: 'shop-api-1' },
  ]
}

export function demoTransfers(): TransferEntry[] {
  const at = (min: number) => now - min * 60_000
  return [
    { id: 1, started: at(90), finished: at(89), kind: 'imageSave', direction: 'down', target: 'postgres:16-alpine', items: [{ from: 'postgres:16-alpine', to: 'C:\\Projects\\shop\\backup\\postgres_16-alpine.tar', status: 'done', size: 294_000_000 }] },
    { id: 2, started: at(40), finished: at(40), kind: 'files', direction: 'up', target: 'shop-api-1', items: [{ from: 'C:\\Projects\\shop\\config\\app.yaml', to: '/app/config/app.yaml', status: 'done', size: 812 }] },
    {
      id: 3,
      started: at(12),
      finished: at(12),
      kind: 'files',
      direction: 'down',
      target: 'shop-api-1',
      items: [
        { from: '/app/README.md', to: 'C:\\Projects\\shop\\README.md', status: 'done', size: 2140 },
        { from: '/var/log/app.log', to: 'C:\\Projects\\shop\\app.log', status: 'failed', error: 'Could not find the file /var/log/app.log in container shop-api-1' },
      ],
    },
  ]
}

export interface SceneContext {
  store: Store
  compose: ComposeRunner
  navigate(page: Page, tab?: string): Promise<void>
  openForm(form: FormKind, image?: string): Promise<void>
  openDetails(id: string, tab: DetailTab): void
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 장면을 차린다. 컨테이너 목록을 읽은 뒤에 부른다. */
export async function runScene(name: string, ctx: SceneContext): Promise<void> {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors')
  await vscode.commands.executeCommand('workbench.action.closePanel')
  await vscode.commands.executeCommand('haven.sidebar.focus')
  await wait(800)
  const id = (name: string) => ctx.store.container(name)?.id ?? name
  switch (name) {
    case 'containers':
      await ctx.navigate('containers')
      ctx.openDetails(id('shop-api-1'), 'info')
      break
    case 'logs':
      await ctx.navigate('containers')
      ctx.openDetails(id('blog-web-1'), 'logs')
      break
    case 'files':
      await ctx.navigate('ports')
      ctx.openDetails(id('shop-api-1'), 'files')
      break
    case 'usage':
      await ctx.navigate('usage')
      ctx.openDetails(id('notebook'), 'usage')
      break
    case 'images':
      for (const [ref, result] of [
        ['nginx:1.27', { status: 'newVersion', remote: 'sha256:9c1e…' }],
        ['postgres:16-alpine', { status: 'upToDate' }],
        ['python:3.12-slim', { status: 'upToDate' }],
        ['shop/api:1.4.2', { status: 'notFromRegistry' }],
      ] as const) {
        const image = ctx.store.images.find((i) => i.reference === ref)
        if (image) ctx.store.updatedIds.set(ref, image.id)
        ctx.store.setUpdate(ref, result)
      }
      await ctx.navigate('images')
      break
    case 'compose': {
      const file = vscode.workspace.workspaceFolders?.[0] ? vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'compose.yaml') : undefined
      if (file && (await ctx.compose.open(file))) await ctx.openForm('compose')
      break
    }
    case 'run':
      await ctx.openForm('run', 'nginx:1.27')
      break
    case 'activity':
      await ctx.navigate('activity', 'events')
      break
    case 'transfers':
      await ctx.navigate('activity', 'transfers')
      break
    case 'disk':
      await ctx.navigate('usage', 'disk')
      break
    case 'system':
      await ctx.navigate('system')
      break
    default:
      break
  }
}
