# Internal hostless domain

`model.ts` owns document/frontmatter, managed-section and criteria transformations.
`machine.ts` owns transition validation and domain errors; its only dependency is
`model.ts`. Both implementations were extracted without behavior changes.

This directory is an internal module boundary, not a separately published package.
It must not import host services, Node built-ins, SDKs, GUI or prompt assets, or
read host identity/environment. Inputs remain explicit values; persistence and
Human Gate orchestration remain in their existing callers.

`evidence.ts` owns the g-690 evidence taxonomy (Facts / Assessment / Decision): the
kind closed set, the four provenance elements (source / attempt / candidate / collected_at),
and the parse/render of the machine-readable evidence block embedded in results files.
It only classifies, parses and renders; mapping from atomic truth sources (attempt meta,
event stream, review records) lives in `core/ops.ts` so that no evidence is ever derived
from free text.

`collection.ts` owns the g-691 collection status semantics (`Collected<T>`: a machine
fact that was really observed - including an observed *empty* value - versus one that
could not be collected). "Not collected" is a distinct marker, never a `null` that a
downstream `?? []` could silently turn into "known to be empty".

`report.ts` owns the g-692 executor report: the three sections an executor actually
needs to write (result / verified and not verified / risks and decisions), the legacy
(6-item) format recognition, reconciliation of self-reported machine facts against
collected ones (two values kept on conflict, never auto-resolved), and the parse/render
of the machine-readable report block. It never fills a missing section from context:
"not provided" and "not collected" are two different markers.

`lifecycle.ts` owns the g-693 execution lifecycle: turn_ended and delivery as two
orthogonal facts, plus the `checkDeliveryCompleteness()` check (candidate binding /
legal transition / delivery record) that is the **only** definition of "delivery is
complete" in the project.

`archive.ts` owns the g-694 results archive state machine (pending / captured /
assembled / incomplete / reviewable). It **consumes** `checkDeliveryCompleteness()`
rather than defining a second completeness rule, and reports what is still missing
as an enumerable gap list. "Fill only the delta" lives here too
(`mergeArchiveFill`): already-present sections are skipped rather than rewritten, so
collected items stay byte-identical. Not-collected items are split into "capability
absent" (the host simply has no such channel: reported, not a gap) and a real missed
collection (a gap) - collapsing the two either makes every result permanently
incomplete or silently swallows a genuine miss.

`observation.ts` owns the g-697 (v1.6.0-A) runtime observation model: Activity
(what the agent is doing), Progress (what substantive outcome exists) and Health
(whether intervention is needed) are derived as three independent dimensions with
fact evidence sources. It never merges them into a combined status, never treats
tool activity/status text as progress, never treats silence as abnormal, and never
counts an abnormal/indeterminate turn's results as progress. Reading and wiring
live in `core/ops.ts` (`attemptObservation`) and the existing read surfaces
(`goalDetail`, board projection, care wake/status projections).

g-696 tightened two contracts after end-to-end integration found real defects:
`ArchiveInput.turn_end` (g-693's `classifyTurnEnd`, never a second rule) gates
`reviewable` - an aborted/error/max-tokens/refusal turn ends the turn but must not be
"reviewable", which previously contradicted `projectLifecycle`. And `ARCHIVE_SLOTS`
now imports `REPORT_BLOCK_BEGIN/END` from `report.ts` instead of a hand-copied
literal, so a fill can no longer treat a present report block as missing and append a
duplicate. Both changes only ever add gaps; nothing became easier to pass.

Existing consumers keep importing `core/model.ts` and `core/machine.ts`. Those
facades re-export the same objects (including error constructors). The build
copies compiled domain modules alongside the facades under `dist/core/domain/`.
The g393 domain tests guard dependency direction, compatibility and behavior.
