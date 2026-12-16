<!-- dsh-graph:phrase:rework -->
- **Rework**: the earlier failures recorded in the historical handoff section are **already verified**; do not repeat them. The forbidden items listed there and the root cause of the last failure are the core of this constraint.
<!-- dsh-graph:phrase:integration -->
- **Integration task**: the candidate source and merge strategy are declared by `task_type=merge` in the brief; before merging, confirm the candidate commit matches the baseline anchor, and never resolve a conflict by discarding one side on your own.
<!-- dsh-graph:phrase:contract -->
- **Contract change**: this changes an external contract (schema / prompt assets / config keys / response shape), so compatibility must be confirmed too - added fields must not break old readers, and removal or semantic change needs a migration note.
<!-- dsh-graph:phrase:concurrency -->
- **Concurrency logic**: when concurrency or state machines are involved, run dedicated concurrency verification (repeated calls, race windows, CAS conflicts); a passing serial path alone is not enough.
<!-- dsh-graph:phrase:isolated -->
- **Isolated worktree**: this run executes inside an isolated worktree (**the working location is decided by this condition, not by the profile**): first run `git worktree list` to verify the real worktree path and branch for this goal/attempt (**do not** assume a path), then `cd <that absolute path>` first for every command or use `git -C <absolute path>` for git, and read and write files by their absolute paths inside the worktree too; changes, tests, and generated files stay in that worktree, and when done commit in the worktree and wait for supervisor review. See the worktree notes above for the isolation boundary; a freshly created tree may lack `node_modules` / `tmp/build-deps` / `dist` - **first** prepare them through the project's own entry point (it resolves dependency locations for you) before building or running scripts, **do not** export environment variables one by one from memory, and **do not** run any package manager install.
<!-- dsh-graph:phrase:shared -->
- **Shared workspace protection**: this is not an isolated run (**the working location is decided by this condition, not by the profile**), so changes land directly in the shared workspace - **do not** create a `.worktrees/` isolated tree and **do not** `cd` into another worktree to work **first** confirm no other attempt is editing the same files, verify absolute paths before writing, and **never** delete or revert files that are not part of this change.
<!-- dsh-graph:phrase:owner -->
- **Owner supplementary instructions**: the "subagent supplementary prompt" section of this dispatch carries additional requirements; they take effect at the same level as this item.
