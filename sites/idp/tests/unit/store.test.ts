import { describe, it, expect, vi } from 'vitest'
import { InMemoryStore } from '../../src/store.js'

describe('InMemoryStore', () => {
  it('set then get returns the value', async () => {
    const s = new InMemoryStore()
    await s.set('a', 'k1', { x: 1 }, 60)
    expect(await s.get('a', 'k1')).toEqual({ x: 1 })
  })

  it('get returns undefined for missing keys', async () => {
    const s = new InMemoryStore()
    expect(await s.get('a', 'missing')).toBeUndefined()
  })

  it('consume returns the value and deletes it', async () => {
    const s = new InMemoryStore()
    await s.set('ns', 'k', { v: 2 }, 60)
    const v = await s.consume('ns', 'k')
    expect(v).toEqual({ v: 2 })
    expect(await s.get('ns', 'k')).toBeUndefined()
  })

  it('expired entries are not returned', async () => {
    vi.useFakeTimers()
    try {
      const s = new InMemoryStore()
      await s.set('ns', 'k', 'v', 10)
      vi.advanceTimersByTime(11_000)
      expect(await s.get('ns', 'k')).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('namespaces do not collide', async () => {
    const s = new InMemoryStore()
    await s.set('a', 'k', 'A', 60)
    await s.set('b', 'k', 'B', 60)
    expect(await s.get('a', 'k')).toBe('A')
    expect(await s.get('b', 'k')).toBe('B')
  })

  it('delete removes the entry', async () => {
    const s = new InMemoryStore()
    await s.set('ns', 'k', 'v', 60)
    await s.delete('ns', 'k')
    expect(await s.get('ns', 'k')).toBeUndefined()
  })

  it('listing returns all keys for a namespace', async () => {
    const s = new InMemoryStore()
    await s.set('ns', 'a', 1, 60)
    await s.set('ns', 'b', 2, 60)
    const all = await s.list('ns')
    expect(all.sort()).toEqual(['a', 'b'])
  })
})
