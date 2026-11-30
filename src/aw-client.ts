// Minimal ActivityWatch REST client: creates buckets, sends heartbeats and inserts events.
// Uses the global fetch of the worker's Node runtime, so the plugin needs no npm dependency.

export type AwEvent = {
  timestamp: string
  duration: number
  data: Record<string, string>
}

export type BucketSpec = {
  id: string
  type: string
  hostname: string
}

export type Fetch = typeof fetch

export class AwClient {
  readonly #baseUrl: string
  readonly #fetch: Fetch
  readonly #clientName: string
  readonly #knownBuckets = new Set<string>()

  constructor(baseUrl: string, clientName: string, fetchImpl: Fetch = fetch) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '')
    this.#clientName = clientName
    this.#fetch = fetchImpl
  }

  /** aw-server answers 304 when the bucket exists, so creating it on every start is safe. */
  async ensureBucket(bucket: BucketSpec): Promise<void> {
    if (this.#knownBuckets.has(bucket.id)) return
    await this.#post(`/api/0/buckets/${encodeURIComponent(bucket.id)}`, {
      client: this.#clientName,
      type: bucket.type,
      hostname: bucket.hostname
    })
    this.#knownBuckets.add(bucket.id)
  }

  /** The server merges the heartbeat into the last event when the data is equal and the gap is
   *  within `pulsetime` seconds, as all ActivityWatch watchers do. */
  async heartbeat(bucket: BucketSpec, pulsetime: number, event: AwEvent): Promise<void> {
    await this.ensureBucket(bucket)
    await this.#post(
      `/api/0/buckets/${encodeURIComponent(bucket.id)}/heartbeat?pulsetime=${pulsetime}`,
      event
    )
  }

  async insertEvents(bucket: BucketSpec, events: AwEvent[]): Promise<void> {
    if (events.length === 0) return
    await this.ensureBucket(bucket)
    await this.#post(`/api/0/buckets/${encodeURIComponent(bucket.id)}/events`, events)
  }

  /** Forget created buckets, e.g. after the server restarted with an empty database. */
  reset(): void {
    this.#knownBuckets.clear()
  }

  async #post(path: string, body: unknown): Promise<void> {
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000)
    })
    // 304: bucket already exists.
    if (!response.ok && response.status !== 304) {
      throw new Error(`ActivityWatch ${path} answered ${response.status}`)
    }
  }
}
