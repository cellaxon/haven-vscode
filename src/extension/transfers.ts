// 파일 전송 기록(Haven Desktop transfers.rs). 컨테이너 파일 받기·올리기, 이미지 저장·불러오기,
// 파일 시스템 내보내기·가져오기를 남긴다. 경로에 Windows 사용자 이름이 들어가므로 진단 기록에는
// 쓰지 않고, 동기화되지 않는 확장 저장소(globalState)에만 둔다. VS Code API에 의존하지 않는다.

import type { TransferDirection, TransferEntry, TransferKind, TransferStatus } from '../shared/model'

export const MAX_TRANSFERS = 500
export const MAX_ITEMS = 1000

export interface TransferStorage {
  load(): unknown
  save(entries: TransferEntry[]): void
}

function isEntry(value: unknown): value is TransferEntry {
  const e = value as TransferEntry
  return !!e && typeof e === 'object' && typeof e.id === 'number' && typeof e.started === 'number' && Array.isArray(e.items)
}

export class TransferLog {
  entries: TransferEntry[]
  private nextId: number
  private readonly storage: TransferStorage
  private readonly listeners = new Set<() => void>()
  private readonly now: () => number

  constructor(storage: TransferStorage, now: () => number = Date.now) {
    this.storage = storage
    this.now = now
    const loaded = storage.load()
    // 앞선 실행에서 끝나지 않은 것은 중단된 것이다(VS Code를 닫았거나 확장이 다시 켜졌다).
    this.entries = (Array.isArray(loaded) ? loaded.filter(isEntry) : []).slice(-MAX_TRANSFERS).map((e) => ({
      ...e,
      items: e.items.map((i) => (i.status === 'running' ? { ...i, status: 'interrupted' as const } : i)),
    }))
    this.nextId = Math.max(0, ...this.entries.map((e) => e.id)) + 1
  }

  onDidChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private changed(): void {
    this.storage.save(this.entries)
    for (const l of [...this.listeners]) l()
  }

  /** 전송을 시작한다. 항목은 모두 진행 중으로 둔다. 너무 많은 항목은 앞의 것만 남긴다. */
  begin(kind: TransferKind, direction: TransferDirection, target: string, items: { from: string; to: string; size?: number }[], containerId?: string): number {
    const entry: TransferEntry = {
      id: this.nextId++,
      started: this.now(),
      kind,
      direction,
      target,
      items: items.slice(0, MAX_ITEMS).map((i) => ({ ...i, status: 'running' as const })),
    }
    if (containerId) entry.containerId = containerId
    this.entries.push(entry)
    if (this.entries.length > MAX_TRANSFERS) this.entries.splice(0, this.entries.length - MAX_TRANSFERS)
    this.changed()
    return entry.id
  }

  /** 항목 하나의 결과. 모든 항목이 끝나면 끝난 시각을 남긴다. */
  update(id: number, index: number, status: TransferStatus, error?: string): void {
    const entry = this.entries.find((e) => e.id === id)
    const item = entry?.items[index]
    if (!entry || !item) return
    item.status = status
    if (error) item.error = error
    else delete item.error
    if (entry.items.every((i) => i.status !== 'running')) entry.finished = this.now()
    this.changed()
  }

  /** 다시 하기 전에 실패·중단 항목을 진행 중으로 되돌린다. 되돌린 항목 번호. */
  restart(id: number): number[] {
    const entry = this.entries.find((e) => e.id === id)
    if (!entry) return []
    const indexes: number[] = []
    entry.items.forEach((item, i) => {
      if (item.status === 'failed' || item.status === 'interrupted') {
        item.status = 'running'
        delete item.error
        indexes.push(i)
      }
    })
    if (indexes.length > 0) {
      delete entry.finished
      this.changed()
    }
    return indexes
  }

  get(id: number): TransferEntry | undefined {
    return this.entries.find((e) => e.id === id)
  }

  clear(): void {
    this.entries = this.entries.filter((e) => e.items.some((i) => i.status === 'running'))
    this.changed()
  }
}

export function canRetry(entry: TransferEntry): boolean {
  return entry.items.some((i) => i.status === 'failed' || i.status === 'interrupted') && !entry.items.some((i) => i.status === 'running')
}
