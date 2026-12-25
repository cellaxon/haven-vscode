import { describe, expect, it } from 'vitest'
import { niceCeil } from '../src/shared/format'

describe('niceCeil', () => {
  it('rounds up to 1, 2, 2.5 or 5 times a power of ten', () => {
    expect(niceCeil(7.2)).toBe(10)
    expect(niceCeil(10)).toBe(10)
    expect(niceCeil(11)).toBe(20)
    expect(niceCeil(21)).toBe(25)
    expect(niceCeil(26)).toBe(50)
    expect(niceCeil(140)).toBe(200)
    expect(niceCeil(0.3)).toBeCloseTo(0.5)
    expect(niceCeil(450 * 1024 * 1024)).toBe(500_000_000)
  })

  it('falls back to 1 for zero, negative or non-finite values', () => {
    expect(niceCeil(0)).toBe(1)
    expect(niceCeil(-3)).toBe(1)
    expect(niceCeil(Number.NaN)).toBe(1)
    expect(niceCeil(Number.POSITIVE_INFINITY)).toBe(1)
  })
})
