// 이미지 새 버전 확인(wslc-core registry.rs 이식). 사용자가 누를 때만 돈다.
//
// 레지스트리에 태그의 지금 digest를 묻고(HEAD /v2/<repo>/manifests/<tag>), 받아 온 이미지의
// RepoDigests와 견준다. 공개 이미지만: 익명 토큰만 쓰고, 로그인 정보는 보내지 않는다.
// - 다른 주소로 보내는 답(3xx)은 따라가지 않는다(토큰이 다른 호스트로 가지 않게).
// - 토큰 주소는 https이고 레지스트리와 같은 도메인일 때만 묻는다(레지스트리가 아무 주소로나 보내지 못하게).
// - 저장소·태그 문법을 먼저 본다(`..` 같은 칸으로 주소가 바뀌지 않게).
// VS Code API에 의존하지 않는다(HTTP는 바꿔 끼울 수 있다).

import * as https from 'node:https'
import type { TcpNetConnectOpts } from 'node:net'
import { tr } from '../shared/i18n'
import type { UpdateCheck } from '../shared/model'

export interface HttpResponse {
  status: number
  /** 소문자 이름 → 값 */
  headers: Record<string, string>
  body: string
}

export type Http = (method: 'HEAD' | 'GET', url: string, headers: Record<string, string>) => Promise<HttpResponse>

export interface ImageRef {
  registry: string
  repository: string
  tag: string
}

const DOCKER_HUB = 'registry-1.docker.io'
const MANIFEST_ACCEPT =
  'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json, application/vnd.oci.image.manifest.v1+json'

/** `nginx:1.27`, `ghcr.io/owner/app:v1`, `localhost:5000/x`를 나눈다. digest 고정·`<none>`·문법 밖은 undefined. */
export function parseRef(reference: string): ImageRef | undefined {
  const ref = reference.trim()
  if (!ref || ref.includes('@') || ref.includes('<none>')) return undefined
  // 태그는 마지막 '/' 뒤의 ':' 뒤(호스트의 포트와 헷갈리지 않게).
  const slash = ref.lastIndexOf('/') + 1
  const colon = ref.slice(slash).lastIndexOf(':')
  const name = colon < 0 ? ref : ref.slice(0, slash + colon)
  const tag = colon < 0 ? 'latest' : ref.slice(slash + colon + 1)
  // 첫 칸에 '.'이나 ':'가 있거나, localhost거나, 대문자가 있으면 레지스트리 주소다(Docker 규칙).
  const firstSlash = name.indexOf('/')
  const first = firstSlash < 0 ? '' : name.slice(0, firstSlash)
  const isHost = firstSlash >= 0 && (first.includes('.') || first.includes(':') || first === 'localhost' || /[A-Z]/.test(first))
  const registry = isHost ? first.toLowerCase() : ''
  const path = isHost ? name.slice(firstSlash + 1) : name
  const pathOk = path !== '' && path.split('/').every((seg) => /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(seg))
  const tagOk = /^[A-Za-z0-9._-]{1,128}$/.test(tag)
  const hostOk = /^[A-Za-z0-9.:-]*$/.test(registry)
  if (!pathOk || !tagOk || !hostOk) return undefined
  if (registry === '' || registry === 'docker.io' || registry === 'index.docker.io') {
    return { registry: DOCKER_HUB, repository: path.includes('/') ? path : `library/${path}`, tag }
  }
  return { registry, repository: path, tag }
}

/** 호스트의 마지막 두 칸(`auth.docker.io` → `docker.io`). */
function baseDomain(host: string): string {
  const h = (host.split(':')[0] ?? host).toLowerCase()
  const parts = h.split('.')
  // `co.uk`, `com.au`처럼 두 칸짜리 공개 접미사면 세 칸을 본다(남의 `evil.co.uk`와 같은 도메인으로 보지 않게).
  if (parts.length >= 3 && /^(co|com|net|org|ac|gov|edu|or|ne|go)$/.test(parts[parts.length - 2] ?? '') && (parts[parts.length - 1] ?? '').length === 2) {
    return parts.slice(-3).join('.')
  }
  return parts.length >= 2 ? parts.slice(-2).join('.') : h
}

