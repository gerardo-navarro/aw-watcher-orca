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

function host(workspaces: unknown = workspaceList) {
  return mockHost({
    settings: { serverUrl: 'http://aw.test:5666', trackAgents: true },
    results: {
      'workspace.list': workspaces,
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'Fix bug', agent: 'claude', state: 'working', stateStartedAt: 0 },
          { terminalId: null, title: null, agent: 'claude', state: 'working', stateStartedAt: 0, sessionId: 's-chat' }
        ]
      },
      'agent.listSessions': {
        sessions: [{ sessionId: 's-chat', agent: 'claude', title: 'Pull latest version', workspaceId: 'wl-1', hostId: 'local', branch: 'pinniped', createdAt: 0, updatedAt: 0, messageCount: 1, totalTokens: 1, running: true }],
        truncated: false
      },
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

test('an Orca chat has no terminal, so its kind comes from its session and its title from the session history', async () => {
  worker = await mountWorker(main, { host: host() })
  const status = { workspaceId: 'wl-1', workspaceListId: 'wl-1', paneKey: 'structured-agent-session-s-chat', sessionId: 's-chat', receivedAt: 1 }
  await worker.emit('agent.status.changed', { ...status, state: 'working' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  await worker.emit('agent.status.changed', { ...status, state: 'done' })
  const insert = requests.find((request) => request.url.endsWith('/events'))
  const [event] = insert?.body as { data: Record<string, string> }[]
  assert.equal(event.data.agent, 'claude')
  assert.equal(event.data.title, 'Pull latest version')
  assert.equal(worker.logs.filter((line) => line.startsWith('Agent not in agents.list')).length, 0)
})

test('an agent missing from agents.list is logged once', async () => {
  worker = await mountWorker(main, { host: host() })
  const status = { workspaceId: 'wl-1', paneKey: 'pane-x', sessionId: 's-gone', receivedAt: 1 }
  await worker.emit('agent.status.changed', { ...status, state: 'working' })
  await worker.emit('agent.status.changed', { ...status, state: 'done' })
  const logged = worker.logs.filter((line) => line.startsWith('Agent not in agents.list'))
  assert.equal(logged.length, 1)
  assert.match(logged[0], /"sessionId":"s-gone".*t1\/undefined claude, null\/s-chat claude/)
})

test('an agent outside workspace.list takes the workspace it was focused in, or what its id tells', async () => {
  worker = await mountWorker(main, { host: host() })
  const atrain = 'd4f89af0-59f1-4f13-8255-7964274195bf::/Users/me/Development/project-atrain'
  const soapfish = '1bde9d69-b26f-4f81-bca7-08542d02ebe9::/home/gdk/orca/workspaces/gitlab/soapfish'
  await worker.emit('workspace.changed', { context: { workspaceId: soapfish, branch: 'issue-8771', displayName: 'Issue 8771', terminals: [] } })
  for (const [paneKey, workspaceId] of [['pane-a', atrain], ['pane-s', soapfish]]) {
    const status = { workspaceId, workspaceListId: `identity:wt2:local:${paneKey}`, paneKey, sessionId: 's-chat', receivedAt: 1 }
    await worker.emit('agent.status.changed', { ...status, state: 'working' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await worker.emit('agent.status.changed', { ...status, state: 'done' })
  }
  const spans = requests
    .filter((request) => request.url.endsWith('/events'))
    .flatMap((request) => request.body as { data: Record<string, string> }[])
    .map(({ data }) => [data.project, data.workspace, data.branch])
  assert.deepEqual(spans, [
    ['project-atrain', 'project-atrain', 'unknown'],
    ['gitlab', 'Issue 8771', 'issue-8771']
  ])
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

test('a folder workspace matches its list row although the context names no branch', async () => {
  const folder = { id: 'wl-2', kind: 'folder', name: 'notes', project: 'notes', path: '/src/notes', branch: null, hostId: 'local' }
  worker = await mountWorker(main, { host: host({ workspaces: [folder], truncated: false }) })
  await worker.emit('workspace.changed', { context: { workspaceId: 'other-id', branch: '', displayName: 'notes', terminals: [] } })
  const last = requests.at(-1)?.body as { data: Record<string, string> }
  assert.equal(last.data.project, 'notes')
  assert.equal(last.data.file, '/src/notes')
})

test('an unknown focused workspace is logged once with the list rows', async () => {
  worker = await mountWorker(main, { host: host() })
  const context = { workspaceId: 'x-1', branch: 'main', displayName: 'main', terminals: [] }
  await worker.emit('workspace.changed', { context })
  await worker.emit('workspace.changed', { context })
  const logged = worker.logs.filter((line) => line.startsWith('Focused workspace not in workspace.list'))
  assert.equal(logged.length, 1)
  assert.match(logged[0], /"workspaceId":"x-1".*wl-1 pinniped \(pinniped\)/)
})

test('a workspace of a remote runtime takes its path and project from the focus id', async () => {
  worker = await mountWorker(main, { host: host() })
  const focus = async (workspaceId: string, branch: string, displayName: string) => {
    await worker?.emit('workspace.changed', { context: { workspaceId, branch, displayName, terminals: [] } })
    return (requests.at(-1)?.body as { data: Record<string, string> }).data
  }
  const managed = await focus('1bde9d69-b26f-4f81-bca7-08542d02ebe9::/home/gdk/orca/workspaces/gitlab/soapfish', 'issue-8771', 'Issue 8771')
  assert.deepEqual([managed.project, managed.file], ['gitlab', '/home/gdk/orca/workspaces/gitlab/soapfish'])
  const checkout = await focus('c6498329-05a6-4ca6-8d8b-d77d8a88291d::/home/dev/work/aw-watcher-orca', 'main', 'main')
  assert.deepEqual([checkout.project, checkout.file], ['aw-watcher-orca', '/home/dev/work/aw-watcher-orca'])
  const folder = await focus('580c31a5-8149-4ec0-8fb2-3f75b3a4755e::/home/dev/work/notes::workspace:e1f95f35-b005-423c-bc7d-1800b927d31c', '', 'sockeye')
  assert.deepEqual([folder.project, folder.file, folder.branch], ['notes', '/home/dev/work/notes', 'unknown'])
  assert.equal(worker.logs.filter((line) => line.startsWith('Focused workspace not in workspace.list')).length, 0)
})
