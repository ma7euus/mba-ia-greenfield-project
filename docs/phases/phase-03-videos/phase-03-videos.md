---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-11-28T21:30:44-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-11-28T21:30:44-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-11-28T21:28:35-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Entregar o upload de vídeos de até 10GB sem travar o sistema (com pré-cadastro automático como rascunho ao iniciar o upload), o serviço de armazenamento de arquivos (vídeos e thumbnails), o serviço de processamento em segundo plano (filas) com extração de duração e metadados e geração automática de thumbnail, a URL única por vídeo sem conflito, a reprodução via streaming sem download completo e o download do vídeo pelo usuário.

---

## Step Implementations

### SI-03.1 — Infra: object storage no Compose e config S3

**Description:** Sobe o MinIO e o bucket privado no Compose e introduz o contrato de ambiente `S3_*`, base de todo o byte path.

**Technical actions:**

1. Adicionar ao `nestjs-project/compose.yaml` o serviço `minio` a partir de uma build mantida pela comunidade, fixada por digest (per `phase-03-videos/TD-01`), com volume persistente, healthcheck e porta publicada para o endpoint público; adicionar um serviço one-shot `minio-init` que cria o bucket único e privado (per `phase-03-videos/TD-02`).
2. Criar `src/config/storage.config.ts` com `registerAs('storage', …)` expondo bucket, região, credencial única da aplicação, endpoint interno (`http://minio:9000`) e endpoint público (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`; convenção herdada de `phase-01-configuracao-base/TD-03`).
3. Adicionar as chaves `S3_*` ao schema Joi em `src/config/env.validation.ts` e ao `.env.example`, usando o nome do serviço do Compose como host interno (per `phase-01-configuracao-base/TD-02`).
4. Instalar `@aws-sdk/client-s3@^3.1179.0` e `@aws-sdk/s3-request-presigner@^3.1179.0` na mesma versão (per `phase-03-videos/TD-10`; library-refs → @aws-sdk/client-s3).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `env.validation` (chaves `S3_*`) | Integration: rejeita boot sem `S3_*` obrigatórias | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` deixa `minio` com status `healthy` e `minio-init` encerra com código 0.
- O bucket configurado existe e uma leitura anônima de um objeto nele é negada pelo storage.
- Subir a aplicação sem uma variável `S3_*` obrigatória falha na validação de ambiente com a chave ausente na mensagem.

---

### SI-03.2 — Implementar StorageService (clientes S3, chaves e multipart)

**Description:** Encapsula todo acesso ao S3/MinIO num módulo próprio, com os dois clientes, as chaves determinísticas e as operações de multipart e presign que API e worker usam.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` + `storage.service.ts` com dois `S3Client` — interno (operações de servidor) e público (só assinatura) — ambos com `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-10`; library-refs → @aws-sdk/client-s3).
2. Criar `src/storage/storage-keys.ts` com o template único `videos/{videoId}/original` e `videos/{videoId}/thumbnail.jpg` (per `phase-03-videos/TD-02`).
3. Implementar no service `createMultipartUpload`, `presignUploadPart` (1 h), `listParts` (paginado), `completeMultipartUpload`, `abortMultipartUpload`, `listMultipartUploads`, `headObject` e `putObject` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`).
4. Implementar `presignGetObject` com o cliente público, aceitando `ResponseContentDisposition` para download, e `presignGetObjectInternal` com o cliente interno para a entrada do worker (per `phase-03-videos/TD-08`, `phase-03-videos/TD-14`; library-refs → @aws-sdk/s3-request-presigner).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `storage-keys` | Unit: template de chaves | `src/storage/storage-keys.spec.ts` |
| `StorageService` | Integration (MinIO real): multipart com `UploadPart` pré-assinado sem headers de checksum, `ListParts`, `Complete`, `HeadObject`, GET com `Range` | `src/storage/storage.service.integration-spec.ts` |
| `StorageModule` | Unit: compilação do módulo | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1 — MinIO, bucket e `storage.config` precisam existir.

**Acceptance criteria:**

- Uma parte enviada por `PUT` simples à URL de `UploadPart` pré-assinada é aceita pelo MinIO e aparece no `ListParts` com o tamanho enviado.
- A URL pré-assinada de `UploadPart` não contém `x-amz-checksum` nem `x-amz-sdk-checksum-algorithm`.
- Após `CompleteMultipartUpload`, `HeadObject` em `videos/{id}/original` retorna o tamanho total enviado.
- Um GET com `Range: bytes=0-1023` na URL pré-assinada retorna `206` com `Content-Range` e 1.024 bytes; um intervalo além do tamanho retorna `416`.
- A URL pré-assinada de download faz o storage responder com `Content-Disposition: attachment`.

---

### SI-03.3 — Infra: fila pg-boss e adaptador transacional TypeORM

**Description:** Introduz a fila no PostgreSQL existente e o adaptador que permite inserir jobs dentro de uma transação TypeORM, pré-requisito do enqueue transacional.

**Technical actions:**

1. Instalar `pg-boss@^12.40.0` e provar que o build CommonJS (Node 25, `require(esm)`) e o Jest/ts-jest o importam; se o Jest não importar, ajustar a config de transformação do Jest para esse pacote (per `phase-03-videos/TD-12` revision; library-refs → pg-boss).
2. Criar `src/queue/queue.module.ts` com um provider `PgBoss` que lê a conexão do `databaseConfig` existente (sem duplicar parâmetros), chama `start()` no bootstrap e `stop()` no shutdown (per `phase-03-videos/TD-12`; convenção herdada de `phase-01-configuracao-base/TD-04`).
3. Criar a fila `video.process` com `createQueue('video.process', { retryLimit: 3, retryBackoff: true })` na inicialização do módulo (per `phase-03-videos/TD-15`; library-refs → pg-boss).
4. Criar `src/queue/typeorm-boss.adapter.ts` implementando `Db.executeSql(text, values) → { rows }` sobre o `QueryRunner` da transação, retornando o array de resultados em textos com várias instruções (per `phase-03-videos/TD-13`; library-refs → pg-boss).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `typeorm-boss.adapter` | Integration (Postgres real): `send` dentro de transação commitada cria o job; rollback não deixa job | `src/queue/typeorm-boss.adapter.integration-spec.ts` |
| `QueueModule` | Unit: compilação do módulo | `src/queue/queue.module.spec.ts` |

