---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-11-27
scope_description: "Phase 03 — Upload e Processamento de Vídeos: S3-compatible storage, resumable 10 GB upload, draft pre-registration and lifecycle states, unique short URL, ranged streaming and download, read policy, background queue, completion-to-enqueue consistency, FFmpeg video worker (duration, metadata, thumbnail) and retry/failure policy."
covers_capabilities:
  - "Serviço de armazenamento de arquivos (vídeos e thumbnails)"
  - "Serviço de processamento em segundo plano (filas)"
  - "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance"
  - "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload"
  - "Processamento automático do vídeo após upload (extração de duração e metadados)"
  - "Geração automática de thumbnail a partir de um frame do vídeo"
  - "URL única por vídeo, sem conflito com outros vídeos"
  - "Reprodução via streaming (sem necessidade de download completo)"
  - "Download do vídeo pelo usuário"
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — owns the `videos` module (entity, migration, upload session, completion, read endpoints), the storage integration, the object-storage Compose service and the `S3_*` env contract, plus the queue integration, the job publication inside upload completion, the video worker entrypoint and Compose service (with FFmpeg), and the queue env contract. Every TD below covers it.
- `next-frontend/` — no screen in this phase. The upload UI and the player arrive in Phases 04–05. The Cross-layer TDs (TD-03, TD-04, TD-08) fix the HTTP contract the frontend will consume later, and the frontend only reads `processing_status` through them, so no frontend-only decision is open here.

_Merged slices (2026-11-28):_ TD-12 to TD-15 (queue, completion-to-enqueue consistency, worker, retry policy) were researched as a separate slice doc, `technical-decisions-video-processing.md` (TD-01 to TD-04 there), and merged here because the Phase 03 deliverable is a single decisions document. Their decisions are unchanged. The worker writes the `processing_status` values defined in TD-06 (`processing`, `ready`, `failed`); the API writes `uploading`, `queued` and `upload_expired`.

---

## TD-01: S3-compatible Object Storage Server for Compose

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** The architecture names "S3 or MinIO". MinIO stopped publishing Community Edition images in October 2025 and archived the repository in April 2026, and `minio/minio` was reportedly removed from Docker Hub in September 2026. So a fresh clone cannot `docker compose up` with that image. The application code talks only to the S3 API (`@aws-sdk/client-s3`). This TD chooses which server implements that API locally. The server must support presigned `UploadPart`, `ListParts`, `CompleteMultipartUpload`, `AbortMultipartUpload`, `ListMultipartUploads` and ranged `GetObject` (`206`/`416`).

**Options:**

### Option A: MinIO via a maintained community build (e.g., `pgsty/minio` or a Chainguard image)
- The same MinIO binary and API, published by a third party and pinned by digest.
- **Pros:** The most complete S3 compatibility, including presigned multipart and lifecycle `AbortIncompleteMultipartUpload`. Matches the diagram and the course material. The `mc` CLI and the console are familiar.
- **Cons:** Supply-chain trust moves to a third-party publisher. Upstream security fixes for the community edition have stopped, so long-term maintenance depends on the fork.

### Option B: Garage (`dxflrs/garage`)
- A lightweight Rust S3 server. It runs as a single node with a TOML config, and buckets and keys are provisioned through its admin CLI or API.
- **Pros:** Actively maintained, AGPL, with an official image and a small footprint. Its compatibility page lists the multipart operations as implemented.
- **Cons:** Provisioning needs a Compose init step. Presigned `UploadPart` and lifecycle support are confirmed only by secondary sources. Its part-size rules are reportedly looser than AWS's, so the API cannot rely on the storage to enforce them.

### Option C: SeaweedFS (`chrislusf/seaweedfs`, `server -s3`)
- A distributed file store with an S3 gateway that can run as a single container.
- **Pros:** Maintained under Apache 2.0, with an official image, and it scales beyond dev.
- **Cons:** More moving parts (master, volume, filer). The S3 layer is a gateway with known gaps, and its configuration differs more from AWS.

**Recommendation:** Option A, MinIO from a maintained build pinned by digest. It is the only option whose compatibility with presigned multipart, `ListParts` and ranged GET is proven well enough that SI-03.1 should not discover a gap. The code depends only on the S3 API, so a later move to Garage or real S3 changes only the image and the env. **What would change this:** if the trust policy forbids third-party builds of an archived project, choose Option B. That choice makes the SI-03.1 smoke test of presigned `UploadPart` + `ListParts` + `Range` a hard gate, not a formality.

**Decision:** A (MinIO via a maintained community build, pinned by digest)

---

## TD-02: Bucket Layout, Object Keys and Credentials

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Three components must agree on the bucket name, the key format and who may do what: the API, the worker (TD-14) and the bucket bootstrap. The keys appear in the entity (`original_key`, `thumbnail_key`), in the worker and in the env contract (`S3_*` in Joi, Compose and `.env.example`). The key format also decides how cheaply one video's objects can be listed or deleted, which matters for Phase 04 deletion and for planning storage growth and cost.

**Options:**

### Option A: Single private bucket, keys derived from the video UUID, one app credential
- One private bucket, `streamtube-videos`. The original goes to `videos/{videoId}/original` and the thumbnail to `videos/{videoId}/thumbnail.jpg`. The API and the worker share one access key.
- **Pros:** The simplest layout. One prefix per video means deletion and cost accounting are a single prefix operation. Keys never depend on user input.
- **Cons:** A leaked worker credential can also delete originals.

