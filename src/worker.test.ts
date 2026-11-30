// Runs the worker as Orca would, with aw-server replaced by a fetch stub.
import { afterEach, assert, beforeEach, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker.ts'

type Worker = Awaited<ReturnType<typeof mountWorker>>

type Request = { url: string; body: unknown }

const realFetch = globalThis.fetch
let requests: Request[] = []
let serverUp = true
let worker: Worker | undefined

beforeEach(() => {
  requests = []
  serverUp = true
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!serverUp) throw new TypeError('fetch failed')
    requests.push({ url, body: JSON.parse(String(init?.body)) })
    // aw-server answers a heartbeat with the merged event; echoing the body is close enough.
    return new Response(String(init?.body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
})

// Deactivating stops the worker's timer; a failed test would otherwise keep Node running.
afterEach(async () => {
  await worker?.deactivate()
  worker = undefined
  globalThis.fetch = realFetch
})

const workspaceList = {
  workspaces: [
    { id: 'wl-1', kind: 'worktree', name: 'pinniped', project: 'aw-watcher-orca', projectId: 'p1', path: '/src/pinniped', branch: 'pinniped', hostId: 'local' }
  ],
  truncated: false
}

function host() {
  return mockHost({
    settings: { serverUrl: 'http://aw.test:5666', trackAgents: true },
    results: {
      'workspace.list': workspaceList,
      'agents.list': { agents: [{ terminalId: 't1', title: 'Fix bug', agent: 'claude', state: 'working', stateStartedAt: 0 }] },
      'statusBar.update': { ok: true }
    }
  })
}

test('focusing a workspace creates the editor bucket and heartbeats it', async () => {
  worker = await mountWorker(main, { host: host() })
  await worker.emit('workspace.changed', { context: { workspaceId: 'wl-1', branch: 'pinniped', displayName: 'pinniped', terminals: [] } })
  assert.equal(requests.length, 2)
  assert.match(requests[0].url, /^http:\/\/aw\.test:5666\/api\/0\/buckets\/aw-watcher-orca_[^/]+$/)
  assert.deepEqual((requests[0].body as { type: string }).type, 'app.editor.activity')
  assert.match(requests[1].url, /\/heartbeat\?pulsetime=60$/)
  assert.deepEqual((requests[1].body as { data: unknown }).data, {
    project: 'aw-watcher-orca', file: '/src/pinniped', language: 'unknown', branch: 'pinniped', workspace: 'pinniped'
  })
})

test('a saved file shows up in the next heartbeat', async () => {
  worker = await mountWorker(main, { host: host() })
  await worker.emit('workspace.changed', { context: { workspaceId: 'wl-1', branch: 'pinniped', displayName: 'pinniped', terminals: [] } })
  const decision = await worker.hooks.fire('editor.save.before', { workspaceId: 'wl-1', path: '/src/pinniped/src/worker.ts', languageId: 'typescript', text: '' })
  assert.equal(decision.kind, 'continue')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const last = requests.at(-1)?.body as { data: Record<string, string> }
  assert.equal(last.data.file, '/src/pinniped/src/worker.ts')
  assert.equal(last.data.language, 'typescript')
})

test('an agent working span lands in the agents bucket with its kind', async () => {
  worker = await mountWorker(main, { host: host() })
  const status = { workspaceId: 'wl-1', workspaceListId: 'wl-1', paneKey: 'pane-1', terminalId: 't1', title: 'Fix bug', receivedAt: 1 }
  await worker.emit('agent.status.changed', { ...status, state: 'working' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  await worker.emit('agent.status.changed', { ...status, state: 'done' })
  const insert = requests.find((request) => request.url.endsWith('/events'))
  assert.ok(insert, 'events were inserted')
  assert.match(insert.url, /\/aw-watcher-orca-agents_[^/]+\/events$/)
  const [event] = insert.body as { data: Record<string, string> }[]
  assert.deepEqual(event.data, {
    agent: 'claude', title: 'Fix bug', state: 'working', project: 'aw-watcher-orca', branch: 'pinniped', workspace: 'pinniped'
  })
})

test('an unreachable server is reported in the status bar and never throws', async () => {
  serverUp = false
  const mocked = host()
  worker = await mountWorker(main, { host: mocked })
  await worker.emit('workspace.changed', { context: { workspaceId: 'wl-1', branch: 'pinniped', displayName: 'pinniped', terminals: [] } })
  assert.deepEqual(
    mocked.callsOf('statusBar.update').map((params) => (params as { tone: string }).tone),
    ['danger']
  )
  assert.match(String(await worker.command('aw-watcher-orca.status')), /unreachable: fetch failed/)
})
