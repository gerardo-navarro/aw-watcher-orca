// Orca worker: listens to workspace focus, file saves and agent status, and reports them to
// ActivityWatch through the tracker. The status bar item keeps the worker running while the
// plugin is enabled and shows whether aw-server answers.
import { hostname } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import { AWClient } from '../vendor/aw-client/aw-client.js'
import { Tracker, UNKNOWN, type AgentInfo, type BucketSpec, type Workspace } from './tracker.ts'

export const TICK_MS = 30_000
const STATUS_ITEM = 'aw-status'
const DEFAULT_URL = 'http://localhost:5600'
const CLIENT_NAME = 'aw-watcher-orca'
const REQUEST_TIMEOUT_MS = 5000

type WorkspaceRow = { id: string; name: string; project?: string | null; path: string; branch: string | null }
type FocusContext = { workspaceId?: string; branch: string; displayName: string }
type AgentStatusEvent = { paneKey: string; workspaceId: string | null; terminalId?: string; sessionId?: string }
type AgentRow = { terminalId: string | null; sessionId?: string | null; title: string | null; agent: string | null }
type ListedAgent = { agent: string; title: string }

let stop: (() => Promise<void>) | undefined

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const host = hostname()
  let serverUrl = await readString(orca, 'serverUrl', DEFAULT_URL)
  let trackAgents = (await orca.settings.get('trackAgents')) !== false
  let client = newClient(serverUrl)
  // Buckets created on this server since the last error; a restarted server may have lost them.
  const ensured = new Set<string>()
  let connected: boolean | undefined
  let lastError = ''

  const setStatus = (ok: boolean, error = ''): void => {
    if (ok === connected && error === lastError) return
    connected = ok
    lastError = error
    if (!ok) {
      orca.log(`ActivityWatch unreachable at ${serverUrl}: ${error}`)
      ensured.clear()
    }
    void orca.host
      .call('statusBar.update', {
        id: STATUS_ITEM,
        tone: ok ? 'success' : 'danger',
        tooltip: ok ? `ActivityWatch: sending to ${serverUrl}` : `ActivityWatch: ${serverUrl} unreachable`
      })
      .catch(() => undefined)
  }

  const ensureBucket = async (bucket: BucketSpec): Promise<void> => {
    if (ensured.has(bucket.id)) return
    await client.ensureBucket(bucket.id, bucket.type, bucket.hostname)
    ensured.add(bucket.id)
  }

  // Only requests that reached aw-server mark it reachable; a tick with nothing to send does not.
  const tracker = new Tracker(
    {
      heartbeat: async (bucket, pulsetime, event) => {
        await ensureBucket(bucket)
        await client.heartbeat(bucket.id, pulsetime, event)
        setStatus(true)
      },
      insertEvents: async (bucket, events) => {
        if (events.length === 0) return
        await ensureBucket(bucket)
        await client.insertEvents(bucket.id, events)
        setStatus(true)
      }
    },
    host,
    () => trackAgents
  )

  // Every write goes through here: a missing aw-server must never break Orca or the worker.
  const send = async (write: () => Promise<void>): Promise<void> => {
    try {
      await write()
    } catch (error) {
      setStatus(false, error instanceof Error ? error.message : String(error))
    }
  }

  const workspaces = new WorkspaceDirectory(orca)
  const listedAgents = new Map<string, ListedAgent>()
  // Logged once each, so the log shows why their spans carry no agent or title.
  const unlistedPanes = new Set<string>()

  orca.events.on('workspace.changed', async ({ context }) => {
    const workspace = context ? await workspaces.resolveFocus(context) : null
    await send(() => tracker.setFocus(workspace, Date.now()))
  })

  orca.events.on('workspace.created', () => workspaces.invalidate())
  orca.events.on('workspace.removed', () => workspaces.invalidate())

  orca.events.on('agent.status.changed', async (event) => {
    const workspace = await workspaces.forAgent(event.workspaceListId, event.workspaceId)
    const listed = await listedAgent(event)
    const info: AgentInfo = {
      workspace,
      title: event.title ?? listed?.title ?? UNKNOWN,
      agent: listed?.agent ?? UNKNOWN
    }
    await send(() => tracker.agentStatus(event.paneKey, event.state, info, Date.now()))
  })

  orca.hooks.on('editor.save.before', (event) => {
    // Observe only, and never hold up the save: the write runs after the hook returns.
    void send(() => tracker.fileSaved(event.workspaceId, event.path, event.languageId, Date.now()))
    return undefined
  })

  orca.commands.register('aw-watcher-orca.status', () => {
    const focus = tracker.focus
    return [
      `Server: ${serverUrl} (${connected === undefined ? 'no data sent yet' : connected ? 'reachable' : `unreachable: ${lastError}`})`,
      `Buckets: aw-watcher-orca_${host}, aw-watcher-orca-agents_${host}${trackAgents ? '' : ' (agent tracking off)'}`,
      `Focused workspace: ${focus ? `${focus.project} / ${focus.name} (${focus.branch})` : 'none'}`
    ].join('\n')
  })

  orca.settings.onDidChange(async () => {
    serverUrl = await readString(orca, 'serverUrl', DEFAULT_URL)
    trackAgents = (await orca.settings.get('trackAgents')) !== false
    client = newClient(serverUrl)
    ensured.clear()
    connected = undefined
  })

  const timer = setInterval(() => {
    const now = Date.now()
    void send(async () => {
      await tracker.heartbeatFocus(now)
      await tracker.flushAgents(now)
    })
  }, TICK_MS)

  stop = async () => {
    clearInterval(timer)
    await send(() => tracker.close(Date.now()))
  }

  // agents.list names the agent CLI (claude, codex, ...) and its title; the status event may not.
  // A terminal agent is found by its terminal, an Orca chat (no terminal) by its session.
  async function listedAgent(event: AgentStatusEvent): Promise<ListedAgent | undefined> {
    const known = listedAgents.get(event.paneKey)
    if (known) return known
    if (!event.workspaceId) return undefined
    let rows: AgentRow[]
    try {
      rows = (await orca.host.call('agents.list', { workspaceId: event.workspaceId })).agents
    } catch (error) {
      logUnlisted(event, `agents.list failed: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
    const row = rows.find(
      (agent) =>
        (event.terminalId !== undefined && agent.terminalId === event.terminalId) ||
        (event.sessionId !== undefined && agent.sessionId === event.sessionId)
    )
    if (!row) {
      logUnlisted(event, `rows: ${rows.map((agent) => `${agent.terminalId}/${agent.sessionId} ${agent.agent}`).join(', ') || 'none'}`)
      return undefined
    }
    const title = row.title ?? (event.sessionId ? await sessionTitle(event.workspaceId, event.sessionId) : undefined)
    const found = { agent: row.agent ?? UNKNOWN, title: title ?? UNKNOWN }
    // A new chat may get its title later, so keep looking until it has one.
    if (row.agent && title) listedAgents.set(event.paneKey, found)
    return found
  }

  // agents.list gives an Orca chat no title; its entry in the Agent Session History has one.
  async function sessionTitle(workspaceId: string, sessionId: string): Promise<string | undefined> {
    try {
      const { sessions } = await orca.host.call('agent.listSessions', { workspaceId })
      return sessions.find((session) => session.sessionId === sessionId)?.title || undefined
    } catch (error) {
      orca.log(`agent.listSessions failed: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  function logUnlisted(event: AgentStatusEvent, detail: string): void {
    if (unlistedPanes.has(event.paneKey)) return
    unlistedPanes.add(event.paneKey)
    const { paneKey, workspaceId, terminalId, sessionId } = event
    orca.log(`Agent not in agents.list: ${JSON.stringify({ paneKey, workspaceId, terminalId, sessionId })}; ${detail}`)
  }
}

export async function deactivate(): Promise<void> {
  await stop?.()
  stop = undefined
}

/** Caches `workspace.list` and `project.list`, and refreshes them when an id is unknown. */
class WorkspaceDirectory {
  readonly #orca: OrcaWorkerApi
  #rows: Workspace[] | undefined
  // Logged once each, so the log shows why their events carry no project.
  readonly #unmatched = new Set<string>()
  // Focused workspaces missing from workspace.list, by focus id, so their agents get the same name and branch.
  readonly #unlisted = new Map<string, Workspace>()

  constructor(orca: OrcaWorkerApi) {
    this.#orca = orca
  }

  invalidate(): void {
    this.#rows = undefined
  }

  /**
   * An agent's workspace: its `workspace.list` row, else the focused workspace it runs in,
   * else what its id tells. `workspaceListId` names the row; `workspaceId` is the focus id.
   */
  async forAgent(listId: string | undefined, workspaceId: string | null): Promise<Workspace | null> {
    const id = listId ?? workspaceId
    const row = id ? await this.#find((candidate) => candidate.id === id) : undefined
    if (row) return row
    if (!workspaceId) return null
    const focused = this.#unlisted.get(workspaceId)
    if (focused) return focused
    const location = workspaceLocation(workspaceId)
    if (!location) return null
    const name = location.path.split('/').filter(Boolean).at(-1) ?? UNKNOWN
    return { id: workspaceId, name, project: location.project, branch: UNKNOWN, path: location.path }
  }

  /**
   * The focus event carries an id, a name and a branch; match on the id first, then on both.
   * Folder workspaces have no branch: the context names it `""`, `workspace.list` names it null.
   * Workspaces of a remote runtime (a Lima VM, a paired server) are not in this machine's
   * `workspace.list`, so their path and project come from the focus id instead.
   */
  async resolveFocus(context: FocusContext): Promise<Workspace> {
    const branch = context.branch || UNKNOWN
    const found =
      (context.workspaceId ? await this.#find((row) => row.id === context.workspaceId) : undefined) ??
      (await this.#find((row) => row.name === context.displayName && row.branch === branch))
    if (found) return found
    const location = context.workspaceId ? workspaceLocation(context.workspaceId) : undefined
    if (!location) this.#logUnmatched(context)
    const workspace = {
      id: context.workspaceId ?? context.displayName,
      name: context.displayName,
      project: location?.project ?? UNKNOWN,
      branch,
      path: location?.path ?? UNKNOWN
    }
    if (context.workspaceId) this.#unlisted.set(context.workspaceId, workspace)
    return workspace
  }

  #logUnmatched(context: FocusContext): void {
    const key = context.workspaceId ?? context.displayName
    if (this.#unmatched.has(key)) return
    this.#unmatched.add(key)
    const rows = (this.#rows ?? []).map((row) => `${row.id} ${row.name} (${row.branch})`)
    this.#orca.log(
      `Focused workspace not in workspace.list: ${JSON.stringify(context)}; rows: ${rows.join(', ') || 'none'}`
    )
  }

  async #find(match: (row: Workspace) => boolean): Promise<Workspace | undefined> {
    const cached = this.#rows?.find(match)
    if (cached) return cached
    this.#rows = await this.#load()
    return this.#rows.find(match)
  }

  async #load(): Promise<Workspace[]> {
    try {
      const { workspaces } = await this.#orca.host.call('workspace.list', {})
      return workspaces.map((row: WorkspaceRow) => ({
        id: row.id,
        name: row.name,
        project: row.project || UNKNOWN,
        branch: row.branch || UNKNOWN,
        path: row.path
      }))
    } catch (error) {
      this.#orca.log(`workspace.list failed: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  }
}

/**
 * Reads the path and project out of a focus id. Orca names a worktree `<repoId>::<path>` and a
 * folder workspace inside it `<repoId>::<path>::workspace:<id>`. Orca puts new worktrees in
 * `…/orca/workspaces/<repo>/<name>`; any other path is the repository's own checkout.
 */
export function workspaceLocation(workspaceId: string): { path: string; project: string } | undefined {
  const path = workspaceId.split('::')[1]
  if (!path?.startsWith('/')) return undefined
  const parts = path.split('/').filter(Boolean)
  const managed = parts.length >= 4 && parts.at(-4) === 'orca' && parts.at(-3) === 'workspaces'
  const project = managed ? parts.at(-2) : parts.at(-1)
  return project ? { path, project } : undefined
}

function newClient(baseURL: string): AWClient {
  return new AWClient(CLIENT_NAME, { baseURL, timeout: REQUEST_TIMEOUT_MS })
}

async function readString(orca: OrcaWorkerApi, key: string, fallback: string): Promise<string> {
  const value = await orca.settings.get(key)
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}