**Dependencies:** none — usa apenas o PostgreSQL já existente.

**Acceptance criteria:**

- Ao subir a aplicação, o schema `pgboss` existe no banco `streamtube` e a fila `video.process` está registrada com `retry_limit = 3`.
- `boss.send('video.process', …, { db })` dentro de uma transação que faz rollback não deixa nenhum job na fila.
- Dois `send` com o mesmo `singletonKey` enquanto o primeiro está pendente resultam em um único job.
- `npm test` executa as suítes que importam `pg-boss` sem erro de carregamento de módulo.

---

### SI-03.4 — Criar entidade Video e migration CreateVideos

**Description:** Materializa a tabela `videos` ligada ao canal, com os dois estados, a URL única e a nulabilidade por estado definidas no Data Model.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` com os campos, enums (`videos_status_enum`, `videos_processing_status_enum`), relação `ManyToOne` para `Channel` via `channel_id` e índices do Data Model (per `phase-03-videos/TD-06`, `phase-03-videos/TD-07`, `phase-03-videos/TD-02`).
2. Adicionar a relação inversa `OneToMany` em `src/channels/entities/channel.entity.ts`.
3. Gerar a migration com `docker compose exec nestjs-api npm run migration:generate -- src/database/migrations/CreateVideos` e revisar o SQL: `size_bytes bigint`, `public_id varchar(11) UNIQUE`, FK `channel_id` `ON DELETE NO ACTION`, índice (`processing_status`, `upload_expires_at`).
4. Atualizar `src/database/migrations.integration-spec.ts` (nova migration e a tabela `videos` na lista esperada) e `cleanAllTables` em `src/test/create-test-data-source.ts` respeitando a ordem das FKs.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration (schema migrado): `public_id` duplicado inserido direto é rejeitado pela constraint; FK de canal inexistente falha; defaults `draft`/`uploading`; `size_bytes = 10737418240` persiste | `src/videos/entities/video.entity.integration-spec.ts` |
| Migrations | Integration: aplicar, reverter e reaplicar `CreateVideos` | `src/database/migrations.integration-spec.ts` |

**Dependencies:** none — depende só do schema da Fase 02 (`channels`).

**Acceptance criteria:**

- `migration:run` cria a tabela `videos` e os dois tipos enum; `migration:revert` os remove sem afetar `users`, `channels` e as tabelas de tokens.
- Inserir dois vídeos com o mesmo `public_id` falha com violação de unicidade (`23505`) no PostgreSQL migrado.
- Inserir um vídeo com `channel_id` inexistente falha por violação de FK.
- Um vídeo inserido sem `status`/`processing_status` assume `draft`/`uploading`.
- `size_bytes = 10737418240` é gravado e lido sem perda.

---

### SI-03.5 — Endpoint POST /videos (rascunho e sessão de upload)

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-start-upload.plan.md`
**Authorization:** Authenticated — canal derivado do JWT (per `### Authorization Matrix`)

**Description:** Ao iniciar o upload, cria o rascunho no canal do dono e a sessão multipart antes do primeiro byte.

**Technical actions:**

1. Criar `src/videos/videos.module.ts` (importa `StorageModule` e `TypeOrmModule.forFeature([Video, Channel])`) e registrá-lo no `AppModule`.
2. Criar `src/videos/dto/start-upload.dto.ts` com `fileName`, `sizeBytes`, `contentType` conforme `#### Validation Rules — videos` (per `phase-03-videos/TD-06` revision, `phase-03-videos/TD-05`; convenção `phase-02-auth/TD-06`).
3. Criar `src/videos/public-id.util.ts`: 11 caracteres base64url de `crypto.randomBytes(8)` (per `phase-03-videos/TD-07`).
4. Implementar `VideosService.startUpload`: resolve o canal pelo `sub`; calcula `part_size`/`part_count`/`upload_expires_at`; chama `CreateMultipartUpload` antes do insert; repete o insert com novo `public_id` em `23505`; se o insert falhar, aborta o multipart (best-effort) (per `phase-03-videos/TD-05`, `phase-03-videos/TD-07`).
5. Criar `src/videos/videos.controller.ts` com `POST /videos` → `201` no shape de `### API Contracts → POST /videos`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `public-id.util` | Unit: tamanho 11, alfabeto base64url | `src/videos/public-id.util.spec.ts` |
| `VideosService.startUpload` | Unit: título sem extensão, `part_count`, retry em `23505`, abort quando o insert falha (repo e storage mockados) | `src/videos/videos.service.spec.ts` |
| `VideosService.startUpload` | Integration (Postgres + MinIO reais): linha `uploading` com `upload_id` e multipart existente | `src/videos/videos.service.integration-spec.ts` |
| `VideosModule` | Unit: compilação do módulo | `src/videos/videos.module.spec.ts` |

**Dependencies:** SI-03.2 (StorageService), SI-03.4 (entidade e migration).

**Acceptance criteria:**

- `POST /videos` com `{ fileName: "aula.mp4", sizeBytes: 104857600, contentType: "video/mp4" }` retorna `201` com `title: "aula"`, `status: "draft"`, `processingStatus: "uploading"`, `partSize: 67108864`, `partCount: 2`.
- Logo após a resposta, o banco tem a linha do vídeo com o `channel_id` do canal do dono e `upload_id` não nulo, antes de qualquer byte enviado.
- Dois `POST /videos` com o mesmo `fileName` produzem dois `publicId` distintos.
- `POST /videos` com `sizeBytes: 10737418241` retorna `400`; com `contentType: "image/png"` retorna `400`.
- `POST /videos` sem JWT retorna `401`.

---

### SI-03.6 — Endpoints de partes e retomada do upload

**Route:** POST /videos/:publicId/upload/parts, GET /videos/:publicId/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts.plan.md`
**Authorization:** Owner — outro canal recebe 404 (per `### Authorization Matrix`)

**Description:** Emite URLs pré-assinadas por parte e lista as partes já confirmadas, permitindo retomar após queda reenviando só o que falta.

**Technical actions:**

