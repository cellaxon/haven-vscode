// 파일 창 왼쪽(Windows 폴더) 목록과 이름 겹침 확인(Haven Desktop file_transfer.rs·clash_dialog.rs).
// VS Code API에 의존하지 않는다.

import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, join, parse, sep } from 'node:path'
import type { ClashRow, FileEntry, PathCrumb } from '../shared/model'
import { fill, tr } from '../shared/i18n'
import { parentContainerPath } from '../shared/paths'

/** 빈 경로는 "내 PC"(드라이브 목록)다. */
export const THIS_PC = ''

function sortEntries(entries: FileEntry[]): FileEntry[] {
  return entries.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
}

export function listDrives(): FileEntry[] {
  const out: FileEntry[] = []
  for (let c = 65; c <= 90; c++) {
    const root = `${String.fromCharCode(c)}:\\`
    if (existsSync(root)) out.push({ name: root, kind: 'dir', isDir: true, size: 0, modified: 0, mode: '' })
  }
  return out
}

/** Windows 폴더 안 항목. 읽을 수 없는 항목(권한 등)은 건너뛴다. */
export async function listLocal(dir: string): Promise<FileEntry[]> {
  if (dir === THIS_PC) return listDrives()
  const dirents = await readdir(dir, { withFileTypes: true })
  const entries = await Promise.all(
    dirents.map(async (d): Promise<FileEntry | undefined> => {
      try {
        const s = await stat(join(dir, d.name))
        const link = d.isSymbolicLink()
        return {
          name: d.name,
          kind: link ? 'link' : s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other',
          isDir: s.isDirectory(),
          size: s.isFile() ? s.size : 0,
          modified: s.mtimeMs,
          mode: '',
        }
      } catch {
        return undefined
      }
    }),
  )
  return sortEntries(entries.filter((e): e is FileEntry => !!e))
}

/** Windows 경로의 경로 막대. 맨 앞은 "내 PC". */
export function localCrumbs(dir: string, thisPc: string): PathCrumb[] {
  const crumbs: PathCrumb[] = [{ label: thisPc, path: THIS_PC }]
  if (dir === THIS_PC) return crumbs
  const root = parse(dir).root
  crumbs.push({ label: root.replace(/\\$/, ''), path: root })
  let current = root
  for (const part of dir.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    current = join(current, part)
    crumbs.push({ label: part, path: current })
  }
  return crumbs
}

export function localParent(dir: string): string | undefined {
  if (dir === THIS_PC) return undefined
  const parent = dirname(dir)
  return parent === dir ? THIS_PC : parent
}

export function containerCrumbs(dir: string): PathCrumb[] {
  const parts = dir.split('/').filter(Boolean)
  return [{ label: '/', path: '/' }, ...parts.map((p, i) => ({ label: p, path: `/${parts.slice(0, i + 1).join('/')}` }))]
}

export function containerParent(dir: string): string | undefined {
  return dir === '/' ? undefined : parentContainerPath(dir)
}

/** 옮길 원본 하나(화면이 고른 것). */
export interface CopySource {
  path: string
  name: string
  isDir: boolean
  size?: number
  modified?: number
}

/**
 * 대상 폴더에 같은 이름이 있는 원본(Haven clash_dialog classify).
 * 파일 위의 파일은 덮어쓰고, 폴더 위의 폴더는 합친다. 종류가 다르면 있던 것이 지워지므로 건너뛴다.
 */
export function findClashes(sources: readonly CopySource[], target: readonly FileEntry[], caseInsensitive = false): ClashRow[] {
  // Windows 폴더는 대소문자를 가리지 않는다(README와 readme는 같은 파일).
  const key = (name: string) => (caseInsensitive ? name.toLowerCase() : name)
  const byName = new Map(target.map((e) => [key(e.name), e]))
  const rows: ClashRow[] = []
  for (const s of sources) {
    const t = byName.get(key(s.name))
    if (!t) continue
    const kind = s.isDir && t.isDir ? 'merge' : !s.isDir && !t.isDir ? 'overwrite' : 'conflict'
    rows.push({
      name: s.name,
      kind,
      source: { isDir: s.isDir, ...(s.size !== undefined ? { size: s.size } : {}), ...(s.modified ? { modified: s.modified } : {}) },
      target: { isDir: t.isDir, size: t.size, ...(t.modified ? { modified: t.modified } : {}) },
    })
  }
  return rows
}

/**
 * 컨테이너 파일을 Windows 폴더로 받을 때 쓸 이름. Linux에서는 이름에 `\`와 `:`를 쓸 수 있지만 Windows에서는 폴더
 * 구분자(`..\..\x`)와 드라이브·대체 스트림 표시라, 고른 폴더 밖에 쓸 수 있으므로 받지 않는다(undefined).
 */
export function downloadName(containerPath: string): string | undefined {
  const name = containerPath.split('/').filter(Boolean).pop() ?? ''
  return !name || name === '.' || name === '..' || /[\\:]/.test(name) ? undefined : name
}

export function downloadNameError(containerPath: string): string {
  return fill(tr('Windows에서 쓸 수 없는 이름이라 받지 않습니다(\\ 또는 :): {p}', "Not copied: this name can't be used on Windows (\\ or :): {p}"), { p: containerPath })
}

export function baseName(path: string): string {
  return basename(path.replace(/[\\/]+$/, '')) || path
}

export { sep }