export function parseChallenge(challenge: string): Record<string, string> {
  const text = challenge.trim()
  if (!/^bearer\b/i.test(text)) return {}
  const out: Record<string, string> = {}
  const re = /([A-Za-z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/g
  for (const m of text.slice(6).matchAll(re)) {
    const key = (m[1] ?? '').toLowerCase()
    out[key] = m[2] !== undefined ? m[2].replace(/\\(.)/g, '$1') : (m[3] ?? '')
  }
  return out
}

class NeedsLogin extends Error {}

/** 레지스트리·저장소마다 받은 익명 토큰(여러 이미지를 차례로 확인할 때 다시 쓴다). */
export type TokenCache = Map<string, string>

async function anonymousToken(http: Http, challenge: string, image: ImageRef): Promise<string> {
  const params = parseChallenge(challenge)
  const realm = params.realm ?? ''
  // 주소는 URL로 풀어 본다(`#@`, `\\@` 같은 꼴로 다른 호스트를 숨기지 못하게). https만, 사용자 정보 없이,
  // 레지스트리와 같은 도메인일 때만 묻는다.
  let realmUrl: URL
  try {
    realmUrl = new URL(realm)
  } catch {
    throw new NeedsLogin()
  }
  if (realmUrl.protocol !== 'https:' || realmUrl.username || realmUrl.password || !realmUrl.hostname) throw new NeedsLogin()
  if (baseDomain(realmUrl.hostname) !== baseDomain(image.registry)) throw new NeedsLogin()
  realmUrl.hash = ''
  const scope = params.scope ?? `repository:${image.repository}:pull`
  const base = realmUrl.toString()
  let url = `${base}${realmUrl.search ? '&' : '?'}`
  if (params.service) url += `service=${encodeURIComponent(params.service)}&`
  url += `scope=${encodeURIComponent(scope)}`
  const response = await http('GET', url, {})
  if (response.status === 401 || response.status === 403) throw new NeedsLogin()
  if (response.status !== 200) throw new Error(tr(`토큰을 받지 못했습니다(${response.status}).`, `Couldn't get a token (${response.status}).`))
  const value = JSON.parse(response.body) as { token?: unknown; access_token?: unknown }
  const token = typeof value.token === 'string' ? value.token : typeof value.access_token === 'string' ? value.access_token : undefined
  if (!token) throw new NeedsLogin()
  return token
}

/** 태그가 가리키는 digest. 태그가 없으면 undefined. */
async function remoteDigest(http: Http, image: ImageRef, tokens: TokenCache): Promise<string | undefined> {
  const url = `https://${image.registry}/v2/${image.repository}/manifests/${image.tag}`
  const key = `${image.registry}/${image.repository}`
  const head = (token?: string) => http('HEAD', url, { Accept: MANIFEST_ACCEPT, ...(token ? { Authorization: `Bearer ${token}` } : {}) })
  let response = await head(tokens.get(key))
  if (response.status === 401) {
    // 같은 머리글이 여럿이면 줄바꿈으로 이어 온다. Bearer 것을 고른다.
    const challenge = (response.headers['www-authenticate'] ?? '').split('\n').find((l) => /^\s*bearer/i.test(l)) ?? ''
    const token = await anonymousToken(http, challenge, image)
    tokens.set(key, token)
    response = await head(token)
  }
  if (response.status === 200) {
    const digest = response.headers['docker-content-digest']?.trim()
    if (!digest) throw new Error(tr('레지스트리가 digest를 알려 주지 않았습니다.', "The registry didn't return a digest."))
    return digest
  }
  if (response.status === 404) return undefined
  if (response.status === 401 || response.status === 403) throw new NeedsLogin()
  if (response.status >= 300 && response.status < 400) {
    throw new Error(tr('레지스트리가 다른 주소로 보내 확인하지 않았습니다.', "The registry redirected elsewhere, so it wasn't checked."))
  }
  if (response.status === 429) {
    throw new Error(tr('레지스트리 요청 횟수 제한에 걸렸습니다. 잠시 뒤에 다시 해 보세요.', "The registry's rate limit was reached. Try again later."))
  }
  throw new Error(tr(`레지스트리가 ${response.status}로 답했습니다.`, `The registry answered with ${response.status}.`))
}

export async function checkUpdate(http: Http, reference: string, repoDigests: readonly string[], tokens: TokenCache = new Map()): Promise<UpdateCheck> {
  const image = parseRef(reference)
  if (!image) return { status: 'notCheckable' }
  // RepoDigests의 이름(`alpine`, `docker.io/library/alpine` 등)도 같은 규칙으로 풀어 견준다.
  const local = repoDigests
    .map((d) => {
      const at = d.indexOf('@')
      if (at < 0) return undefined
      const r = parseRef(`${d.slice(0, at)}:latest`)
      return r && r.registry === image.registry && r.repository === image.repository ? d.slice(at + 1) : undefined
    })
    .filter((d): d is string => !!d)
  if (local.length === 0) return { status: 'notFromRegistry' }
  try {
    const remote = await remoteDigest(http, image, tokens)
    if (remote === undefined) return { status: 'tagGone' }
    return local.includes(remote) ? { status: 'upToDate' } : { status: 'newVersion', remote }
  } catch (error) {
    if (error instanceof NeedsLogin) return { status: 'needsLogin' }
    return { status: 'failed', message: (error as Error).message }
  }
}

const MAX_RESPONSE_BYTES = 1024 * 1024

/** Node의 `https.request`로 묻는 HTTP. 리다이렉트를 따라가지 않고 쿠키·로그인 정보를 보내지 않는다.
 *  Happy Eyeballs 시도 제한을 2초로 넉넉히 두어(기본 250ms) 왕복 지연이 큰 지역에서도 dual-stack 레지스트리가 끊기지 않게 한다. */
export const fetchHttp: Http = async (method, url, headers) => {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:') {
    throw new Error(tr('https 주소만 확인할 수 있습니다.', 'Only https URLs can be checked.'))
  }
  return new Promise<HttpResponse>((resolve, reject) => {
    const options: https.RequestOptions & Pick<TcpNetConnectOpts, 'autoSelectFamily' | 'autoSelectFamilyAttemptTimeout'> = {
      method,
      headers,
      signal: AbortSignal.timeout(15_000),
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 2_000,
    }
    const req = https.request(parsed, options, (res) => {
      const out: Record<string, string> = {}
      for (let i = 0; i + 1 < res.rawHeaders.length; i += 2) {
        const rawKey = res.rawHeaders[i]
        const rawVal = res.rawHeaders[i + 1]
        if (rawKey === undefined || rawVal === undefined) continue
        const key = rawKey.toLowerCase()
        out[key] = out[key] ? `${out[key]}\n${rawVal}` : rawVal
      }
      if (method === 'HEAD') {
        res.resume()
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: out, body: '' }))
        res.on('error', reject)
        return
      }
      const chunks: Buffer[] = []
      let total = 0
      res.on('data', (chunk: Buffer) => {
        total += chunk.length
        if (total > MAX_RESPONSE_BYTES) {
          req.destroy(new Error(tr('레지스트리 응답이 너무 큽니다.', 'The registry response is too large.')))
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: out, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}
