// 화면 문구는 Haven Desktop처럼 `tr(한국어, English)` 한 줄로 둔다. 번역 키 파일을 따로 두면
// 문구와 쓰임새가 멀어져 어긋나기 쉽다. 언어는 두 가지뿐이므로 이 방식이 가장 단순하다.
// 확장과 webview가 같은 모듈을 쓰고, 각자 시작할 때 언어를 정한다.

export type Locale = 'ko' | 'en'

let current: Locale = 'en'

export function setLocale(locale: Locale): void {
  current = locale
}

export function locale(): Locale {
  return current
}

/** VS Code 표시 언어(`vscode.env.language`)와 설정(`auto`·`ko`·`en`)에서 언어를 고른다. */
export function resolveLocale(setting: string | undefined, displayLanguage: string): Locale {
  if (setting === 'ko' || setting === 'en') {
    return setting
  }
  return displayLanguage.toLowerCase().startsWith('ko') ? 'ko' : 'en'
}

export function tr(ko: string, en: string): string {
  return current === 'ko' ? ko : en
}

/** `{name}` 자리를 채운다. 값은 그대로 넣는다(HTML이 아니라 React 글자로만 쓴다). */
export function fill(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    key in values ? String(values[key]) : whole,
  )
}
