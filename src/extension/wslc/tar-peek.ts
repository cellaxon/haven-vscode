// tar 파일 머리만 읽어 종류를 가린다(wslc-core tar_peek.rs 이식).
// - 이미지 묶음(`save`로 만든 것): 맨 위에 manifest.json·index.json·oci-layout이 있다 → 불러오기(load)
// - 파일 시스템(`export`로 만든 것) → 가져오기(import)
// 잘못 쓰면 wslc가 알아보기 어려운 오류를 내거나(load) 쓸모없는 이미지를 만든다(import).

import { closeSync, openSync, readSync, statSync } from 'node:fs'
import { tr } from '../../shared/i18n'
import { WslcError } from './errors'

export type TarKind = 'imageArchive' | 'filesystem'

const MAX_ENTRIES = 20_000

function field(bytes: Buffer): string {
  const end = bytes.indexOf(0)
  return bytes.subarray(0, end < 0 ? bytes.length : end).toString('utf8').trim()
}

/** ustar가 아니거나 읽을 수 없으면 undefined(모른다). */
export function tarKind(path: string): TarKind | undefined {
  let fd: number
  try {
    fd = openSync(path, 'r')
  } catch {
    return undefined
  }
  try {
    const header = Buffer.alloc(512)
    let position = 0
    let sawEntry = false
    for (let i = 0; i < MAX_ENTRIES; i++) {
      if (readSync(fd, header, 0, 512, position) < 512) break
      if (header.every((b) => b === 0)) break
      if (header.subarray(257, 262).toString('latin1') !== 'ustar') return undefined
      sawEntry = true
      const name = field(header.subarray(0, 100))
      const prefix = field(header.subarray(345, 500))
      const root = (prefix ? `${prefix}/${name}` : name).replace(/^(\.\/)+/, '')
      if (root === 'manifest.json' || root === 'index.json' || root === 'oci-layout') return 'imageArchive'
      const sizeText = field(header.subarray(124, 136)).replace(/[\s\0]/g, '')
      const size = sizeText ? Number.parseInt(sizeText, 8) : 0
      if (!Number.isFinite(size)) return undefined
      position += 512 + Math.ceil(size / 512) * 512
    }
    return sawEntry ? 'filesystem' : undefined
  } finally {
    closeSync(fd)
  }
}

/** 파일 시스템으로 가져올 수 있는 tar인가. 빈 파일은 빈 이미지가 되고, 이미지 묶음은 불러오기로 써야 한다. */
export function checkImportFile(path: string): void {
  let size: number | undefined
  try {
    size = statSync(path).size
  } catch {
    size = undefined
  }
  if (size === 0) throw new WslcError('invalid', tr(`빈 파일이라 가져오지 않습니다: ${path}`, `The file is empty, so it isn't imported: ${path}`))
  if (tarKind(path) === 'imageArchive') {
    throw new WslcError('invalid', tr("이미지 묶음(이미지 저장으로 만든 tar)입니다. '불러오기'를 쓰세요.", 'This is an image archive (made with Save). Use Load instead.'))
  }
}

/** 이미지로 불러올 수 있는 tar인가. 파일 시스템 tar(내보내기로 만든 것)는 가져오기로 써야 한다. */
export function checkLoadFile(path: string): void {
  if (tarKind(path) === 'filesystem') {
    throw new WslcError('invalid', tr("컨테이너 파일 시스템 tar(내보내기로 만든 것)입니다. '가져오기'를 쓰세요.", 'This is a container filesystem tar (made with Export). Use Import instead.'))
  }
}
