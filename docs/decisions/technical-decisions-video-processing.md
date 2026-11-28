---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-11-27
scope_description: "Phase 03 slice 2 — job path: background queue, completion-to-enqueue consistency, FFmpeg video worker (duration, metadata, thumbnail) and retry/failure policy."
covers_capabilities:
  - "Serviço de processamento em segundo plano (filas)"
  - "Processamento automático do vídeo após upload (extração de duração e metadados)"
  - "Geração automática de thumbnail a partir de um frame do vídeo"
depends_on_slices: [phase-03-videos]
---

# Technical Decisions — Phase 03 (slice `video-processing`): Fila, Worker e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — owns the queue integration, the job publication inside upload completion, the video worker entrypoint and Compose service (with FFmpeg), and the queue env contract. Every TD below covers it.
- `next-frontend/` — no open decision. The frontend only reads `processing_status` through the API contracts of the sibling slice (`phase-03-videos/TD-06`, `phase-03-videos/TD-08`).

_Inherited from sibling slice `phase-03-videos`:_ the storage server and key layout (`TD-01`, `TD-02`), the internal endpoint (`TD-03`), the completion endpoint (`TD-04`), and the `processing_status` model (`TD-06`): `uploading → queued → processing → ready | failed`, with the API writing `queued` and the worker writing `processing`, `ready` and `failed`.

---

## TD-01: Background Job Queue

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The diagram leaves the queue as "TBD". Processing must run outside the request, without blocking the user. Three questions drive the choice: what survives a restart, what happens when a job is delivered twice, and how the API publishes a job atomically with the DB state change (TD-02). All options are at-least-once, so the consumer must be idempotent in every case. **Module format:** the current majors of `pg-boss` (12.x) and `@nestjs/bullmq` (12.x) ship as ESM (`"type": "module"`). The project compiles `nodenext` to CommonJS on Node 25, which supports `require(esm)`. `/plan-resolve` must confirm this via Context7, or pin `@nestjs/bullmq@11.x`, which is CJS with peer `bullmq ^6`.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- The API calls `queue.add('process', { videoId }, { jobId: videoId, attempts, backoff })`. The worker is a `@Processor` class extending `WorkerHost`. The worker renews a lock while processing, and a stalled job returns to `wait`.
- **Pros:** The integration documented by NestJS. Rich features: rate limits, flows, and repeatable jobs for the upload sweeper. `jobId` deduplicates while the original job is retained.
- **Cons:** A new stateful service. Redis needs AOF and `maxmemory-policy noeviction`, or jobs are lost on restart or eviction. Enqueue is not transactional with Postgres, so TD-02 needs an outbox or reconciliation. A blocked event loop can stall the lock.

### Option B: RabbitMQ (official Nest `Transport.RMQ` from `@nestjs/microservices`, with `amqplib` + `amqp-connection-manager`)
- The API publishes to a durable quorum queue with publisher confirms. The worker runs with `noAck: false` and `prefetchCount: 1`, and calls `channel.ack()` only after the `ready`/`failed` commit. Poison messages are dead-lettered once the quorum queue `delivery-limit` is reached (default 20 in 4.x, to be lowered to 3).
- **Pros:** Explicit ack after commit and broker-side backpressure. Exchanges fan out a `video.ready` event to future consumers. Consumers can be written in any language. Processing load stays off Postgres.
- **Cons:** The highest operational cost: a broker service, its topology and its management. Delayed retry needs TTL+DLX or a plugin. `consumer_timeout` (default 30 min) redelivers long FFmpeg jobs unless raised per queue (`x-consumer-timeout`). Enqueue is still not transactional with Postgres, so TD-02 needs an outbox. A single node gets no quorum replication benefit.

### Option C: PostgreSQL-backed queue (`pg-boss`)
- Jobs are rows in a `pgboss` schema in the existing database. The API calls `boss.send('video.process', { videoId }, { singletonKey: videoId, retryLimit, retryBackoff })`, and the worker calls `boss.work(...)`. `send()` accepts a `db` adapter, so the job is inserted in the same transaction that flips the video to `queued`.
- **Pros:** No new infrastructure, and jobs persist like the rest of the data. Transactional enqueue removes the TD-02 dual write. Built-in retries, backoff, `expireInSeconds`/heartbeat, a dead-letter queue, and cron `schedule()` for the sweeper.
- **Cons:** Polling-based and slower than Redis, which does not matter at this scale. Load lands on Postgres. Not an official Nest module, so it needs a thin provider. ESM-only in its current major.

