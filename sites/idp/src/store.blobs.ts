import type { Store } from './store.js'

export type BlobsFactory = (name: string) => {
  set(key: string, value: string, opts?: { metadata?: { ttl?: number } }): Promise<void>
  get(key: string, opts?: { type: 'text' | 'json' }): Promise<any>
  delete(key: string): Promise<void>
  list(): Promise<{ keys: Array<{ name: string }> }>
}

interface BlobEntry {
  value: unknown
  expiresAt?: number
}

function compositeKey(ns: string, key: string): string {
  return `${ns}/${key}`
}

export class NetlifyBlobsStore implements Store {
  private readonly factory: BlobsFactory
  constructor(factory: BlobsFactory) {
    this.factory = factory
  }

  private store(ns: string) {
    return this.factory(ns)
  }

  async set<T>(ns: string, key: string, value: T, ttlSeconds: number): Promise<void> {
    const entry: BlobEntry = {
      value,
      expiresAt: ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : undefined,
    }
    const payload = JSON.stringify(entry)
    await this.store(ns).set(compositeKey(ns, key), payload, { metadata: { ttl: ttlSeconds } })
  }

  async get<T>(ns: string, key: string): Promise<T | undefined> {
    const raw = await this.store(ns).get(compositeKey(ns, key), { type: 'text' })
    if (raw === null || raw === undefined) return undefined
    let parsed: any
    try { parsed = JSON.parse(raw) } catch { return undefined }
    if (parsed?.expiresAt && parsed.expiresAt <= Date.now()) {
      await this.delete(ns, key)
      return undefined
    }
    return parsed.value as T
  }

  async consume<T>(ns: string, key: string): Promise<T | undefined> {
    const v = await this.get<T>(ns, key)
    if (v !== undefined) await this.delete(ns, key)
    return v
  }

  async delete(ns: string, key: string): Promise<void> {
    await this.store(ns).delete(compositeKey(ns, key))
  }

  async list(ns: string): Promise<string[]> {
    const out = await this.store(ns).list()
    const now = Date.now()
    const keys: string[] = []
    for (const { name } of out.keys) {
      const k = name.startsWith(`${ns}/`) ? name.slice(ns.length + 1) : name
      const raw = await this.store(ns).get(name, { type: 'text' })
      if (!raw) continue
      try {
        const parsed = JSON.parse(raw)
        if (!parsed?.expiresAt || parsed.expiresAt > now) keys.push(k)
      } catch {}
    }
    return keys
  }
}
