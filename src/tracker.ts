// Turns Orca's workspace focus, file saves and agent status into ActivityWatch events.
// Two buckets per host:
// - `aw-watcher-orca_<host>` (`app.editor.activity`): the workspace the person has in focus,
//   with the same data fields as aw-watcher-vscode, so the ActivityWatch web UI lists projects,
//   files and languages for Orca like for any other editor.
// - `aw-watcher-orca-agents_<host>` (`app.agent.activity`): one event per span in which an agent
//   is working, or waiting on the person. Agents run in parallel, so these are inserted as
//   finished spans; heartbeats only merge with the last event of a bucket.

import type { IEvent } from '../vendor/aw-client/aw-client.js'

export const EDITOR_PULSETIME = 60
export const UNKNOWN = 'unknown'

export type Workspace = {
  id: string
  name: string
  project: string
  branch: string
  path: string
}

export type BucketSpec = {
  id: string
  type: string
  hostname: string
}

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

export type AgentInfo = {
  workspace: Workspace | null
  title: string
  agent: string
}

export type Sink = {
  heartbeat(bucket: BucketSpec, pulsetime: number, event: IEvent): Promise<void>
  insertEvents(bucket: BucketSpec, events: IEvent[]): Promise<void>
}

type Span = { info: AgentInfo; state: AgentState; start: number }
type LastFile = { file: string; language: string }

export function buckets(hostname: string): { editor: BucketSpec; agents: BucketSpec } {
  return {
    editor: { id: `aw-watcher-orca_${hostname}`, type: 'app.editor.activity', hostname },
    agents: { id: `aw-watcher-orca-agents_${hostname}`, type: 'app.agent.activity', hostname }
  }
}

export class Tracker {
  readonly #sink: Sink
  readonly #editor: BucketSpec
  readonly #agents: BucketSpec
  readonly #trackAgents: () => boolean
  #focus: Workspace | null = null
  readonly #lastFile = new Map<string, LastFile>()
  readonly #spans = new Map<string, Span>()

  constructor(sink: Sink, hostname: string, trackAgents: () => boolean = () => true) {
    this.#sink = sink
    const { editor, agents } = buckets(hostname)
    this.#editor = editor
    this.#agents = agents
    this.#trackAgents = trackAgents
  }

  get focus(): Workspace | null {
    return this.#focus
  }

  async setFocus(workspace: Workspace | null, now: number): Promise<void> {
    this.#focus = workspace
    await this.heartbeatFocus(now)
  }

  async fileSaved(workspaceId: string | null, file: string, language: string | undefined, now: number): Promise<void> {
    const key = workspaceId ?? this.#focus?.id
    if (!key) return
    this.#lastFile.set(key, { file, language: language ?? languageFromPath(file) })
    if (key === this.#focus?.id) await this.heartbeatFocus(now)
  }

  /** Called on every focus change, save and timer tick while a workspace is in focus. */
  async heartbeatFocus(now: number): Promise<void> {
    const workspace = this.#focus
    if (!workspace) return
    const last = this.#lastFile.get(workspace.id)
    await this.#sink.heartbeat(this.#editor, EDITOR_PULSETIME, {
      timestamp: new Date(now),
      duration: 0,
      data: {
        project: workspace.project,
        file: last?.file ?? workspace.path,
        language: last?.language ?? UNKNOWN,
        branch: workspace.branch,
        workspace: workspace.name
      }
    })
  }

  async agentStatus(paneKey: string, state: AgentState, info: AgentInfo, now: number): Promise<void> {
    const span = this.#spans.get(paneKey)
    if (span && span.state === state) return
    if (span) {
      this.#spans.delete(paneKey)
      await this.#insertSpan(span, now)
    }
    if (state !== 'done' && this.#trackAgents()) this.#spans.set(paneKey, { info, state, start: now })
  }

  /** Writes the open part of every running span, so a crash loses at most one tick. */
  async flushAgents(now: number): Promise<void> {
    const open = [...this.#spans.values()]
    await this.#sink.insertEvents(this.#agents, open.map((span) => spanEvent(span, now)).filter(isLongEnough))
    // Only after the write: a failed write is retried with the whole span on the next tick.
    for (const span of open) span.start = now
  }

  async close(now: number): Promise<void> {
    const open = [...this.#spans.values()]
    this.#spans.clear()
    await this.#sink.insertEvents(this.#agents, open.map((span) => spanEvent(span, now)).filter(isLongEnough))
  }

  async #insertSpan(span: Span, now: number): Promise<void> {
    const event = spanEvent(span, now)
    if (isLongEnough(event)) await this.#sink.insertEvents(this.#agents, [event])
  }
}

function spanEvent(span: Span, end: number): IEvent {
  const workspace = span.info.workspace
  return {
    timestamp: new Date(span.start),
    duration: Math.max(0, (end - span.start) / 1000),
    data: {
      agent: span.info.agent,
      title: span.info.title,
      state: span.state,
      project: workspace?.project ?? UNKNOWN,
      branch: workspace?.branch ?? UNKNOWN,
      workspace: workspace?.name ?? UNKNOWN
    }
  }
}

function isLongEnough(event: IEvent): boolean {
  return (event.duration ?? 0) > 0
}

const LANGUAGES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescriptreact', js: 'javascript', jsx: 'javascriptreact',
  mjs: 'javascript', cjs: 'javascript', py: 'python', rb: 'ruby', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp',
  php: 'php', ex: 'elixir', exs: 'elixir', erl: 'erlang', sh: 'shellscript', md: 'markdown',
  json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'toml', html: 'html', css: 'css',
  scss: 'scss', sql: 'sql', vue: 'vue', svelte: 'svelte'
}

/** Orca passes `languageId` on most saves; this covers the rest with VS Code's ids. */
export function languageFromPath(file: string): string {
  const extension = file.split('/').pop()?.split('.').slice(1).pop()?.toLowerCase()
  return (extension && LANGUAGES[extension]) || UNKNOWN
}