1. Criar `src/videos/videos.exceptions.ts` com `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404), `VideoNotUploadingException` (`VIDEO_NOT_UPLOADING`, 409), `UploadSessionExpiredException` (`UPLOAD_SESSION_EXPIRED`, 409) e `InvalidPartNumberException` (`INVALID_PART_NUMBER`, 422), estendendo `DomainException` (per `phase-02-auth/TD-07`).
2. Implementar em `VideosService` a carga do vídeo escopada ao canal do JWT, sempre antes de qualquer chamada ao storage (per `phase-03-videos/TD-09`).
3. Implementar `requestPartUrls` (valida estado `uploading`, sessão não expirada e `1..part_count`; assina `UploadPart` com 1 h) e `listUploadedParts` (`ListParts` paginado) (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`).
4. Criar `src/videos/dto/request-part-urls.dto.ts` e as rotas `POST`/`GET /videos/:publicId/upload/parts` no controller, nos shapes de `### API Contracts`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.requestPartUrls` / `listUploadedParts` | Unit: estado ≠ `uploading`, sessão expirada, part number fora do intervalo, outro canal (mocks) | `src/videos/videos.service.spec.ts` |
| `VideosService` (retomada) | Integration (Postgres + MinIO reais): enviar parte 1, listar, enviar só a parte 2, listar ambas | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — a sessão é criada por `POST /videos`.

**Acceptance criteria:**

- `POST /videos/:publicId/upload/parts` com `{ partNumbers: [1, 2] }` do dono retorna `200` com duas URLs que aceitam `PUT` direto no storage.
- Depois de enviar só a parte 1, `GET /videos/:publicId/upload/parts` retorna apenas `partNumber: 1` com o tamanho recebido; após reenviar a parte 2, retorna as duas.
- `POST /videos/:publicId/upload/parts` com `partNumber` maior que `partCount` retorna `422` com `error: "INVALID_PART_NUMBER"`.
- Qualquer rota de partes chamada por usuário de outro canal retorna `404` com `error: "VIDEO_NOT_FOUND"`, sem chamada ao storage.
- Com `upload_expires_at` no passado, as rotas de partes retornam `409` com `error: "UPLOAD_SESSION_EXPIRED"`.

---

### SI-03.7 — Implementar sweeper de sessões de upload abandonadas

**Description:** Limpa periodicamente sessões vencidas e multipart órfãos, mantendo banco e storage consistentes sem depender de regras de ciclo de vida do servidor.

**Technical actions:**

1. Instalar `@nestjs/schedule@^6.1.3` e registrar `ScheduleModule.forRoot()` só no `AppModule` (per `phase-03-videos/TD-11`; library-refs → @nestjs/schedule).
2. Criar `src/videos/upload-session-sweeper.service.ts` com `sweepExpired()`: seleciona vídeos `uploading` com `upload_expires_at < now()` usando `FOR UPDATE SKIP LOCKED`, chama `AbortMultipartUpload` e grava `upload_expired` com `upload_id = null` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-11` revision).
3. Implementar `sweepOrphans()`: aborta multipart listados por `ListMultipartUploads` cuja chave não corresponde a nenhum vídeo `uploading` (per `phase-03-videos/TD-05`).
4. Criar `src/videos/upload-session-sweeper.trigger.ts` com `@Interval` chamando os dois métodos; a lógica fica no service, chamado diretamente pelos testes (per `phase-03-videos/TD-11`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `UploadSessionSweeperService` | Integration (Postgres + MinIO reais): sessão vencida vira `upload_expired` e o multipart some; sessão válida fica intacta; multipart órfão é abortado; segunda execução não muda nada | `src/videos/upload-session-sweeper.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — opera sobre sessões criadas por `POST /videos`.

**Acceptance criteria:**

- Um vídeo `uploading` com `upload_expires_at` vencido passa a `upload_expired`, com `upload_id` nulo, e seu multipart deixa de aparecer em `ListMultipartUploads`.
- Um vídeo `uploading` dentro do prazo continua `uploading` com o mesmo `upload_id`.
- Um multipart sem linha correspondente em `videos` é abortado.
- Rodar o sweep duas vezes seguidas não gera erro e não altera nenhuma linha na segunda execução.
- O worker não executa o sweeper (não importa `ScheduleModule`).

---

### SI-03.8 — Endpoint de conclusão do upload com enqueue transacional

**Route:** POST /videos/:publicId/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner — outro canal recebe 404 (per `### Authorization Matrix`)

**Description:** Fecha o multipart, valida tamanhos e publica `video.process` na mesma transação que grava `queued`, de forma idempotente.

**Technical actions:**

1. Adicionar `UploadIncompleteException` (`UPLOAD_INCOMPLETE`, 422) a `src/videos/videos.exceptions.ts` (per `phase-03-videos/TD-05`).
2. Criar `src/videos/upload-parts.validator.ts` com a validação de partes: todas de 1 a `part_count` presentes, toda parte não-final igual a `part_size`, soma igual a `size_bytes` e ≤ 10737418240 (per `phase-03-videos/TD-05`).
3. Implementar `VideosService.completeUpload` numa transação: `SELECT … FOR UPDATE` escopado ao canal; se `uploading`, valida via `ListParts`, chama `CompleteMultipartUpload` (ou, em `NoSuchUpload`, confirma por `HeadObject`), confere o tamanho com `HeadObject`, grava `queued` + `upload_id = null` e chama `boss.send('video.process', { videoId }, { db: <adapter>, singletonKey: videoId })` (per `phase-03-videos/TD-13`, `phase-03-videos/TD-12`).
4. Em `queued`/`processing`/`ready`/`failed`, retornar o estado atual sem publicar; em `upload_expired`, lançar `UploadSessionExpiredException` (per `phase-03-videos/TD-13`).
5. Adicionar a rota `POST /videos/:publicId/upload/complete` no controller, no shape de `### API Contracts`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Validação de partes | Unit: parte faltando, parte intermediária menor, soma divergente, soma acima do limite | `src/videos/upload-parts.validator.spec.ts` |
| `VideosService.completeUpload` | Integration (Postgres + MinIO + pg-boss reais): `queued` + 1 job; repetição sem segundo job; falha de publicação faz rollback do `queued`; `NoSuchUpload` com objeto presente segue para `queued` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.3 (fila e adaptador), SI-03.6 (partes enviadas).

**Acceptance criteria:**

- `POST /videos/:publicId/upload/complete` após todas as partes retorna `200` com `processingStatus: "queued"`, e existe exatamente um job `video.process` com `{ videoId }`.
- Uma segunda chamada a `complete` retorna `200` com o estado atual e não cria segundo job.
- Se a inserção do job falhar, o vídeo continua `uploading` (a transação inteira é revertida).
- Repetir `complete` depois de o storage já ter concluído o objeto (multipart inexistente, objeto presente) leva o vídeo a `queued` sem erro.
- Com uma parte faltando ou soma diferente de `sizeBytes`, `complete` retorna `422` com `error: "UPLOAD_INCOMPLETE"`.
- `complete` de usuário de outro canal retorna `404` com `error: "VIDEO_NOT_FOUND"`; em vídeo `upload_expired` retorna `409` com `error: "UPLOAD_SESSION_EXPIRED"`.

---

### SI-03.9 — Infra: serviço do worker de vídeo no Compose

**Description:** Cria o processo separado do worker, com FFmpeg na imagem, compartilhando entidades e config do backend sem herdar o sweeper.

**Technical actions:**

1. Criar `src/worker/worker.module.ts` importando `ConfigModule`, `TypeOrmModule.forRootAsync` (mesmo `databaseConfig`), `StorageModule` e `QueueModule`, sem `ScheduleModule` nem controllers HTTP (per `phase-03-videos/TD-14`, `phase-03-videos/TD-11`; convenção herdada `TypeOrmModule.forRootAsync`).
2. Criar `src/worker/main.ts` com `NestFactory.createApplicationContext(WorkerModule)` e `enableShutdownHooks()` (per `phase-03-videos/TD-14`).
3. Criar `Dockerfile.worker` a partir de `node:25.6.0-slim` instalando `ffmpeg` com `apt-get` (FFmpeg 5.1.x do Debian 12) (per `phase-03-videos/TD-14` revision; library-refs → ffmpeg).
4. Adicionar ao `compose.yaml` o serviço `video-worker` (mesmo volume do código, `depends_on` `db` saudável e `minio` saudável, `.env` compartilhado) e a entrada de build do worker em `nest-cli.json`/scripts do `package.json`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilação do módulo sem `ScheduleModule` | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.2 (StorageModule), SI-03.3 (QueueModule), SI-03.4 (entidade Video).

**Acceptance criteria:**

- `docker compose up -d --build` sobe `video-worker` junto com `nestjs-api`, `db`, `mailpit` e `minio`.
- `docker compose exec video-worker ffprobe -version` imprime uma versão 5.1.x.
- `docker compose logs video-worker` mostra o contexto Nest inicializado e conectado à fila, sem erro.
- O build do worker (`npm run build`) emite o entrypoint do worker em `dist/`.

---

### SI-03.10 — Implementar processamento do vídeo no worker (duração, metadados e thumbnail)

**Description:** Consome `video.process` de forma idempotente, extrai duração e metadados com ffprobe, gera o thumbnail com ffmpeg e aplica a política de falha classificada.

**Technical actions:**

1. Criar `src/worker/ffmpeg.runner.ts` executando `ffprobe -v error -print_format json -show_format -show_streams <url>` e `ffmpeg -ss <t> -i <url> -frames:v 1 -f image2 <tmp>` via `child_process.spawn` sem shell, com timeout que mata o processo filho e remoção do temporário em `finally` (per `phase-03-videos/TD-14`; library-refs → ffmpeg).
2. Criar `src/worker/processing-error.classifier.ts`: `MEDIA_UNREADABLE` para `ffprobe` ≠ 0 em objeto existente, ausência de stream de vídeo, duração ≤ 0 ou falha de thumbnail após probe válido; demais erros são transitórios (per `phase-03-videos/TD-15`).
3. Criar `src/worker/video.processor.ts` registrado com `boss.work('video.process', …)`: `UPDATE … processing WHERE processing_status IN ('queued','processing')` (0 linhas → conclui sem efeitos); entrada por URL pré-assinada interna (per `phase-03-videos/TD-13`, `phase-03-videos/TD-14`).
4. Gravar o thumbnail em `videos/{id}/thumbnail.jpg` e depois `ready` com `duration_seconds`, `metadata` e `thumbnail_key` sob `WHERE processing_status = 'processing'` (per `phase-03-videos/TD-02`, `phase-03-videos/TD-13`).
5. Em `MEDIA_UNREADABLE`, gravar `failed` + `processing_error` e liquidar o job como `deadletter`; em erro transitório, lançar e, na última tentativa, gravar `failed` + `PROCESSING_FAILED` (per `phase-03-videos/TD-15`; library-refs → pg-boss).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `processing-error.classifier` | Unit: cada causa → código e retry esperados | `src/worker/processing-error.classifier.spec.ts` |
| `ffmpeg.runner` | Integration (ffmpeg real, fixture pequena válida e fixture corrompida): JSON com `format.duration` e `streams[].codec_type`; JPEG gerado; timeout mata o processo | `src/worker/ffmpeg.runner.integration-spec.ts` |
| `VideoProcessor` | Integration (Postgres + MinIO + pg-boss + ffmpeg reais): `queued → ready` com duração, metadados e thumbnail; reentrega em `ready` sem efeitos; mídia corrompida → `failed`/`MEDIA_UNREADABLE` sem nova tentativa | `src/worker/video.processor.integration-spec.ts` |

**Dependencies:** SI-03.8 (publica o job), SI-03.9 (processo do worker).

**Acceptance criteria:**

- Depois de `complete` com um vídeo válido, o vídeo chega a `ready` com `duration_seconds` igual à duração da mídia de teste (tolerância de 0,1 s), `metadata` não nulo e um JPEG legível em `videos/{id}/thumbnail.jpg`.
- Entregar de novo o mesmo job para um vídeo `ready` não altera a linha nem o thumbnail.
- Uma mídia corrompida leva o vídeo a `failed` com `processing_error.code = "MEDIA_UNREADABLE"` após uma única tentativa.
- Um erro transitório persistente leva o vídeo a `failed` com `processing_error.code = "PROCESSING_FAILED"` só depois de 3 novas tentativas.
- Um processo `ffmpeg` que excede o timeout é encerrado e nenhum arquivo temporário permanece.

---

### SI-03.11 — Endpoints de consulta, streaming, download e thumbnail

**Route:** GET /videos/:publicId, GET /videos/:publicId/stream, GET /videos/:publicId/download, GET /videos/:publicId/thumbnail
**Test Specs:** see `nestjs-project/specs/videos-read.plan.md`
**Authorization:** Owner — outro canal recebe 404 (per `### Authorization Matrix`)

**Description:** Expõe ao dono o estado do vídeo e entrega bytes por redirecionamento a URLs pré-assinadas, com o storage atendendo `Range`.

**Technical actions:**

1. Adicionar `VideoNotAvailableException` (`VIDEO_NOT_AVAILABLE`, 409) e `VideoNotReadyException` (`VIDEO_NOT_READY`, 409) a `src/videos/videos.exceptions.ts` (per `phase-03-videos/TD-08`).
2. Implementar `VideosService.getOwnedVideo` e o mapeamento para o shape de `### API Contracts → GET /videos/:publicId` (per `phase-03-videos/TD-06`, `phase-03-videos/TD-09`).
3. Implementar `getPlaybackUrl` (estados `queued`/`processing`/`ready`/`failed`), `getDownloadUrl` (com `ResponseContentDisposition: attachment; filename="{original_file_name}"`) e `getThumbnailUrl` (só `ready`), assinando com o cliente público (per `phase-03-videos/TD-08`, `phase-03-videos/TD-03`; library-refs → @aws-sdk/s3-request-presigner).
4. Adicionar ao controller as quatro rotas; as três de bytes respondem `302` com `Location` (per `phase-03-videos/TD-08`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` (leitura) | Unit: disponibilidade por estado, outro canal (mocks) | `src/videos/videos.service.spec.ts` |
| `VideosService` (URLs) | Integration (MinIO real): URL de stream atende `Range` com `206`; download traz `Content-Disposition: attachment`; thumbnail só em `ready` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.8 (original concluído), SI-03.10 (thumbnail e resultado do processamento).

**Acceptance criteria:**

- `GET /videos/:publicId` do dono retorna `200` com `processingStatus`, `durationSeconds` e `hasThumbnail` coerentes com o estado gravado.
- `GET /videos/:publicId/stream` de um vídeo `ready` retorna `302`; seguir o `Location` com `Range: bytes=0-1023` retorna `206`, `Content-Range` e 1.024 bytes; um intervalo fora do arquivo retorna `416`.
- `GET /videos/:publicId/download` retorna `302`, e o storage responde com `Content-Disposition: attachment` e um arquivo idêntico ao original.
- `GET /videos/:publicId/stream` de um vídeo `uploading` retorna `409` com `error: "VIDEO_NOT_AVAILABLE"`; `GET /videos/:publicId/thumbnail` antes de `ready` retorna `409` com `error: "VIDEO_NOT_READY"`.
- Qualquer das quatro rotas chamada por usuário de outro canal retorna `404` com `error: "VIDEO_NOT_FOUND"`; sem JWT retorna `401`.

---

### SI-03.12 — Aceite da fase e documentação de IA

**Description:** Fecha a fase com o ensaio do limite real no host, os exemplos HTTP e a seção de vídeos nos `CLAUDE.md`, coerentes com o que roda.

**Technical actions:**

1. Adicionar ao `nestjs-project/api.http` o fluxo completo: iniciar upload, pedir URLs de partes, listar partes, concluir, consultar, stream, download e thumbnail.
2. Executar no host (não em container) o fluxo com `curl` contra o endpoint público do storage, incluindo um arquivo de exatamente 10737418240 bytes, o caso máximo + 1 byte e a divergência entre tamanho declarado e recebido; registrar comandos e resultados no `progress.md` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-05`).
3. Atualizar a seção de vídeos do `CLAUDE.md` da raiz (serviços `minio`, `video-worker`, fila pg-boss, estados) e do `nestjs-project/CLAUDE.md` (endpoints, variáveis `S3_*`, comandos do worker) apenas com o que foi verificado.

**Tests:** _(empty — aceite manual e documentação; os comportamentos estão cobertos pelos testes dos SIs 03.1–03.11)_

**Dependencies:** SI-03.1 a SI-03.11.

**Acceptance criteria:**

- Um arquivo de 10737418240 bytes enviado pelo host direto ao storage chega a `ready`, e a API responde a outras chamadas autenticadas enquanto as partes são enviadas.
- `POST /videos` com `sizeBytes: 10737418241` retorna `400`; concluir com bytes recebidos diferentes de `sizeBytes` retorna `422` com `error: "UPLOAD_INCOMPLETE"`.
- As URLs pré-assinadas devolvidas pela API funcionam a partir do host com `curl` (endpoint público), não só de dentro do Compose.
- Todo arquivo, endpoint, variável e comando citado nas seções de vídeos dos dois `CLAUDE.md` existe no código e no Compose.

---

## Technical Specifications

### Data Model

#### Video

Tabela `videos`. Duas colunas de estado independentes *(per phase-03-videos/TD-06)*: `status` (publicação — só `draft` na Fase 03; a Fase 04 estende) e `processing_status` (ciclo do byte path + job). O ciclo do enunciado "rascunho → processando → pronto/erro" corresponde a `status = draft` com `processing_status` `uploading → queued → processing → ready | failed`; `upload_expired` é o estado terminal de sessão abandonada *(per phase-03-videos/TD-05)*.

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated |
| public_id | varchar(11) | unique, not null — 11 caracteres base64url de `crypto.randomBytes(8)`; colisão (`23505`) → regenera e tenta de novo *(per phase-03-videos/TD-07)* |
| channel_id | uuid | not null, FK → `channels.id` (ON DELETE NO ACTION, como as FKs existentes) — canal 1:1 do dono *(per phase-03-videos/TD-06 revision)* |
| title | varchar(255) | not null — default: `fileName` sem extensão; editável na Fase 04 *(per phase-03-videos/TD-06 revision)* |
| status | enum `videos_status_enum` (`draft`) | not null, default `draft` *(per phase-03-videos/TD-06)* |
| processing_status | enum `videos_processing_status_enum` (`uploading`, `queued`, `processing`, `ready`, `failed`, `upload_expired`) | not null, default `uploading` *(per phase-03-videos/TD-06, TD-05)* |
| original_file_name | varchar(255) | not null — `fileName` recebido no início do upload |
| content_type | varchar(255) | not null — `contentType` declarado pelo cliente |
| size_bytes | bigint | not null — `sizeBytes` declarado; 1 ≤ valor ≤ 10737418240 (10 GiB) *(per phase-03-videos/TD-05)*. `bigint` porque o limite excede `int4` |
| part_size | integer | not null — fixado pelo servidor em 67108864 (64 MiB) *(per phase-03-videos/TD-05)* |
| part_count | integer | not null — `ceil(size_bytes / part_size)`, no máximo 160 *(per phase-03-videos/TD-05)* |
| upload_id | varchar(1024) | nullable — `UploadId` do `CreateMultipartUpload`; não nulo enquanto `uploading` |
| upload_expires_at | timestamptz | not null — `created_at + 24 h` *(per phase-03-videos/TD-05)* |
| original_key | varchar(255) | not null — `videos/{id}/original` *(per phase-03-videos/TD-02)* |
| thumbnail_key | varchar(255) | nullable — `videos/{id}/thumbnail.jpg`; preenchido só em `ready` *(per phase-03-videos/TD-02, TD-06)* |
| duration_seconds | numeric(12,3) | nullable — segundos; preenchido só em `ready` *(per phase-03-videos/TD-06, TD-14)* |
| metadata | jsonb | nullable — resumo do `ffprobe` (container, streams); preenchido só em `ready` *(per phase-03-videos/TD-14)* |
| processing_error | jsonb | nullable — `{ code, message }`, `code` ∈ {`MEDIA_UNREADABLE`, `PROCESSING_FAILED`}; preenchido só em `failed` *(per phase-03-videos/TD-15)* |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now(), atualizado a cada escrita |

**Relations:** `Channel` has many `Video` (one-to-many, `videos.channel_id` → `channels.id`).
**Indexes:** unique on `public_id`; index on `channel_id`; index on (`processing_status`, `upload_expires_at`) para o sweeper *(per phase-03-videos/TD-05, TD-11)*.

**Nulidade por estado:**

| processing_status | upload_id | thumbnail_key / duration_seconds / metadata | processing_error |
|---|---|---|---|
| uploading | not null | null | null |
| queued / processing | null (sessão concluída) | null | null |
| ready | null | not null | null |
| failed | null | null | not null |
| upload_expired | null (multipart abortado) | null | null |

**Transições e escritor** *(per phase-03-videos/TD-06, TD-13, TD-14, TD-15, TD-05)*:

| De → Para | Escritor | Guarda |
|---|---|---|
| — → uploading | API (`POST /videos`) | `CreateMultipartUpload` antes do insert; insert falhou → abort best-effort |
| uploading → queued | API (`complete`) | `SELECT … FOR UPDATE` do vídeo do canal dono; job inserido na mesma transação |
| uploading → upload_expired | API (sweeper) | linha travada `FOR UPDATE`; `upload_expires_at < now()` |
| queued/processing → processing | Worker | `UPDATE … WHERE id=$1 AND processing_status IN ('queued','processing')` |
| processing → ready / failed | Worker | `UPDATE … WHERE processing_status='processing'` |

#### pg-boss schema

Tabelas do pg-boss criadas pela própria biblioteca no schema `pgboss` do mesmo PostgreSQL *(per phase-03-videos/TD-12)*. Não fazem parte das migrations TypeORM do projeto; o schema é provisionado por `boss.start()`.

### API Contracts

Todas as rotas abaixo ficam atrás do guard JWT global (Fase 02) e derivam o canal dono do `sub` do JWT pela relação 1:1 `users → channels`. O identificador na URL é o `public_id` *(per phase-03-videos/TD-07)*. Respostas de erro de domínio usam o envelope herdado `{ statusCode, error, message }` *(per phase-02-auth/TD-07)*. Os bytes nunca passam pela API: o cliente envia partes direto ao storage e lê o arquivo por URL pré-assinada assinada pelo cliente S3 do endpoint público *(per phase-03-videos/TD-03, TD-04, TD-08)*.

#### POST /videos (SI-03.3)

Inicia o upload: cria o rascunho e a sessão multipart antes do primeiro byte *(per phase-03-videos/TD-04, TD-05, TD-06)*.

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- fileName: string, required — 1..255 caracteres
- sizeBytes: integer, required — 1 ≤ valor ≤ 10737418240
- contentType: string, required — MIME `video/*`

**Response 201:**
- id: string (uuid)
- publicId: string (11 chars)
- title: string — `fileName` sem extensão
- status: `draft`
- processingStatus: `uploading`
- sizeBytes: integer
- partSize: integer — 67108864
- partCount: integer
- uploadExpiresAt: string (ISO-8601)

**Error responses:**
- 400 validation error: body inválido (inclui `sizeBytes` acima de 10737418240 ou `contentType` fora de `video/*`)
- 401: sem JWT válido (guard global)

---

#### POST /videos/:publicId/upload/parts (SI-03.4)

Emite URLs pré-assinadas de `UploadPart` (validade 1 h) para as partes pedidas *(per phase-03-videos/TD-04, TD-05, TD-10)*.

**Request headers:**
- Authorization: Bearer {access_token}
- Content-Type: application/json

**Request body:**
- partNumbers: integer[], required — 1..partCount, sem repetição

**Response 200:**
- parts: `{ partNumber: integer, url: string, expiresAt: string }[]`

**Error responses:**
- 404 VIDEO_NOT_FOUND: `publicId` inexistente ou de outro canal
- 409 VIDEO_NOT_UPLOADING: `processing_status` ≠ `uploading`
- 409 UPLOAD_SESSION_EXPIRED: `upload_expires_at` já passou
- 422 INVALID_PART_NUMBER: número fora de 1..partCount
- 400 validation error: body inválido

---

#### GET /videos/:publicId/upload/parts (SI-03.4)

Retomada: lista as partes que o storage já confirmou (`ListParts`, paginado), para o cliente reenviar só as faltantes *(per phase-03-videos/TD-04)*.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- partSize: integer
- partCount: integer
- uploadExpiresAt: string (ISO-8601)
- parts: `{ partNumber: integer, size: integer, etag: string }[]`

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_UPLOADING
- 409 UPLOAD_SESSION_EXPIRED

---

#### POST /videos/:publicId/upload/complete (SI-03.5)

Conclui o multipart, valida tamanhos e enfileira o processamento na mesma transação que grava `queued` *(per phase-03-videos/TD-04, TD-05, TD-13)*. Idempotente por estado: repetir a chamada não cria segundo job.

**Request headers:**
- Authorization: Bearer {access_token}

**Request body:** vazio — o servidor lê as partes via `ListParts`.

**Response 200:**
- publicId: string
- processingStatus: `queued` (primeira conclusão) ou o estado atual (`queued` | `processing` | `ready` | `failed`) em repetição

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 UPLOAD_SESSION_EXPIRED: vídeo em `upload_expired`
- 422 UPLOAD_INCOMPLETE: parte faltando, parte não-final ≠ `partSize`, soma ≠ `sizeBytes` ou soma > 10737418240

---

#### GET /videos/:publicId (SI-03.7)

Consulta do dono: estado e resultado do processamento *(per phase-03-videos/TD-06, TD-09)*.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 200:**
- id, publicId, title, status, processingStatus, sizeBytes, contentType
- durationSeconds: number | null
- metadata: object | null
- hasThumbnail: boolean
- processingError: `{ code, message }` | null
- createdAt, updatedAt: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND

---

#### GET /videos/:publicId/stream (SI-03.7)

Autoriza e redireciona para um `GET` pré-assinado de curta duração do original; o storage atende `Range` *(per phase-03-videos/TD-08)*.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 302:** `Location` = URL pré-assinada (`GetObject` do original). Ao seguir o redirect com `Range: bytes=…`, o storage responde `206` + `Content-Range`, ou `416` para intervalo fora do arquivo.

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_AVAILABLE: original ainda não concluído (`uploading` ou `upload_expired`)

---

#### GET /videos/:publicId/download (SI-03.7)

Igual ao stream, mas a URL pré-assinada define `ResponseContentDisposition: attachment; filename="{original_file_name}"` *(per phase-03-videos/TD-08, TD-10)*.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 302:** `Location` = URL pré-assinada; o storage responde com `Content-Disposition: attachment`.

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_AVAILABLE

---

#### GET /videos/:publicId/thumbnail (SI-03.7)

Redireciona para o `GET` pré-assinado de `videos/{id}/thumbnail.jpg` *(per phase-03-videos/TD-02, TD-08)*.

**Request headers:**
- Authorization: Bearer {access_token}

**Response 302:** `Location` = URL pré-assinada do thumbnail (`image/jpeg`).

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_READY: `processing_status` ≠ `ready`

---

#### Operações feitas direto no storage (fora da API)

| Operação | Quem chama | Endpoint S3 |
|---|---|---|
| `PUT` na URL de `UploadPart` | cliente | público *(per phase-03-videos/TD-03)* |
| `GET` (com `Range`) na URL do stream/download/thumbnail | cliente | público |
| `CreateMultipartUpload`, `ListParts`, `CompleteMultipartUpload`, `AbortMultipartUpload`, `ListMultipartUploads`, `HeadObject` | API | interno (Compose) |
| `GET` pré-assinado do original (entrada do ffprobe/ffmpeg), `PutObject` do thumbnail | worker | interno |

Todos os clientes S3 usam `forcePathStyle: true`, `requestChecksumCalculation: 'WHEN_REQUIRED'` e `responseChecksumValidation: 'WHEN_REQUIRED'` *(per phase-03-videos/TD-10; library-refs → @aws-sdk/client-s3)*.

#### Validation Rules — videos

- `fileName`: required, string, 1..255
- `sizeBytes`: required, integer, 1..10737418240
- `contentType`: required, string, prefixo `video/`
- `partNumbers`: required, array não vazio de inteiros distintos ≥ 1 (o teto `partCount` é checado no service → 422 INVALID_PART_NUMBER)

### Authorization Matrix

O canal é sempre derivado do JWT (`sub` → `users` → `channels`, 1:1); nenhuma rota aceita `channelId` do cliente. Política de leitura da Fase 03: só o dono *(per phase-03-videos/TD-09)*.

| Endpoint | Anonymous | Authenticated (outro canal) | Owner |
|----------|-----------|---------------|-------|
| POST /videos | ✗ 401 | ✓ (cria no próprio canal) | ✓ |
| POST /videos/:publicId/upload/parts | ✗ 401 | ✗ 404 | ✓ (só em `uploading`) |
| GET /videos/:publicId/upload/parts | ✗ 401 | ✗ 404 | ✓ (só em `uploading`) |
| POST /videos/:publicId/upload/complete | ✗ 401 | ✗ 404 | ✓ |
| GET /videos/:publicId | ✗ 401 | ✗ 404 | ✓ (qualquer estado) |
| GET /videos/:publicId/stream | ✗ 401 | ✗ 404 | ✓ (`queued`/`processing`/`ready`/`failed`) |
| GET /videos/:publicId/download | ✗ 401 | ✗ 404 | ✓ (`queued`/`processing`/`ready`/`failed`) |
| GET /videos/:publicId/thumbnail | ✗ 401 | ✗ 404 | ✓ (só `ready`) |

Anônimo recebe `401` do guard JWT global herdado da Fase 02 (nenhuma rota de vídeo é `@Public()`), que é o `401` listado pela TD-08. Usuário autenticado de outro canal recebe `404 VIDEO_NOT_FOUND`, verificado antes de qualquer chamada ao storage, para não confirmar a existência do rascunho *(per phase-03-videos/TD-09)*.

### Error Catalog

Formato herdado: `{ statusCode, error, message }`, emitido pelo `DomainExceptionFilter` a partir de subclasses de `DomainException` *(per phase-02-auth/TD-07)*. Respostas `206`/`416`/`403` (assinatura expirada) vêm do storage, não da API *(per phase-03-videos/TD-08)*.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | `publicId` inexistente ou pertencente a outro canal *(TD-09)* |
| VIDEO_NOT_UPLOADING | 409 | Operação de sessão (`upload/parts`) com `processing_status` ≠ `uploading` *(TD-04)* |
| UPLOAD_SESSION_EXPIRED | 409 | Sessão vencida (`upload_expires_at` passado ou estado `upload_expired`) *(TD-05)* |
| INVALID_PART_NUMBER | 422 | `partNumber` fora de 1..`partCount` *(TD-05)* |
| UPLOAD_INCOMPLETE | 422 | Na conclusão: parte faltando, parte não-final ≠ `partSize`, soma ≠ `sizeBytes` ou > 10 GiB; ou `HeadObject` com tamanho divergente *(TD-05)* |
| VIDEO_NOT_AVAILABLE | 409 | Stream/download antes de o original estar concluído *(TD-08)* |
| VIDEO_NOT_READY | 409 | Thumbnail antes de `ready` *(TD-08, TD-06)* |
| (validation) | 400 | Body/params fora das Validation Rules (envelope do `ValidationExceptionFilter` herdado) |

**Códigos de falha de processamento** (gravados em `videos.processing_error.code`, não são respostas HTTP) *(per phase-03-videos/TD-15)*:

| code | Quando | Retry |
|------|--------|-------|
| MEDIA_UNREADABLE | `ffprobe` sai com código ≠ 0 sobre objeto existente, sem stream de vídeo, duração ≤ 0, ou falha de thumbnail em arquivo que passou no probe | Não — job liquidado como `deadletter` na 1ª tentativa |
| PROCESSING_FAILED | Erro transitório (storage/DB timeout, processo morto, job expirado) após esgotar as 3 tentativas | Sim — até 3, backoff exponencial |

### Events/Messages

#### video.process

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService` no `POST /videos/:publicId/upload/complete`, via `boss.send('video.process', { videoId }, { db: <adapter da transação TypeORM>, singletonKey: videoId })` na mesma transação que grava `queued` (per `phase-03-videos/TD-13`, `phase-03-videos/TD-12`). Sem adaptador pronto para TypeORM: um `Db` próprio implementa `executeSql(text, values) → { rows }` sobre o `QueryRunner` da transação (library-refs → pg-boss).
**Consumer:** worker de vídeo (entrypoint `src/worker/main.ts`, `NestFactory.createApplicationContext`, serviço próprio no Compose com FFmpeg 5.1 do Debian) via `boss.work('video.process', …)` (per `phase-03-videos/TD-14`).
**Trigger:** primeira conclusão bem-sucedida do multipart (`uploading → queued`). Repetições do `complete` em `queued`/`processing`/`ready`/`failed` não publicam.
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-12`). Fila criada com `createQueue('video.process', { retryLimit: 3, retryBackoff: true })` (per `phase-03-videos/TD-15`).