### Option B: Same layout, separate credentials per component
- The API key may create, sign, complete and abort multipart uploads under `videos/*`. The worker key may only read `*/original` and write `*/thumbnail.jpg`.
- **Pros:** Least privilege, mirroring the production IAM shape.
- **Cons:** Needs a policy bootstrap per server and twice the env keys.

### Option C: Two buckets (`originals` private, `public-assets` with an anonymous-read policy for thumbnails)
- **Pros:** Thumbnails can be served by a plain URL.
- **Cons:** Phase 03 videos are drafts (TD-09), so a public thumbnail bucket leaks drafts. A second policy has to be maintained.

**Recommendation:** Option A, with the key template `videos/{videoId}/{original|thumbnail.jpg}` fixed in a single storage helper. **What would change this:** if the worker runs untrusted media tooling exposed to the network, switch to Option B. The keys and the code stay the same; only the credentials and policies are added.

**Decision:** A (Single private bucket, keys derived from the video UUID, one app credential)

---

## TD-03: Reaching Signed URLs from Outside the Compose Network

**Scope:** Cross-layer

**Capability:** Transversal — covers: Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Inside Compose, the API reaches storage at `http://<storage-service>:9000`; per CLAUDE.md, containers address each other by service name. A SigV4 presigned URL signs the `host` header. A URL signed for the internal hostname therefore fails from the host machine, the browser or the evaluator's HTTP client, and rewriting the host afterwards breaks the signature. The choice adds env keys (Joi + Compose + `.env.example`) and decides which hostname every client sees.

**Options:**

### Option A: Two S3 clients — internal endpoint for server operations, public endpoint for signing
- `S3_ENDPOINT=http://storage:9000` serves `Create`, `List`, `Complete`, `Head` and the worker's reads. `S3_PUBLIC_ENDPOINT=http://localhost:9000` is used only by the presigner. Both clients set `forcePathStyle: true`.
- **Pros:** No proxy and no bytes through the API. Signing happens offline, so the public client never opens a connection. The signed host is exactly the host the client calls.
- **Cons:** Two endpoints to configure per environment. Compose must publish the storage port.

### Option B: Reverse proxy (nginx/Caddy) exposing storage under one public hostname used by everyone
- **Pros:** One hostname everywhere, closer to production behind a CDN.
- **Cons:** One more service. Containers must also resolve the public name (via alias or extra hosts), and the proxy must preserve `Host` exactly.

### Option C: No signed URLs — the API proxies all bytes
- **Pros:** Nothing outside the API is exposed.
- **Cons:** Contradicts TD-04 and TD-08. Moving 10 GB through Node conflicts with "sem impacto na performance".

**Recommendation:** Option A, the smallest change that keeps bytes off the API. It must be tested where the client really runs: the host machine with `curl`, not a container. **What would change this:** if the frontend is served from a different origin in a deployed environment, Option B is better, so the browser, the API and the storage share one public hostname and CORS surface.

**Decision:** A (Two S3 clients — internal endpoint for server operations, public endpoint for signing)

**Depends on:** TD-01, TD-04, TD-08.

---

## TD-04: Resumable Upload Protocol for Files up to 10 GB

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10 GB file cannot be buffered by the API, and a dropped connection must not restart the upload from zero (pontos de atenção: "permita retomar em caso de falha de conexão"). The protocol defines the backend endpoints and the frontend upload loop of Phases 04–05 as one handshake.

**Options:**

### Option A: S3 multipart upload with per-part presigned URLs, session tracked by the API
- `POST /videos` creates the draft (TD-06), calls `CreateMultipartUpload`, and returns `videoId`, `partSize` and `partCount`. The client requests presigned `UploadPart` URLs, `PUT`s each part directly to storage and keeps each `ETag`. To resume, the API returns the authoritative part list from `ListParts`. `POST /videos/:id/upload/complete` validates the parts and calls `CompleteMultipartUpload`.
- **Pros:** Bytes never pass through Node. A resume loses at most one part. The format is native to S3/AWS and a future CDN.
- **Cons:** A larger API surface (initiate, sign, list, complete, abort). Storage CORS must expose `ETag` to the browser. Size is enforced at completion, not per byte (TD-05).

### Option B: tus protocol served by the API (`@tus/server` + `@tus/s3-store`)
- An open resumable protocol: `HEAD` returns the offset and `PATCH` appends bytes. The store forwards chunks to S3 multipart.
- **Pros:** An open standard with client libraries (`tus-js-client`, Uppy). Resumes at byte granularity.
- **Cons:** All 10 GB flow through the API process. The tus middleware has to be integrated with Nest routing and the global JWT guard.

### Option C: Custom chunked upload to the API, streamed to S3
- **Pros:** Full control and a single origin.
- **Cons:** Reinvents tus without the standard, and still pushes the bytes through the API.

**Recommendation:** Option A. It is the only option where the API never carries the bytes, which is the literal requirement. Resume state lives in storage (`ListParts`), so it survives an API restart. **What would change this:** if clients must resume at byte granularity on very unstable mobile links and the team accepts the API egress cost, Option B is the better option.

**Decision:** A (S3 multipart upload with per-part presigned URLs)

---

## TD-05: Upload Limits, Part Size and Session Lifecycle

**Scope:** Backend

**Capability:** Transversal — covers: Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** "10GB" must become an exact byte limit enforced in the DTO and at completion. S3 limits: parts are 5 MiB–5 GiB except the last, at most 10,000 parts, `ListParts` returns pages of 1,000, and SigV4 presigned URLs last at most 7 days. Presigned `UploadPart` does not cap the bytes a client sends, so the API must check the real size at completion. Abandoned sessions leave invisible parts that consume storage, so something has to abort them. These values cross the DTO, the Joi config, the completion validator and the cleanup job.

