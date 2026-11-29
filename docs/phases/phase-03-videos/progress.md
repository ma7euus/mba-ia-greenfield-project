# phase-03-videos — Progress

**Status:** completed
**SIs:** 12/12 completed

### SI-03.1 — Infra: object storage no Compose e config S3
- **Status:** completed
- **Tests:** 9 passing (`src/config/env.validation.integration-spec.ts`)
- **Observations:**
  - Imagem escolhida para a TD-01: `pgsty/minio` fixada por digest `sha256:b6bfe723…2372` (build comunitária mantida, layout da imagem oficial, traz `curl` para o healthcheck e `mc` para o bootstrap). A Chainguard `minio` foi descartada por não ter `curl` para o healthcheck.
  - A porta 9000 do host estava ocupada por um processo fora do Docker; o MinIO foi publicado em `9010` (API) e `9011` (console), e `S3_PUBLIC_ENDPOINT` passou a `http://localhost:9010`. Dentro do Compose o endpoint interno continua `http://minio:9000`.
  - `minio-init` cria o bucket privado e a credencial única da aplicação (`S3_ACCESS_KEY`/`S3_SECRET_KEY`) com a policy `readwrite`; as credenciais root (`MINIO_ROOT_USER`/`MINIO_ROOT_PASSWORD`) ficam restritas aos serviços do MinIO.
  - Verificado à mão: `minio` healthy, `minio-init` exit 0, GET anônimo no bucket retorna `403`, a credencial da app grava e lê um objeto.
  - `.env` local recebeu as mesmas chaves do `.env.example` (arquivo ignorado pelo git).

### SI-03.2 — Implementar StorageService (clientes S3, chaves e multipart)
- **Status:** completed
- **Tests:** 11 passing (`src/storage/storage-keys.spec.ts`, `src/storage/storage.module.spec.ts`, `src/storage/storage.service.integration-spec.ts`)
- **Observations:**
  - MinIO só aplica o `Prefix` do `ListMultipartUploads` quando ele é a chave exata do objeto; com prefixo parcial (`videos/` ou `videos/{id}/`) a lista volta vazia. `listMultipartUploads` passou a listar sem `Prefix` e filtrar por `startsWith(prefix)` no serviço, o que funciona igual no MinIO e no AWS S3. Achado no 1º run (1 falha de 11), corrigido na 1ª tentativa; o teste agora também lista pelo prefixo raiz `videos/`, que o sweeper (SI-03.7) usa.
  - O teste de integração aponta o endpoint público para o serviço `minio` do Compose, porque o Jest roda dentro da rede; a URL pública vista do host é verificada na SI-03.12.
  - Confirmado contra o MinIO: URL pré-assinada de `UploadPart` sem `x-amz-checksum*`, PUT simples aceito, `206` + `Content-Range` com 1.024 bytes, `416` fora do intervalo e `Content-Disposition: attachment` no download.

### SI-03.3 — Infra: fila pg-boss e adaptador transacional TypeORM
- **Status:** completed
- **Tests:** 4 passing (`src/queue/typeorm-boss.adapter.integration-spec.ts`, `src/queue/queue.module.integration-spec.ts`); suíte unit + integração completa: 164 passing em 28 suítes
- **Observations:**
  - **pg-boss 12 (ESM-only):** o runtime CommonJS carrega o pacote via `require(esm)` do Node 25 sem ajuste. O Jest não carregava (`Unexpected token`); `package.json` (jest) e `test/jest-e2e.json` passaram a transpilar `pg-boss`, `serialize-error` e `non-error` para CommonJS com `ts-jest` + `tsconfig.jest-esm-deps.json`, via `transformIgnorePatterns`. Só afeta o Jest; a suíte completa continua verde.
  - **Policy da fila:** na v12 o `singletonKey` só deduplica com uma policy de fila (na `standard` exige `singletonSeconds`). `video.process` foi criada com `policy: 'stately'` além de `retryLimit: 3` e `retryBackoff: true`, para que um segundo `send` com o mesmo `videoId` pendente retorne `null`.
  - **Teste de compilação do módulo:** o plano previa `src/queue/queue.module.spec.ts` (unit), mas a factory do `QueueModule` conecta no PostgreSQL e roda `start()`; pela convenção do `nestjs-project/CLAUDE.md`, virou `queue.module.integration-spec.ts`.
  - `QueueModule` foi registrado no `AppModule`, para o schema `pgboss` e a fila existirem ao subir a aplicação.
  - **Correção fora do SI:** `npx tsc --noEmit` acusou o `Buffer` passado como body do `fetch` em `src/storage/storage.service.integration-spec.ts` (SI-03.2); trocado por `new Uint8Array(body)`, só tipagem, e o teste foi reexecutado verde.

