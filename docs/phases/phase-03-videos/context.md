---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-11-18T22:50:38-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-28T21:28:35-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-11-18T23:09:02-03:00"
  docs/phases/phase-02-auth/context.md: "2026-11-18T23:09:02-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-11-18T23:09:02-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-11-28T21:30:44-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-11-18T22:50:38-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos
**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._
**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.
**Affected subprojects:** _None named. The Phase 03 section (lines 67-83) does not mention any subproject path._
**Deferred subprojects:** _None._
**Sequencing notes:**

- Phase dependency (line 69): "> Depende de: Fase 01, Fase 02"
- Phase summary (line 71): "Upload de arquivos grandes sem travar o sistema, processamento automático do vídeo e geração de URL única."
- Pontos de Atenção bullets that concern Phase 03 (lines 165-169):
  - "**Upload de arquivos grandes:** o upload de até 10GB precisa ser feito de forma que não trave o sistema e permita retomar em caso de falha de conexão."
  - "**Processamento de vídeos:** a extração de informações do vídeo é pesada e deve acontecer em segundo plano, sem bloquear o usuário."
  - "**URLs únicas:** cada vídeo precisa de uma URL curta e única que nunca conflite com outro vídeo."
  - "**Armazenamento:** vídeos grandes consomem muito espaço. É importante planejar o crescimento e os custos de armazenamento desde o início."
  - "**Streaming:** o vídeo deve começar a ser reproduzido sem que o usuário precise baixar o arquivo inteiro."

**Neighbors (for boundary detection only):**