**Options:**

### Option A: 10 GiB (10,737,418,240 bytes), fixed 64 MiB parts, 1 h part URLs, 24 h session, app-level sweeper
- The client declares `sizeBytes` and `contentType`. The server computes `partCount = ceil(size / 64 MiB)`, at most 160, and signs only parts 1..`partCount`. At completion, every non-last part must equal `partSize`, and the sum must equal `sizeBytes` and be ≤ the maximum. `HeadObject` re-checks after completion. A periodic job aborts uploads older than 24 h and marks them `upload_expired`. It also aborts orphan multipart uploads found via `ListMultipartUploads` with no matching row. Initiate order: `CreateMultipartUpload` first, then insert the row; if the insert fails, abort the multipart on a best-effort basis.
- **Pros:** Validation is deterministic. A lost part costs at most 64 MiB of re-upload. Cleanup is testable and does not depend on the server's lifecycle support.
- **Cons:** Needs a scheduler. Nest `@nestjs/schedule` works, or the queue's cron (TD-12).

### Option B: Same limits, cleanup through a storage lifecycle rule (`AbortIncompleteMultipartUpload` after 1 day)
- **Pros:** No cleanup code in the application.
- **Cons:** The database never learns that the session died, so the video stays `uploading` forever. Works only on servers that implement lifecycle rules.

### Option C: Decimal 10 GB (10,000,000,000 bytes), client-chosen part size
- **Pros:** Matches the literal "10GB" unit.
- **Cons:** Client-chosen parts make validation and resumption ambiguous.

**Recommendation:** Option A. The binary limit is the more generous reading of "10GB" and stays well inside S3 limits. A server-fixed part size makes resume and completion deterministic. The sweeper keeps the database and storage consistent, and Option B can be added as a safety net. **What would change this:** if the evaluator's test file is exactly 10,000,000,000 bytes and the requirement is read as decimal, use Option C's limit with Option A's mechanics.

**Decision:** A (10 GiB, fixed 64 MiB parts, 1 h part URLs, 24 h session, app-level sweeper)

**Depends on:** TD-04, TD-06.

---

## TD-06: Video Lifecycle State Model

**Scope:** Backend

**Capability:** Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** The draft is created when the upload starts, before the first byte. Phase 04 adds "draft → published". Phase 03 needs a lifecycle that the API, the worker (TD-14), the sweeper and later the frontend all branch on. The model decides column nullability: duration, metadata and thumbnail stay null until `ready`. It also decides which component may perform each transition. TD-15 defines the retry and failure policy on top of this model.

**Options:**

### Option A: Two independent columns — `status` (publication: `draft` only in Phase 03) and `processing_status` (`uploading → queued → processing → ready | failed`, plus `upload_expired`)
- The API writes `uploading`, `queued` and `upload_expired`. The worker writes `processing`, `ready` and `failed`. `duration_seconds`, `metadata` (jsonb) and `thumbnail_key` are set atomically in `processing → ready`. `failed` carries `processing_error`.
- **Pros:** Phase 04 adds publication without touching the processing state machine. Each transition has one writer. Nullability is explicit per state.
- **Cons:** Two enums must stay consistent; publish-only-when-`ready` is a Phase 04 rule.

### Option B: Single `status` enum covering both (`draft_uploading`, `draft_processing`, `draft_ready`, `published`, …)
- **Pros:** One column.
- **Cons:** Mixes two lifecycles. Every Phase 04 state multiplies the processing states, and the API and the worker write the same column.

**Recommendation:** Option A. Separating publication from processing lets Phase 04 extend the model without changing the meaning of existing values. **What would change this:** if Phase 04 decides that publication is just a timestamp (`published_at`) rather than a state, Option A still holds, with `status` replaced by that column.

**Decision:** A (Two independent columns — `status` + `processing_status`)
**Libraries:** —
**Revisions:**
- 2026-11-28 — Draft pre-registration contract fixed: the start-upload request carries `fileName`, `sizeBytes` and `contentType`; the video row references the owner's channel (`channel_id`, the 1:1 channel from Phase 02), and the draft's default title is the file name without its extension, editable in Phase 04. Rationale: resolves AMB-1 (draft fields, default title and owner FK were unset).

---

## TD-07: Short, Unique Public Video Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a short, stable identifier for its URL (`/videos/{publicId}`) that never collides. The guarantee must come from the database (`UNIQUE`), not from probability. The frontend routes of Phases 05 and 07 will embed it.

**Options:**

### Option A: 11-character random base64url (`crypto.randomBytes(8)`), `UNIQUE` column, retry on `23505`
- 64 bits of entropy in the YouTube shape. An insert that hits the unique violation regenerates the ID, up to 3 attempts, then raises a domain error. Uses only `node:crypto`, so the ESM-only `nanoid` v5 is avoided.
- **Pros:** Not enumerable, short, and adds no dependency. The constraint makes a collision impossible to persist, and the retry hides it from the client.
- **Cons:** IDs do not sort by creation time.

### Option B: Sqids/Hashids encoding of a sequential integer
- **Pros:** Deterministic and collision-free by construction.
- **Cons:** Needs an extra sequence column and a dependency. IDs are reversible, which makes them enumerable and leaks upload volume.

### Option C: Use the UUID primary key in the URL
- **Pros:** Zero work.
- **Cons:** 36 characters is not short, and it exposes the internal key.

