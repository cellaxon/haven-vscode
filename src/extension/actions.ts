// 사용자 동작 처리. 확인(모달)·진행 표시·오류 알림·터미널·문서 열기처럼 VS Code가 잘하는 것은
// VS Code 것을 쓴다. 사이드바·상세 패널·명령 팔레트가 모두 이 한곳을 거친다.
//
// Haven Desktop의 규칙을 따른다.
// - 파괴적 동작(삭제·정리·강제 종료)은 언제나 확인을 받는다.
// - 실패 문구는 wslc가 낸 그대로 보인다(현지화되어 있으므로 해석하지 않는다).
// - 사용자가 멈춘 컨테이너는 "예기치 않은 종료"로 알리지 않는다.

import { readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { downloadName, downloadNameError } from './local-files'
import { maskPersonal, maskSummary, personalFromEnv } from './diag'
import { canRetry, type TransferLog } from './transfers'
import { checkUpdate, fetchHttp, type Http, type TokenCache } from './registry'
import { joinContainerPath, parentContainerPath } from './wslc/validate'
import { normalizeSetting, SESSION_KEYS, SettingsText, settingsPath } from './wslc/settings-file'
import { currentSession } from './views/sidebar'
import * as vscode from 'vscode'
import { fill, tr } from '../shared/i18n'
import type { ContainerSummary, Page, TransferEntry, TransferItem, TransferKind } from '../shared/model'
import type {
  ContainerAction,
  DetailTab,
  FormKind,
  FormSubmission,
  GroupAction,
  BrowsePurpose,
  HostCommand,
  ImageAction,
  NetworkAction,
  VolumeAction,
} from '../shared/protocol'
import type { Config } from './config'
import type { Store } from './store'
import { errorMessage, WslcError } from './wslc/errors'
import { ALL_RESTART_POLICIES_SINCE, wslcSupportsRestart } from '../shared/capabilities'
import { buildArgs, FormError, networkArgs, runArgs, volumeArgs } from './wslc/forms'
import { maskEnv } from './wslc/parse'
import type { StreamHandle } from './wslc/runner'
import { isEngineKey as isObjectId, type MultiBackend } from './engines'
import { displayKey, qualify } from '../shared/engine-keys'

/** 화면 쪽 기능(순환 의존을 피하려고 인터페이스로 받는다). */
export interface Ui {
  openDetails(id: string, tab?: DetailTab): void
  openForm(form: FormKind, image?: string, values?: Record<string, string>): Promise<void>
  navigate(page: Page): Promise<void>
}

export interface FormReply {
  ok: boolean
  field?: string
  message?: string
}

export class Actions {
  private readonly store: Store
  private readonly backend: () => MultiBackend
  private readonly config: () => Config
  private readonly output: vscode.LogOutputChannel
  private readonly ui: Ui
  private readonly logDir: vscode.Uri
  readonly transfers: TransferLog

  constructor(deps: { store: Store; backend: () => MultiBackend; config: () => Config; output: vscode.LogOutputChannel; ui: Ui; logDir: vscode.Uri; transfers: TransferLog }) {
    this.store = deps.store
    this.backend = deps.backend
    this.config = deps.config
    this.output = deps.output
    this.ui = deps.ui
    this.logDir = deps.logDir
    this.transfers = deps.transfers
  }

  // ── 공용 ────────────────────────────────────────────────────────────

  private async confirm(message: string, detail: string, button: string): Promise<boolean> {
    const choice = await vscode.window.showWarningMessage(message, { modal: true, detail }, button)
    return choice === button
  }

  private fail(what: string, error: unknown): void {
    if (error instanceof WslcError && error.kind === 'cancelled') return
    const message = errorMessage(error)
    this.output.error(`${what}: ${message}`)
    void vscode.window.showErrorMessage(`${what}: ${message}`, tr('기록 보기', 'Show log')).then((choice) => {
      if (choice) this.output.show(true)
    })
  }

  private info(message: string): void {
    void vscode.window.showInformationMessage(message)
  }

  private name(id: string): string {
    return this.store.container(id)?.name ?? id.slice(0, 12)
  }

  /** 줄 단위로 진행되는 작업(받기·올리기·빌드)을 알림 진행 표시와 출력 창에 보인다. 취소할 수 있다. */
  private async streamTask(title: string, start: (onLine: (line: string) => void) => StreamHandle): Promise<boolean> {
    this.output.info(`── ${title}`)
    return vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title, cancellable: true },
      async (progress, token) => {
        let handle: StreamHandle | undefined
        try {
          handle = start((line) => {
            if (!line.trim()) return
            this.output.info(line)
            progress.report({ message: line.length > 80 ? `${line.slice(0, 77)}…` : line })
          })
          const cancel = token.onCancellationRequested(() => handle?.dispose())
          try {
            await handle.done
          } finally {
            cancel.dispose()
          }
          if (token.isCancellationRequested) {
            this.output.info(tr('취소했습니다.', 'Cancelled.'))
            return false
          }
          return true
        } catch (error) {
          this.fail(title, error)
          return false
        }
      },
    )
  }

  private async openJson(title: string, value: unknown): Promise<void> {
    const doc = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify(value, null, 2) })
    await vscode.window.showTextDocument(doc, { preview: true })
    this.output.debug(`opened ${title}`)
  }

  // ── 컨테이너 ────────────────────────────────────────────────────────

  async container(action: ContainerAction, id: string): Promise<void> {
    if (!isObjectId(id)) return
    const container = this.store.container(id)
    const name = container?.name ?? id.slice(0, 12)
    switch (action) {
      case 'details':
        this.ui.openDetails(id, 'info')
        return
      case 'logs':
        this.ui.openDetails(id, 'logs')
        return
      case 'files':
        this.ui.openDetails(id, 'files')
        return
      case 'terminal':
        return this.terminal(id, 'exec')
      case 'attach':
        return this.terminal(id, 'attach')
      case 'inspect':
        return this.inspect('container', id, name)
      case 'copyId':
        await vscode.env.clipboard.writeText(id)
        return
      case 'remove':
        return this.removeContainers([id])
      case 'export':
        return this.exportContainer(id, name)
      case 'kill':
        if (!(await this.confirm(fill(tr('{name}을(를) 강제 종료할까요?', 'Kill {name}?'), { name }), tr('프로세스에 SIGKILL을 보내 바로 끝냅니다. 저장하지 않은 데이터는 잃을 수 있습니다.', 'Sends SIGKILL to end the process right away. Unsaved data may be lost.'), tr('강제 종료', 'Kill')))) {
          return
        }
        return this.lifecycle('kill', [id])
      default:
        return this.lifecycle(action, [id])
    }
  }

  async containers(action: GroupAction, ids: string[]): Promise<void> {
    const valid = ids.filter(isObjectId)
    if (valid.length === 0) return
    if (action === 'remove') return this.removeContainers(valid)
    return this.lifecycle(action, valid)
  }

  private label(action: 'start' | 'stop' | 'restart' | 'kill' | 'remove'): string {
    return {
      start: tr('시작', 'Start'),
      stop: tr('중지', 'Stop'),
      restart: tr('재시작', 'Restart'),
      kill: tr('강제 종료', 'Kill'),
      remove: tr('삭제', 'Remove'),
    }[action]
  }

  /** 여러 개면 차례로 하고 실패는 모아서 한 번에 알린다. */
  private async lifecycle(action: 'start' | 'stop' | 'restart' | 'kill', ids: string[]): Promise<void> {
    const backend = this.backend()
    const failures: string[] = []
    for (const id of ids) {
      const c = this.store.container(id)
      if (action === 'start' && c?.running) continue
      if ((action === 'stop' || action === 'kill') && c && !c.running) continue
      if (action === 'stop' || action === 'kill' || action === 'restart') this.store.expectExit(id)
      this.store.setBusy(id, action)
      try {
        await backend[action](id)
        if (action === 'restart') this.store.clearExpectedExit(id)
      } catch (error) {
        failures.push(`${this.name(id)}: ${errorMessage(error)}`)
      } finally {
        this.store.setBusy(id, undefined)
      }
    }
    await this.store.refresh(['containers'])
    if (failures.length > 0) this.fail(this.label(action), new Error(failures.join('\n')))
  }

  private async removeContainers(ids: string[]): Promise<void> {
    const list = ids.map((id) => this.store.container(id)).filter((c): c is ContainerSummary => !!c)
    const running = list.filter((c) => c.running)
    const names = list.map((c) => c.name)
    const message =
      names.length === 1
        ? fill(tr('컨테이너 {name}을(를) 삭제할까요?', 'Remove container {name}?'), { name: names[0] ?? '' })
        : fill(tr('컨테이너 {n}개를 삭제할까요?', 'Remove {n} containers?'), { n: names.length })
    const detail = [
      names.length > 1 ? names.join(', ') : '',
      running.length > 0 ? tr('실행 중인 컨테이너는 먼저 멈춥니다.', 'Running containers are stopped first.') : '',
      tr('이름 없는 볼륨도 함께 지웁니다. 이름 있는 볼륨은 남습니다.', 'Anonymous volumes are removed too. Named volumes are kept.'),
    ]
      .filter(Boolean)
      .join('\n\n')
    if (!(await this.confirm(message, detail, tr('삭제', 'Remove')))) return
    const backend = this.backend()
    const failures: string[] = []
    for (const c of list) {
      this.store.expectExit(c.id)
      this.store.setBusy(c.id, 'remove')
      try {
        await backend.remove(c.id, { force: c.running, volumes: true })
      } catch (error) {
        failures.push(`${c.name}: ${errorMessage(error)}`)
      } finally {
        this.store.setBusy(c.id, undefined)
      }
    }
    await this.store.refresh(['containers', 'volumes'])
    if (failures.length > 0) this.fail(this.label('remove'), new Error(failures.join('\n')))
  }

  /** 멈춘 컨테이너의 파일 시스템을 tar로 내보낸다(이미지 저장과 달리 레이어·설정 없이 파일만). */
  private async exportContainer(id: string, name: string): Promise<void> {
    if (this.store.container(id)?.running) {
      this.info(tr('실행 중인 컨테이너는 내보낼 수 없습니다. 먼저 중지하세요.', "A running container can't be exported. Stop it first."))
      return
    }
    const target = await vscode.window.showSaveDialog({
      title: fill(tr('{name}의 파일 시스템 내보내기', 'Export the filesystem of {name}'), { name }),
      defaultUri: vscode.Uri.joinPath(this.defaultFolder(), `${name}.tar`),
      filters: { 'Tar archive': ['tar'] },
    })
    if (!target) return
    const ok = await this.transfer('export', 'down', name, [{ from: name, to: target.fsPath }], id)
    if (ok) this.info(fill(tr('{name}을(를) {path}(으)로 내보냈습니다.', 'Exported {name} to {path}.'), { name, path: target.fsPath }))
  }

  /** 파일 시스템 tar(내보내기로 만든 것)를 이미지로 가져온다. */
  private async importImage(): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      title: tr('가져올 파일 시스템 tar', 'Filesystem tar to import'),
      canSelectMany: false,
      filters: { 'Tar archive': ['tar'] },
      defaultUri: this.defaultFolder(),
    })
    const file = picked?.[0]
    if (!file) return
    const base = (file.path.split('/').pop() ?? 'imported').replace(/\.tar$/i, '')
    const reference = await vscode.window.showInputBox({
      title: tr('가져올 이미지 이름', 'Name for the imported image'),
      prompt: tr('저장소:태그 (비우면 이름 없이)', 'repository:tag (leave empty for none)'),
      value: `${base.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}:imported`,
      validateInput: (v) => (!v.trim() || (!/\s/.test(v.trim()) && !v.trim().startsWith('-')) ? undefined : tr('이미지 이름 형식이 아닙니다.', 'Not a valid image name.')),
    })
    if (reference === undefined) return
    const ok = await this.transfer('import', 'up', reference.trim() || base, [{ from: file.fsPath, to: reference.trim() }])
    await this.store.refresh(['images'])
    if (ok) this.info(fill(tr('{ref}(으)로 가져왔습니다.', 'Imported as {ref}.'), { ref: reference.trim() || tr('이름 없는 이미지', 'an untagged image') }))
  }

  private terminal(id: string, mode: 'exec' | 'attach'): void {
    const c = this.store.container(id)
    if (c && !c.running) {
      this.info(fill(tr('{name}이(가) 실행 중이 아닙니다.', '{name} is not running.'), { name: c.name }))
      return
    }
    if (c?.paused) {
      this.info(fill(tr('{name}이(가) 일시 중지되어 있습니다.', '{name} is paused.'), { name: c.name }))
      return
    }
    try {
      const backend = this.backend()
      const command = mode === 'exec' ? backend.terminalCommand(id, this.config().shell) : backend.attachCommand(id)
      const name = c?.name ?? id.slice(0, 12)
      const terminal = vscode.window.createTerminal({
        name: mode === 'exec' ? `Haven: ${name}` : `Haven: ${name} (attach)`,
        shellPath: command.program,
        shellArgs: command.args,
        iconPath: new vscode.ThemeIcon(mode === 'exec' ? 'terminal' : 'plug'),
      })
      terminal.show()
      if (mode === 'exec') {
        // wslc 3.0.5는 창을 닫아도 셸 프로세스를 컨테이너 안에 남긴다(Haven Desktop 안내와 같음).
        this.output.info(tr(`${name}: 셸을 종료할 때는 창을 닫기 전에 exit를 입력하세요.`, `${name}: type exit before closing the terminal to end the shell cleanly.`))
      }
    } catch (error) {
      this.fail(tr('터미널', 'Terminal'), error)
    }
  }

  private async inspect(kind: 'container' | 'image' | 'volume' | 'network', id: string, title: string): Promise<void> {
    try {
      const rows = await this.backend().inspect(kind, id)
      if (kind === 'container' && !this.config().revealEnv) {
        for (const row of rows) {
          const config = row.Config as { Env?: unknown } | undefined
          if (config && Array.isArray(config.Env)) config.Env = config.Env.map((e) => maskEnv(String(e)))
        }
      }
      await this.openJson(title, rows.length === 1 ? rows[0] : rows)
    } catch (error) {
      this.fail(tr('검사', 'Inspect'), error)
    }
  }

  // ── 이미지 ──────────────────────────────────────────────────────────

  async image(action: ImageAction, ref: string): Promise<void> {
    const image = this.store.images.find((i) => i.reference === ref || i.id === ref)
    switch (action) {
      case 'run':
        await this.ui.openForm('run', ref)
        return
      case 'copy':
        await vscode.env.clipboard.writeText(ref)
        return
      case 'inspect':
        return this.inspect('image', ref, ref)
      case 'pull':
        return this.pull(ref)
      case 'checkUpdate':
        return this.checkUpdates([ref])
      case 'remove': {
        const used = image?.containers ?? 0
        const detail =
          used > 0
            ? fill(tr('컨테이너 {n}개가 이 이미지를 씁니다. 강제로 지우면 태그만 빠지고 컨테이너는 남습니다.', '{n} containers use this image. Force removal only drops the tag; the containers stay.'), { n: used })
            : tr('이 이미지를 다시 쓰려면 다시 받아야 합니다.', "You'll need to pull it again to use it.")
        if (!(await this.confirm(fill(tr('이미지 {ref}을(를) 지울까요?', 'Remove image {ref}?'), { ref }), detail, used > 0 ? tr('강제로 삭제', 'Force remove') : tr('삭제', 'Remove')))) return
        try {
          const out = await this.backend().removeImage(ref, used > 0)
          if (out) this.output.info(out)
        } catch (error) {
          this.fail(tr('이미지 삭제', 'Remove image'), error)
        }
        await this.store.refresh(['images'])
        return
      }
      case 'tag': {
        const target = await vscode.window.showInputBox({
          title: fill(tr('{ref}에 태그 붙이기', 'Tag {ref}'), { ref }),
          prompt: tr('새 이름:태그', 'New name:tag'),
          value: image && !image.dangling ? image.repository : '',
          validateInput: (v) => (v.trim() && !/\s/.test(v) && !v.startsWith('-') ? undefined : tr('이미지 이름 형식이 아닙니다.', 'Not a valid image name.')),
        })
        if (!target) return
        try {
          await this.backend().tagImage(ref, target.trim())
        } catch (error) {
          this.fail(tr('태그', 'Tag'), error)
        }
        await this.store.refresh(['images'])
        return
      }
      case 'push': {
        const ok = await this.streamTask(fill(tr('{ref} 올리는 중', 'Pushing {ref}'), { ref }), (onLine) => this.backend().push(ref, onLine))
        if (ok) this.info(fill(tr('{ref}을(를) 올렸습니다.', 'Pushed {ref}.'), { ref }))
        return
      }
      case 'save': {
        const fileName = `${ref.replace(/[\\/:*?"<>|@]+/g, '_')}.tar`
        const target = await vscode.window.showSaveDialog({
          title: fill(tr('{ref}을(를) tar 파일로 저장', 'Save {ref} as a tar file'), { ref }),
          defaultUri: vscode.Uri.joinPath(this.defaultFolder(), fileName),
          filters: { 'Tar archive': ['tar'] },
        })
        if (!target) return
        await this.transfer('imageSave', 'down', ref, [{ from: ref, to: target.fsPath }])
        return
      }
    }
  }

  private defaultFolder(): vscode.Uri {
    return vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(homedir())
  }

  // ── 볼륨·네트워크 ───────────────────────────────────────────────────

  async volume(action: VolumeAction, name: string): Promise<void> {
    if (!isObjectId(name)) return
    const volume = this.store.volumes.find((v) => v.name === name)
    switch (action) {
      case 'copy':
        await vscode.env.clipboard.writeText(name)
        return
      case 'inspect':
        return this.inspect('volume', name, name)
      case 'remove': {
        const users = volume?.usedBy ?? []
        if (users.length > 0) {
          this.info(fill(tr('{name}은(는) 컨테이너가 쓰고 있어 지울 수 없습니다: {users}', "{name} is in use and can't be removed: {users}"), { name, users: users.join(', ') }))
          return
        }
        if (!(await this.confirm(fill(tr('볼륨 {name}을(를) 지울까요?', 'Remove volume {name}?'), { name }), tr('볼륨 안의 데이터가 모두 지워집니다. 되돌릴 수 없습니다.', "All data in the volume is deleted. This can't be undone."), tr('삭제', 'Remove')))) return
        try {
          await this.backend().removeVolume(name)
        } catch (error) {
          this.fail(tr('볼륨 삭제', 'Remove volume'), error)
        }
        await this.store.refresh(['volumes'])
        return
      }
    }
  }

  async network(action: NetworkAction, name: string): Promise<void> {
    if (!isObjectId(name)) return
    const network = this.store.networks.find((n) => n.name === name)
    switch (action) {
      case 'copy':
        await vscode.env.clipboard.writeText(name)
        return
      case 'inspect':
        return this.inspect('network', name, name)
      case 'remove': {
        if (network?.builtin) return
        if (network && network.usedBy.length > 0) {
          this.info(fill(tr('{name}에 연결된 컨테이너가 있어 지울 수 없습니다: {users}', "{name} has connected containers and can't be removed: {users}"), { name, users: network.usedBy.join(', ') }))
          return
        }
        if (!(await this.confirm(fill(tr('네트워크 {name}을(를) 지울까요?', 'Remove network {name}?'), { name }), '', tr('삭제', 'Remove')))) return
        try {
          await this.backend().removeNetwork(name)
        } catch (error) {
          this.fail(tr('네트워크 삭제', 'Remove network'), error)
        }
        await this.store.refresh(['networks'])
        return
      }
      case 'connect': {
        const candidates = this.store.containers.filter((c) => !c.networks.includes(name))
        const pick = await vscode.window.showQuickPick(
          candidates.map((c) => ({ label: c.name, description: c.image, id: c.id })),
          { title: fill(tr('{name}에 연결할 컨테이너', 'Container to connect to {name}'), { name }) },
        )
        if (!pick) return
        try {
          await this.backend().connectNetwork(name, pick.id)
        } catch (error) {
          this.fail(tr('네트워크 연결', 'Connect network'), error)
        }
        await this.store.refresh(['containers'])
        return
      }
      case 'disconnect': {
        const users = this.store.containers.filter((c) => c.networks.includes(name))
        const pick = await vscode.window.showQuickPick(
          users.map((c) => ({ label: c.name, description: c.image, id: c.id })),
          { title: fill(tr('{name}에서 끊을 컨테이너', 'Container to disconnect from {name}'), { name }) },
        )
        if (!pick) return
        try {
          await this.backend().disconnectNetwork(name, pick.id)
        } catch (error) {
          this.fail(tr('네트워크 끊기', 'Disconnect network'), error)
        }
        await this.store.refresh(['containers'])
        return
      }
    }
  }

  // ── 양식 ────────────────────────────────────────────────────────────

  async submit(form: FormSubmission): Promise<FormReply> {
    try {
      switch (form.kind) {
        case 'run': {
          // Docker에서 고른 뒤 만들 곳을 wslc로 바꾼 경우도 여기서 걸린다.
          const connection = this.store.connection
          if (!form.engine && !wslcSupportsRestart(form.restart, connection.status === 'ready' ? connection.version : undefined)) {
            return {
              ok: false,
              field: 'restart',
              message: tr(`${form.restart}은(는) wslc ${ALL_RESTART_POLICIES_SINCE}부터 쓸 수 있습니다.`, `${form.restart} needs wslc ${ALL_RESTART_POLICIES_SINCE} or later.`),
            }
          }
          const args = runArgs(form)
          const id = await this.backend().engine(form.engine).run(args)
          await this.store.refresh(['containers', 'volumes'])
          this.info(fill(tr('{name}을(를) 시작했습니다.', 'Started {name}.'), { name: this.name(id) || form.image }))
          return { ok: true }
        }
        case 'build': {
          const args = buildArgs(form)
          const name = form.tag.trim() || form.context.split(/[\\/]/).filter(Boolean).pop() || 'image'
          void this.runBuild(args, name, form.engine)
          return { ok: true }
        }
        case 'wslcSettings':
          return await this.saveWslcSettings(form)
        case 'pull': {
          const reference = form.reference.trim()
          if (!reference || /\s/.test(reference) || reference.startsWith('-')) {
            return { ok: false, field: 'reference', message: tr('이미지 이름 형식이 아닙니다.', 'Not a valid image name.') }
          }
          void this.pull(form.engine ? qualify(form.engine, reference) : reference)
          return { ok: true }
        }
        case 'volume': {
          const name = await this.backend().engine(form.engine).createVolume(volumeArgs(form))
          await this.store.refresh(['volumes'])
          this.info(fill(tr('볼륨 {name}을(를) 만들었습니다.', 'Created volume {name}.'), { name: form.name || name }))
          return { ok: true }
        }
        case 'network': {
          await this.backend().engine(form.engine).createNetwork(networkArgs(form))
          await this.store.refresh(['networks'])
          this.info(fill(tr('네트워크 {name}을(를) 만들었습니다.', 'Created network {name}.'), { name: form.name }))
          return { ok: true }
        }
      }
    } catch (error) {
      if (error instanceof FormError) return { ok: false, field: error.field, message: error.message }
      this.output.error(errorMessage(error))
      return { ok: false, message: errorMessage(error) }
    }
  }

  async pull(reference: string): Promise<void> {
    const ok = await this.streamTask(fill(tr('{ref} 받는 중', 'Pulling {ref}'), { ref: displayKey(reference) }), (onLine) => this.backend().pull(reference, onLine))
    await this.store.refresh(['images'])
    if (ok) this.info(fill(tr('{ref}을(를) 받았습니다.', 'Pulled {ref}.'), { ref: displayKey(reference) }))
  }

  /** Dockerfile(탐색기 우클릭) 또는 폴더에서 빌드 양식을 연다. 고른 경로를 미리 채운다. */
  async build(target?: vscode.Uri): Promise<void> {
    const values: Record<string, string> = {}
    if (target && /dockerfile|containerfile/i.test(target.path.split('/').pop() ?? '')) {
      values.dockerfile = target.fsPath
      values.context = vscode.Uri.joinPath(target, '..').fsPath
    } else if (target) {
      values.context = target.fsPath
    } else {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri
      if (folder) values.context = folder.fsPath
    }
    const folder = (values.context ?? '').split(/[\\/]/).filter(Boolean).pop()
    if (folder) values.tag = `${folder.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}:latest`
    await this.ui.openForm('build', undefined, values)
  }

  private async runBuild(args: string[], name: string, engine: string): Promise<void> {
    this.output.show(true)
    const ok = await this.streamTask(fill(tr('{name} 빌드 중', 'Building {name}'), { name }), (onLine) => this.backend().engine(engine).build(args, onLine))
    await this.store.refresh(['images'])
    if (ok) this.info(fill(tr('{name}을(를) 빌드했습니다.', 'Built {name}.'), { name }))
  }

  /** 양식의 "찾아보기…" 단추. 고르지 않으면 undefined. */
  async browse(purpose: BrowsePurpose): Promise<string | undefined> {
    const defaultUri = this.defaultFolder()
    const picked =
      purpose === 'buildContext'
        ? await vscode.window.showOpenDialog({ title: tr('빌드 컨텍스트 폴더', 'Build context folder'), canSelectFolders: true, canSelectFiles: false, defaultUri })
        : purpose === 'dockerfile'
          ? await vscode.window.showOpenDialog({ title: 'Dockerfile', canSelectFiles: true, defaultUri })
          : purpose === 'envFile'
            ? await vscode.window.showOpenDialog({ title: tr('env 파일', 'Env file'), canSelectFiles: true, defaultUri })
            : await vscode.window.showOpenDialog({ title: tr('가져올 tar 파일', 'Tar file to import'), canSelectFiles: true, filters: { 'Tar archive': ['tar'] }, defaultUri })
    return picked?.[0]?.fsPath
  }

  // ── 이미지 새 버전 ─────────────────────────────────────────────────

  /** 테스트에서 바꿔 끼운다. */
  http: Http = fetchHttp

  /**
   * 레지스트리에 태그의 지금 digest를 묻는다(Haven Desktop image_updates.rs). 고른 이미지, 없으면 태그가 있는
   * 모든 이미지를 하나씩 차례로 묻는다(레지스트리 요청 횟수 제한을 아끼려고). 누를 때만 돈다.
   */
  async checkUpdates(refs?: string[]): Promise<void> {
    const images = this.store.images.filter((i) => !i.dangling && (!refs || refs.includes(i.reference)))
    if (images.length === 0) {
      this.info(tr('확인할 이미지가 없습니다(태그가 있는 이미지만 확인합니다).', 'No images to check (only tagged images are checked).'))
      return
    }
    for (const image of images) this.store.setUpdate(image.reference, { status: 'checking' })
    const tokens: TokenCache = new Map()
    let newer = 0
    for (const image of images) {
      try {
        const [raw] = await this.backend().inspect('image', image.reference)
        const digests = Array.isArray(raw?.RepoDigests) ? raw.RepoDigests.filter((d): d is string => typeof d === 'string') : []
        // Docker 엔진 이미지는 키의 접두어를 떼고 레지스트리 이름으로 묻는다.
        const result = await checkUpdate(this.http, displayKey(image.reference), digests, tokens)
        this.store.updatedIds.set(image.reference, image.id)
        this.store.setUpdate(image.reference, result)
        if (result.status === 'newVersion') newer++
      } catch (error) {
        this.store.setUpdate(image.reference, { status: 'failed', message: errorMessage(error) })
      }
    }
    if (!refs) {
      this.info(
        newer > 0
          ? fill(tr('새 버전이 있는 이미지 {n}개', '{n} images have a newer version'), { n: newer })
          : tr('확인한 이미지는 모두 최신입니다.', 'The checked images are up to date.'),
      )
    }
  }

  // ── 파일 전송 ──────────────────────────────────────────────────────

  /** 기록에 남는 파일 전송. 항목을 차례로 하고(진행 알림·취소), 실패한 항목이 있으면 모아 알린다. */
  async transfer(
    kind: TransferKind,
    direction: 'up' | 'down',
    target: string,
    items: { from: string; to: string; size?: number }[],
    containerId?: string,
  ): Promise<boolean> {
    const id = this.transfers.begin(kind, direction, target, items, containerId)
    return this.runTransfer(id, items.map((_, i) => i))
  }

  private transferTitle(entry: TransferEntry): string {
    const t = entry.target
    switch (entry.kind) {
      case 'files':
        return entry.direction === 'down'
          ? fill(tr('{t}에서 받는 중', 'Copying from {t}'), { t })
          : fill(tr('{t}(으)로 올리는 중', 'Copying to {t}'), { t })
      case 'imageSave':
        return fill(tr('{t} 저장 중', 'Saving {t}'), { t })
      case 'imageLoad':
        return fill(tr('{t} 불러오는 중', 'Loading {t}'), { t })
      case 'export':
        return fill(tr('{t} 내보내는 중', 'Exporting {t}'), { t })
      case 'import':
        return fill(tr('{t}(으)로 가져오는 중', 'Importing as {t}'), { t })
    }
  }

  /** 항목 하나를 실제로 옮긴다(처음과 다시 하기가 같은 길을 쓴다). */
  private async runItem(entry: TransferEntry, item: TransferItem, signal: AbortSignal): Promise<void> {
    const backend = this.backend()
    const container = entry.containerId ?? ''
    switch (entry.kind) {
      case 'files':
        if (entry.direction === 'down') await backend.copyFromContainer(container, item.from, dirname(item.to), signal)
        else await backend.copyToContainer(container, item.from, parentContainerPath(item.to), signal)
        return
      case 'imageSave':
        return backend.saveImage(entry.target, item.to, signal)
      case 'imageLoad': {
        const out = await backend.loadImage(item.from, signal)
        if (out) this.output.info(out)
        return
      }
      case 'export':
        return backend.exportContainer(container, item.to, signal)
      case 'import': {
        const out = await backend.importImage(item.from, item.to, signal)
        if (out) this.output.info(out)
        return
      }
    }
  }

  private runTransfer(id: number, indexes: number[]): Thenable<boolean> {
    const entry = this.transfers.get(id)
    if (!entry) return Promise.resolve(false)
    const title = this.transferTitle(entry)
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (progress, token) => {
      const abort = new AbortController()
      const sub = token.onCancellationRequested(() => abort.abort())
      const failures: string[] = []
      try {
        for (const [n, index] of indexes.entries()) {
          const item = entry.items[index]
          if (!item) continue
          if (abort.signal.aborted) {
            this.transfers.update(id, index, 'interrupted')
            continue
          }
          if (indexes.length > 1) progress.report({ message: `${n + 1}/${indexes.length} ${basename(item.from.replace(/\/+$/, ''))}`, increment: 100 / indexes.length })
          try {
            await this.runItem(entry, item, abort.signal)
            this.transfers.update(id, index, 'done')
          } catch (error) {
            const cancelled = abort.signal.aborted || (error instanceof WslcError && error.kind === 'cancelled')
            // 실패 글에는 경로가 들어 있으므로 진단 기록에는 남기지 않고 전송 기록에만 둔다.
            this.transfers.update(id, index, cancelled ? 'interrupted' : 'failed', cancelled ? undefined : errorMessage(error))
            if (!cancelled) failures.push(`${basename(item.from)}: ${errorMessage(error)}`)
          }
        }
      } finally {
        sub.dispose()
      }
      if (failures.length > 0) {
        const show = tr('전송 기록 보기', 'Show transfers')
        void vscode.window.showErrorMessage(`${title}: ${failures.join('\n')}`, show).then((choice) => {
          if (choice) void this.ui.navigate('activity')
        })
      }
      return failures.length === 0 && !abort.signal.aborted
    })
  }

  async retryTransfer(id: number): Promise<void> {
    const entry = this.transfers.get(id)
    if (!entry || !canRetry(entry)) return
    if (entry.containerId && !this.store.container(entry.containerId)) {
      this.info(tr('그 컨테이너가 이제 없어 다시 할 수 없습니다.', 'That container no longer exists, so it cannot be retried.'))
      return
    }
    const indexes = this.transfers.restart(id)
    await this.runTransfer(id, indexes)
    if (entry.kind === 'imageLoad' || entry.kind === 'import') await this.store.refresh(['images'])
  }

  /** Windows 쪽 파일을 탐색기에서 보인다. */
  async revealTransfer(id: number): Promise<void> {
    const entry = this.transfers.get(id)
    const item = entry?.items.find((i) => i.status === 'done') ?? entry?.items[0]
    if (!entry || !item) return
    const local = entry.direction === 'down' ? item.to : item.from
    if (!local) return
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(local))
  }

  /** 컨테이너 파일을 Windows 폴더로 받는다(상세 패널의 받기). */
  async downloadFromContainer(id: string, paths: string[]): Promise<void> {
    const name = this.name(id)
    const picked = await vscode.window.showOpenDialog({
      title: fill(tr('{name}에서 받을 폴더', 'Folder to save files from {name}'), { name }),
      canSelectFolders: true,
      canSelectFiles: false,
      defaultUri: this.defaultFolder(),
    })
    const folder = picked?.[0]
    if (!folder) return
    const items: { from: string; to: string }[] = []
    for (const p of paths) {
      const file = downloadName(p)
      if (!file) {
        void vscode.window.showErrorMessage(downloadNameError(p))
        return
      }
      items.push({ from: p, to: join(folder.fsPath, file) })
    }
    await this.transfer('files', 'down', name, items, id)
  }

  /** Windows 파일을 컨테이너 폴더로 올린다(상세 패널의 올리기). 올린 뒤 목록은 부르는 쪽이 다시 읽는다. */
  async uploadToContainer(id: string, dir: string, files?: string[]): Promise<boolean> {
    const name = this.name(id)
    let paths = files
    if (!paths) {
      const picked = await vscode.window.showOpenDialog({
        title: fill(tr('{dir}(으)로 올릴 파일', 'Files to copy into {dir}'), { dir }),
        canSelectMany: true,
        canSelectFiles: true,
        canSelectFolders: false,
        defaultUri: this.defaultFolder(),
      })
      paths = picked?.map((u) => u.fsPath)
    }
    if (!paths?.length) return false
    const items = await Promise.all(
      paths.map(async (p) => {
        const size = await stat(p).then((s) => (s.isFile() ? s.size : undefined)).catch(() => undefined)
        return { from: p, to: joinContainerPath(dir, basename(p)), ...(size !== undefined ? { size } : {}) }
      }),
    )
    return this.transfer('files', 'up', name, items, id)
  }

  /**
   * 세션 자원 설정을 wslc 설정 파일에 쓴다(바꾼 키만, 처음에 .bak). 세션이 시작될 때 읽히므로
   * 다시 시작해야 적용된다는 것을 화면에 남긴다.
   */
  private async saveWslcSettings(form: Record<(typeof SESSION_KEYS)[number], string>): Promise<FormReply> {
    const path = settingsPath()
    if (!path) return { ok: false, message: tr('LOCALAPPDATA를 찾지 못했습니다.', "Couldn't find LOCALAPPDATA.") }
    const text = await SettingsText.read(path)
    let changed = 0
    for (const key of SESSION_KEYS) {
      let value: string | undefined
      try {
        value = normalizeSetting(key, form[key])
      } catch (error) {
        return { ok: false, field: key, message: (error as Error).message }
      }
      if (value === text.get(key)) continue
      try {
        text.set(key, value)
      } catch (error) {
        return { ok: false, message: (error as Error).message }
      }
      changed++
    }
    if (changed === 0) return { ok: true }
    await text.write(path)
    this.output.info(`wslc settings: ${changed} value(s) changed in ${path}`)
    this.store.markSettingsChanged(true)
    await this.store.loadDisk(currentSession())
    this.store.markSettingsChanged(true)
    this.info(tr('저장했습니다. 세션을 다시 시작하면 적용됩니다(시스템 화면에서 세션 종료).', 'Saved. It takes effect when the session restarts (End session on the System page).'))
    return { ok: true }
  }

  // ── 시스템 ──────────────────────────────────────────────────────────

  /** 세션을 끝낸다. 그 세션의 컨테이너가 모두 멈춘다(Haven Desktop과 같은 확인 문구). */
  async endSession(name: string): Promise<void> {
    const own = name === currentSession()
    const detail = [
      tr('이 세션에서 실행 중인 컨테이너가 모두 멈춥니다.', 'Every container running in it will stop.'),
      own
        ? tr('Haven과 wslc 명령이 함께 쓰는 세션입니다. 다음 명령 때 새로 시작되며, 그때 몇 초 걸릴 수 있습니다.', 'This is the session Haven and the wslc command share. It starts again with the next command, which can take a few seconds.')
        : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    if (!(await this.confirm(fill(tr('{name} 세션을 종료할까요?', 'End session {name}?'), { name }), detail, tr('종료', 'End')))) return
    for (const c of this.store.containers) if (c.running && own) this.store.expectExit(c.id)
    try {
      await this.backend().terminateSession(name)
      this.info(fill(tr('{name} 세션을 종료했습니다.', 'Ended session {name}.'), { name }))
    } catch (error) {
      this.fail(tr('세션 종료', 'End session'), error)
    }
    await this.store.loadInfo()
    if (own) {
      this.store.markSettingsChanged(false)
      await this.store.refresh()
    }
  }

  /** wslc 설정 파일을 편집기에서 연다. */
  async openSettingsFile(): Promise<void> {
    const file = this.store.info?.settingsFile
    if (!file) return
    try {
      await vscode.window.showTextDocument(vscode.Uri.file(file), { preview: false })
    } catch (error) {
      this.fail(tr('설정 파일 열기', 'Open settings file'), error)
    }
  }

  /**
   * 보낼 수 있는 진단 기록 사본(Haven Desktop의 "Make a copy to send"). 사용자 폴더·이름·컴퓨터 이름을
   * 가리고, 머리에 버전과 가린 항목을 적어 제목 없는 문서로 연다. 사용자가 읽어 보고 직접 저장·첨부한다.
   */
  async diagnosticReport(): Promise<void> {
    let log = ''
    try {
      const files = (await readdir(this.logDir.fsPath)).filter((f) => f.endsWith('.log'))
      const parts = await Promise.all(files.map((f) => readFile(join(this.logDir.fsPath, f), 'utf8')))
      log = parts.join('\n')
    } catch {
      log = tr('(진단 기록을 읽지 못했습니다)', '(Could not read the diagnostic log)')
    }
    const personal = personalFromEnv()
    const info = this.store.info
    const header = [
      '# CELLAXON Haven diagnostic report (VS Code extension)',
      `extension: ${String(vscode.extensions.getExtension('cellaxon.haven-vscode')?.packageJSON.version ?? '?')}`,
      `vscode: ${vscode.version}`,
      `wslc: ${info?.version ?? (this.store.connection.status === 'ready' ? this.store.connection.version : this.store.connection.status)}`,
      `session manager: ${info?.sessionManagerVersion ?? '?'}`,
      `windows: ${info?.windowsVersion ?? '?'}  kernel: ${info?.kernelVersion ?? '?'}`,
      `program: ${this.store.program}`,
      `masked: ${maskSummary(personal)}`,
      '',
    ].join('\n')
    const doc = await vscode.workspace.openTextDocument({ language: 'log', content: maskPersonal(`${header}\n${log}`, personal) })
    await vscode.window.showTextDocument(doc, { preview: false })
    void vscode.window.showInformationMessage(
      tr('보내기 전에 내용을 읽어 보세요. 사용자 폴더 밖의 경로와 컨테이너·이미지 이름은 그대로 있습니다.', 'Look it over before sending. Paths outside your user folder and container and image names are kept.'),
    )
  }

  // ── 명령 ────────────────────────────────────────────────────────────

  async command(command: HostCommand): Promise<void> {
    switch (command) {
      case 'refresh':
        if (this.store.ready) await this.store.refresh()
        else await this.store.start()
        return
      case 'runContainer':
        return this.ui.openForm('run')
      case 'pullImage':
        return this.ui.openForm('pull')
      case 'createVolume':
        return this.ui.openForm('volume')
      case 'createNetwork':
        return this.ui.openForm('network')
      case 'buildImage':
        return this.build()
      case 'importImage':
        return this.importImage()
      case 'loadImage': {
        const picked = await vscode.window.showOpenDialog({
          title: tr('불러올 이미지 tar 파일', 'Image tar file to load'),
          canSelectMany: false,
          filters: { 'Tar archive': ['tar'] },
          defaultUri: this.defaultFolder(),
        })
        const file = picked?.[0]
        if (!file) return
        const ok = await this.transfer('imageLoad', 'up', basename(file.fsPath), [{ from: file.fsPath, to: '' }])
        await this.store.refresh(['images'])
        if (ok) this.info(tr('이미지를 불러왔습니다.', 'Loaded the image.'))
        return
      }
      case 'pruneContainers':
        return this.prune(
          tr('멈춘 컨테이너를 모두 지울까요?', 'Remove all stopped containers?'),
          tr('실행 중이 아닌 컨테이너가 모두 지워집니다.', 'Every container that is not running is removed.'),
          () => this.backend().pruneContainers(),
          ['containers', 'volumes'],
        )
      case 'checkUpdates':
        return this.checkUpdates()
      case 'pruneImages': {
        const choice = await vscode.window.showWarningMessage(
          tr('쓰지 않는 이미지를 지울까요?', 'Remove unused images?'),
          {
            modal: true,
            detail: tr('태그 없는 이미지만 지우거나, 컨테이너가 쓰지 않는 이미지를 모두 지울 수 있습니다.', 'Remove only untagged images, or every image no container uses.'),
          },
          tr('태그 없는 것만', 'Untagged only'),
          tr('쓰지 않는 것 모두', 'All unused'),
        )
        if (!choice) return
        const all = choice === tr('쓰지 않는 것 모두', 'All unused')
        return this.prune(undefined, undefined, () => this.backend().pruneImages(all), ['images'])
      }
      case 'pruneVolumes':
        return this.prune(
          tr('쓰지 않는 볼륨을 지울까요?', 'Remove unused volumes?'),
          tr('컨테이너가 쓰지 않는 이름 없는 볼륨이 지워집니다. 데이터는 되돌릴 수 없습니다.', "Anonymous volumes no container uses are removed. The data can't be recovered."),
          () => this.backend().pruneVolumes(false),
          ['volumes'],
        )
      case 'pruneNetworks':
        return this.prune(
          tr('쓰지 않는 네트워크를 지울까요?', 'Remove unused networks?'),
          tr('연결된 컨테이너가 없는 사용자 네트워크가 지워집니다.', 'User networks with no connected containers are removed.'),
          () => this.backend().pruneNetworks(),
          ['networks'],
        )
      case 'registryLogin':
        return this.login()
      case 'registryLogout': {
        const server = await vscode.window.showInputBox({ title: tr('레지스트리 로그아웃', 'Registry log out'), prompt: tr('서버(비우면 기본 레지스트리)', 'Server (empty for the default registry)') })
        if (server === undefined) return
        try {
          const out = await this.backend().registryLogout(server)
          this.info(out || tr('로그아웃했습니다.', 'Logged out.'))
        } catch (error) {
          this.fail(tr('로그아웃', 'Log out'), error)
        }
        return
      }
      case 'openSettings':
        await vscode.commands.executeCommand('workbench.action.openSettings', '@ext:cellaxon.haven-vscode')
        return
      case 'showLog':
        this.output.show(true)
        return
      case 'clearTransfers':
        if (await this.confirm(tr('파일 전송 기록을 지울까요?', 'Clear the file transfer history?'), tr('진행 중인 전송은 남깁니다. 파일은 지우지 않습니다.', "Transfers in progress are kept. No files are deleted."), tr('지우기', 'Clear'))) {
          this.transfers.clear()
        }
        return
      case 'clearActivity':
        if (await this.confirm(tr('활동 기록을 지울까요?', 'Clear the activity history?'), '', tr('지우기', 'Clear'))) this.store.clearActivity()
        return
      case 'setupGuide':
        return this.setupGuide()
      case 'manageEngines':
        await vscode.commands.executeCommand('haven.manageEngines')
        return
      case 'composeUp':
        await vscode.commands.executeCommand('haven.composeUp')
        return
    }
  }

  private async prune(message: string | undefined, detail: string | undefined, run: () => Promise<string>, kinds: ('containers' | 'images' | 'volumes' | 'networks')[]): Promise<void> {
    if (message !== undefined && !(await this.confirm(message, detail ?? '', tr('정리', 'Prune')))) return
    try {
      const out = await run()
      if (out) this.output.info(out)
      const summary = out.split(/\r?\n/).filter(Boolean).pop()
      this.info(summary || tr('정리했습니다.', 'Pruned.'))
    } catch (error) {
      this.fail(tr('정리', 'Prune'), error)
    }
    await this.store.refresh(kinds)
  }

  private async login(): Promise<void> {
    const server = await vscode.window.showInputBox({ title: tr('레지스트리 로그인 (1/3)', 'Registry log in (1/3)'), prompt: tr('서버(비우면 기본 레지스트리). 예: ghcr.io', 'Server (empty for the default registry). Example: ghcr.io') })
    if (server === undefined) return
    const username = await vscode.window.showInputBox({
      title: tr('레지스트리 로그인 (2/3)', 'Registry log in (2/3)'),
      prompt: tr('사용자 이름', 'User name'),
      validateInput: (v) => (v.trim() && !/\s/.test(v.trim()) && !v.trim().startsWith('-') ? undefined : tr('공백이 있거나 -로 시작할 수 없습니다.', "Can't contain spaces or start with -.")),
    })
    if (!username) return
    const password = await vscode.window.showInputBox({
      title: tr('레지스트리 로그인 (3/3)', 'Registry log in (3/3)'),
      prompt: tr('암호 또는 토큰. 표준 입력으로만 넘기고 저장하지 않습니다.', "Password or token. It's passed on standard input only and isn't stored."),
      password: true,
      validateInput: (v) => (v ? undefined : tr('암호 또는 토큰을 입력하세요.', 'Enter a password or token.')),
    })
    if (!password) return
    try {
      const out = await this.backend().registryLogin(server, username.trim(), password)
      this.info(out.split(/\r?\n/).filter(Boolean).pop() || tr('로그인했습니다.', 'Logged in.'))
    } catch (error) {
      this.fail(tr('로그인', 'Log in'), error)
    }
  }

  private async setupGuide(): Promise<void> {
    const docs = tr('설치 안내 열기', 'Open install guide')
    const setting = tr('wslc 경로 설정', 'Set wslc path')
    const retry = tr('다시 확인', 'Check again')
    const choice = await vscode.window.showInformationMessage(
      tr('Haven은 WSL에 포함된 wslc 3.0.5 이상이 필요합니다.', 'Haven needs wslc 3.0.5 or later, which ships with WSL.'),
      {
        modal: true,
        detail: tr(
          'PowerShell에서 `wsl --update`로 WSL을 최신으로 올린 뒤 다시 확인하세요. wslc가 다른 곳에 있으면 설정 haven.wslcPath에 전체 경로를 넣으세요.',
          'Update WSL with `wsl --update` in PowerShell, then check again. If wslc is somewhere else, put its full path in the haven.wslcPath setting.',
        ),
      },
      docs,
      setting,
      retry,
    )
    if (choice === docs) await vscode.env.openExternal(vscode.Uri.parse('https://learn.microsoft.com/windows/wsl/install'))
    if (choice === setting) await vscode.commands.executeCommand('workbench.action.openSettings', 'haven.wslcPath')
    if (choice === retry) await this.store.start()
  }
}
