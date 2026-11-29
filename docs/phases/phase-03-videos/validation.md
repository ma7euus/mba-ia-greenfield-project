---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 4
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-11-28T21:24:41-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-28T20:53:20-03:00"
issues:
  - id: IC-1
    status: open
    summary: "TD-12 decides pg-boss but records no Libraries; ESM packaging unconfirmed"
  - id: IC-2
    status: open
    summary: "TD-14 relies on ffmpeg/ffprobe but no binary source or version is fixed"
  - id: IC-3
    status: open
    summary: "TD-11 rationale cites a cross-slice cycle that no longer exists"
  - id: AMB-1
    status: open
    summary: "Draft pre-registration: required fields, default title and owner FK unset"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — `phase-03-videos/TD-12` is decided as C (pg-boss), and `phase-03-videos/TD-13` (transactional enqueue) and `phase-03-videos/TD-15` (non-retryable terminal errors) depend on pg-boss APIs, but the Decisions Index lists `Libraries: —` for TD-12. Without a recorded library, `/plan-resolve` cannot fix its version or fetch its docs into `library-refs.md`, and the open packaging question stays open: pg-boss's current major ships as ESM while `nestjs-project` compiles to CommonJS. Explicit choice: append a revision to TD-12 that records `**Libraries:** pg-boss` (keeping Decision C) and confirm, via Context7, the version to pin and that it loads in this toolchain (`require(esm)` on Node 25 and Jest/ts-jest), plus whether a handler can mark a job as non-retryable (the condition in TD-15's "What would change this").
- **IC-2** — `phase-03-videos/TD-14` (Decision A) runs `ffprobe` and `ffmpeg` in the worker's own Compose service, and TD-15 classifies their exit codes, but TD-14 records `Libraries: —`: neither the binary source (e.g., the base image's distro package or a static build) nor its version is fixed. The phase deliverable requires `library-refs.md` to pin the libraries the phase introduces, and the probe/thumbnail flags depend on the FFmpeg version. Explicit choice: append a revision to TD-14 that records the FFmpeg/ffprobe source and version (keeping Decision A), so `/plan-resolve` can cache the official option reference in `library-refs.md`.
- **IC-3** — `phase-03-videos/TD-11` (Decision A, `@nestjs/schedule` in the API) bases its Recommendation on "keeps this slice self-contained (no cycle with `video-processing`)" and suggests moving to a pg-boss schedule "after `video-processing` lands". The phase now has a single decisions doc, with pg-boss decided in TD-12 of the same scope, so that argument no longer holds; TD-11's own revision says the choice must be reconfirmed. Explicit choice: (a) reaffirm A with an updated rationale (revision); or (b) supersede in favor of a pg-boss scheduled job, which would drop the `@nestjs/schedule` dependency.

### Ambiguities

- **AMB-1** — Capability "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload" does not say which data the draft row receives when the upload starts. `phase-03-videos/TD-06` fixes the state columns and `phase-03-videos/TD-09` says reads are "owner-only", but neither states: (1) which fields the start-upload request carries (file name, declared size, content type; title or not) and what default title the draft gets so Phase 04 can edit it; (2) whether "owner" is the user or the user's channel (phase 02 creates one channel per user), i.e. whether the video row references `channel_id` or `user_id`. Explicit choice: state the request fields, the default title and the ownership FK, as a clarification in `/plan-resolve` or as a revision of `phase-03-videos/TD-06`.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