**Recommendation:** Option A. The integration test must insert a duplicate `public_id` directly into the migrated schema, proving that the constraint, not the generator, prevents the conflict. **What would change this:** if product wants human-guessable sequential URLs (it does not today), Option B is preferable.

**Decision:** A (11-character random base64url, `UNIQUE` column, retry on `23505`)

---

## TD-08: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Playback must start before the whole file arrives (HTTP Range, RFC 9110 §14), and download must arrive as an attachment. Each component's HTTP responses must be explicit: the API enforces authorization (TD-09) and state, while the bytes come from somewhere else. The `<video>` element of Phase 05 consumes the same contract.

**Options:**

### Option A: API authorizes, then `302` to a short-lived presigned GET; storage serves the bytes
- `GET /videos/:publicId/stream` checks the actor and `ready`, then returns `302 Location` with a presigned GET valid for 15 minutes. Storage answers `206` + `Content-Range`, `416` or `200`. `GET /videos/:publicId/download` signs with `ResponseContentDisposition=attachment; filename="<title>.<ext>"`. The thumbnail uses the same mechanism.
- **Pros:** Zero bytes through Node. Range handling is the storage's own, already compliant with the spec. Seeking within 10 GB is free.
- **Cons:** `206`/`416` come from storage, outside the domain error envelope. The URL works as a bearer credential for 15 minutes.

### Option B: API proxies `GetObject` with the `Range` header forwarded
- **Pros:** A single origin. The API owns every status code and header.
- **Cons:** Every byte of every playback crosses Node, and the API must reimplement Range validation and `416`.

### Option C: HLS/DASH segmented output produced by the worker
- **Pros:** Adaptive bitrate.
- **Cons:** Transcoding goes beyond "extração de duração e metadados" and multiplies worker cost and storage.

**Recommendation:** Option A. Progressive download with Range already meets "sem necessidade de download completo". The Error Catalog must state that `206`/`416` come from storage and `401/403/404/409` come from the domain filter. **What would change this:** if the API must count every byte served (billing, per-view analytics) or URLs must never expire, use Option B. If adaptive quality becomes a requirement, use Option C as a future revision.

**Decision:** A (API authorizes, then `302` to a short-lived presigned GET)

**Depends on:** TD-03, TD-09.

---

## TD-09: Read Access Policy for Videos in Phase 03

**Scope:** Backend

**Capability:** Transversal — covers: URL única por vídeo, sem conflito com outros vídeos; Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Every video in Phase 03 is a draft. Publication and the public page belong to Phase 04, but the CLAUDE.md overview says "anonymous users can watch freely". This phase must state who may read the metadata, thumbnail, stream and download in each state, and what a non-owner gets. The channel is always derived from the JWT `sub` → `channels.user_id` (1:1, Phase 02), never from the body.

**Options:**

### Option A: Owner-only for every read in Phase 03; non-owners and anonymous get `404`
- The owner can read metadata in any state. Stream, download and thumbnail require `ready`, otherwise `409 VIDEO_NOT_READY`. Everyone else gets `404 VIDEO_NOT_FOUND`. The same check applies to upload-session operations: another channel's `complete` returns `404`.
- **Pros:** Consistent with draft semantics. One ownership check, and it does not prejudge Phase 04.
- **Cons:** The evaluator needs a JWT to stream; one is available through `api.http`.

### Option B: Anyone with the URL once `ready` ("unlisted"); owner sees all states
- **Pros:** Demonstrates anonymous viewing now, and streaming works in a plain browser tab.
- **Cons:** Makes drafts public by link, which Phase 04 would have to revert or formalize.

**Recommendation:** Option A. Drafts are private by definition and Phase 04 owns visibility. A `404` avoids confirming that a draft exists. **What would change this:** if the evaluator must stream from a plain `<video>` tag without a token in Phase 03, Option B (or a short-lived signed link handed out by the owner) is preferable.

**Decision:** A (Owner-only for every read in Phase 03; non-owners and anonymous get `404`)

---

## TD-10: S3 Client Library for the Storage Integration

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de armazenamento de arquivos (vídeos e thumbnails); Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** TD-03, TD-04 and TD-08 rely on S3 operations that a client library must expose: `CreateMultipartUpload`, presigned `UploadPart`, `ListParts`, `CompleteMultipartUpload`, `AbortMultipartUpload`, `ListMultipartUploads`, `HeadObject` and presigned `GetObject` with response headers (`Content-Disposition` for download). TD-03 also needs two client instances with different endpoints (internal for server operations, public for signing). The worker (TD-14) reuses the same storage helper. `nestjs-project` compiles to CommonJS (`module: nodenext`, no `"type": "module"`) and runs on `node:25.6.0-slim`, so the library must ship a CJS build. Nothing S3-related is installed yet.

**Options:**

### Option A: AWS SDK for JavaScript v3 (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
- Modular command-based clients (`new S3Client({ endpoint, region, forcePathStyle: true, credentials })` + `client.send(new XCommand(...))`); `getSignedUrl(client, command, { expiresIn })` presigns any command, including `UploadPartCommand` and `GetObjectCommand` with `ResponseContentDisposition`. Ships CJS (`dist-cjs`) and ESM builds; Node ≥ 20.
- **Pros:** Every operation in TD-03/04/05/08 is a first-class command, including presigned `UploadPart`. Two `S3Client` instances with different `endpoint` values implement TD-03 directly. Vendor-neutral: the same code works against MinIO, Garage or AWS S3, keeping TD-01's "change only image and env" promise. Commands are plain objects, easy to assert in integration tests against the real MinIO.
- **Cons:** Large dependency tree. Recent v3 versions add flexible checksums (CRC32) by default; against third-party S3 servers this can add `x-amz-checksum-*` / `x-amz-sdk-checksum-algorithm` to signed requests and break browser `PUT`s to presigned part URLs. The clients must set `requestChecksumCalculation: 'WHEN_REQUIRED'` and `responseChecksumValidation: 'WHEN_REQUIRED'`, and the SI-03.1 smoke test must cover it.

