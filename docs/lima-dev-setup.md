# Develop from a Lima VM

Orca's agents work in the Lima VM `b310-gerardo-navarro`, but plugins run only in the Orca app on macOS. The macOS app must see the plugin folder for `orca plugin dev watch` to hot-reload it.

Lima mounts macOS folders into the VM. It cannot share a VM folder with macOS. So the repository moves to macOS, at `~/Development/b310/aw-watcher-orca`, and Lima mounts it back at the same VM path, `/home/dev/work/aw-watcher-orca`. Git worktrees store absolute paths, so the Orca worktrees in `/home/dev/orca/workspaces/aw-watcher-orca/` keep working.

## One-time setup (run on macOS)

Stop the agents working in this repository first. A commit made after step 1 does not reach macOS.

1. Copy the repository, including `.git`, to macOS:

   ```sh
   mkdir -p ~/Development/b310
   limactl copy -r b310-gerardo-navarro:/home/dev/work/aw-watcher-orca ~/Development/b310/
   ```

2. Move the VM copy aside, so the mount does not hide it:

   ```sh
   limactl shell b310-gerardo-navarro mv /home/dev/work/aw-watcher-orca /home/dev/work/aw-watcher-orca.pre-mount
   ```

3. Stop the VM, add the mount and start it again:

   ```sh
   limactl stop b310-gerardo-navarro
   limactl edit b310-gerardo-navarro --set '.mounts += [{"location": "~/Development/b310/aw-watcher-orca", "mountPoint": "/home/dev/work/aw-watcher-orca", "writable": true}]'
   limactl start b310-gerardo-navarro
   ```

4. Check that the VM sees the mount and that the worktrees still work:

   ```sh
   limactl shell b310-gerardo-navarro findmnt /home/dev/work/aw-watcher-orca
   limactl shell b310-gerardo-navarro git -C /home/dev/work/aw-watcher-orca worktree list
   ```

5. Once step 4 works, delete the backup:

   ```sh
   limactl shell b310-gerardo-navarro rm -rf /home/dev/work/aw-watcher-orca.pre-mount
   ```

## Daily use

On macOS, in the folder's checked-out branch:

```sh
orca plugin dev watch ~/Development/b310/aw-watcher-orca
```

Every save reloads the plugin, whether the save comes from macOS or from an agent in the VM.

## Caveats

- The macOS folder shows the branch checked out in the main checkout. Work in an Orca worktree reaches it after a merge into that branch. Worktree folders stay in the VM.
- Never run `git worktree prune` on macOS. The worktree paths exist only in the VM, so macOS git deletes their records.
- The VM gets write access to this one macOS folder. It had no macOS mounts before.
- The VM user and the macOS user both have uid 501, so file ownership matches on both sides.
