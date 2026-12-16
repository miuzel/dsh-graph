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

Existing consumers keep importing `core/model.ts` and `core/machine.ts`. Those
facades re-export the same objects (including error constructors). The build
copies compiled domain modules alongside the facades under `dist/core/domain/`.
The g393 domain tests guard dependency direction, compatibility and behavior.