### Option B: MinIO JavaScript client (`minio`)
- `new Minio.Client({ endPoint, port, useSSL, accessKey, secretKey })` with high-level helpers (`putObject`, `statObject`, `presignedGetObject`, `presignedUrl(method, bucket, key, expiry, reqParams)`). Ships CJS; Node ≥ 16.
- **Pros:** Smaller and simpler API for single-object put/get. Maintained by the MinIO vendor and tested against MinIO first.
- **Cons:** Multipart is mostly internal: there is no public presigned-`UploadPart` helper, so per-part URLs need `presignedUrl('PUT', …, { uploadId, partNumber })` plus lower-level calls for initiate/list/complete, which is exactly the path TD-04 depends on. Ties the code to a client from an upstream that archived its community distribution (TD-01 context), weakening the "swap to Garage/S3 by env only" argument.

**Recommendation:** Option A. It is the only option where every operation the slice needs, especially presigned `UploadPart` and `ListParts`, is a documented first-class API, and it keeps the storage code vendor-neutral as TD-01 assumes. The checksum default is the one known pitfall; it is handled by two client options and made a hard check in the SI-03.1 smoke test. **What would change this:** if the smoke test shows MinIO rejecting SDK v3 presigned parts even with `WHEN_REQUIRED` checksums, fall back to Option B for the multipart presign path only.

