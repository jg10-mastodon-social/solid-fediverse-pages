export interface Store {
  set<T>(namespace: string, key: string, value: T, ttlSeconds: number): Promise<void>
  get<T>(namespace: string, key: string): Promise<T | undefined>
  consume<T>(namespace: string, key: string): Promise<T | undefined>
  delete(namespace: string, key: string): Promise<void>
  list(namespace: string): Promise<string[]>
}

interface Entry {
  value: unknown
  expiresAt: number
}

export class InMemoryStore implements Store {
  private readonly data = new Map<string, Map<string, Entry>>()
  private now(): number {
    return Date.now()
  }
  private bucket(ns: string): Map<string, Entry> {
    let m = this.data.get(ns)
    if (!m) {
      m = new Map()
      this.data.set(ns, m)
    }
    return m
  }
  private expired(entry: Entry): boolean {
    return entry.expiresAt <= this.now()
  }
  async set<T>(ns: string, key: string, value: T, ttlSeconds: number): Promise<void> {
    this.bucket(ns).set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 })
  }
  async get<T>(ns: string, key: string): Promise<T | undefined> {
    const entry = this.bucket(ns).get(key)
    if (!entry) return undefined
    if (this.expired(entry)) {
      this.bucket(ns).delete(key)
      return undefined
    }
    return entry.value as T
  }
  async consume<T>(ns: string, key: string): Promise<T | undefined> {
    const v = await this.get<T>(ns, key)
    if (v !== undefined) await this.delete(ns, key)
    return v
  }
  async delete(ns: string, key: string): Promise<void> {
    this.bucket(ns).delete(key)
  }
  async list(ns: string): Promise<string[]> {
    const m = this.bucket(ns)
    const now = this.now()
    const out: string[] = []
    for (const [k, e] of m.entries()) {
      if (e.expiresAt > now) out.push(k)
    }
    return out
  }
}
