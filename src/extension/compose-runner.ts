// Compose 올리기·내리기 실행(Haven Desktop compose_view.rs의 실행 부분).
//
// 계획(compose.ts)과 지금 상태로 단계를 만들고 하나씩 실행한다. 단계마다 출력 창에 남기고, 알림 진행 표시로
// 보이며 단계 사이에서 취소할 수 있다. 기다리기 단계는 wslc를 부르지 않고 컨테이너 목록을 2초마다 본다.
// 실행하는 wslc 명령은 compose.allowedStep이 허용한 꼴뿐이다.

import * as vscode from 'vscode'
import { ALL_RESTART_POLICIES_SINCE, versionAtLeast } from '../shared/capabilities'
import { fill, tr } from '../shared/i18n'
import type { ComposePlanView } from '../shared/model'
import { displayKey } from '../shared/engine-keys'
import {
  checkWait,
  ComposeError,
  downConfirmText,
  downContainer,
  downSteps,
  imageKey,
  LABEL_PROJECT,
  loadCompose,
  upSteps,
  type ComposePlan,
  type Existing,
  type Step,
} from './compose'
import type { DockerCli, MultiBackend } from './engines'
import type { Store } from './store'
import { errorMessage } from './wslc/errors'
import { parseLabels, toContainer } from './wslc/parse'

const WAIT_POLL_MS = 2_000