**Recommendation:** Option C (pg-boss). The decisive operational consequence is the half-failure "DB committed, queue unavailable", which cannot happen because both live in one transaction. Postgres is already the system of record the worker must update. **What would change this:** if processing throughput or fan-out to several consumer types becomes a requirement, or the team prefers the NestJS-documented path, Option A (BullMQ) is preferable. That choice then requires a persistent Redis (AOF, `noeviction`) and TD-02 Option B or C. RabbitMQ only wins when consumers in other languages or cross-service routing appear.

**Decision:** C (PostgreSQL-backed queue — `pg-boss`)

---

## TD-02: Upload Completion → Enqueue Consistency and Idempotency

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Scenarios this TD must handle:

1. Storage completes the object, but the API crashes before replying, and the client repeats `complete`.
2. The DB commits, but the queue publish fails.
3. The worker receives the same job twice.

The operation key is `videoId`. A repeated `CompleteMultipartUpload` returns `NoSuchUpload`, so the API detects "already completed" from `HeadObject` plus the DB state. Ownership is checked before any storage call (`phase-03-videos/TD-09`).

**Options:**

### Option A: Transactional enqueue (requires TD-01 Option C)
- `complete` loads the video `FOR UPDATE`, scoped to the owner channel. If `uploading`, it completes the multipart (or detects completion), sets `queued`, and calls `boss.send(..., { db: tx, singletonKey: videoId })` in the same transaction. If the video is already `queued`, `processing` or `ready`, it returns `200` with the current state and creates no job.
- **Pros:** No dual write. A repeated `complete` is a no-op by state. The simplest to test.
- **Cons:** Ties consistency to a Postgres-backed queue.

### Option B: Transactional outbox + relay
- The same transaction writes an `outbox` row. A relay publishes it to BullMQ or RabbitMQ and marks it sent, and the broker deduplicates by `jobId = videoId`.
- **Pros:** Broker-agnostic and well-known.
- **Cons:** A new table, a relay process, and the relay's tests.

### Option C: Persisted state + periodic reconciliation
- `complete` commits `queued`, then publishes on a best-effort basis. A sweeper re-enqueues videos stuck in `queued` with no job for more than N minutes, deduplicating by `jobId`.
- **Pros:** No extra table, and it reuses the upload sweeper.
- **Cons:** Recovery latency equals the sweep interval, and the "stuck" threshold is a heuristic.

**Consumer side (every option):** the worker first runs `UPDATE … SET processing_status='processing' WHERE id=$1 AND processing_status IN ('queued','processing')`. It writes results with `WHERE processing_status='processing'`. A job for a `ready` video is acknowledged without effects. The thumbnail key is deterministic, so a re-run overwrites the same object.

**Recommendation:** Option A if TD-01 is pg-boss. Otherwise Option C, which is proportional to a single-worker project; Option B is reserved for several brokers or consumers. **What would change this:** if a recovery delay of minutes is unacceptable with a broker queue, Option B is required.

**Decision:** A (Transactional enqueue — job inserted in the same transaction as `queued`)

**Depends on:** TD-01, `phase-03-videos/TD-04`, `phase-03-videos/TD-06`.

---

## TD-03: Video Worker Runtime and FFmpeg Invocation

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The diagram makes the worker its own container. It needs `ffprobe` and `ffmpeg`, DB access with the same TypeORM entities as the API, and S3 access. A 10 GB input must not be copied into memory, and preferably not onto disk. `fluent-ffmpeg`, the classic wrapper, was archived upstream in 2025 and is not a viable dependency for new code.

**Options:**

### Option A: Second entrypoint in `nestjs-project` (`src/worker/main.ts`, `NestFactory.createApplicationContext`), own Compose service with FFmpeg, `child_process.spawn` with presigned-GET input
- Same codebase and entities. The image adds `ffmpeg`, with its version recorded in `library-refs.md`. `ffprobe -print_format json -show_format -show_streams <signed-url>` and `ffmpeg -ss <t> -i <signed-url> -frames:v 1 …` read through HTTP Range. The only temporary file is the thumbnail, removed in `finally`. A timeout kills the child process.
- **Pros:** No duplicated entities. The worker is isolated from the API (crash, CPU). Disk use is O(thumbnail). Arguments are an array with no shell, so there is no injection.
- **Cons:** One image serves two roles (or two build targets). The HTTP input depends on storage Range support, which `phase-03-videos/TD-01` smoke-tests.

### Option B: Separate subproject (`video-worker/`) with its own package and image
- **Pros:** Independent deploy and dependencies.
- **Cons:** Entities, config and the status enum are duplicated, and a third test/lint/tsc pipeline is needed.

### Option C: Processor inside the API process
- **Pros:** The fewest moving parts.
- **Cons:** Contradicts the diagram. FFmpeg CPU and memory compete with HTTP traffic.