**Decision:** A (AWS SDK for JavaScript v3 — `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Depends on:** TD-01, TD-03.

---

## TD-11: Scheduler and Host Process for the Upload-Session Sweeper

**Scope:** Backend

**Capability:** Transversal — covers: Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Pré-cadastro automático do vídeo como rascunho ao iniciar o upload

**Context:** TD-05 Option A decided an app-level sweeper that, periodically, aborts `uploading` sessions older than 24 h (marking them `upload_expired`, row locked `FOR UPDATE`) and aborts orphan multipart uploads found through `ListMultipartUploads` with no matching row. Something must trigger it on a schedule, and some process must own it. This slice declares `depends_on_slices: []`, while the queue (pg-boss, TD-12) belongs to the sibling slice that depends on this one. The API runs as a single instance (inherited `phase-02-auth/TD-08` assumption), and the sweep is idempotent because each row is re-checked under lock.

**Options:**

### Option A: `@nestjs/schedule` in the API process (`@Interval` / `@Cron` on a `UploadSessionSweeper` provider)
- `ScheduleModule.forRoot()` in the app module and a provider in the videos module with a decorated method that calls the sweep service. Use `@nestjs/schedule@^6` (CJS, peer `@nestjs/core ^10 || ^11`); the `12.x` line is ESM-only.
- **Pros:** Official Nest package with DI-native wiring; no dependency on the sibling slice, so this slice ships complete on its own. The sweep logic lives in a plain service that tests call directly; the decorator is only the trigger.
- **Cons:** Adds a dependency. Runs once per API instance, so if the API is ever scaled out, every instance sweeps (safe because of the row lock and abort idempotency, but redundant).

### Option B: pg-boss scheduled job (`boss.schedule('sweep-upload-sessions', cron)` + a `work()` handler)
- Reuses the queue chosen in TD-12. pg-boss guarantees a single scheduled run per cron tick across processes; the handler can run in the API or in the worker.
- **Pros:** No extra dependency once pg-boss exists. Singleton execution even with several instances.
- **Cons:** Makes this slice depend on the sibling slice (`depends_on_slices` would need `video-processing`, which already depends on this slice — a cycle) or forces the sweeper to be built later in `video-processing`. Inherits pg-boss's ESM-only packaging question (`pg-boss@12`, Node ≥ 22.12) into this slice.

### Option C: Sweep loop inside the video worker process
- The worker (TD-14) runs the sweep on a timer next to job consumption.
- **Pros:** Keeps periodic background work out of the API process.
- **Cons:** Couples upload-session lifecycle (this slice) to the processing worker (sibling slice), with the same ordering problem as Option B; the worker gains a responsibility outside "process videos", against the project's Single Responsibility principle.

**Recommendation:** Option A. It keeps this slice self-contained (no cycle with `video-processing`), uses the documented Nest primitive with a CJS build compatible with the current toolchain, and the sweep's row lock makes the multi-instance redundancy harmless. **What would change this:** if the API is deployed with several replicas and redundant sweeps become a cost, move the trigger to a pg-boss schedule (Option B) after `video-processing` lands; the sweep service itself does not change.

**Decision:** A (`@nestjs/schedule@^6` in the API process)
**Libraries:** @nestjs/schedule
**Revisions:**
- 2026-11-28 — After merging the `video-processing` slice into this doc, its `TD-01` (queue) is now TD-12 and its `TD-03` (worker) is TD-14; references in this TD's options were updated. The slice wording in this TD's Context and Options is historical. Rationale: the Phase 03 deliverable is a single decisions document. With one slice, Option B no longer creates a cross-slice cycle; the decision stays A on its remaining grounds (sweeper independent of the queue's ESM packaging question, documented Nest primitive), to be reconfirmed in `/plan-resolve`.
- 2026-11-28 — Decision A reaffirmed after the slice merge. Updated rationale: the sweeper stays independent of the queue (it keeps cleaning up expired sessions even when pg-boss is unavailable or its ESM packaging changes), uses the documented Nest primitive, and the per-row lock makes redundant runs on several API instances harmless. Rationale: resolves IC-3; the cross-slice-cycle argument in the Recommendation no longer applies.

**Depends on:** TD-05.

---

## TD-12: Background Job Queue

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The diagram leaves the queue as "TBD". Processing must run outside the request, without blocking the user. Three questions drive the choice: what survives a restart, what happens when a job is delivered twice, and how the API publishes a job atomically with the DB state change (TD-13). All options are at-least-once, so the consumer must be idempotent in every case. **Module format:** the current majors of `pg-boss` (12.x) and `@nestjs/bullmq` (12.x) ship as ESM (`"type": "module"`). The project compiles `nodenext` to CommonJS on Node 25, which supports `require(esm)`. `/plan-resolve` must confirm this via Context7, or pin `@nestjs/bullmq@11.x`, which is CJS with peer `bullmq ^6`.

**Options:**

### Option A: BullMQ + Redis (`@nestjs/bullmq`)
- The API calls `queue.add('process', { videoId }, { jobId: videoId, attempts, backoff })`. The worker is a `@Processor` class extending `WorkerHost`. The worker renews a lock while processing, and a stalled job returns to `wait`.
- **Pros:** The integration documented by NestJS. Rich features: rate limits, flows, and repeatable jobs for the upload sweeper. `jobId` deduplicates while the original job is retained.
- **Cons:** A new stateful service. Redis needs AOF and `maxmemory-policy noeviction`, or jobs are lost on restart or eviction. Enqueue is not transactional with Postgres, so TD-13 needs an outbox or reconciliation. A blocked event loop can stall the lock.

### Option B: RabbitMQ (official Nest `Transport.RMQ` from `@nestjs/microservices`, with `amqplib` + `amqp-connection-manager`)
- The API publishes to a durable quorum queue with publisher confirms. The worker runs with `noAck: false` and `prefetchCount: 1`, and calls `channel.ack()` only after the `ready`/`failed` commit. Poison messages are dead-lettered once the quorum queue `delivery-limit` is reached (default 20 in 4.x, to be lowered to 3).
- **Pros:** Explicit ack after commit and broker-side backpressure. Exchanges fan out a `video.ready` event to future consumers. Consumers can be written in any language. Processing load stays off Postgres.
- **Cons:** The highest operational cost: a broker service, its topology and its management. Delayed retry needs TTL+DLX or a plugin. `consumer_timeout` (default 30 min) redelivers long FFmpeg jobs unless raised per queue (`x-consumer-timeout`). Enqueue is still not transactional with Postgres, so TD-13 needs an outbox. A single node gets no quorum replication benefit.

### Option C: PostgreSQL-backed queue (`pg-boss`)
- Jobs are rows in a `pgboss` schema in the existing database. The API calls `boss.send('video.process', { videoId }, { singletonKey: videoId, retryLimit, retryBackoff })`, and the worker calls `boss.work(...)`. `send()` accepts a `db` adapter, so the job is inserted in the same transaction that flips the video to `queued`.
- **Pros:** No new infrastructure, and jobs persist like the rest of the data. Transactional enqueue removes the TD-13 dual write. Built-in retries, backoff, `expireInSeconds`/heartbeat, a dead-letter queue, and cron `schedule()` for the sweeper.
- **Cons:** Polling-based and slower than Redis, which does not matter at this scale. Load lands on Postgres. Not an official Nest module, so it needs a thin provider. ESM-only in its current major.

**Recommendation:** Option C (pg-boss). The decisive operational consequence is the half-failure "DB committed, queue unavailable", which cannot happen because both live in one transaction. Postgres is already the system of record the worker must update. **What would change this:** if processing throughput or fan-out to several consumer types becomes a requirement, or the team prefers the NestJS-documented path, Option A (BullMQ) is preferable. That choice then requires a persistent Redis (AOF, `noeviction`) and TD-13 Option B or C. RabbitMQ only wins when consumers in other languages or cross-service routing appear.

**Decision:** C (PostgreSQL-backed queue — `pg-boss`)
**Libraries:** pg-boss
**Revisions:**
- 2026-11-28 — Library pinned to `pg-boss@^12` (current major, ESM-only, Node ≥ 22.12). Rationale: resolves IC-1; keeps the current major. Consequence for the plan: SI-03.1 must prove that the CommonJS build loads it (`require(esm)` on Node 25) and that Jest/ts-jest can import it, and the Context7 reference must confirm `send(..., { db })`, `singletonKey` and how a handler fails a job without retry (TD-15's condition).

---

## TD-13: Upload Completion → Enqueue Consistency and Idempotency

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Scenarios this TD must handle:

1. Storage completes the object, but the API crashes before replying, and the client repeats `complete`.
2. The DB commits, but the queue publish fails.
3. The worker receives the same job twice.

The operation key is `videoId`. A repeated `CompleteMultipartUpload` returns `NoSuchUpload`, so the API detects "already completed" from `HeadObject` plus the DB state. Ownership is checked before any storage call (TD-09).

**Options:**

### Option A: Transactional enqueue (requires TD-12 Option C)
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

**Recommendation:** Option A if TD-12 is pg-boss. Otherwise Option C, which is proportional to a single-worker project; Option B is reserved for several brokers or consumers. **What would change this:** if a recovery delay of minutes is unacceptable with a broker queue, Option B is required.

**Decision:** A (Transactional enqueue — job inserted in the same transaction as `queued`)

**Depends on:** TD-12, TD-04, TD-06.

---

## TD-14: Video Worker Runtime and FFmpeg Invocation

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The diagram makes the worker its own container. It needs `ffprobe` and `ffmpeg`, DB access with the same TypeORM entities as the API, and S3 access. A 10 GB input must not be copied into memory, and preferably not onto disk. `fluent-ffmpeg`, the classic wrapper, was archived upstream in 2025 and is not a viable dependency for new code.

**Options:**

### Option A: Second entrypoint in `nestjs-project` (`src/worker/main.ts`, `NestFactory.createApplicationContext`), own Compose service with FFmpeg, `child_process.spawn` with presigned-GET input
- Same codebase and entities. The image adds `ffmpeg`, with its version recorded in `library-refs.md`. `ffprobe -print_format json -show_format -show_streams <signed-url>` and `ffmpeg -ss <t> -i <signed-url> -frames:v 1 …` read through HTTP Range. The only temporary file is the thumbnail, removed in `finally`. A timeout kills the child process.
- **Pros:** No duplicated entities. The worker is isolated from the API (crash, CPU). Disk use is O(thumbnail). Arguments are an array with no shell, so there is no injection.
- **Cons:** One image serves two roles (or two build targets). The HTTP input depends on storage Range support, which TD-01 smoke-tests.

### Option B: Separate subproject (`video-worker/`) with its own package and image
- **Pros:** Independent deploy and dependencies.
- **Cons:** Entities, config and the status enum are duplicated, and a third test/lint/tsc pipeline is needed.

### Option C: Processor inside the API process
- **Pros:** The fewest moving parts.
- **Cons:** Contradicts the diagram. FFmpeg CPU and memory compete with HTTP traffic.

**Recommendation:** Option A. It gives the worker its own service while sharing the TypeORM model and conventions. Range reads keep the 10 GB file off the worker's disk and memory. **What would change this:** if the storage server fails the Range smoke test, or FFmpeg needs many random seeks on files whose `moov` atom is at the end, download the original to a size-capped temporary volume instead. That trades disk for robustness.

**Decision:** A (Second Nest entrypoint, own Compose service with FFmpeg, spawn with presigned-GET input)
**Libraries:** ffmpeg
**Revisions:**
- 2026-11-28 — FFmpeg/ffprobe source fixed: the Debian 12 (bookworm) `ffmpeg` package installed with `apt-get` in the worker image built from `node:25.6.0-slim`, i.e. FFmpeg 5.1.x as shipped by the distro. Rationale: resolves IC-2; no extra third-party image, and the `ffprobe -print_format json -show_format -show_streams` and `ffmpeg -ss … -frames:v 1` options used here exist in 5.1.

**Depends on:** TD-12, TD-02, TD-03.

---

## TD-15: Processing Retry and Failure Policy

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must tell transient errors from terminal ones and decide when to write `failed` (TD-06). This policy is shared by the queue options (`retryLimit`/`attempts`), the worker code and the error shown to the owner. It also defines which inputs are accepted: what counts as "mídia ilegível".

**Options:**

### Option A: Classified errors — terminal on unreadable media, 3 retries with exponential backoff on transient errors
- Terminal: `ffprobe` exits non-zero on an object that exists, there is no video stream, or the duration is ≤ 0. The worker writes `failed` with `processing_error.code = MEDIA_UNREADABLE` on the first attempt and does not retry. Transient errors (storage or DB timeout, killed process, job expiry) retry up to 3 times with backoff. After the last attempt the worker writes `failed` with `PROCESSING_FAILED`. A thumbnail failure on a probe-valid file is terminal, because the input is the same.
- **Pros:** Does not burn retries on a corrupt file, and gives the owner a stable, specific error.
- **Cons:** Needs an error-classification function, which is cheap and unit-testable.

### Option B: Uniform retry (N attempts for every error), then `failed`
- **Pros:** The simplest.
- **Cons:** A corrupt 10 GB file is probed N times, and the owner waits through all the backoff before seeing the error.

**Recommendation:** Option A. Unreadable media is deterministic, so retrying it wastes time, while storage and DB hiccups are not deterministic. **What would change this:** if the queue chosen in TD-12 cannot mark a job as non-retryable from inside the handler, use Option B with a low N.

**Decision:** A (Classified errors — terminal on unreadable media, 3 retries with exponential backoff on transient errors)

**Depends on:** TD-12, TD-14, TD-06.

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|---------------|--------|
| TD-01 | Backend | S3-compatible storage server for Compose | A — MinIO via maintained build, pinned by digest | A |
| TD-02 | Backend | Bucket layout, keys and credentials | A — single private bucket, `videos/{videoId}/…`, one credential | A |
| TD-03 | Cross-layer | Signed URLs reachable outside Compose | A — internal + public endpoint clients | A |
| TD-04 | Cross-layer | Resumable upload protocol (10 GB) | A — S3 multipart with presigned parts | A |
| TD-05 | Backend | Upload limits, part size, session lifecycle | A — 10 GiB, 64 MiB parts, 1 h URLs, 24 h sweeper | A |
| TD-06 | Backend | Video lifecycle state model | A — `status` + `processing_status` | A |
| TD-07 | Backend | Short unique public identifier | A — 11-char base64url + UNIQUE + retry | A |
| TD-08 | Cross-layer | Streaming and download delivery | A — API authorizes, `302` to presigned GET | A |
| TD-09 | Backend | Read access policy in Phase 03 | A — owner-only, `404` for others | A |
| TD-10 | Backend | S3 client library | A — AWS SDK v3 (`@aws-sdk/client-s3` + `s3-request-presigner`) | A |
| TD-11 | Backend | Upload-session sweeper scheduler | A — `@nestjs/schedule@^6` in the API process | A |
| TD-12 | Backend | Background job queue | C — pg-boss on existing PostgreSQL | C |
| TD-13 | Backend | Completion → enqueue consistency and idempotency | A — transactional enqueue (if TD-12 = C) | A |
| TD-14 | Backend | Worker runtime and FFmpeg invocation | A — second Nest entrypoint, own service, spawn + Range input | A |
| TD-15 | Backend | Processing retry and failure policy | A — terminal on unreadable media, 3 retries on transient errors | A |

## Research Notes

### Byte path and upload-side partial failures

**Byte path:** client → `POST /videos` (API: draft row `uploading` + `CreateMultipartUpload`) → client requests part URLs → client `PUT`s parts **directly** to storage via the public endpoint → `POST /videos/:id/upload/complete` (API: ownership → `ListParts` validation → `CompleteMultipartUpload` → `HeadObject`; enqueue semantics in TD-13). Playback and download: client → API (authorization + state) → `302` → storage (`206`/`416`/`200`).

| Interruption point | DB | Storage | Recovery |
|---|---|---|---|
| `CreateMultipartUpload` OK, DB insert failed | no row | orphan multipart (no parts) | Best-effort abort; otherwise the sweeper aborts it via `ListMultipartUploads` |
| Sweeper and `complete` run concurrently | row locked `FOR UPDATE` by the first one | — | The second sees the new state: the sweeper only aborts `uploading` rows older than 24 h; `complete` on `upload_expired` → `409` |
| After `POST /videos`, before any part | `uploading`, `upload_id` | empty multipart | Client resumes, or the sweeper aborts at 24 h → `upload_expired` |
| Mid-part (connection dropped) | `uploading` | confirmed parts kept | Client lists parts and re-sends only the missing ones |
| Declared size ≠ received / > max | `uploading` | parts present | `complete` rejects (`422`); the client can re-send the parts or abort |
| Another channel calls any session operation | unchanged | unchanged | `404 VIDEO_NOT_FOUND` (TD-09), checked before any storage call |

**Sources consulted (Context7 MCP is not connected in this session; versions must be re-confirmed through Context7 in `/plan-resolve`):**
- S3 multipart limits and overview: https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html · https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html
- Garage S3 compatibility: https://garagehq.deuxfleurs.fr/documentation/reference-manual/s3-compatibility/
- MinIO Community Edition image discontinuation (third-party reports): https://github.com/lobehub/lobehub/issues/9845 · https://news.ycombinator.com/item?id=45665452 · https://www.chainguard.dev/unchained/secure-and-free-minio-chainguard-containers
- HTTP Range requests: https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests
- npm registry (2026-11-27): `@aws-sdk/client-s3@3.1179.0`, `@aws-sdk/s3-request-presigner@3.1179.0`
- npm registry (2026-11-28, TD-10/TD-11): `@aws-sdk/client-s3@3.1179.0` (CJS `dist-cjs` + ESM, Node ≥20), `minio@8.0.7` (Node ≥16), `@nestjs/schedule@12.0.4` (`type: module`, Node ≥20.19) and `@nestjs/schedule@6.1.3` (CJS, peer `@nestjs/core ^10 || ^11`), `pg-boss@12.40.0` (`type: module`, Node ≥22.12). Context7 MCP was still not connected; the AWS SDK v3 default-checksum behavior against MinIO must be confirmed via Context7 in `/plan-resolve` and in the SI-03.1 smoke test.

### Job path and processing-side partial failures

**Job path:** `complete` transaction (`queued` + job insert) → worker claims the job → conditional `processing` → `ffprobe`/`ffmpeg` over an internally presigned GET → put thumbnail → transaction (`ready` + duration/metadata/`thumbnail_key`) → job complete.

| Interruption point | DB | Storage | Queue | Recovery |
|---|---|---|---|---|
| Storage completed, API crashed before reply | `uploading` | full object, multipart gone | — | Repeated `complete`: `NoSuchUpload` + `HeadObject` OK → proceed to enqueue |
| DB committed, queue down | TD-12=C: impossible (same tx). A/B: `queued` without a job | full object | missing | TD-13 B (relay) or C (sweeper) |
| Worker crashed mid-processing | `processing` | original (+ thumbnail possibly written) | job expired/stalled → retried | Conditional update accepts `processing`; deterministic thumbnail key |
| Job delivered twice after success | `ready` | thumbnail present | duplicate job | Worker sees `ready` → ack, no effects |
| Corrupt media | `failed` (`MEDIA_UNREADABLE`) | original kept | job completed (no retry) | Owner sees the error; Phase 04 deletion handles cleanup |

**Sources consulted (Context7 MCP is not connected in this session; versions must be re-confirmed through Context7 in `/plan-resolve`):**
- NestJS queues: https://docs.nestjs.com/techniques/queues
- BullMQ job IDs and stalled jobs: https://docs.bullmq.io/guide/jobs/job-ids · https://docs.bullmq.io/guide/workers/stalled-jobs
- pg-boss jobs API (`db`, `singletonKey`, `retryLimit`, `retryBackoff`, `expireInSeconds`, `heartbeatSeconds`): https://pgboss.io/api/jobs.html
- npm registry (2026-11-27): `pg-boss@12.40.0` (ESM, Node ≥22.12), `bullmq@6.7.10`, `@nestjs/bullmq@12.0.2` (ESM) / `11.0.5` (peer `bullmq ^6`)
