import { assert, test } from 'orca/testing'
import type { IEvent } from '../vendor/aw-client/aw-client.js'
import { languageFromPath, Tracker, type BucketSpec, type Workspace } from './tracker.ts'

type Write = { bucket: string; pulsetime?: number; events: IEvent[] }

function recorder() {
  const writes: Write[] = []
  return {
    writes,
    sink: {
      heartbeat: async (bucket: BucketSpec, pulsetime: number, event: IEvent) => {
        writes.push({ bucket: bucket.id, pulsetime, events: [event] })
      },
      insertEvents: async (bucket: BucketSpec, events: IEvent[]) => {
        writes.push({ bucket: bucket.id, events })
      }
    }
  }
}

const workspace: Workspace = { id: 'w1', name: 'pinniped', project: 'aw-watcher-orca', branch: 'main', path: '/src/pinniped' }
const T0 = Date.parse('2026-11-30T10:00:00Z')

test('heartbeats the focused workspace with aw-watcher-vscode fields', async () => {
  const { writes, sink } = recorder()
  const tracker = new Tracker(sink, 'box')
  await tracker.setFocus(workspace, T0)
  assert.deepEqual(writes, [
    {
      bucket: 'aw-watcher-orca_box',
      pulsetime: 60,
      events: [
        {
          timestamp: new Date('2026-11-30T10:00:00.000Z'),
          duration: 0,
          data: { project: 'aw-watcher-orca', file: '/src/pinniped', language: 'unknown', branch: 'main', workspace: 'pinniped' }
        }
      ]
    }
  ])
})

test('a save names the file and language in the focused workspace', async () => {
  const { writes, sink } = recorder()
  const tracker = new Tracker(sink, 'box')
  await tracker.setFocus(workspace, T0)
  await tracker.fileSaved('w1', '/src/pinniped/src/worker.ts', undefined, T0 + 1000)
  await tracker.heartbeatFocus(T0 + 2000)
  assert.equal(writes.length, 3)
  assert.equal(writes[2].events[0].data.file, '/src/pinniped/src/worker.ts')
  assert.equal(writes[2].events[0].data.language, 'typescript')
})

test('a save in a workspace out of focus sends nothing until it is focused', async () => {
  const { writes, sink } = recorder()
  const tracker = new Tracker(sink, 'box')
  await tracker.fileSaved('w1', '/src/pinniped/README.md', 'markdown', T0)
  assert.equal(writes.length, 0)
  await tracker.setFocus(workspace, T0 + 1000)
  assert.equal(writes[0].events[0].data.language, 'markdown')
})

test('no focus, no heartbeat', async () => {
  const { writes, sink } = recorder()
  const tracker = new Tracker(sink, 'box')
  await tracker.setFocus(null, T0)
  await tracker.heartbeatFocus(T0 + 1000)
  assert.equal(writes.length, 0)
})

test('an agent span is written when its state changes', async () => {
  const { writes, sink } = recorder()
  const tracker = new Tracker(sink, 'box')
  const info = { workspace, title: 'Fix bug', agent: 'claude' }
  await tracker.agentStatus('p1', 'working', info, T0)
  await tracker.agentStatus('p1', 'working', info, T0 + 5000)
  await tracker.agentStatus('p1', 'waiting', info, T0 + 90_000)
  await tracker.agentStatus('p1', 'done', info, T0 + 100_000)
  assert.deepEqual(
    writes.map((write) => [write.bucket, write.events[0].data.state, write.events[0].duration]),
    [
      ['aw-watcher-orca-agents_box', 'working', 90],
      ['aw-watcher-orca-agents_box', 'waiting', 10]
    ]
  )
  assert.deepEqual(writes[0].events[0].data, {
    agent: 'claude', title: 'Fix bug', state: 'working', project: 'aw-watcher-orca', branch: 'main', workspace: 'pinniped'
  })
})

test('flushing splits running spans into adjacent events and retries after a failed write', async () => {
  const { writes, sink } = recorder()
  let fail = false
  const tracker = new Tracker({ ...sink, insertEvents: async (bucket, events) => {
    if (fail) throw new Error('offline')
    await sink.insertEvents(bucket, events)
  } }, 'box')
  await tracker.agentStatus('p1', 'working', { workspace: null, title: 't', agent: 'codex' }, T0)
  await tracker.flushAgents(T0 + 30_000)
  fail = true
  await assert.rejects(tracker.flushAgents(T0 + 60_000))
  fail = false
  await tracker.flushAgents(T0 + 90_000)
  assert.deepEqual(
    writes.map((write) => [write.events[0].timestamp.toISOString(), write.events[0].duration]),
    [
      ['2026-11-30T10:00:00.000Z', 30],
      ['2026-11-30T10:00:30.000Z', 60]
    ]
  )
  assert.equal(writes[0].events[0].data.project, 'unknown')
})

test('agent tracking can be turned off', async () => {
  const { writes, sink } = recorder()
  const tracker = new Tracker(sink, 'box', () => false)
  await tracker.agentStatus('p1', 'working', { workspace, title: 't', agent: 'claude' }, T0)
  await tracker.close(T0 + 60_000)
  assert.deepEqual(writes, [{ bucket: 'aw-watcher-orca-agents_box', events: [] }])
})

test('language from file extension', () => {
  assert.equal(languageFromPath('/a/b.test.tsx'), 'typescriptreact')
  assert.equal(languageFromPath('/a/Makefile'), 'unknown')
  assert.equal(languageFromPath('/a.b/c'), 'unknown')
})
