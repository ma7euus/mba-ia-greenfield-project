---
libs:
  "@aws-sdk/client-s3":
    version: "^3.1179.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-28T21:30:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1179.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-11-28T21:30:00-03:00"
  "@nestjs/schedule":
    version: "^6.1.3"
    context7_id: "/nestjs/schedule"
    fetched_at: "2026-11-28T21:30:00-03:00"
  "pg-boss":
    version: "^12.40.0"
    context7_id: "/timgit/pg-boss"
    fetched_at: "2026-11-28T21:30:00-03:00"
  "ffmpeg":
    version: "5.1.x (Debian 12 bookworm `ffmpeg` package)"
    context7_id: "/websites/ffmpeg_ffmpeg-all"
    fetched_at: "2026-11-28T21:30:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-28T21:28:35-03:00"
---

# phase-03-videos — Library References

Distilled from Context7 for the surfaces the Phase 03 TDs use. Versions come from the npm registry on 2026-11-28 (`npm view`) and from the worker's base image (`node:25.6.0-slim` reports Debian 12 bookworm). Where Context7 served a version different from the pinned one, the note says so.

### @aws-sdk/client-s3

**Used by:** `phase-03-videos/TD-03`, `TD-04`, `TD-05`, `TD-08`, `TD-10`, `TD-14`.
**Version:** `^3.1179.0` (CommonJS build in `dist-cjs`, Node ≥ 20). Context7 had no index for 3.1179.0 and served the current `main` docs.