### SI-03.4 — Criar entidade Video e migration CreateVideos
- **Status:** completed
- **Tests:** 8 passing (`src/videos/entities/video.entity.integration-spec.ts`, `src/database/migrations.integration-spec.ts`); suítes completas: 170 unit+integração e 52 e2e passing
- **Observations:**
  - **Desvio da ação 2:** a relação inversa `OneToMany` em `Channel` não foi adicionada. Os testes de integração existentes montam o `DataSource` com listas fixas `[User, Channel, RefreshToken, VerificationToken]`; com `Channel → Video`, todos falhariam por metadata ausente. A Fase 03 não navega canal → vídeos, então só o lado dono da FK (`Video.channel`, `ManyToOne`) existe; a inversa pode entrar quando a Fase 04 precisar listar vídeos do canal.
  - Migration `1795915788940-CreateVideos` gerada pelo CLI e revisada: `size_bytes bigint`, `public_id varchar(11)` com índice único `UQ_videos_public_id`, enums `videos_status_enum`/`videos_processing_status_enum`, índice `(processing_status, upload_expires_at)` e FK `channel_id` `ON DELETE NO ACTION`. Aplicada no banco de desenvolvimento.
  - `size_bytes` (bigint) e `duration_seconds` (numeric) têm transformer para `number`, porque o driver `pg` os devolve como string.
  - `src/videos/videos.constants.ts` concentra estados, códigos de falha, limites de upload (10 GiB, 64 MiB, 24 h) e o tamanho do `public_id`.
  - `cleanAllTables` passou a esvaziar `videos` antes de `channels` (FK), só quando a tabela existe.
  - O teste de migrations agora aplica as 3, reverte `CreateVideos` (tabela e enums somem, o resto fica), reaplica, e mantém o caso antigo de revert dos tokens; o `afterAll` restaura o schema.

### SI-03.5 — Endpoint POST /videos (rascunho e sessão de upload)
- **Status:** completed
- **Tests:** 19 passing — 14 unit/integração (`src/videos/public-id.util.spec.ts`, `src/videos/videos.service.spec.ts`, `src/videos/videos.service.integration-spec.ts`, `src/videos/videos.module.spec.ts`) + 5 E2E da spec (`test/videos-start-upload.e2e-spec.ts`)
- **Observations:**
  - **Desvio da ação 1:** o plano previa `TypeOrmModule.forFeature([Video, Channel])` no `VideosModule`. Para não ler a entidade de outro domínio direto (princípio de responsabilidade única do `CLAUDE.md`), o canal do dono é resolvido por um novo `ChannelsService.findByUserId` e o `VideosModule` importa `ChannelsModule`; `forFeature` registra só `Video`.
  - O retry de colisão do `public_id` reconhece só `23505` na constraint `UQ_videos_public_id` (até 5 tentativas); qualquer outro erro do insert aborta o multipart (best-effort: falha do abort é logada e o erro original é relançado).
  - Usuário sem canal é violação de invariante da Fase 02 (canal 1:1 criado no cadastro) e sobe como erro genérico, não como erro de domínio.
  - `test/support/videos-e2e.ts` concentra o boot do `AppModule` com pipes/filtros do `main.ts` e o fluxo cadastro → confirmação → login, para as quatro specs E2E de vídeos.
  - O `openapi.json` versionado ainda não inclui as rotas de vídeos; a regeneração fica para o fechamento (SI-03.12).

