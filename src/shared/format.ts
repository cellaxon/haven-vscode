// 확장과 webview가 함께 쓰는 표시 형식.

/** 1000 이상이면 다음 단위로(`1002.0 MiB` 대신 `1 GiB`). Haven Desktop의 format_bytes와 같다. */
export function formatBytes(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  if (unit === 0) return `${bytes} B`
  return `${value.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`
}

/** 짧은 ID(12자). sha256: 머리는 뗀다. */
export function shortId(id: string): string {
  return id.replace(/^sha256:/, '').slice(0, 12)
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** 로컬 시각 `2026-11-17 09:30:52`. */
export function formatDateTime(ms: number): string {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** RFC 3339 → 로컬 시각. 0001년(아직 없음)이나 읽을 수 없으면 빈 글. */
export function formatTimestamp(text: string): string {
  if (!text || text.startsWith('0001-')) return ''
  const ms = Date.parse(text)
  return Number.isNaN(ms) ? text : formatDateTime(ms)
}

/**
 * 그래프 눈금 위끝: `value` 이상인 1·2·2.5·5×10ⁿ 가운데 가장 작은 값.
 * 사용량 그래프가 0–100% 고정 눈금이면 낮은 값이 바닥에 붙어 보이지 않으므로, 기록의 최댓값에 맞춘다.
 */
export function niceCeil(value: number): number {
  if (!(value > 0) || !Number.isFinite(value)) return 1
  const power = 10 ** Math.floor(Math.log10(value))
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * power >= value - power * 1e-9) return step * power
  }
  return 10 * power
}
