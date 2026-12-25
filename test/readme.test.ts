import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// README.md는 확장 게시 글(Open VSX·Marketplace)이 된다. 일반 사용자용 내용만 둔다.
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
// CHANGELOG.md도 게시 페이지의 Changes 탭에 그대로 나온다.
const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8')

describe('published README', () => {
  it('has no developer sections', () => {
    expect(readme).not.toMatch(/^##\s+(Development|Contributing|Building)\b/im)
    expect(readme).not.toMatch(/npm (ci|run|test)/)
  })

  it('uses only absolute https links and images', () => {
    const targets = [...readme.matchAll(/\]\(([^)\s]+)/g)].map((m) => m[1] ?? '')
    expect(targets.length).toBeGreaterThan(0)
    for (const target of targets) expect(target, target).toMatch(/^https:\/\//)
  })

  it('keeps CHANGELOG links absolute too', () => {
    for (const m of changelog.matchAll(/\]\(([^)\s]+)/g)) expect(m[1], m[1]).toMatch(/^https:\/\//)
  })

  it('points the listing at the product page and the source repository', () => {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { homepage?: string; repository?: { url?: string }; bugs?: { url?: string } }
    expect(manifest.homepage).toBe('https://cellaxon.com/products/haven-vscode/')
    expect(manifest.repository?.url).toBe('https://github.com/cellaxon/haven-vscode.git')
    expect(manifest.bugs?.url).toBe('https://github.com/cellaxon/haven-vscode/issues')
  })
})