### SI-03.6 — Endpoints de partes e retomada do upload
- **Status:** completed
- **Tests:** 25 passing — 20 unit/integração (`src/videos/videos.service.spec.ts`, `src/videos/videos.service.integration-spec.ts`) + 5 E2E da spec (`test/videos-upload-parts.e2e-spec.ts`)
- **Observations:**
  - `findOwnedVideo` resolve o canal pelo JWT e busca por (`public_id`, `channel_id`) antes de qualquer chamada ao storage; vídeo de outro canal e `publicId` inexistente respondem o mesmo `404 VIDEO_NOT_FOUND`.
  - Ordem das checagens de sessão: `upload_expired` ou `upload_expires_at` vencido → `409 UPLOAD_SESSION_EXPIRED`; qualquer outro estado ≠ `uploading` → `409 VIDEO_NOT_UPLOADING`; só então o teto `part_count` → `422 INVALID_PART_NUMBER`.
  - O DTO cobre lista não vazia, inteiros ≥ 1 e sem repetição (`400`); o teto depende do vídeo e fica no service, como na Validation Rules do plano.

### SI-03.7 — Implementar sweeper de sessões de upload abandonadas
- **Status:** completed
- **Tests:** 6 passing (`src/videos/upload-session-sweeper.service.integration-spec.ts` + re-run de `src/videos/videos.module.spec.ts`)
- **Observations:**
  - **Período de carência para órfãos (não previsto no plano):** `POST /videos` cria o multipart antes de inserir a linha (TD-05), então um sweep entre os dois passos abortaria um upload recém-criado. `sweepOrphans` só aborta multipart sem linha iniciado há mais de `UPLOAD_SWEEPER.ORPHAN_GRACE_MS` (1 h); há teste para os dois lados da carência.
  - `sweepOrphans(referenceTime)` recebe o instante de referência como parâmetro em vez de o teste mockar `Date.now`: o AWS SDK usa `Date.now` para corrigir o relógio das assinaturas, e adiantá-lo faria o MinIO rejeitar as requisições.
  - Intervalo do `@Interval`: `UPLOAD_SWEEPER.INTERVAL_MS` = 10 min; lote de 100 linhas por execução sob `FOR UPDATE SKIP LOCKED`. O plano não fixava esses valores.
  - Multipart já inexistente (`NoSuchUpload`) não é erro no sweep. O trigger loga e não relança, por ser tarefa de fundo (regra de `nestjs-services.md`).
  - `ScheduleModule.forRoot()` está só no `AppModule`. O AC "o worker não executa o sweeper" depende do `WorkerModule` da SI-03.9, que não importa `ScheduleModule`; a verificação fica naquele SI.
  - `STORAGE_KEYS.root` (`videos/`) foi adicionado ao helper de chaves para o sweep listar todos os vídeos.