export function planView(plan: ComposePlan): ComposePlanView {
  return {
    project: plan.project,
    file: plan.file,
    services: plan.services.map((s) => ({
      service: s.service,
      image: s.image,
      container: s.container,
      ports: s.ports,
      binds: s.binds,
      dockerBinds: s.dockerBinds,
      notes: s.notes,
      build: !!s.build,
      profiles: s.profiles,
      dependsOn: s.dependsOn,
    })),
    networks: plan.networks.map((n) => ({ name: n.name, external: n.external })),
    volumes: plan.volumes.map((v) => ({ name: v.name, external: v.external })),
    warnings: plan.warnings,
    docker: plan.docker,
    profiles: plan.profiles,
    activeProfiles: plan.activeProfiles,
  }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

export class ComposeRunner {
  private file: string | undefined
  private running = false
  private readonly store: Store
  private readonly backend: () => MultiBackend
  private readonly output: vscode.LogOutputChannel
  private readonly post: (plan: ComposePlanView | undefined, error?: string, running?: boolean) => void
  /** 화면에 보일 경로를 바꾼다(데모에서 실제 사용자 폴더를 가리려고). */
  private readonly mapView: (view: ComposePlanView) => ComposePlanView

  constructor(deps: {
    store: Store
    backend: () => MultiBackend
    output: vscode.LogOutputChannel
    post: (plan: ComposePlanView | undefined, error?: string, running?: boolean) => void
    mapView?: (view: ComposePlanView) => ComposePlanView
  }) {
    this.mapView = deps.mapView ?? ((v) => v)
    this.store = deps.store
    this.backend = deps.backend
    this.output = deps.output
    this.post = deps.post
  }

  /** Compose 파일을 고르거나(탐색기 우클릭이면 그 파일) 읽어 미리 보기를 보낸다. */
  async open(file?: vscode.Uri): Promise<boolean> {
    // 올리는 중에 파일을 바꾸면 끝난 뒤의 미리 보기가 다른 파일이 된다.
    if (this.running) return false
    let target = file
    if (!target) {
      const picked = await vscode.window.showOpenDialog({
        title: tr('Compose 파일', 'Compose file'),
        canSelectMany: false,
        filters: { Compose: ['yaml', 'yml'] },
        defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
      })
      target = picked?.[0]
    }
    if (!target) return false
    this.file = target.fsPath
    this.plan(undefined)
    return true
  }

  private env(): Record<string, string> {
    return Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string'))
  }

  /** 계획을 다시 읽는다(프로필을 바꿨을 때). 읽기 오류는 미리 보기에 보인다. */
  plan(profiles: string[] | undefined): ComposePlan | undefined {
    if (!this.file) return undefined
    try {
      const connection = this.store.connection
      const version = connection.status === 'ready' ? connection.version : undefined
      const plan = loadCompose(this.file, this.env(), profiles, { allRestartPolicies: versionAtLeast(version, ALL_RESTART_POLICIES_SINCE) })
      this.post(this.mapView(planView(plan)), undefined, this.running)
      return plan
    } catch (error) {
      this.post(undefined, errorMessage(error), this.running)
      return undefined
    }
  }

  /** wslc의 지금 상태(이름 있는 네트워크·볼륨·이미지·컨테이너와 그 Compose 라벨). */
  private async existing(): Promise<Existing> {
    const wslc = this.backend().wslc
    const [containers, images, volumes, networks] = await Promise.all([wslc.listContainers(), wslc.listImages(), wslc.listVolumes(), wslc.listNetworks()])
    const existing: Existing = {
      networks: new Set(networks.map((n) => str(n.Name))),
      volumes: new Set(volumes.map((v) => str(v.Name))),
      images: new Set(images.filter((i) => str(i.Repository) !== '<none>').map((i) => imageKey(str(i.Tag) && str(i.Tag) !== '<none>' ? `${str(i.Repository)}:${str(i.Tag)}` : str(i.Repository)))),
      containers: new Map(),
    }
    for (const row of containers) {
      const c = toContainer(row, [])
      const labels = parseLabels(str(row.Labels))
      const ec = { running: c.running, networks: c.networks, ...(labels[LABEL_PROJECT] ? { project: labels[LABEL_PROJECT] } : {}), ...(labels['com.docker.compose.service'] ? { service: labels['com.docker.compose.service'] } : {}) }
      existing.containers.set(c.name, ec)
    }
    return existing
  }

  private describe(step: Step): string {
    const t = step.target
    switch (step.kind) {
      case 'build':
        return fill(tr('{t} 이미지 빌드', 'Build the image of {t}'), { t })
      case 'createNetwork':
        return fill(tr('네트워크 {t} 만들기', 'Create network {t}'), { t })
      case 'createVolume':
        return fill(tr('볼륨 {t} 만들기', 'Create volume {t}'), { t })
      case 'run':
        return fill(tr('{t} 만들어 시작', 'Create and start {t}'), { t })
      case 'start':
        return fill(tr('{t} 시작', 'Start {t}'), { t })
      case 'skip':
        return fill(tr('{t}: 이미 실행 중', '{t}: already running'), { t })
      case 'connect':
        return fill(tr('{t}에 네트워크 연결', 'Connect a network to {t}'), { t })
      case 'waitHealthy':
        return fill(tr('{t}이(가) 정상(healthy)이 되기를 기다림', 'Wait for {t} to be healthy'), { t })
      case 'waitCompleted':
        return fill(tr('{t}이(가) 성공적으로 완료되기를 기다림', 'Wait for {t} to finish successfully'), { t })
      case 'restart':
        return fill(tr('{t} 다시 시작', 'Restart {t}'), { t })
      case 'stop':
        return fill(tr('{t} 멈춤', 'Stop {t}'), { t })
      case 'remove':
        return fill(tr('{t} 지움', 'Remove {t}'), { t })
      case 'removeNetwork':
        return fill(tr('네트워크 {t} 지움', 'Remove network {t}'), { t })
    }
  }

  /** 단계를 차례로 실행한다. 실패하면 그 자리에서 멈추고 알린다(다시 올리면 이어서 한다: 이미 된 것은 건너뛴다). */
  private async execute(title: string, steps: Step[]): Promise<boolean> {
    this.output.info(`── ${title}`)
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (progress, token) => {
      for (const [i, step] of steps.entries()) {
        if (token.isCancellationRequested) {
          this.output.info(tr('취소했습니다.', 'Cancelled.'))
          return false
        }
        const label = this.describe(step)
        progress.report({ message: `${i + 1}/${steps.length} ${label}`, increment: 100 / steps.length })
        this.output.info(label)
        try {
          if (step.kind === 'skip') continue
          if (step.kind === 'build') {
            await new Promise<void>((resolve, reject) => {
              const handle = this.backend().wslc.build(step.args, (line) => line.trim() && this.output.info(line))
              const sub = token.onCancellationRequested(() => handle.dispose())
              handle.done.then(resolve, reject).finally(() => sub.dispose())
            })
          } else if (step.kind === 'waitHealthy' || step.kind === 'waitCompleted') {
            await this.wait(step, token)
          } else {
            const out = await this.backend().wslc.composeStep(step.args)
            if (out) this.output.info(out)
          }
        } catch (error) {
          const message = errorMessage(error)
          this.output.error(`${label}: ${message}`)
          void vscode.window.showErrorMessage(`${title}: ${label}: ${message}`, tr('기록 보기', 'Show log')).then((c) => c && this.output.show(true))
          return false
        }
      }
      return true
    })
  }

  private async wait(step: Step, token: vscode.CancellationToken): Promise<void> {
    const [container = '', secs = '300'] = step.args
    const deadline = Date.now() + Number(secs) * 1000
    const started = Date.now()
    const wait = step.kind === 'waitHealthy' ? 'healthy' : 'completed'
    for (;;) {
      if (token.isCancellationRequested) throw new Error(tr('취소했습니다.', 'Cancelled.'))
      const list = (await this.backend().wslc.listContainers()).map((r) => toContainer(r, []))
      const check = checkWait(list, container, wait, Date.now() - started)
      if (check.status === 'ready') return
      if (check.status === 'failed') throw new ComposeError(check.message)
      if (Date.now() > deadline) throw new ComposeError(tr(`${container}을(를) ${secs}초 동안 기다렸지만 준비되지 않았습니다(${check.state}).`, `Waited ${secs} s for ${container}, but it isn't ready (${check.state}).`))
      await new Promise((r) => setTimeout(r, WAIT_POLL_MS))
    }
  }

  /** 미리 보기의 "올리기". `engine`이 있으면 그 배포판의 `docker compose`로 올린다. */
  async up(profiles: string[], rebuild: boolean, engine: string): Promise<void> {
    if (this.running) return
    const plan = this.plan(profiles)
    if (!plan) return
    this.running = true
    this.post(this.mapView(planView(plan)), undefined, true)
    try {
      const title = fill(tr('Compose {p} 올리는 중', 'Bringing up Compose {p}'), { p: plan.project })
      let ok: boolean
      if (engine) {
        let docker: DockerCli
        try {
          docker = this.backend().engine(engine) as DockerCli
        } catch (error) {
          void vscode.window.showErrorMessage(errorMessage(error))
          return
        }
        ok = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (progress, token) => {
          const handle = docker.composeUp(plan.project, plan.file, plan.activeProfiles, rebuild, (line) => {
            if (!line.trim()) return
            this.output.info(line)
            progress.report({ message: line.slice(0, 80) })
          })
          const sub = token.onCancellationRequested(() => handle.dispose())
          try {
            await handle.done
            return !token.isCancellationRequested
          } catch (error) {
            void vscode.window.showErrorMessage(`${title}: ${errorMessage(error)}`)
            return false
          } finally {
            sub.dispose()
          }
        })
      } else {
        let steps: Step[]
        try {
          steps = upSteps(plan, await this.existing(), rebuild)
        } catch (error) {
          void vscode.window.showErrorMessage(errorMessage(error))
          return
        }
        ok = await this.execute(title, steps)
      }
      await this.store.refresh()
      if (ok) void vscode.window.showInformationMessage(fill(tr('Compose {p}을(를) 올렸습니다.', 'Brought up Compose {p}.'), { p: plan.project }))
    } finally {
      this.running = false
      this.plan(profiles)
    }
  }

  /**
   * 프로젝트를 내린다(기대는 쪽부터 멈추고 지운 뒤 프로젝트 네트워크를 지운다). 기본 선택은 이름 있는 볼륨(데이터)을 남기며,
   * 볼륨도 지우기 선택 시 wslc는 익명 볼륨만, Docker 엔진(`docker compose down --volumes`)은 이름 있는 볼륨까지 지운다.
   * `group`은 화면의 묶음 이름이다. 묶음 라벨은 설정으로 바뀔 수 있으므로 묶음 이름을 프로젝트로 믿지 않고,
   * 묶음에 든 컨테이너의 Compose 프로젝트 라벨을 읽어 모두 같을 때만 그 프로젝트를 내린다.
   */
  async down(group: string): Promise<void> {
    const members = this.store.containers.filter((c) => c.group === group)
    if (members.length === 0) return
    const engine = members[0]?.engine
    if (members.some((c) => c.engine !== engine)) return
    let backend: MultiBackend['wslc']
    try {
      backend = engine ? this.backend().engine(engine) : this.backend().wslc
    } catch (error) {
      void vscode.window.showErrorMessage(errorMessage(error))
      return
    }
    const title = tr('Compose 내리기', 'Bring down Compose')
    let rows: Awaited<ReturnType<typeof backend.listContainers>>
    try {
      rows = await backend.listContainers()
    } catch (error) {
      void vscode.window.showErrorMessage(`${title}: ${errorMessage(error)}`)
      return
    }
    const ids = new Set(members.map((c) => displayKey(c.id)))
    const projects = new Set(rows.filter((r) => ids.has(str(r.ID))).map((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] ?? ''))
    const [project] = [...projects]
    if (projects.size !== 1 || !project) {
      void vscode.window.showInformationMessage(
        tr('이 묶음은 Compose 프로젝트 하나가 아닙니다(Compose 프로젝트 라벨이 없거나 서로 다릅니다).', "This group isn't a single Compose project (the Compose project labels are missing or differ)."),
      )
      return
    }
    // 실제로 지울 것: 그 프로젝트 라벨이 붙은 컨테이너 전부(화면의 묶음과 같은지 확인한 뒤).
    const targets = rows.filter((r) => parseLabels(str(r.Labels))[LABEL_PROJECT] === project)
    const prompt = downConfirmText(
      project,
      targets.map((r) => toContainer(r, []).name),
      Boolean(engine),
    )
    const choice = await vscode.window.showWarningMessage(
      prompt.message,
      { modal: true, detail: prompt.detail },
      prompt.keep,
      prompt.withVolumes,
    )
    if (!choice) return
    const volumes = choice === prompt.withVolumes
    for (const c of members) this.store.expectExit(c.id)
    const running = fill(tr('Compose {p} 내리는 중', 'Bringing down Compose {p}'), { p: project })
    let ok = false
    try {
      if (engine) {
        const out = await (backend as DockerCli).composeDown(project, volumes)
        if (out) this.output.info(out)
        ok = true
      } else {
        const nets = await backend.listNetworks()
        const containers = targets.map((r) => downContainer(toContainer(r, []), parseLabels(str(r.Labels))))
        const networks = nets.filter((n) => parseLabels(str(n.Labels))[LABEL_PROJECT] === project).map((n) => str(n.Name))
        ok = await this.execute(running, downSteps(containers, networks, volumes))
      }
    } catch (error) {
      void vscode.window.showErrorMessage(`${running}: ${errorMessage(error)}`)
    }
    await this.store.refresh()
    if (ok) void vscode.window.showInformationMessage(fill(tr('Compose {p}을(를) 내렸습니다.', 'Brought down Compose {p}.'), { p: project }))
  }
}
