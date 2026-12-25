import { describe, expect, it } from 'vitest'
import { canRetry, MAX_TRANSFERS, TransferLog } from '../src/extension/transfers'
import type { TransferEntry } from '../src/shared/model'

function memory(initial?: unknown) {
  let saved: TransferEntry[] | undefined
  return { storage: { load: () => initial, save: (e: TransferEntry[]) => (saved = structuredClone(e)) }, saved: () => saved }
}

describe('TransferLog', () => {
  it('records items and finishes when all are done', () => {
    const m = memory()
    let now = 1000
    const log = new TransferLog(m.storage, () => now)
    const id = log.begin('files', 'down', 'web', [{ from: '/etc/a', to: 'C:/x/a' }, { from: '/etc/b', to: 'C:/x/b' }], 'c1')
    log.update(id, 0, 'done')
    expect(log.get(id)?.finished).toBeUndefined()
    now = 2000
    log.update(id, 1, 'failed', 'no such file')
    expect(log.get(id)).toMatchObject({ finished: 2000, containerId: 'c1', items: [{ status: 'done' }, { status: 'failed', error: 'no such file' }] })
    expect(m.saved()?.length).toBe(1)
    expect(canRetry(log.get(id)!)).toBe(true)
  })

  it('marks unfinished items from a previous run as interrupted', () => {
    const previous: TransferEntry[] = [{ id: 7, started: 1, kind: 'imageSave', direction: 'down', target: 'nginx', items: [{ from: 'nginx', to: 'C:/n.tar', status: 'running' }] }]
    const log = new TransferLog(memory(previous).storage)
    expect(log.get(7)?.items[0]?.status).toBe('interrupted')
    // 새 번호는 이어서 매긴다.
    expect(log.begin('imageLoad', 'up', 'n.tar', [{ from: 'C:/n.tar', to: '' }])).toBe(8)
  })

  it('restarts only failed and interrupted items', () => {
    const log = new TransferLog(memory().storage)
    const id = log.begin('files', 'up', 'web', [{ from: 'a', to: '/a' }, { from: 'b', to: '/b' }, { from: 'c', to: '/c' }])
    log.update(id, 0, 'done')
    log.update(id, 1, 'failed', 'x')
    log.update(id, 2, 'interrupted')
    expect(log.restart(id)).toEqual([1, 2])
    expect(log.get(id)?.items.map((i) => i.status)).toEqual(['done', 'running', 'running'])
    expect(canRetry(log.get(id)!)).toBe(false)
  })

  it('caps history, ignores malformed saved data and keeps running ones on clear', () => {
    const log = new TransferLog(memory([{ bogus: true }, null]).storage)
    expect(log.entries).toEqual([])
    for (let i = 0; i < MAX_TRANSFERS + 5; i++) log.begin('imageSave', 'down', `i${i}`, [{ from: 'x', to: 'y' }])
    expect(log.entries).toHaveLength(MAX_TRANSFERS)
    expect(log.entries[0]?.target).toBe('i5')
    const last = log.entries.at(-1)!
    log.update(log.entries[0]!.id, 0, 'done')
    log.clear()
    expect(log.entries.map((e) => e.id)).toEqual(log.entries.filter((e) => e.items.some((i) => i.status === 'running')).map((e) => e.id))
    expect(log.entries).toContainEqual(expect.objectContaining({ id: last.id }))
  })
})