### SI-03.8 — Endpoint de conclusão do upload com enqueue transacional
- **Status:** completed
- **Tests:** 58 passing — 42 em `src/videos` (inclui o novo `upload-parts.validator.spec.ts` e `videos.service.integration-spec.ts` com 4 casos de `completeUpload`, além do re-run das suítes do módulo) + 16 E2E de vídeos (`test/videos-upload-complete.e2e-spec.ts` novo, com re-run de `videos-start-upload` e `videos-upload-parts`)
- **Observations:**
  - A transação de `completeUpload` trava a linha com `pessimistic_write` (`SELECT … FOR UPDATE`) escopada ao canal; grava `queued` + `upload_id = null` e chama `boss.send('video.process', { videoId }, { db: fromTypeOrm(queryRunner), singletonKey })` antes do commit. Falha no insert do job reverte tudo para `uploading` (teste de integração com `boss.send` rejeitando).
  - Retry após o storage já ter concluído: `ListParts`/`CompleteMultipartUpload` respondendo `NoSuchUpload` cai na checagem de `HeadObject`; se o tamanho bate, segue para `queued`. A detecção de `NoSuchUpload` foi extraída para `src/storage/storage-errors.ts` e reaproveitada pelo sweeper (SI-03.7).
  - Sessão vencida por prazo mas ainda não varrida também responde `409 UPLOAD_SESSION_EXPIRED` no `complete`, coerente com as rotas de partes.
  - `VideosModule` passou a importar `QueueModule`; os testes que montam o módulo (`videos.module.spec`, `videos.service.integration-spec`, sweeper) agora carregam `databaseConfig`, e o unit spec do service mocka `DataSource` e `PG_BOSS`.
  - Os ACs #3 (rollback na falha do job) e #4 (`NoSuchUpload` com objeto presente) ficam no teste de integração, como a spec E2E já indicava.

### SI-03.9 — Infra: serviço do worker de vídeo no Compose
- **Status:** completed
- **Tests:** 2 passing (`src/worker/worker.module.integration-spec.ts`) + re-run de `test/app.e2e-spec.ts` (1 passing) após o refactor da config TypeORM
- **Observations:**
  - **Factory TypeORM compartilhada:** as opções saíram do `AppModule` para `src/database/typeorm-options.ts` (`typeOrmOptionsFactory`), usadas pela API e pelo worker, para não duplicar parâmetros de conexão (convenção herdada da Fase 01).
  - **Como o worker roda:** no dev, `npm run start:worker:dev` (`ts-node --transpile-only src/worker/main.ts`) — não `nest start --watch`, porque o `deleteOutDir` do Nest CLI apagaria o `dist/` da API (mesmo volume). Overrides de `module`/`moduleResolution` no `ts-node` falham contra o `tsconfig` (`nodenext` + `resolvePackageJsonExports`); sem override, `nodenext` já emite CommonJS. Em produção, `npm run start:worker` (`node dist/worker/main`); `nest build` gera `dist/worker/main.js`.
  - `Dockerfile.worker` = `node:25.6.0-slim` + `apt-get install ffmpeg procps`; `ffprobe -version` no container: `5.1.9-0+deb12u1`.
  - Serviço `video-worker` no Compose: mesmo volume do código, `depends_on` `db` e `minio` saudáveis e `minio-init` concluído, `restart: unless-stopped`. Log de subida: `Video worker ready`.
  - **Teste do módulo renomeado:** o plano previa `worker.module.spec.ts`; como TypeORM e pg-boss conectam no init, virou `*.integration-spec.ts` (convenção do `nestjs-project/CLAUDE.md`). O teste prova que o worker não tem `SchedulerRegistry` nem o trigger do sweeper — fecha o AC pendente da SI-03.7.
  - Não houve entrada em `nest-cli.json`: o build padrão já compila `src/worker/`.

