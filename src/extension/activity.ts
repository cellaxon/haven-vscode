// wslc 이벤트를 활동 기록으로 바꾼다(wslc-core activity.rs 이식).

import type { ActivityCategory, ActivityEntry, ActivityType } from '../shared/model'
import type { WslcEvent } from './wslc/backend'

/** kill 뒤 이만큼(초) 안에 온 die는 사용자가 멈춘 것으로 본다(activity.rs와 같음). */
const KILL_WINDOW = 60
/** 같은 일이 이 시간(ms) 안에 되풀이되면 한 줄의 횟수만 올린다. */
export const REPEAT_WINDOW_MS = 120_000

const TYPES: Record<string, ActivityType> = {
  'container:create': 'created',
  'container:start': 'started',
  'container:die': 'exited',
  'container:destroy': 'removed',
  'container:rename': 'renamed',
  'container:oom': 'outOfMemory',
  'image:pull': 'imagePulled',
  'image:delete': 'imageRemoved',
  'image:tag': 'imageTagged',
  'image:untag': 'imageUntagged',
  'image:load': 'imageLoaded',
  'image:import': 'imageLoaded',
  'volume:create': 'volumeCreated',
  'volume:destroy': 'volumeRemoved',
  'network:create': 'networkCreated',
  'network:destroy': 'networkRemoved',
}

function isHexId(text: string): boolean {
  const t = text.replace(/^sha256:/, '')
  return (t.length === 12 || t.length === 64) && /^[0-9a-f]+$/i.test(t)
}

export class ActivityTracker {
  private readonly killed = new Map<string, number>()

  /** 기록할 만한 것이 아니면(exec, 네트워크 연결 등) undefined. */
  record(event: WslcEvent, nowSeconds: number): ActivityEntry | undefined {
    const time = event.time > 0 ? event.time : nowSeconds
    // "health_status: unhealthy"처럼 뒤에 값이 붙는 동작이 있다.
    const colon = event.action.indexOf(':')
    const action = (colon < 0 ? event.action : event.action.slice(0, colon)).trim()
    const value = colon < 0 ? '' : event.action.slice(colon + 1).trim()
    // stop 이벤트는 die 뒤에 오므로 kill만 기억한다. 다시 시작하면 잊는다.
    if (event.kind === 'container' && action === 'kill') {
      for (const [id, t] of this.killed) if (time - t > KILL_WINDOW) this.killed.delete(id)
      this.killed.set(event.id, time)
      return undefined
    }
    if (event.kind === 'container' && action === 'start') this.killed.delete(event.id)

    let type: ActivityType | undefined = TYPES[`${event.kind}:${action}`]
    if (event.kind === 'container' && action === 'health_status') {
      type = value === 'unhealthy' ? 'unhealthy' : value === 'healthy' ? 'healthy' : undefined
    }
    if (!type) return undefined
    const category = event.kind as ActivityCategory
    // 이미지의 untag·delete·import 이벤트는 이름 자리에도 해시 ID가 온다.
    const name = event.attributes.name || event.id
    const entry: ActivityEntry = {
      time: time * 1000,
      type,
      category,
      // 이름이 없으면 ID. 해시 ID만 줄인다(볼륨·네트워크 이름은 그대로).
      subject: isHexId(name) ? name.replace(/^sha256:/, '').slice(0, 12) : name,
    }
    if (category === 'container') {
      const image = event.attributes.image ?? ''
      // 이미지 ID로 만든 컨테이너는 해시만 남는다. 사람에게 뜻이 없으므로 비운다.
      if (image && !isHexId(image)) entry.image = image
    }
    if (type === 'exited') {
      const code = Number.parseInt(event.attributes.exitCode ?? '', 10)
      if (Number.isFinite(code)) entry.code = code
      const killedAt = this.killed.get(event.id)
      this.killed.delete(event.id)
      if (killedAt !== undefined && time - killedAt <= KILL_WINDOW && (code === 137 || code === 143)) entry.stopped = true
    }
    if (type === 'renamed') entry.oldName = (event.attributes.oldName ?? '').replace(/^\//, '')
    return entry
  }
}

function sameAs(a: ActivityEntry, b: ActivityEntry): boolean {
  return a.type === b.type && a.type !== 'gap' && a.subject === b.subject && a.code === b.code && a.stopped === b.stopped
}

/**
 * 기록에 하나를 더한다(activity.rs의 push). 최근 두 줄 안에 같은 일이 2분 안에 있었으면 그 줄의 횟수만
 * 올린다(재시작 반복이 기록을 밀어내지 않게). 끊김이 이어지면 한 줄로 늘린다. 합쳤으면 그 줄을 돌려준다.
 */
export function pushActivity(entries: ActivityEntry[], entry: ActivityEntry, limit: number): ActivityEntry {
  const last = entries[entries.length - 1]
  if (entry.type === 'gap' && last?.type === 'gap') {
    last.time = entry.time
    last.count = (last.count ?? 1) + 1
    return last
  }
  for (const e of entries.slice(-2)) {
    if (sameAs(e, entry) && entry.time - e.time <= REPEAT_WINDOW_MS) {
      e.time = entry.time
      e.count = (e.count ?? 1) + 1
      return e
    }
  }
  entries.push(entry)
  if (entries.length > limit) entries.splice(0, entries.length - limit)
  return entry
}

/** 이벤트가 어느 목록을 바꿀 수 있는가(wslc-core Event::affects_* 이식). */
export function affects(event: WslcEvent): { containers: boolean; images: boolean; volumes: boolean; networks: boolean } {
  const action = (event.action.split(':')[0] ?? '').trim()
  const containerQuiet =
    action.startsWith('exec_') || ['attach', 'detach', 'resize', 'top', 'archive-path', 'extract-to-dir', 'export'].includes(action)
  return {
    containers:
      (event.kind === 'container' && !containerQuiet) || (event.kind === 'network' && (action === 'connect' || action === 'disconnect')),
    images: event.kind === 'image' || (event.kind === 'container' && (action === 'create' || action === 'destroy')),
    volumes: event.kind === 'volume' || (event.kind === 'container' && (action === 'create' || action === 'destroy')),
    networks: event.kind === 'network',
  }
}
