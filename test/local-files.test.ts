import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { containerCrumbs, containerParent, downloadName, findClashes, listLocal, localCrumbs, localParent, THIS_PC } from '../src/extension/local-files'
import { parseRequest } from '../src/shared/protocol'
import type { FileEntry } from '../src/shared/model'

const entry = (name: string, isDir: boolean, size = 0, modified = 0): FileEntry => ({ name, kind: isDir ? 'dir' : 'file', isDir, size, modified, mode: '' })

describe('findClashes on Windows folders', () => {
  it('matches names case-insensitively so README does not silently overwrite readme', () => {
    const rows = findClashes([{ path: '/x/README', name: 'README', isDir: false }], [entry('readme', false)], true)
    expect(rows).toHaveLength(1)
    expect(findClashes([{ path: '/x/README', name: 'README', isDir: false }], [entry('readme', false)])).toHaveLength(0)
  })
})

describe('downloadName', () => {
  it('refuses container names that Windows would read as another folder, drive or stream', () => {
    expect(downloadName('/x/app.log')).toBe('app.log')
    expect(downloadName('/x/dir/')).toBe('dir')
    for (const path of ['/x/..\\..\\Startup\\a.bat', '/x/a\\b', '/x/\\', '/x/C:a', '/x/a.txt:stream', '/x/..', '/x/.', '/']) {
      expect(downloadName(path), path).toBeUndefined()
    }
  })
})

describe('findClashes', () => {
  it('overwrites files, merges folders and skips mixed kinds', () => {
    const rows = findClashes(
      [
        { path: 'C:/a/app.yaml', name: 'app.yaml', isDir: false, size: 10, modified: 2000 },
        { path: 'C:/a/conf', name: 'conf', isDir: true },
        { path: 'C:/a/data', name: 'data', isDir: false, size: 1 },
        { path: 'C:/a/new.txt', name: 'new.txt', isDir: false },
      ],
      [entry('app.yaml', false, 20, 1000), entry('conf', true), entry('data', true), entry('other', false)],
    )
    expect(rows.map((r) => [r.name, r.kind])).toEqual([
      ['app.yaml', 'overwrite'],
      ['conf', 'merge'],
      ['data', 'conflict'],
    ])
    expect(rows[0]).toMatchObject({ source: { size: 10, modified: 2000 }, target: { size: 20, modified: 1000 } })
  })
})

describe('paths and crumbs', () => {
  it('builds Windows crumbs from This PC', () => {
    expect(localCrumbs('C:\\Users\\me\\work', 'This PC').map((c) => c.label)).toEqual(['This PC', 'C:', 'Users', 'me', 'work'])
    expect(localCrumbs(THIS_PC, 'This PC')).toHaveLength(1)
    expect(localParent('C:\\')).toBe(THIS_PC)
    expect(localParent(THIS_PC)).toBeUndefined()
    expect(containerCrumbs('/etc/ssl').map((c) => c.path)).toEqual(['/', '/etc', '/etc/ssl'])
    expect(containerParent('/')).toBeUndefined()
  })

  it('lists a Windows folder, folders first', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'haven-local-'))
    writeFileSync(join(dir, 'b.txt'), 'hello')
    mkdirSync(join(dir, 'a-folder'))
    const entries = await listLocal(dir)
    expect(entries.map((e) => [e.name, e.isDir, e.size])).toEqual([
      ['a-folder', true, 0],
      ['b.txt', false, 5],
    ])
  })
})

describe('copy requests', () => {
  const base = { type: 'copyFiles', token: 1, direction: 'up', toDir: '/tmp' }
  it('rejects names that would leave the target folder', () => {
    for (const name of ['..', '.', 'a/b', 'a\\b']) {
      expect(parseRequest({ ...base, sources: [{ path: 'C:\\x', name, isDir: false }] })).toBeUndefined()
    }
    expect(parseRequest({ ...base, sources: [{ path: 'C:\\x\\ok.txt', name: 'ok.txt', isDir: false, size: 3 }] })).toMatchObject({ type: 'copyFiles' })
    // 비교표의 결과는 이름 목록만 돌려준다(원본은 확장이 들고 있다). skip이 없으면 취소.
    expect(parseRequest({ type: 'resolveClash', token: 1, skip: ['ok.txt'] })).toEqual({ type: 'resolveClash', token: 1, skip: ['ok.txt'] })
    expect(parseRequest({ type: 'resolveClash', token: 1 })).toEqual({ type: 'resolveClash', token: 1 })
  })
})
