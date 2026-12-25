// 안내서 화면(PNG)을 팔레트 PNG로 줄인다. 저장소 히스토리에 쌓이는 크기를 줄이려는 것이다.
//
// 쓰는 법: node scripts/optimize-images.mjs [폴더 …]   (기본: docs/guide/images)
//
// - UI 캡처는 색이 적어 256색 팔레트(libimagequant, sharp에 들어 있음)로 바꿔도 눈으로 구분되지 않는다.
// - 이미 팔레트 PNG인 파일과, 줄인 결과가 더 큰 파일은 그대로 둔다. 몇 번을 돌려도 같은 결과다.
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'

const dirs = process.argv.slice(2)
if (dirs.length === 0) dirs.push('docs/guide/images')

let before = 0
let after = 0
for (const dir of dirs) {
  for (const name of (await readdir(dir)).filter((n) => n.toLowerCase().endsWith('.png')).sort()) {
    const path = join(dir, name)
    const input = await readFile(path)
    before += input.length
    // 이미 팔레트 PNG면 건너뛴다. 다시 돌려도 파일이 바뀌지 않아야 git에 쓸데없는 변경이 생기지 않는다.
    if ((await sharp(input).metadata()).isPalette) {
      after += input.length
      continue
    }
    const output = await sharp(input).png({ palette: true, quality: 90, effort: 10, compressionLevel: 9 }).toBuffer()
    if (output.length < input.length) {
      await writeFile(path, output)
      after += output.length
      console.log(`${path}: ${kib(input.length)} → ${kib(output.length)}`)
    } else {
      after += input.length
    }
  }
}
console.log(`total: ${kib(before)} → ${kib(after)}`)

function kib(bytes) {
  return `${(bytes / 1024).toFixed(0)} KiB`
}