### SI-03.10 — Implementar processamento do vídeo no worker (duração, metadados e thumbnail)
- **Status:** completed
- **Tests:** 20 passing em `src/worker` (`processing-error.classifier.spec.ts`, `ffmpeg.runner.integration-spec.ts`, `video.processor.integration-spec.ts`, `worker.module.integration-spec.ts`) — re-run de `src/videos` + E2E de vídeos: 62 + 16 passing; smoke ao vivo pelo `video-worker` do Compose levou um vídeo `queued` a `ready` (duração 2 s, thumbnail JPEG de 6,6 KB)
- **Observations:**
  - **Settlement por job:** o handler usa `work(..., { batchSize: 1, perJobResults: true })` e devolve `{ id, status }` — `deadletter` para `MEDIA_UNREADABLE` (falha terminal sem retry, conforme a doc do pg-boss v12), `failed` para erro transitório. `PROCESSING_FAILED` só é gravado quando `retryCount >= retryLimit` (3).
  - **Idempotência:** o claim é um `UPDATE … WHERE processing_status IN ('queued','processing')`; redelivery para vídeo `ready`/`failed` é confirmada sem efeitos (`output: { skipped: true }`). Resultado e falha só são gravados enquanto `processing`; a chave do thumbnail é determinística.
  - **Classificação:** `FfmpegExitError` (exit ≠ 0 num objeto cuja existência foi confirmada via `HeadObject`) e `MediaUnreadableError` (sem stream de vídeo, duração ≤ 0) são terminais; timeout (`FfmpegTimeoutError`), processo morto por sinal (`FfmpegKilledError`) e erros de storage/DB são transitórios. Objeto original ausente também é tratado como transitório.
  - **Thumbnail:** `-ss` antes do `-i` no segundo 1 (ou na metade de clipes com menos de 2 s), `-frames:v 1 -f image2`; o ffmpeg lê direto da URL pré-assinada interna (HTTP Range), sem baixar o original. O arquivo temporário fica em `os.tmpdir()` e é removido em `finally`.
  - **ffmpeg no `Dockerfile.dev`:** os testes de integração do worker rodam no container `nestjs-api`, então a imagem de dev também ganhou o `ffmpeg` (mesmo pacote Debian 5.1.9 do `Dockerfile.worker`).
  - **Fixtures:** `src/worker/__fixtures__/sample.mp4` (2 s, 320x240, h264 + aac, 31 KB, gerado com `ffmpeg -f lavfi testsrc`) e `corrupt.mp4` (40 KB de bytes aleatórios).
  - **Tipo `VideoMetadata`:** o `Record<string, unknown>` da coluna jsonb `metadata` não passa no `update()` do TypeORM; foi substituído por uma interface concreta na entidade, que também documenta o formato gravado.
  - **Correção no `WorkerModule`:** o `forFeature` registra `Video`, `Channel` e `User`, porque sem as relações o TypeORM não inicializa o `DataSource` (`Entity metadata for Video#channel was not found`).
  - **Worker ao vivo × testes:** com o `video-worker` ligado, o job pode ser consumido logo depois do `complete`. As asserções de banco em `videos-upload-complete.e2e-spec.ts` e `videos.service.integration-spec.ts` passaram de `toBe('queued')` para `not.toBe('uploading')`; a resposta HTTP continua afirmando `queued`.
  - **Lint pendente das SIs anteriores corrigido:** o mock `save` em `videos.service.spec.ts` ganhou tipo (eram `no-unsafe-member-access`) e o `query` em `queue.module.integration-spec.ts` usa o genérico em vez de cast (`no-unnecessary-type-assertion`). `npx eslint src test` está limpo.