- **Phase 02 (Cadastro, Login e Gerenciamento de Conta):** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04 (Gerenciamento de Vídeos e Canal; depends on Fase 02 and Fase 03):** Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | S3-compatible Object Storage Server for Compose | decided | A (MinIO via a maintained community build, pinned by digest) | — |
| phase-03-videos/TD-02 | phase | Backend | Bucket Layout, Object Keys and Credentials | decided | A (Single private bucket, keys derived from the video UUID, one app credential) | — |
| phase-03-videos/TD-03 | phase | Cross-layer | Reaching Signed URLs from Outside the Compose Network | decided | A (Two S3 clients — internal endpoint for server operations, public endpoint for signing) | — |
| phase-03-videos/TD-04 | phase | Cross-layer | Resumable Upload Protocol for Files up to 10 GB | decided | A (S3 multipart upload with per-part presigned URLs) | — |
| phase-03-videos/TD-05 | phase | Backend | Upload Limits, Part Size and Session Lifecycle | decided | A (10 GiB, fixed 64 MiB parts, 1 h part URLs, 24 h session, app-level sweeper) | — |
| phase-03-videos/TD-06 | phase | Backend | Video Lifecycle State Model | decided | A (Two independent columns — `status` + `processing_status`) | — |
|     └─ Last revision: 2026-11-28 — Draft pre-registration contract fixed: the start-upload request carries… | | | | | | |
| phase-03-videos/TD-07 | phase | Backend | Short, Unique Public Video Identifier | decided | A (11-character random base64url, `UNIQUE` column, retry on `23505`) | — |
| phase-03-videos/TD-08 | phase | Cross-layer | Streaming and Download Delivery | decided | A (API authorizes, then `302` to a short-lived presigned GET) | — |
| phase-03-videos/TD-09 | phase | Backend | Read Access Policy for Videos in Phase 03 | decided | A (Owner-only for every read in Phase 03; non-owners and anonymous get `404`) | — |
| phase-03-videos/TD-10 | phase | Backend | S3 Client Library for the Storage Integration | decided | A (AWS SDK for JavaScript v3 — `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
| phase-03-videos/TD-11 | phase | Backend | Scheduler and Host Process for the Upload-Session Sweeper | decided | A (`@nestjs/schedule@^6` in the API process) | @nestjs/schedule |
|     └─ Last revision: 2026-11-28 — Decision A reaffirmed after the slice merge. Updated rationale: the sweeper… | | | | | | |
| phase-03-videos/TD-12 | phase | Backend | Background Job Queue | decided | C (PostgreSQL-backed queue — `pg-boss`) | pg-boss |
|     └─ Last revision: 2026-11-28 — Library pinned to `pg-boss@^12` (current major, ESM-only, Node ≥ 22.12) | | | | | | |
| phase-03-videos/TD-13 | phase | Backend | Upload Completion → Enqueue Consistency and Idempotency | decided | A (Transactional enqueue — job inserted in the same transaction as `queued`) | — |
| phase-03-videos/TD-14 | phase | Backend | Video Worker Runtime and FFmpeg Invocation | decided | A (Second Nest entrypoint, own Compose service with FFmpeg, spawn with presigned-GET input) | ffmpeg |
|     └─ Last revision: 2026-11-28 — FFmpeg/ffprobe source fixed: the Debian 12 (bookworm) `ffmpeg` package… | | | | | | |
| phase-03-videos/TD-15 | phase | Backend | Processing Retry and Failure Policy | decided | A (Classified errors — terminal on unreadable media, 3 retries with exponential backoff on transient errors) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-01, phase-03-videos/TD-02, phase-03-videos/TD-10 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-12, phase-03-videos/TD-13 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-03, phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-10, phase-03-videos/TD-11 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-11 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-13, phase-03-videos/TD-14, phase-03-videos/TD-15 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-14, phase-03-videos/TD-15 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-07, phase-03-videos/TD-09 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-03, phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-10 |
| Download do vídeo pelo usuário | phase-03-videos/TD-03, phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-10 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** MinIO from a maintained build pinned by digest. It is the only option whose compatibility with presigned multipart, `ListParts` and ranged GET is proven well enough that SI-03.1 should not discover a gap. The code depends only on the S3 API, so a later move to Garage or real S3 changes only the image and the env. **What would change this:** if the trust policy forbids third-party builds of an archived project, choose Option B. That choice makes the SI-03.1 smoke test of presigned `UploadPart` + `ListParts` + `Range` a hard gate, not a formality.
**Libraries:** —

### phase-03-videos/TD-02

**Recommendation:** with the key template `videos/{videoId}/{original|thumbnail.jpg}` fixed in a single storage helper. **What would change this:** if the worker runs untrusted media tooling exposed to the network, switch to Option B. The keys and the code stay the same; only the credentials and policies are added.
**Libraries:** —

### phase-03-videos/TD-03

**Recommendation:** the smallest change that keeps bytes off the API. It must be tested where the client really runs: the host machine with `curl`, not a container. **What would change this:** if the frontend is served from a different origin in a deployed environment, Option B is better, so the browser, the API and the storage share one public hostname and CORS surface.
**Libraries:** —

### phase-03-videos/TD-04

**Recommendation:** It is the only option where the API never carries the bytes, which is the literal requirement. Resume state lives in storage (`ListParts`), so it survives an API restart. **What would change this:** if clients must resume at byte granularity on very unstable mobile links and the team accepts the API egress cost, Option B is the better option.
**Libraries:** —

### phase-03-videos/TD-05

**Recommendation:** The binary limit is the more generous reading of "10GB" and stays well inside S3 limits. A server-fixed part size makes resume and completion deterministic. The sweeper keeps the database and storage consistent, and Option B can be added as a safety net. **What would change this:** if the evaluator's test file is exactly 10,000,000,000 bytes and the requirement is read as decimal, use Option C's limit with Option A's mechanics.
**Libraries:** —

### phase-03-videos/TD-06

**Recommendation:** Separating publication from processing lets Phase 04 extend the model without changing the meaning of existing values. **What would change this:** if Phase 04 decides that publication is just a timestamp (`published_at`) rather than a state, Option A still holds, with `status` replaced by that column.
**Libraries:** —

**Revisions:**
- 2026-11-28 — Draft pre-registration contract fixed: the start-upload request carries `fileName`, `sizeBytes` and `contentType`; the video row references the owner's channel (`channel_id`, the 1:1 channel from Phase 02), and the draft's default title is the file name without its extension, editable in Phase 04. Rationale: resolves AMB-1 (draft fields, default title and owner FK were unset).

### phase-03-videos/TD-07

**Recommendation:** The integration test must insert a duplicate `public_id` directly into the migrated schema, proving that the constraint, not the generator, prevents the conflict. **What would change this:** if product wants human-guessable sequential URLs (it does not today), Option B is preferable.
**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** Progressive download with Range already meets "sem necessidade de download completo". The Error Catalog must state that `206`/`416` come from storage and `401/403/404/409` come from the domain filter. **What would change this:** if the API must count every byte served (billing, per-view analytics) or URLs must never expire, use Option B. If adaptive quality becomes a requirement, use Option C as a future revision.
**Libraries:** —

### phase-03-videos/TD-09

**Recommendation:** Drafts are private by definition and Phase 04 owns visibility. A `404` avoids confirming that a draft exists. **What would change this:** if the evaluator must stream from a plain `<video>` tag without a token in Phase 03, Option B (or a short-lived signed link handed out by the owner) is preferable.
**Libraries:** —

### phase-03-videos/TD-10

**Recommendation:** It is the only option where every operation the slice needs, especially presigned `UploadPart` and `ListParts`, is a documented first-class API, and it keeps the storage code vendor-neutral as TD-01 assumes. The checksum default is the one known pitfall; it is handled by two client options and made a hard check in the SI-03.1 smoke test. **What would change this:** if the smoke test shows MinIO rejecting SDK v3 presigned parts even with `WHEN_REQUIRED` checksums, fall back to Option B for the multipart presign path only.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

### phase-03-videos/TD-11

**Recommendation:** It keeps this slice self-contained (no cycle with `video-processing`), uses the documented Nest primitive with a CJS build compatible with the current toolchain, and the sweep's row lock makes the multi-instance redundancy harmless. **What would change this:** if the API is deployed with several replicas and redundant sweeps become a cost, move the trigger to a pg-boss schedule (Option B) after `video-processing` lands; the sweep service itself does not change.
**Libraries:** @nestjs/schedule

**Revisions:**
- 2026-11-28 — After merging the `video-processing` slice into this doc, its `TD-01` (queue) is now TD-12 and its `TD-03` (worker) is TD-14; references in this TD's options were updated. The slice wording in this TD's Context and Options is historical. Rationale: the Phase 03 deliverable is a single decisions document. With one slice, Option B no longer creates a cross-slice cycle; the decision stays A on its remaining grounds (sweeper independent of the queue's ESM packaging question, documented Nest primitive), to be reconfirmed in `/plan-resolve`.
- 2026-11-28 — Decision A reaffirmed after the slice merge. Updated rationale: the sweeper stays independent of the queue (it keeps cleaning up expired sessions even when pg-boss is unavailable or its ESM packaging changes), uses the documented Nest primitive, and the per-row lock makes redundant runs on several API instances harmless. Rationale: resolves IC-3; the cross-slice-cycle argument in the Recommendation no longer applies.

### phase-03-videos/TD-12

**Recommendation:** The decisive operational consequence is the half-failure "DB committed, queue unavailable", which cannot happen because both live in one transaction. Postgres is already the system of record the worker must update. **What would change this:** if processing throughput or fan-out to several consumer types becomes a requirement, or the team prefers the NestJS-documented path, Option A (BullMQ) is preferable. That choice then requires a persistent Redis (AOF, `noeviction`) and TD-13 Option B or C. RabbitMQ only wins when consumers in other languages or cross-service routing appear.
**Libraries:** pg-boss

**Revisions:**
- 2026-11-28 — Library pinned to `pg-boss@^12` (current major, ESM-only, Node ≥ 22.12). Rationale: resolves IC-1; keeps the current major. Consequence for the plan: SI-03.1 must prove that the CommonJS build loads it (`require(esm)` on Node 25) and that Jest/ts-jest can import it, and the Context7 reference must confirm `send(..., { db })`, `singletonKey` and how a handler fails a job without retry (TD-15's condition).

### phase-03-videos/TD-13

**Recommendation:** Option A if TD-12 is pg-boss. Otherwise Option C, which is proportional to a single-worker project; Option B is reserved for several brokers or consumers. **What would change this:** if a recovery delay of minutes is unacceptable with a broker queue, Option B is required.
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** It gives the worker its own service while sharing the TypeORM model and conventions. Range reads keep the 10 GB file off the worker's disk and memory. **What would change this:** if the storage server fails the Range smoke test, or FFmpeg needs many random seeks on files whose `moov` atom is at the end, download the original to a size-capped temporary volume instead. That trades disk for robustness.
**Libraries:** ffmpeg

**Revisions:**
- 2026-11-28 — FFmpeg/ffprobe source fixed: the Debian 12 (bookworm) `ffmpeg` package installed with `apt-get` in the worker image built from `node:25.6.0-slim`, i.e. FFmpeg 5.1.x as shipped by the distro. Rationale: resolves IC-2; no extra third-party image, and the `ffprobe -print_format json -show_format -show_streams` and `ffmpeg -ss … -frames:v 1` options used here exist in 5.1.

### phase-03-videos/TD-15

**Recommendation:** Unreadable media is deterministic, so retrying it wastes time, while storage and DB hiccups are not deterministic. **What would change this:** if the queue chosen in TD-12 cannot mark a job as non-retryable from inside the handler, use Option B with a low N.
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.
**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.
**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.
**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.
**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.
**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.
**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.
**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.
**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.
**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.
**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.
**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.
**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.
**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.
**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.
**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema, validationOptions: { allowUnknown: true, abortEarly: false } })`. _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function for non-DI contexts (e.g., TypeORM CLI). _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and `data-source.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning options including `autoLoadEntities: true`, `synchronize: false`. _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |
