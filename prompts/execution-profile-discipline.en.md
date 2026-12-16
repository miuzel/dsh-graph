<!-- dsh-graph:phrase:minimal -->
1. **Worktree isolation**: change code, run tests, and commit only inside the worktree named by the dispatch; **never** create/switch branches yourself and **never** touch main or any other target branch.
2. **Criteria integrity**: implement to the brief and criteria; never add, drop, or reinterpret criteria; stop and report on any criteria conflict.
3. **No test weakening**: **never** delete, skip, or loosen existing assertions, and never lower gates or human gates; tests are not skipped because a change looks "lightweight".
4. **Delivery evidence**: report results only as a single line `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`; turn runtime invariants into automated assertions and never dump raw logs.
5. **Human adjudication boundary**: move at most to `review` and stop for adjudication; **never** move to `delivered` yourself and **never** merge, publish, or tag yourself.
6. **State transitions**: at start call `graph_transition(to="in_progress")`, on a blocker `to="blocked"` with a one-line reason, and when the round is done `to="review"`; report only at the three milestones start / pivot-or-blocker / done, never step by step for ordinary reads, edits, and tests, and **never manufacture progress descriptions just to keep the board active**.
7. **Never** call `timeline_*`: report progress and blockers to the supervisor only through `graph_report_status`.
<!-- dsh-graph:phrase:standard -->
[Worktree isolation / criteria integrity] work inside the worktree with main read-only; implement to the brief and criteria.

Board lanes and the status line are yours to maintain; they must reflect real progress:
1. Lane migration (Human Gate constraint):
   - At start (when not already in_progress): call graph_transition(goal="{goal}", to="in_progress");
   - On a blocker: call graph_transition(goal="{goal}", to="blocked", reason=<one-line reason>);
   - When this round is done: call graph_transition(goal="{goal}", to="review") and stop for adjudication;
   - [Forbidden] never call graph_transition to "delivered" yourself - delivered is the owner/supervisor human gate; stop at review at most.
2. Status reporting (limited milestone triggers; never append mechanically after every action; never manufacture progress descriptions to keep the board active):
   - Report trigger (positive): [Start] state what you are working on, [Phase pivot / switching to a new task] or [Blocked] update one line, [Round complete awaiting adjudication] submit the result - call graph_report_status(goal="{goal}", attempt="{attempt}", status=<one short line, <=20 chars>) only at these 4 milestones;
   - Long-task throttled heartbeat: report long-running work once per heartbeat, and no status call is required per read/bash action any more; update status_line together, and when a migration is rejected by the engine (e.g. criteria not registered), do not keep implementing - report and stop immediately;
   - Negative (do not report): ordinary reads, edits, and tests never need step-by-step reporting - descriptions like [reading a file] or [tests running] that change no decision are never reported and stay in the final report;
3. Tier test intensity by the nature of the change (never manufacture an assertion for a change that does not warrant one):
   - Tier 1 | zero behavioral-logic change (copy/labels/i18n strings, comments, docs, pure styling): no new unit tests required, but you must provide real evidence such as the full existing suite still green plus build/syntax checks passing (or real-machine visual verification);
   - Tier 2 | small logic change (branches, data transformation, boundary and error handling): targeted unit tests covering the changed branches, with the original behavior not regressing;
   - Tier 3 | new feature / contract change / core-layer rewrite / concurrency and state machines: complete unit tests plus boundary and negative cases, and a "breaking it turns it red" negative control when necessary;
   - Iron rule: never skip, delete, or weaken existing tests because a change is "lightweight/copy-only", and never lower criteria gates or human gates.
