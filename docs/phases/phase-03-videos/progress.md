# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 1/12 completed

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
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.3 — Infra: fila pg-boss e adaptador transacional TypeORM
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.4 — Criar entidade Video e migration CreateVideos
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.5 — Endpoint POST /videos (rascunho e sessão de upload)
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.6 — Endpoints de partes e retomada do upload
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.7 — Implementar sweeper de sessões de upload abandonadas
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.8 — Endpoint de conclusão do upload com enqueue transacional
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.9 — Infra: serviço do worker de vídeo no Compose
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.10 — Implementar processamento do vídeo no worker (duração, metadados e thumbnail)
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.11 — Endpoints de consulta, streaming, download e thumbnail
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.12 — Aceite da fase e documentação de IA
- **Status:** pending
- **Tests:** pending
- **Observations:** none