**Idempotência do consumidor** (per `phase-03-videos/TD-13`):
1. `UPDATE videos SET processing_status='processing' WHERE id=$1 AND processing_status IN ('queued','processing')` — 0 linhas (vídeo já `ready`/`failed`) → conclui o job sem efeitos.
2. `ffprobe -v error -print_format json -show_format -show_streams <url-interna>` e `ffmpeg -ss <t> -i <url-interna> -frames:v 1 -f image2 <tmp>` via `child_process.spawn` sem shell, com timeout que mata o processo filho; o arquivo temporário é removido em `finally` (per `phase-03-videos/TD-14`).
3. `PutObject` em `videos/{id}/thumbnail.jpg` (chave determinística — reexecução sobrescreve o mesmo objeto) (per `phase-03-videos/TD-02`).
4. `UPDATE … SET processing_status='ready', duration_seconds, metadata, thumbnail_key WHERE id=$1 AND processing_status='processing'`.

**Falhas** (per `phase-03-videos/TD-15`): erro classificado como mídia ilegível → grava `failed` + `processing_error.code = MEDIA_UNREADABLE` e liquida o job como `deadletter` (sem retry; library-refs → pg-boss `perJobResults`). Erro transitório → lança; o pg-boss tenta de novo até 3 vezes; na última tentativa o worker grava `failed` + `PROCESSING_FAILED`.

