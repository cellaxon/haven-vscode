import { useState } from 'react'
import { Cpu, HardDrive, MemoryStick, Network } from 'lucide-react'
import type { StatsSample } from '../../../src/shared/model'
import { tr } from '../../../src/shared/i18n'
import { formatBytes, niceCeil } from '../../../src/shared/format'
import { Empty, Sparkline, Spinner } from '../ui/components'
import { useHostMessages } from '../ui/host'

/** 사용량 탭: CPU·메모리 짧은 기록(2초 간격, 최근 2분)과 네트워크·디스크 입출력. */
export function UsageTab(props: { running: boolean }) {
  const [sample, setSample] = useState<StatsSample | undefined>()
  const [cpu, setCpu] = useState<number[]>([])
  const [mem, setMem] = useState<number[]>([])

  useHostMessages((message) => {
    if (message.type !== 'usage') return
    setSample(message.sample)
    setCpu(message.cpu)
    setMem(message.mem)
  })

  if (!props.running) return <Empty icon={Cpu}>{tr('실행 중일 때만 사용량을 볼 수 있습니다.', 'Usage is available while the container is running.')}</Empty>
  if (!sample) return <Spinner label={tr('사용량을 읽는 중…', 'Reading usage…')} />

  const memLimit = sample.memUsage.split('/')[1]?.trim()
  // 눈금은 기록의 최댓값에 맞춘다(고정 0–100%면 낮은 사용률이 바닥에 붙는다). 위끝 값은 그래프 위에 적는다.
  const cpuMax = niceCeil(Math.max(5, ...cpu) * 1.1)
  // 메모리는 MiB 단위로 눈금을 잡아 "500 MiB"처럼 읽기 쉽게 한다.
  const MIB = 1024 * 1024
  const memMax = niceCeil((Math.max(1, ...mem) * 1.1) / MIB) * MIB
  return (
    <div className="cards usage">
      <div className="card">
        <div className="card-title">
          <Cpu size={14} aria-hidden /> CPU
          <span className="spacer" />
          <strong className="value">{sample.cpu !== undefined ? `${sample.cpu.toFixed(1)}%` : '–'}</strong>
        </div>
        <Sparkline values={cpu} max={cpuMax} height={48} label={tr('최근 CPU 사용률', 'Recent CPU usage')} caption={`${cpuMax}%`} />
      </div>
      <div className="card">
        <div className="card-title">
          <MemoryStick size={14} aria-hidden /> {tr('메모리', 'Memory')}
          <span className="spacer" />
          <strong className="value">{sample.memBytes !== undefined ? formatBytes(sample.memBytes) : sample.memUsage}</strong>
          {memLimit && <span className="muted">/ {memLimit}</span>}
          {sample.memPercent !== undefined && <span className="muted">({sample.memPercent.toFixed(1)}%)</span>}
        </div>
        <Sparkline values={mem} max={memMax} height={48} tone="running" label={tr('최근 메모리 사용량', 'Recent memory usage')} caption={formatBytes(memMax)} />
      </div>
      <div className="card">
        <dl className="kv">
          <dt>
            <Network size={13} aria-hidden /> {tr('네트워크 받음 / 보냄', 'Network in / out')}
          </dt>
          <dd className="mono">{sample.netIO || '–'}</dd>
          <dt>
            <HardDrive size={13} aria-hidden /> {tr('디스크 읽기 / 쓰기', 'Disk read / write')}
          </dt>
          <dd className="mono">{sample.blockIO || '–'}</dd>
          <dt>{tr('프로세스', 'Processes')}</dt>
          <dd className="mono">{sample.pids || '–'}</dd>
        </dl>
      </div>
    </div>
  )
}
