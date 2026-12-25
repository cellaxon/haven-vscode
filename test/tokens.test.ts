// 디자인 토큰의 층 구조를 지킨다(webview/src/ui/tokens.css).
// - 2층(VS Code 테마를 따르는 의미 토큰)은 테마가 변수를 정의하지 않을 때 Haven 기준 색으로 메워야 한다.
// - 3층(Haven 색)은 2층의 색 토큰을 빠짐없이 덮어야 한다(빠지면 "Haven 색"을 골라도 일부만 테마 색이 된다).
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('webview/src/ui/tokens.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`)
  expect(start, selector).toBeGreaterThanOrEqual(0)
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start))
  return new Map(
    body
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d.startsWith('--'))
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()] as [string, string]),
  )
}

/** 2층 첫 번째 `body {` 블록은 1층(Haven 어두운 색)이고, 두 번째가 의미 토큰이다. */
function semanticLayer(): Map<string, string> {
  const first = css.indexOf('body {')
  const second = css.indexOf('body {', first + 1)
  const body = css.slice(css.indexOf('{', second) + 1, css.indexOf('}', second))
  return new Map(
    body
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d.startsWith('--'))
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()] as [string, string]),
  )
}

describe('design tokens', () => {
  it('fall back to Haven colors when a theme leaves a variable undefined', () => {
    for (const [name, value] of semanticLayer()) {
      if (!value.includes('--vscode-')) continue
      expect(value.includes('--haven-') || /#[0-9a-f]{6}/i.test(value), `${name}: ${value}`).toBe(true)
    }
  })

  it('are all overridden by the Haven palette', () => {
    const haven = block("body[data-palette='haven']:not(.vscode-high-contrast):not(.vscode-high-contrast-light)")
    // 테두리 둥글기 같은 모양이 아니라 색만. 상세 패널 카드 바탕(--card)도 포함한다.
    const colorTokens = [...semanticLayer().keys()].filter((n) => !['--error-tint', '--error-tint-hover'].includes(n))
    for (const name of colorTokens) expect(haven.has(name), name).toBe(true)
  })

  it('default to following the VS Code theme', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { contributes: { configuration: { properties: Record<string, { default: unknown }> } } }
    expect(pkg.contributes.configuration.properties['haven.appearance.palette']?.default).toBe('vscode')
  })
})