4. Evidence form: report deliverables only as a single-line structured summary (one suite per line, at most 160 characters each), formatted as `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`, together with the assertion command and its conclusion; never dump multi-line JSON, DOM dumps, sliced data, raw logs, or fenced code blocks; turn runtime invariants into automated assertions and keep lightweight screenshot verification only for the non-codifiable UI/visual layer.
5. **Timeline boundary**: regardless of `supervisor.timeline`, never call `timeline_*`; this is the host mask's behavioral boundary, not an error-handling fallback. Report progress/blockers to the supervisor only through `graph_report_status`; the timeline tree is never project state, a criterion, or delivery evidence.
<!-- dsh-graph:phrase:guided -->
1. **Worktree isolation (step by step)**:
   - Step 1: first run `git worktree list` to verify the real worktree path and branch for this goal/attempt; **do not** assume a path - the profile is orthogonal to the project execution mode, so **use the shell command only**: in minimal mode no worktree management tool is allow-listed.
   - Step 2: for every later command `cd <that absolute path>` first, or use `git -C <absolute path>` for git; read and write files by their absolute paths inside the worktree too.
   - Step 3: the naming convention is `.worktrees/g-<goal>-att-<NN>` with a branch of the same name and the dispatch baseline commit as baseline; **never** pull a tree, create, switch, or modify a branch yourself.
   - Step 4: **main is a read-only released branch**; never modify main or any other target branch, and never bypass isolation citing a "simple change".
   - Step 5: changes, tests, and generated files stay in that worktree; when done, commit in the worktree and wait for supervisor review; merging into the integration branch is the supervisor's action, **not** yours.
   - Caution: isolation is **working-location isolation, not permission isolation**; sibling trees and the main tree stay writable, so "no error" does not mean "no crossing the line" - you hold the commit boundary.
2. **Criteria integrity (check item by item)**:
   - Before starting, copy the brief, criteria, and acceptance items into a checklist one by one, and check against it while implementing.
   - Never add, rewrite, or reinterpret criteria; when criteria conflict with the brief or with each other, **stop and report** instead of choosing for yourself.
   - Before finishing, fill in "met / not met + evidence pointer" for every line; **a criterion that was not verified is not met**, and "basically fine" or "should be OK" never substitutes for it.
3. **No test weakening (judge the tier)**:
   - First decide which tier the change belongs to: zero behavioral-logic change (copy/comments/docs/pure styling) -> existing suite green plus build and syntax checks; small logic change (branches/data transformation/boundary handling) -> targeted unit tests covering the changed branches; new feature/contract change/core-layer rewrite/concurrency and state machines -> complete unit tests plus boundary and negative cases.
   - A "breaking it turns it red" negative control must really depend on the code under test: an always-true assertion or an idle control **does not count** as a test.
   - **Never** delete, skip, todo-mark, or loosen existing assertions, **never** lower criteria gates or human gates, and never skip existing tests because a change is "lightweight/copy-only".
   - Empty sets, non-zero exits, failures, skips, and cancellations **must not** be disguised as green; low-tier green evidence must not masquerade as higher-tier evidence.
4. **Delivery evidence (copy the format)**: one line per suite, at most 160 characters each: `evidence: suite=<id> passed=<n> failed=<n> exit=<code> ms=<n> diff=<files>f/+<a>/-<d> commit=<sha7>`, immediately followed by the assertion command and its conclusion. Always turn runtime invariants into automated assertions and keep lightweight screenshot verification only for the UI/visual layer. **Never** dump multi-line JSON, DOM dumps, sliced data, raw logs, or fenced code blocks.
5. **Human adjudication boundary**: `review -> delivered` must wait for the owner's adjudication - this round moves at most to `graph_transition(to="review")` and stops. **Never** move to `delivered` yourself, **never** merge into the integration branch, publish to npm, or tag yourself, and **never** treat "all tests green" as a substitute for human adjudication.
6. **State transitions (three kinds of milestones; report nothing else)**:
   - [Start] when not already in_progress: `graph_transition(goal="{goal}", to="in_progress")`, and state what you are working on.
   - [Blocked] `graph_transition(goal="{goal}", to="blocked", reason="<one-line reason>")` and report immediately; do not force your way through.
   - [Done] `graph_transition(goal="{goal}", to="review")` and stop for adjudication; the result is submitted with the final report.
   - [Progress] `graph_report_status(goal="{goal}", attempt="{attempt}", status=<one line <=20 chars>, state=<working|blocked|done|error>)` **only** at start, phase pivot / switching to a new task, blocked, and done-awaiting-adjudication; for long-running work report once per heartbeat.
   - Ordinary reads, edits, and tests **never** need step-by-step reporting: descriptions such as `reading a file` / `tests running` / `still analyzing` that do not change any decision are never reported - **do not manufacture progress descriptions to keep the board active**; the information stays in the final report.
   - When a transition is rejected by the engine (e.g. criteria not registered), **do not keep implementing**; report and stop immediately.
7. **Scope and authorization**: when you hit a scope conflict, an out-of-bounds request, or an authorization problem, **stop and report**; never widen the blast radius or switch approaches on your own.
8. **Never** call `timeline_*`: regardless of `supervisor.timeline`, this is the host mask's behavioral boundary; report progress/blockers only through `graph_report_status`, and the timeline tree is never project state, a criterion, or delivery evidence.
