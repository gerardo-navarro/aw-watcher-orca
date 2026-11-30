// Against a real aw-server; skipped unless AW_E2E_URL is set, e.g.
// `aw-server --testing --storage memory` and AW_E2E_URL=http://localhost:5666.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker.ts'

declare const process: { env: Record<string, string | undefined> }
const url = process.env.AW_E2E_URL

type Bucket = { id: string; type: string; client: string }
type Event = { timestamp: string; duration: number; data: Record<string, string> }

const get = async <T>(path: string): Promise<T> => (await fetch(`${url}${path}`)).json() as Promise<T>

test('writes editor heartbeats and agent spans that aw-server stores', async () => {
  if (!url) return
  const host = mockHost({
    settings: { serverUrl: url, trackAgents: true },
    results: {
      'workspace.list': {
        workspaces: [{ id: 'wl-1', kind: 'worktree', name: 'pinniped', project: 'aw-watcher-orca', projectId: 'p1', path: '/src/pinniped', branch: 'pinniped', hostId: 'local' }],
        truncated: false
      },
      'agents.list': { agents: [{ terminalId: 't1', title: 'Fix bug', agent: 'claude', state: 'working', stateStartedAt: 1 }] },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host })
  const focus = { context: { workspaceId: 'wl-1', branch: 'pinniped', displayName: 'pinniped', terminals: [] } }
  const agent = { workspaceId: 'wl-1', workspaceListId: 'wl-1', paneKey: 'pane-1', terminalId: 't1', title: 'Fix bug', receivedAt: 1 }

  await worker.emit('workspace.changed', focus)
  await worker.emit('workspace.changed', focus)
  await worker.emit('agent.status.changed', { ...agent, state: 'working' })
  await new Promise((resolve) => setTimeout(resolve, 1100))
  await worker.emit('agent.status.changed', { ...agent, state: 'done' })
  await worker.deactivate()

  const buckets = Object.values(await get<Record<string, Bucket>>('/api/0/buckets/'))
  const editor = buckets.find((bucket) => bucket.id.startsWith('aw-watcher-orca_'))
  const agents = buckets.find((bucket) => bucket.id.startsWith('aw-watcher-orca-agents_'))
  assert.equal(editor?.type, 'app.editor.activity')
  assert.equal(agents?.type, 'app.agent.activity')

  const editorEvents = await get<Event[]>(`/api/0/buckets/${editor!.id}/events`)
  assert.equal(editorEvents.length, 1, 'two equal heartbeats merge into one event')
  assert.equal(editorEvents[0].data.project, 'aw-watcher-orca')

  const agentEvents = await get<Event[]>(`/api/0/buckets/${agents!.id}/events`)
  assert.equal(agentEvents.length, 1)
  assert.equal(agentEvents[0].data.agent, 'claude')
  assert.ok(agentEvents[0].duration >= 1)
  assert.deepEqual(host.callsOf('statusBar.update').map((params) => (params as { tone: string }).tone), ['success'])
})
