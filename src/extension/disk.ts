// 세션 디스크(`storage.vhdx`)의 크기와 사용량(wslc-core disk.rs 이식).
//
// wslc 세션의 이미지·컨테이너·볼륨은 세션마다 하나의 가상 디스크
// `<storagePath>\wslc\sessions\<세션>\storage.vhdx`에 들어 있다(기본 storagePath는 %LOCALAPPDATA%).
// 이 파일은 쓰는 만큼 커지지만 안에서 지워도 Windows 쪽 크기는 줄지 않는다. 그래서 두 값을 함께 본다.
// - Windows 쪽: 파일 크기, 드라이브 남은 공간
// - 세션 안: `df`로 본 컨테이너 데이터 디스크(/var/lib/docker)의 크기와 사용량
// wslc에는 아직 디스크 줄이기 명령이 없다(손으로 하려면 세션을 멈추고 관리자 권한이 필요하다).

import { stat, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tr } from '../shared/i18n'

export const GUEST_DATA_PATH = '/var/lib/docker'

export interface GuestDisk {
  size: number
  used: number
  available: number
}

/** `df -B1 <경로>` 출력의 마지막 줄에서 크기·사용·남은 바이트를 읽는다. */
export function parseDf(output: string): GuestDisk {
  const line = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() ?? ''
  const f = line.split(/\s+/)
  const n = (i: number) => (f[i] !== undefined && /^\d+$/.test(f[i]) ? Number(f[i]) : undefined)
  const size = n(1)
  const used = n(2)
  const available = n(3)
  if (f.length < 6 || size === undefined || used === undefined || available === undefined) {
    throw new Error(tr(`디스크 사용량을 읽지 못했습니다: ${JSON.stringify(line)}`, `Couldn't read disk usage: ${JSON.stringify(line)}`))
  }
  return { size, used, available }
}

/** 세션 저장 폴더. `storagePath`는 wslc 설정의 session.storagePath(없으면 %LOCALAPPDATA%). */
export function sessionDir(storagePath: string | undefined, session: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const base = storagePath?.trim() || env.LOCALAPPDATA
  return base ? join(base, 'wslc', 'sessions', session) : undefined
}

/** 안에서 지운 만큼 Windows 쪽에서 되찾을 수 있는 대략의 크기(파일 크기 − 세션 안 사용량). */
export function reclaimable(fileSize: number, guestUsed: number): number {
  return Math.max(0, fileSize - guestUsed)
}

export async function hostFileSize(path: string): Promise<number | undefined> {
  try {
    const s = await stat(path)
    return s.isFile() ? s.size : undefined
  } catch {
    return undefined
  }
}

/** 경로가 있는 드라이브의 공간. 경로가 아직 없으면 가장 가까운 상위 폴더로 잰다. */
export async function driveSpace(path: string): Promise<{ free: number; total: number } | undefined> {
  let current = path
  for (let i = 0; i < 32; i++) {
    try {
      const s = await statfs(current)
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }
    } catch {
      const parent = dirname(current)
      if (parent === current) return undefined
      current = parent
    }
  }
  return undefined
}