### SI-03.11 — Endpoints de consulta, streaming, download e thumbnail
- **Status:** completed
- **Tests:** 61 passing em `src/videos` (unit: disponibilidade por estado, 404 antes de qualquer chamada ao storage, `attachmentDisposition`; integration com MinIO real: `206`/`Content-Range`/`416` no stream, `Content-Disposition: attachment` e bytes idênticos no download, thumbnail só em `ready`) + 22 E2E de vídeos (`test/videos-read.e2e-spec.ts` novo com os 6 cenários da spec, mais re-run das 3 suítes anteriores)
- **Observations:**
  - **Redirect:** as três rotas de bytes usam `@Redirect()` e o service devolve `{ url, statusCode: 302 }`, assinado com o cliente público (TD-03). O TTL é o `READ_URL_TTL_SECONDS` (15 min) já definido no storage.
  - **Disponibilidade:** stream e download aceitam `queued`, `processing`, `ready` e `failed`, porque o original já está completo nesses estados. `uploading` e `upload_expired` dão `409 VIDEO_NOT_AVAILABLE`. A thumbnail exige `ready` e `thumbnail_key`; fora disso, `409 VIDEO_NOT_READY`.
  - **`Content-Disposition` do download:** além do `filename="…"` pedido no plano, o service gera um fallback ASCII (aspas, `\` e caracteres não ASCII trocados por `_`) e um `filename*=UTF-8''…` (RFC 5987), para que um nome com aspas não quebre o header e nomes acentuados cheguem intactos.
  - **E2E com o worker ao vivo:** o vídeo `ready` do setup sobe pelo fluxo real (`POST /videos` → parte → `complete`), e o resultado do processamento é gravado pelo teste. Escritas tardias do worker são inofensivas, porque o claim e o resultado dele são condicionais ao estado. O cenário de thumbnail antes de `ready` envia bytes que não são vídeo, então o worker só consegue levá-lo a `failed`, que também responde `409`.

### SI-03.12 — Aceite da fase e documentação de IA
- **Status:** completed
- **Tests:** no tests (aceite manual no host, registrado abaixo; os comportamentos estão cobertos pelos testes das SIs 03.1–03.11)
- **Observations:**
  - **Como o ensaio rodou:** em 2026-11-28, no host com `curl` + `jq`, contra `http://localhost:3000` (API em `start:dev`, parada ao fim) e o endpoint público do storage `http://localhost:9010`. O usuário foi criado pelo fluxo real: register, token lido da API do Mailpit, confirm-email, login.
  - **Arquivo máximo:** `~/.cache/streamtube-acceptance/max.mp4` é o `sample.mp4` (2 s, faststart) estendido com `truncate -s 10737418240`. `stat` confirma 10737418240 bytes e o `ffprobe` do host lê 2.000000 s.
  - **Máximo + 1:** `POST /videos` com `sizeBytes: 10737418241` → `HTTP 400`.
  - **Divergência de tamanho:** declarou 2097152 bytes e enviou 1048576 na parte 1 (`PUT` → `200`). `complete` → `HTTP 422 {"error":"UPLOAD_INCOMPLETE","message":"Upload is incomplete: received 1048576 bytes, declared 2097152"}`.
  - **Upload de 10737418240 bytes:** `POST /videos` → `partSize 67108864`, `partCount 160`. Cada parte foi enviada do host com `dd if=max.mp4 bs=67108864 skip=N count=1 | curl -X PUT --data-binary @- <url>`, e todas responderam `200`. As 144 primeiras partes levaram 30 s (≈ 300 MiB/s).
  - **API responsiva durante o envio:** entre cada lote de 16 partes, `GET /videos/:publicId/upload/parts` respondeu `200` em 5–14 ms.
  - **Retomada:** depois de o throttler interromper o script (ver abaixo), um novo login seguido de `GET upload/parts` listou 144/160 partes no storage. Só as 16 que faltavam (`[145..160]`) foram pedidas e enviadas.
  - **Conclusão e processamento:** `complete` → `200 {"processingStatus":"queued"}`. Sete segundos depois, `GET /videos/:publicId` → `{"processingStatus":"ready","sizeBytes":10737418240,"durationSeconds":2,"hasThumbnail":true,"processingError":null}`.
  - **URLs pré-assinadas a partir do host:** o `302` do stream aponta para `http://localhost:9010`.
    - Stream com `Range: bytes=0-1023` → `206 Partial Content`, `Content-Length: 1024`, `Content-Range: bytes 0-1023/10737418240`; um range além do fim → `416`.
    - Download → `Content-Disposition: attachment; filename="max.mp4"; filename*=UTF-8''max.mp4`.
    - Thumbnail → `200 image/jpeg 6622 bytes`.
  - **Throttler global (fora de escopo, tarefa separada):** o `ThrottlerGuard` da Fase 02 é `APP_GUARD` com `{ ttl: 60000, limit: 10 }` e vale para todas as rotas autenticadas, não só as de auth. A 11ª chamada a `POST /videos/:publicId/upload/parts` dentro de um minuto recebeu `429` (confirmado com 11 chamadas a `GET /auth/me`: 10 × `200`, depois `429`). Um cliente consegue concluir o upload de 10 GiB pedindo URLs de várias partes por chamada, mas polling de estado e uploads em lotes pequenos esbarram no limite. Ajustar o limite por rota, com `@Throttle`/`@SkipThrottle` em `VideosController`, precisa de decisão própria.
  - **Rastro do ensaio:** o objeto de 10 GiB do vídeo `lB73yzTQbSk` e a linha dele ficaram no MinIO e no banco de dev. O vídeo de divergência ficou em `uploading` e será varrido como `upload_expired` pelo sweeper após 24 h.
  - **`api.http`:** ganhou o fluxo completo (itens 10–17: iniciar, URLs de partes, listar partes, concluir, consultar, stream, download, thumbnail), com `# @no-redirect` nas rotas de `302`.
  - **`CLAUDE.md` da raiz:** a fila deixou de ser "TBD" e passou a "pg-boss", e foi criada a seção "Videos (Phase 03)" com serviços, estados, endpoints públicos × internos e chaves de storage.
  - **`nestjs-project/CLAUDE.md`:** ganhou os serviços novos, verificações de prontidão de MinIO e worker, e a seção "Videos Module" (rotas, layout, variáveis `S3_*`, comandos do worker, notas de teste). Cada arquivo, variável, script e símbolo citado foi conferido contra o código e o `compose.yaml`.
  - **`openapi.json`:** foi regenerado com `npm run openapi:export` (pendência das SIs 03.5–03.11), com 522 linhas adicionadas, nada removido, as 7 rotas de vídeo e os DTOs `StartUploadDto`/`RequestPartUrlsDto`.

## Final verification

Scripts plain, sem flags, como o enunciado cita:

- `npm test`: 39/39 suites, 247/247 tests passing.
- `npm run test:e2e`: 7/7 suites, 74/74 tests passing.
- `npx tsc --noEmit`: exit 0.
- `npm run lint`: exit 0, sem mudanças de auto-fix.
- `npm run build`: exit 0 (emits `dist/main.js` and `dist/worker/main.js`).
- `git diff --check`: limpo.
- `docker compose up -d --build`:
  - `db`, `mailpit` e `minio` sobem `healthy`, e `minio-init` termina `Exited (0)`.
  - `nestjs-api` responde na porta `3000` e `video-worker` fica `Up` com `Video worker ready`.
  - `pg_isready` responde `accepting connections`, e `/minio/health/live` responde `200`.
  - `pgboss.queue` tem `video.process | stately | 3`, e a tabela `videos` existe.

## Out-of-scope follow-ups

- **Throttler global vale para as rotas de vídeo.** O `ThrottlerGuard` da Fase 02 é `APP_GUARD` com `{ ttl: 60000, limit: 10 }` por rota. Upload de vídeo e polling de estado esbarram em `429`. Decidir limites próprios para `VideosController` (`@Throttle`/`@SkipThrottle`).

## Resolved during closing

- **Jest não serializava (SI-03.12).** `npm test` (`jest`) e `npm run test:e2e` (`jest --config ./test/jest-e2e.json`) rodavam em paralelo contra o banco compartilhado. O `nestjs-project/CLAUDE.md` dizia que o e2e já vinha configurado. Rodado como estava, o e2e falhava 23/74 testes com violações de unique/FK, inclusive `test/auth.e2e-spec.ts`, da Fase 02.
  - **Correção:** `"maxWorkers": 1` no `jest` do `package.json` e no `test/jest-e2e.json`.
  - **Documentação:** a seção "Test execution" e a "Jest Configuration" do `nestjs-project/CLAUDE.md` foram corrigidas, citando esta SI.