#### Sweeper de sessões de upload (agendado, não é mensagem de fila)

**Trigger:** `@Interval` do `@nestjs/schedule` num provider do módulo de vídeos, registrado só no `AppModule` da API (o worker não importa `ScheduleModule`) (per `phase-03-videos/TD-11`, `phase-03-videos/TD-05`).
**Efeito:** para cada vídeo `uploading` com `upload_expires_at < now()` (linha `FOR UPDATE SKIP LOCKED`): `AbortMultipartUpload` e `processing_status = 'upload_expired'`, `upload_id = null`. Também aborta multipart órfãos (`ListMultipartUploads` sem linha correspondente).
**Delivery semantics:** best-effort periódico; idempotente por estado e por lock de linha, então execuções redundantes em várias instâncias são inofensivas (per `phase-03-videos/TD-11` revision).

---

## Dependency Map

```
SI-03.1 (root)
└── SI-03.2 — depends on SI-03.1 (MinIO, bucket e storage.config precisam existir)
    ├── SI-03.5 — depends on SI-03.2 + SI-03.4 (StorageService e entidade Video)
    │   ├── SI-03.6 — depends on SI-03.5 (sessão criada por POST /videos)
    │   │   └── SI-03.8 — depends on SI-03.6 + SI-03.3 (partes enviadas; fila e adaptador)
    │   │       ├── SI-03.10 — depends on SI-03.8 + SI-03.9 (job publicado; processo do worker)
    │   │       │   └── SI-03.11 — depends on SI-03.8 + SI-03.10 (original concluído; thumbnail)
    │   │       └── SI-03.11 — (see above)
    │   └── SI-03.7 — depends on SI-03.5 (sweep sobre sessões de upload)
    └── SI-03.9 — depends on SI-03.2 + SI-03.3 + SI-03.4 (StorageModule, QueueModule, entidade)
        └── SI-03.10 — (see above)
SI-03.3 (root, independent — só PostgreSQL existente)
├── SI-03.8 — (see above)
└── SI-03.9 — (see above)
SI-03.4 (root, independent — schema da Fase 02)
├── SI-03.5 — (see above)
└── SI-03.9 — (see above)
SI-03.12 — depends on SI-03.1 … SI-03.11 (aceite e documentação)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: object storage no Compose e config S3
- [ ] SI-03.2 — Implementar StorageService (clientes S3, chaves e multipart)
- [ ] SI-03.3 — Infra: fila pg-boss e adaptador transacional TypeORM
- [ ] SI-03.4 — Criar entidade Video e migration CreateVideos
- [ ] SI-03.5 — Endpoint POST /videos (rascunho e sessão de upload)
- [ ] SI-03.6 — Endpoints de partes e retomada do upload
- [ ] SI-03.7 — Implementar sweeper de sessões de upload abandonadas
- [ ] SI-03.8 — Endpoint de conclusão do upload com enqueue transacional
- [ ] SI-03.9 — Infra: serviço do worker de vídeo no Compose
- [ ] SI-03.10 — Implementar processamento do vídeo no worker (duração, metadados e thumbnail)
- [ ] SI-03.11 — Endpoints de consulta, streaming, download e thumbnail
- [ ] SI-03.12 — Aceite da fase e documentação de IA

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e -- --runInBand`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`cd nestjs-project && docker compose exec nestjs-api npm run build`)
- [ ] Storage, fila e worker sobem com o backend (`cd nestjs-project && docker compose up -d --build && docker compose ps`)
