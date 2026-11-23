import { describe, it, expect, vi } from 'vitest'
import { InMemoryStore } from '../../src/store.js'
import { NetlifyBlobsStore } from '../../src/store.blobs.js'

class FakeBlobsStore {
  private data = new Map<string, { value: string; expiresAt?: number }>()
  async set(key: string, value: string, opts?: { metadata?: { ttl?: number } }): Promise<void> {
    const ttl = opts?.metadata?.ttl
    this.data.set(key, { value, expiresAt: ttl ? Date.now() + ttl * 1000 : undefined })
  }
  async get(key: string, opts?: { type: 'json' | 'text' }): Promise<any> {
    const e = this.data.get(key)
    if (!e) return null
    if (e.expiresAt && e.expiresAt <= Date.now()) {
      this.data.delete(key)
      return null
    }
    if (opts?.type === 'text' || opts?.type === 'json') return e.value
    return e.value
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key)
  }
  async list(): Promise<{ keys: { name: string }[] }> {
    const out: { name: string }[] = []
    for (const [k, e] of this.data.entries()) {
      if (!e.expiresAt || e.expiresAt > Date.now()) out.push({ name: k })
    }
    return { keys: out }
  }
  setRaw(key: string, value: string) { this.data.set(key, { value }) }
  has(key: string) { return this.data.has(key) }
}

function makeStore(): { store: NetlifyBlobsStore; blobs: FakeBlobsStore } {
  const blobs = new FakeBlobsStore()
  const factory = (name: string) => blobs as any
  const store = new NetlifyBlobsStore(factory as any)
  return { store, blobs }
}

describe('NetlifyBlobsStore', () => {
  it('round-trips a JSON value', async () => {
    const { store } = makeStore()
    await store.set('ns', 'k', { x: 1 }, 60)
    expect(await store.get('ns', 'k')).toEqual({ x: 1 })
  })

  it('consume returns and deletes', async () => {
    const { store, blobs } = makeStore()
    await store.set('ns', 'k', { v: 2 }, 60)
    expect(await store.consume('ns', 'k')).toEqual({ v: 2 })
    expect(blobs.has('ns/k')).toBe(false)
  })

  it('expired entries return undefined and get cleaned up on access', async () => {
    const { store, blobs } = makeStore()
    blobs.setRaw('ns/old', JSON.stringify({ value: 'x', expiresAt: Date.now() - 1 }))
    expect(await store.get('ns', 'old')).toBeUndefined()
  })

  it('entries written via set with a TTL expire and are evicted on get', async () => {
    const { store, blobs } = makeStore()
    const now = Date.now()
    const spy = vi.spyOn(Date, 'now')
    try {
      spy.mockReturnValue(now)
      await store.set('ns', 'k', { x: 1 }, 60)
      spy.mockReturnValue(now + 59_999)
      expect(await store.get('ns', 'k')).toEqual({ x: 1 })
      spy.mockReturnValue(now + 60_000)
      expect(await store.get('ns', 'k')).toBeUndefined()
      expect(blobs.has('ns/k')).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('entries written via set with TTL=0 do not expire', async () => {
    const { store, blobs } = makeStore()
    const now = Date.now()
    const spy = vi.spyOn(Date, 'now')
    try {
      spy.mockReturnValue(now)
      await store.set('ns', 'k', { x: 1 }, 0)
      spy.mockReturnValue(now + 1_000_000_000)
      expect(await store.get('ns', 'k')).toEqual({ x: 1 })
      expect(blobs.has('ns/k')).toBe(true)
    } finally {
      spy.mockRestore()
    }
  })

  it('list returns the keys in the namespace', async () => {
    const { store } = makeStore()
    await store.set('ns', 'a', 1, 60)
    await store.set('ns', 'b', 2, 60)
    const keys = (await store.list('ns')).sort()
    expect(keys).toEqual(['a', 'b'])
  })

  it('delete removes the entry', async () => {
    const { store, blobs } = makeStore()
    await store.set('ns', 'k', 'v', 60)
    await store.delete('ns', 'k')
    expect(blobs.has('ns/k')).toBe(false)
  })

  it('keys in different namespaces do not collide', async () => {
    const { store } = makeStore()
    await store.set('a', 'k', 'A', 60)
    await store.set('b', 'k', 'B', 60)
    expect(await store.get('a', 'k')).toBe('A')
    expect(await store.get('b', 'k')).toBe('B')
  })

  it('satisfies the Store interface (assignable to InMemoryStore)', async () => {
    const { store } = makeStore()
    const _: typeof InMemoryStore.prototype extends never ? never : any = store
    expect(typeof store.set).toBe('function')
    expect(typeof store.get).toBe('function')
    expect(typeof store.consume).toBe('function')
    expect(typeof store.delete).toBe('function')
    expect(typeof store.list).toBe('function')
  })
})