**Recommendation:** Option A. It gives the worker its own service while sharing the TypeORM model and conventions. Range reads keep the 10 GB file off the worker's disk and memory. **What would change this:** if the storage server fails the Range smoke test, or FFmpeg needs many random seeks on files whose `moov` atom is at the end, download the original to a size-capped temporary volume instead. That trades disk for robustness.

**Decision:** A (Second Nest entrypoint, own Compose service with FFmpeg, spawn with presigned-GET input)

**Depends on:** TD-01, `phase-03-videos/TD-02`, `phase-03-videos/TD-03`.

---

## TD-04: Processing Retry and Failure Policy

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must tell transient errors from terminal ones and decide when to write `failed` (`phase-03-videos/TD-06`). This policy is shared by the queue options (`retryLimit`/`attempts`), the worker code and the error shown to the owner. It also defines which inputs are accepted: what counts as "mídia ilegível".

**Options:**

### Option A: Classified errors — terminal on unreadable media, 3 retries with exponential backoff on transient errors
- Terminal: `ffprobe` exits non-zero on an object that exists, there is no video stream, or the duration is ≤ 0. The worker writes `failed` with `processing_error.code = MEDIA_UNREADABLE` on the first attempt and does not retry. Transient errors (storage or DB timeout, killed process, job expiry) retry up to 3 times with backoff. After the last attempt the worker writes `failed` with `PROCESSING_FAILED`. A thumbnail failure on a probe-valid file is terminal, because the input is the same.
- **Pros:** Does not burn retries on a corrupt file, and gives the owner a stable, specific error.
- **Cons:** Needs an error-classification function, which is cheap and unit-testable.

### Option B: Uniform retry (N attempts for every error), then `failed`
- **Pros:** The simplest.
- **Cons:** A corrupt 10 GB file is probed N times, and the owner waits through all the backoff before seeing the error.

**Recommendation:** Option A. Unreadable media is deterministic, so retrying it wastes time, while storage and DB hiccups are not deterministic. **What would change this:** if the queue chosen in TD-01 cannot mark a job as non-retryable from inside the handler, use Option B with a low N.

**Decision:** A (Classified errors — terminal on unreadable media, 3 retries with exponential backoff on transient errors)

**Depends on:** TD-01, TD-03, `phase-03-videos/TD-06`.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | Background job queue | C — pg-boss on existing PostgreSQL | C |
| TD-02 | Backend | Completion → enqueue consistency and idempotency | A — transactional enqueue (if TD-01 = C) | A |
| TD-03 | Backend | Worker runtime and FFmpeg invocation | A — second Nest entrypoint, own service, spawn + Range input | A |
| TD-04 | Backend | Processing retry and failure policy | A — terminal on unreadable media, 3 retries on transient errors | A |

## Research Notes — job path and processing-side partial failures

**Job path:** `complete` transaction (`queued` + job insert) → worker claims the job → conditional `processing` → `ffprobe`/`ffmpeg` over an internally presigned GET → put thumbnail → transaction (`ready` + duration/metadata/`thumbnail_key`) → job complete.

| Interruption point | DB | Storage | Queue | Recovery |
|---|---|---|---|---|
| Storage completed, API crashed before reply | `uploading` | full object, multipart gone | — | Repeated `complete`: `NoSuchUpload` + `HeadObject` OK → proceed to enqueue |
| DB committed, queue down | TD-01=C: impossible (same tx). A/B: `queued` without a job | full object | missing | TD-02 B (relay) or C (sweeper) |
| Worker crashed mid-processing | `processing` | original (+ thumbnail possibly written) | job expired/stalled → retried | Conditional update accepts `processing`; deterministic thumbnail key |
| Job delivered twice after success | `ready` | thumbnail present | duplicate job | Worker sees `ready` → ack, no effects |
| Corrupt media | `failed` (`MEDIA_UNREADABLE`) | original kept | job completed (no retry) | Owner sees the error; Phase 04 deletion handles cleanup |

**Sources consulted (Context7 MCP is not connected in this session; versions must be re-confirmed through Context7 in `/plan-resolve`):**
- NestJS queues: https://docs.nestjs.com/techniques/queues
- BullMQ job IDs and stalled jobs: https://docs.bullmq.io/guide/jobs/job-ids · https://docs.bullmq.io/guide/workers/stalled-jobs
- pg-boss jobs API (`db`, `singletonKey`, `retryLimit`, `retryBackoff`, `expireInSeconds`, `heartbeatSeconds`): https://pgboss.io/api/jobs.html
- npm registry (2026-11-27): `pg-boss@12.40.0` (ESM, Node ≥22.12), `bullmq@6.7.10`, `@nestjs/bullmq@12.0.2` (ESM) / `11.0.5` (peer `bullmq ^6`)