- **Client against MinIO.** `new S3Client({ endpoint, region, forcePathStyle: true, credentials })`. `forcePathStyle` (v2's `s3ForcePathStyle`) keeps the bucket in the URL path, which S3-compatible servers expect. `endpoint` takes a static URL string. TD-03 needs two instances: one with the internal Compose endpoint (server operations) and one with the public endpoint (signing only).
- **Checksums against third-party S3 (TD-10 pitfall).** Set `requestChecksumCalculation: 'WHEN_REQUIRED'` and `responseChecksumValidation: 'WHEN_REQUIRED'` on both clients. With the default `WHEN_SUPPORTED`, the flexible-checksums middleware adds a CRC32 algorithm to operations such as `UploadPart` (which do not require a checksum), and for `GetObject` it sets `ChecksumMode=ENABLED`, which is hoisted into presigned URLs as `x-amz-checksum-mode`. With `WHEN_REQUIRED`, `getChecksumAlgorithmForRequest` returns `undefined` for `UploadPart`, so no checksum header is calculated or signed, and `GetObject` presigns skip the checksum-mode handshake. Reference: `supplemental-docs/CLIENTS.md` (S3 constructor params) and aws-sdk-js-v3 issue #6810.
- **Multipart commands (TD-04/TD-05).** `CreateMultipartUploadCommand`, `UploadPartCommand` (presigned for the client), `ListPartsCommand` (paginated, up to 1,000 parts per page), `CompleteMultipartUploadCommand`, `AbortMultipartUploadCommand`, `ListMultipartUploadsCommand` (sweeper orphans), `HeadObjectCommand` (post-completion size check). All are sent with `client.send(new XCommand(input))`.

### @aws-sdk/s3-request-presigner

**Used by:** `phase-03-videos/TD-04`, `TD-08`, `TD-10`, `TD-14`.
**Version:** `^3.1179.0`, same monorepo and release train as `@aws-sdk/client-s3` (keep both on the same version).

- `getSignedUrl(client, command, { expiresIn })` presigns any command. `expiresIn` is in seconds and defaults to 900. TD-05 uses 3,600 s for part URLs. TD-08 uses a short-lived presigned `GetObjectCommand`; for download, set `ResponseContentDisposition: 'attachment; filename="…"'` on the command input so storage returns `Content-Disposition: attachment` (input field from the `GetObject` API; not returned by the Context7 query in this run, to be checked in the TD-08 e2e test).
- Presigning runs the client's full middleware stack, so the checksum settings above also apply to presigned URLs. Always presign with the **public-endpoint** client (TD-03).

### @nestjs/schedule

**Used by:** `phase-03-videos/TD-11` (sweeper trigger for TD-05).
**Version:** `^6.1.3` (CommonJS; peer `@nestjs/common`/`@nestjs/core` `^10 || ^11`). The `12.x` line is ESM-only and is not used. Context7 served the `6.1.3` README plus the NestJS "Task scheduling" guide.

- Register `ScheduleModule.forRoot()` in **one** module only (the root `AppModule`); each extra `forRoot()` import registers every `@Cron()`/`@Interval()`/`@Timeout()` handler again, so jobs run multiple times.
- Jobs start in the `onApplicationBootstrap` lifecycle hook. `@Interval(ms)` uses `setInterval()`, and exceptions thrown by the handler are caught and logged. `@Cron('<expr>')` runs on a cron expression (six fields, seconds first).
- Keep the sweep logic in a plain service that tests call directly. The decorated method only triggers it (TD-11).
- The worker entrypoint (TD-14, `createApplicationContext`) must **not** import `ScheduleModule`, or the sweeper would also run in the worker.

### pg-boss

**Used by:** `phase-03-videos/TD-12`, `TD-13`, `TD-15`.
**Version:** `^12.40.0` (ESM-only, `"type": "module"`, Node ≥ 22.12). Context7 served docs for `12.38.2`. Per the TD-12 revision, SI-03.1 must prove that the CommonJS build loads it (`require(esm)` on Node 25) and that Jest/ts-jest can import it.

- **Transactional enqueue (TD-13).** `send()`, `insert()`, `fetch()` and `complete()` accept a `db` option so the job write joins a transaction the caller already owns; if the transaction rolls back, so does the job. There is **no built-in TypeORM adapter** (the built-ins are `fromKnex`, `fromKysely`, `fromPrisma` and `fromDrizzle`). TypeORM needs a custom adapter that implements the `Db` interface over the transaction's `QueryRunner`:
  ```ts
  interface Db {
    executeSql(text: string, values: any[]): Promise<{ rows: any[] }>;
  }
  ```
  Some pg-boss statements are several statements in one text, and pg-boss reads rows from statements before the last. For those, `executeSql` must return every statement's result as an array, the way `pg` does. The adapter must wrap `queryRunner.query(text, values)` into `{ rows }` and be exercised by an integration test against the real Postgres.
- **Queues and retry (TD-15).** `createQueue(name, { policy, retryLimit, retryDelay, retryBackoff, retryDelayMax, deadLetter })`. `retryLimit` defaults to 2; TD-15 uses 3 with `retryBackoff: true` (exponential, `retryDelay * 2^retryCount` with jitter, capped by `retryDelayMax`). A `deadLetter` queue must exist before it is referenced. The `singleton` policy is available at queue level.
- **Failing a job without retry (TD-15 condition).** Throwing from the handler fails the job, and it retries per the queue config. Terminal "unreadable media" failure uses per-job settlement: with `perJobResults: true` the handler returns `{ id, status: 'deadletter', output }`, which fails the job terminally and bypasses any remaining retries (routed to the dead-letter queue when configured; otherwise it fails as if retries were exhausted). This satisfies TD-15 Option A, so its fallback (Option B) is not needed.
- `boss.retry(name, id)` re-queues a failed job manually (not used by the plan; useful for operations).

### ffmpeg

**Used by:** `phase-03-videos/TD-14`, `TD-15`.
**Version:** FFmpeg 5.1.x from the Debian 12 (bookworm) `ffmpeg` package, installed with `apt-get` in the worker image built from `node:25.6.0-slim` (verified: the image reports `Debian GNU/Linux 12 (bookworm)`). Context7 served the current `ffmpeg-all` manual, not a 5.1-specific one; the options below are long-standing and present in 5.1.

- **Thumbnail.** `-ss <position>` placed **before** `-i` is an input option: it seeks in the input to the nearest seek point before `position`, and with `-accurate_seek` (the default when transcoding) the segment up to `position` is decoded and discarded. Seeking happens through the presigned HTTP input with Range requests (TD-14). `-frames:v 1` with `-f image2` writes a single image, e.g. `ffmpeg -ss <t> -i <signed-url> -frames:v 1 -f image2 thumbnail.jpg`.
- **Metadata.** `ffprobe -v error -print_format json -show_format -show_streams <signed-url>` prints the container (`format`) and per-stream (`streams[]`) data as JSON. The Context7 query in this run confirmed only the `json` writer; the field names used by the worker (`format.duration`, `streams[].codec_type`) must be checked against a real `ffprobe` 5.1 run in SI-03.1. A non-zero exit status, a missing video stream or a duration ≤ 0 is the terminal `MEDIA_UNREADABLE` case in TD-15.
- Invoke both through `child_process.spawn` with an argument array and no shell (TD-14), and enforce a timeout that kills the child.
