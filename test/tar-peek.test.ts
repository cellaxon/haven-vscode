import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkImportFile, checkLoadFile, tarKind } from '../src/extension/wslc/tar-peek'

function entry(name: string, body: string): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 'utf8')
  header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 'latin1')
  header.write('0', 156, 'latin1')
  header.write('ustar\0', 257, 'latin1')
  const data = Buffer.alloc(Math.ceil(body.length / 512) * 512)
  data.write(body, 0, 'utf8')
  return Buffer.concat([header, data])
}

const dir = mkdtempSync(join(tmpdir(), 'haven-tar-'))
function tar(name: string, entries: Buffer[]): string {
  const path = join(dir, name)
  writeFileSync(path, Buffer.concat([...entries, Buffer.alloc(1024)]))
  return path
}

describe('tarKind', () => {
  it('tells image archives from filesystem tars', () => {
    const image = tar('image.tar', [entry('blobs/sha256/abc', 'x'.repeat(700)), entry('index.json', '{}')])
    const fs = tar('fs.tar', [entry('./etc/hosts', '127.0.0.1 localhost'), entry('./bin/', '')])
    expect(tarKind(image)).toBe('imageArchive')
    expect(tarKind(fs)).toBe('filesystem')
    expect(() => checkImportFile(image)).toThrow(/Load|불러오기/)
    expect(() => checkLoadFile(fs)).toThrow(/Import|가져오기/)
    expect(() => checkImportFile(fs)).not.toThrow()
    expect(() => checkLoadFile(image)).not.toThrow()
  })
  it('refuses empty files and leaves unknown formats to wslc', () => {
    const empty = join(dir, 'empty.tar')
    writeFileSync(empty, '')
    expect(() => checkImportFile(empty)).toThrow()
    const text = join(dir, 'notes.tar')
    writeFileSync(text, 'not a tar'.repeat(100))
    expect(tarKind(text)).toBeUndefined()
    expect(tarKind(join(dir, 'missing.tar'))).toBeUndefined()
  })
})
