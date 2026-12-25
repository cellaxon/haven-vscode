import { describe, expect, it } from 'vitest'
import { checkUpdate, fetchHttp, parseChallenge, parseRef, type Http, type HttpResponse } from '../src/extension/registry'

describe('parseRef', () => {
  it('splits Docker Hub, other registries and ports', () => {
    expect(parseRef('nginx')).toEqual({ registry: 'registry-1.docker.io', repository: 'library/nginx', tag: 'latest' })
    expect(parseRef('bitnami/redis:7')).toEqual({ registry: 'registry-1.docker.io', repository: 'bitnami/redis', tag: '7' })
    expect(parseRef('ghcr.io/owner/app:v1')).toEqual({ registry: 'ghcr.io', repository: 'owner/app', tag: 'v1' })
    expect(parseRef('localhost:5000/x')).toEqual({ registry: 'localhost:5000', repository: 'x', tag: 'latest' })
  })
  it('refuses pinned, untagged and malformed references', () => {
    for (const r of ['alpine@sha256:abc', '<none>', '', 'ghcr.io/../evil:1', 'Bad/Name:1x', 'a:b c']) expect(parseRef(r)).toBeUndefined()
  })
})

describe('parseChallenge', () => {
  it('reads quoted values', () => {
    expect(parseChallenge('Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:library/alpine:pull"')).toEqual({
      realm: 'https://auth.docker.io/token',
      service: 'registry.docker.io',
      scope: 'repository:library/alpine:pull',
    })
    expect(parseChallenge('Basic realm="x"')).toEqual({})
  })
})

function fake(responses: HttpResponse[]) {
  const calls: string[] = []
  const http: Http = async (method, url, headers) => {
    calls.push(`${method} ${url}${headers.Authorization ? ' +auth' : ''}`)
    const next = responses.shift()
    if (!next) throw new Error('no more responses')
    return next
  }
  return { http, calls }
}

const challenge = (realm: string): HttpResponse => ({
  status: 401,
  headers: { 'www-authenticate': `Bearer realm="${realm}",service="registry.docker.io",scope="repository:library/alpine:pull"` },
  body: '',
})
const LOCAL = ['alpine@sha256:d9e8']

describe('checkUpdate', () => {
  it('gets an anonymous token and compares digests', async () => {
    const { http, calls } = fake([
      challenge('https://auth.docker.io/token'),
      { status: 200, headers: {}, body: '{"token":"t"}' },
      { status: 200, headers: { 'docker-content-digest': 'sha256:ffff' }, body: '' },
    ])
    expect(await checkUpdate(http, 'alpine:3.20', LOCAL)).toEqual({ status: 'newVersion', remote: 'sha256:ffff' })
    expect(calls).toEqual([
      'HEAD https://registry-1.docker.io/v2/library/alpine/manifests/3.20',
      'GET https://auth.docker.io/token?service=registry.docker.io&scope=repository%3Alibrary%2Falpine%3Apull',
      'HEAD https://registry-1.docker.io/v2/library/alpine/manifests/3.20 +auth',
    ])
  })
  it('reports up to date and reuses cached tokens', async () => {
    const tokens = new Map([['registry-1.docker.io/library/alpine', 't']])
    const { http, calls } = fake([{ status: 200, headers: { 'docker-content-digest': 'sha256:d9e8' }, body: '' }])
    expect(await checkUpdate(http, 'docker.io/library/alpine:3.20', LOCAL, tokens)).toEqual({ status: 'upToDate' })
    expect(calls).toHaveLength(1)
  })
  it('never sends a token request to another domain', async () => {
    const { http, calls } = fake([challenge('https://intranet.example.com/token')])
    expect(await checkUpdate(http, 'alpine:3.20', LOCAL)).toEqual({ status: 'needsLogin' })
    expect(calls).toHaveLength(1)
  })
  it('does not follow redirects and explains limits', async () => {
    expect(await checkUpdate(fake([{ status: 307, headers: { location: 'https://elsewhere' }, body: '' }]).http, 'alpine:3.20', LOCAL)).toMatchObject({ status: 'failed' })
    expect(await checkUpdate(fake([{ status: 429, headers: {}, body: '' }]).http, 'alpine:3.20', LOCAL)).toMatchObject({ status: 'failed' })
    expect(await checkUpdate(fake([{ status: 404, headers: {}, body: '' }]).http, 'alpine:3.20', LOCAL)).toEqual({ status: 'tagGone' })
  })
  it('skips images that were not pulled under this name', async () => {
    const { http, calls } = fake([])
    expect(await checkUpdate(http, 'myapp:dev', [])).toEqual({ status: 'notFromRegistry' })
    expect(await checkUpdate(http, 'alpine:3.20', ['ghcr.io/x/alpine@sha256:1'])).toEqual({ status: 'notFromRegistry' })
    expect(await checkUpdate(http, 'alpine@sha256:1', LOCAL)).toEqual({ status: 'notCheckable' })
    expect(calls).toEqual([])
  })
})

describe('fetchHttp', () => {
  it('refuses non-https URLs', async () => {
    await expect(fetchHttp('GET', 'http://example.com/token', {})).rejects.toThrow(/https/i)
  })
})
