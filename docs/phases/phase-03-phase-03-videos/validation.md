---
kind: phase
name: phase-03-phase-03-videos
status: dirty
issue_count: 4
sources_mtime:
  docs/phases/phase-03-phase-03-videos/context.md: "2026-11-28T19:27:08-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-28T19:23:52-03:00"
  docs/project-plan.md: "2026-11-18T22:50:38-03:00"
  docs/decisions/technical-decisions-video-processing.md: "2026-11-28T18:45:02-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Draft pre-registration: required fields and owner anchor (user vs channel) unset"
  - id: MD-1
    status: resolved
    summary: "No TD records the S3 client library (all TDs have Libraries: —)"
    resolved_by: phase-03-videos/TD-10
  - id: MD-2
    status: resolved
    summary: "TD-05 app-level sweeper has no decided scheduler mechanism"
    resolved_by: phase-03-videos/TD-11
  - id: DG-1
    status: open
    summary: "Upload complete → queued/enqueue spans both slices; owner and ordering undefined"
  - id: OQ-1
    status: open
    summary: "TD-10 pending — S3 client library for the storage integration"
  - id: OQ-2
    status: open
    summary: "TD-11 pending — scheduler and host process for the upload-session sweeper"
advisories: []
---

# phase-03-phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — Capability "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload" does not say which data the draft row receives when the upload starts. `phase-03-videos/TD-06` fixes the state columns (`status` + `processing_status`) and `phase-03-videos/TD-09` says reads are "owner-only", but the scope does not say: (1) which fields the start-upload request must carry (file name, declared size and content type only, or also a title?) and what default title the draft gets so Phase 04 can edit it; (2) whether "owner" means the user or the user's channel (phase 02 creates a channel per user), i.e. whether the video row references `channel_id` or `user_id`. Explicit choice: state the draft's mandatory fields + default title, and the ownership FK (channel or user), either as a short note in `/plan-resolve` or as a TD revision of `phase-03-videos/TD-06`.

### Missing Decisions

_None._

### Dependency Gaps

- **DG-1** — Within Phase 03: the upload-completion endpoint is built in this slice (`phase-03-videos/TD-04`), and after `CompleteMultipartUpload` it must move the video to `queued` and enqueue the processing job. In the sibling slice `video-processing`, the job is inserted in the same transaction (TD-01 pg-boss, TD-02 transactional enqueue). But `phase-03-videos` declares `depends_on_slices: []`, and `video-processing` depends on this slice. Nothing in `context.md` says which slice implements the enqueue inside `complete`, or what `complete` writes when this slice ships before the queue exists (`queued` with no job, or a stub). Explicit choice: (a) `complete` in this slice only sets `queued`, and `video-processing` adds the transactional job insert to it (document it as a hand-off note); or (b) build order is inverted for that step, with `complete` delivered by `video-processing`. Record the choice via `/plan-resolve`.

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

- **OQ-1** — TD-10 pending — S3 Client Library for the Storage Integration (recommendation: A, AWS SDK v3 `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`). Resolution: fill the **Decision:** field of TD-10 in `docs/decisions/technical-decisions-phase-03-videos.md` (via `/plan-resolve phase-03-videos`), then re-run `/plan-validate phase-03-videos`.
- **OQ-2** — TD-11 pending — Scheduler and Host Process for the Upload-Session Sweeper (recommendation: A, `@nestjs/schedule@^6` in the API process). Resolution: fill the **Decision:** field of TD-11 in `docs/decisions/technical-decisions-phase-03-videos.md` (via `/plan-resolve phase-03-videos`), then re-run `/plan-validate phase-03-videos`.

### UI Coverage Gaps

_None._

### Capability Consistency (slicing, phase mode only)

_None._

## Cross-slice Advisories

_None._

## Resolved Issues

- **MD-1** _(resolved_by phase-03-videos/TD-10)_ — No TD records the S3 client library (all TDs have Libraries: —). TD-10 now exists via `/research`; its pending decision is tracked as OQ-1.
- **MD-2** _(resolved_by phase-03-videos/TD-11)_ — TD-05 app-level sweeper has no decided scheduler mechanism. TD-11 now exists via `/research`; its pending decision is tracked as OQ-2.
