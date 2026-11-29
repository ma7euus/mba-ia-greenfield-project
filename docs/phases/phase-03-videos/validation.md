---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-11-28T21:30:44-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-28T21:28:35-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-12 decides pg-boss but records no Libraries; ESM packaging unconfirmed"
    resolved_by: phase-03-videos/TD-12
  - id: IC-2
    status: resolved
    summary: "TD-14 relies on ffmpeg/ffprobe but no binary source or version is fixed"
    resolved_by: phase-03-videos/TD-14
  - id: IC-3
    status: resolved
    summary: "TD-11 rationale cites a cross-slice cycle that no longer exists"
    resolved_by: phase-03-videos/TD-11
  - id: AMB-1
    status: resolved
    summary: "Draft pre-registration: required fields, default title and owner FK unset"
    resolved_by: phase-03-videos/TD-06
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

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

- **IC-1** _(resolved_by phase-03-videos/TD-12)_ — TD-12 decides pg-boss but records no Libraries; ESM packaging unconfirmed. Revision appended: `**Libraries:** pg-boss`, pinned to `pg-boss@^12` (ESM); SI-03.1 must prove it loads under the CommonJS build and Jest. Context7 (`/timgit/pg-boss`) confirms `send(..., { db })` inside an existing transaction and per-job `deadletter` settlement that bypasses retries.
- **IC-2** _(resolved_by phase-03-videos/TD-14)_ — TD-14 relies on ffmpeg/ffprobe but no binary source or version is fixed. Revision appended: Debian 12 (bookworm) `ffmpeg` package via `apt-get` in the worker image from `node:25.6.0-slim` (FFmpeg 5.1.x); `**Libraries:** ffmpeg`.
- **IC-3** _(resolved_by phase-03-videos/TD-11)_ — TD-11 rationale cites a cross-slice cycle that no longer exists. Decision A reaffirmed with an updated rationale (sweeper independent of the queue; documented Nest primitive; per-row lock makes redundant runs harmless).
- **AMB-1** _(resolved_by phase-03-videos/TD-06)_ — Draft pre-registration: required fields, default title and owner FK unset. Revision appended to TD-06: request carries `fileName`, `sizeBytes`, `contentType`; video row references `channel_id`; default title is the file name without extension, editable in Phase 04.
