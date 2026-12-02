# aw-watcher-orca

An [Orca](https://github.com/stablyai/orca) plugin that sends your Orca activity to [ActivityWatch](https://activitywatch.net).

- **You:** the workspace in focus (project, worktree, branch) and the files you save in Orca's editor.
- **Your agents:** when each agent works, or waits on you, per workspace.

It uses only Orca's public plugin API, and talks to ActivityWatch through [aw-client](https://github.com/ActivityWatch/aw-client-js), ActivityWatch's JavaScript client.

## Buckets

| Bucket | Type | Data | Written |
|---|---|---|---|
| `aw-watcher-orca_<hostname>` | `app.editor.activity` | `project`, `file`, `language`, `branch`, `workspace` | Heartbeat on focus change, on save, and every 30 s while a workspace is in focus (pulsetime 60 s) |
| `aw-watcher-orca-agents_<hostname>` | `app.agent.activity` | `agent` (e.g. `claude`, `codex`), `title`, `state` (`working`, `waiting`, `blocked`), `project`, `branch`, `workspace` | One event per span, written when the state changes and every 30 s while it runs |

The editor bucket uses the same fields as [aw-watcher-vscode](https://github.com/ActivityWatch/aw-watcher-vscode), so ActivityWatch's editor views list Orca projects, files and languages like any other editor. `file` is the last file saved in that workspace, or the workspace path before the first save.

Agents run in parallel, so the agents bucket gets finished spans through `POST /events` instead of heartbeats. Heartbeats only merge with the last event of a bucket.

## Install

Plugins run where the Orca app runs, so aw-server must run on that machine, or you point the plugin at it.

```sh
git clone <this repo> aw-watcher-orca
orca plugin install "$PWD/aw-watcher-orca"
```

The first run installs nothing. It lists the access the plugin asks for and prints a fingerprint: `workspace:read`, `agent:read`, `history:read` (the titles of Orca chats), `settings:own`, a hook on `editor.save.before` (observe only, it never changes or blocks a save) and a status bar item. Approve that access by running the printed command:

```sh
orca plugin install "$PWD/aw-watcher-orca" --approve ap1-…
```

The approval covers exactly these files and this access. After a `git pull`, update the same way: `orca plugin update local.aw-watcher-orca` prints the new fingerprint, then rerun it with `--approve`.

The **AW** item in the status bar turns green once aw-server accepts data and red when it cannot be reached. Pressing it runs **ActivityWatch: Show status**.

## Settings

Under Settings → Plugins → ActivityWatch:

- **ActivityWatch server URL**, default `http://localhost:5600`.
- **Track agent activity**, default on.

## Limits

- Orca's plugin API does not say whether the Orca window is in front, and does not report keystrokes. The editor bucket therefore counts the focused workspace while Orca runs. Filter it with the AFK watcher (the ActivityWatch UI does this by default), or intersect it with `aw-watcher-window` events for the Orca app in a custom query.
- An Orca chat that has no agent session id yet cannot be told apart from other chats, so its spans carry `agent` and `title` `unknown`.
- The plugin API has no event for the file open in the editor, only for saves. Saves made by agents do not count as your file activity; they show up as agent time.

## Develop

```sh
orca plugin types .        # writes .orca/types for tsc
orca plugin test .         # unit tests for the tracker and the worker
orca plugin check .        # validates the manifest and runs the worker
orca plugin dev watch .    # loads the folder into Orca, streams logs and reloads on save
```

Run the end-to-end test against a real server:

```sh
pip install aw-server && aw-server --testing --storage memory &
AW_E2E_URL=http://localhost:5666 orca plugin test .
```

Working from a Lima VM: see [docs/lima-dev-setup.md](docs/lima-dev-setup.md).

## Alternatives we checked

- [hawkxdev/aw-watcher-orca](https://github.com/hawkxdev/aw-watcher-orca): a Python daemon for macOS that polls `orca worktree ps`. It runs outside Orca and uses the same bucket name `aw-watcher-orca_<hostname>` with type `currentwindow`. Do not run both.
- [nknwns/orca-wakatime](https://github.com/nknwns/orca-wakatime): an Orca plugin for WakaTime. It gets the focused file through Orca's internal runtime RPC, which is not a stable API. There is no live bridge from WakaTime to ActivityWatch.
- Claude Code hook watchers such as [aw-watcher-claude-code](https://github.com/TheNilesh/aw-watcher-claude-code): cover one agent only, and need their own hooks next to Orca's.

## aw-client

Orca plugins load no npm packages at runtime. aw-client is one file without dependencies, so the plugin ships it in `vendor/aw-client/`, unchanged. `vendor/aw-client/SOURCE` names the version and its npm checksum. To update it:

```sh
scripts/vendor-aw-client.sh <version>
```

The script downloads the package from the npm registry, checks it against the registry's sha512 checksum, and copies `aw-client.js`, its typings and its license.

## License

MIT. `vendor/aw-client/` keeps aw-client's own license.
