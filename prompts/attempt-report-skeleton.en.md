## Hand-back report skeleton (three sections: result / verified and not verified / risks and decisions)

Write only the **three things you actually know**. Baseline, candidate, worktree, changed files and change scale are machine facts collected automatically - **do not** repeat them in your report.

### How to write the three sections
1. **Result** (required): what you did and why. One paragraph is enough; for tiny tasks one sentence works (see below).
2. **Verified and not verified**: what you ran and what it showed; **state explicitly what you did not verify**.
3. **Risks and decisions**: new config or API changes, known residual risks, items that need a supervisor decision.

### The smallest valid report
```
Fixed the goal title wrapping issue, related regressions pass, no known residual risk.
```
(Any section you did not write is recorded as "not provided".)

### Do not write these (the system generates them; repeating them is reconciled and shown as a conflict)
- baseline / candidate commit / worktree path / number of changed files / change scale (added and deleted lines);
- restatements of git commands, mechanical file-by-file descriptions;
- machine-verified numbers (suite pass counts come from collection).

### Criteria mapping (the one mapping you must still explain)
Which criterion is satisfied by which evidence **must be written by you** - that judgement cannot be automated. Put it in "Verified and not verified".

### Report length and storage
- Soft cap for the report body: {{soft_max_kib}} KiB; storage stays at 64 KiB and reads at 1 MiB (the archive stays complete);
- Exceeding the soft cap is not a failed delivery, but add one self-report line at the end: `over budget: <actual bytes>/4 KiB`.
- The input sent to the LLM summary is hard-capped: 8 KiB per attempt and 256 KiB in total.
