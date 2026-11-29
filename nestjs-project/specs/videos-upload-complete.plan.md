---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.8
target_file: nestjs-project/test/videos-upload-complete.e2e-spec.ts
---

# POST /videos/:publicId/upload/complete Test Plan

## Application Overview

`POST /videos/:publicId/upload/complete` fecha o multipart no storage, valida as partes recebidas contra o tamanho declarado e, na mesma transação que grava `queued`, publica o job `video.process`. A chamada é idempotente por estado: repetir a conclusão não cria segundo job. Os casos de falha de publicação e de `NoSuchUpload` com objeto já concluído são cobertos pelo teste de integração do SI (`videos.service.integration-spec.ts`).

## Test Scenarios

### 1. Conclusão e enfileiramento

**Setup:** `beforeAll` sobe o `AppModule` real (Postgres, MinIO e pg-boss do Compose) com os pipes e filtros globais de `main.ts`; o endpoint público do storage aponta para o serviço `minio` do Compose no ambiente de teste. `beforeEach` roda `cleanAllTables`, limpa os jobs da fila `video.process`, cria um usuário confirmado com canal, chama `POST /videos` com 2 partes (64 MiB + 1 MiB) e envia ambas as partes pelas URLs pré-assinadas.

#### 1.1. conclui-e-enfileira-um-job

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos/:publicId/upload/complete com Bearer do dono
    - expect: status `200` com `processingStatus: "queued"`
    - expect: a linha do vídeo tem `processing_status = 'queued'` e `upload_id` nulo
    - expect: existe exatamente um job na fila `video.process` com payload `{ videoId }` do vídeo

#### 1.2. repeticao-nao-cria-segundo-job

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos/:publicId/upload/complete com Bearer do dono
    - expect: status `200` com `processingStatus: "queued"`
  2. POST /videos/:publicId/upload/complete de novo
    - expect: status `200` com o estado atual do vídeo
    - expect: a fila `video.process` continua com exatamente um job para o vídeo

### 2. Validação de partes, autorização e sessão

**Setup:** mesmo do grupo 1, mas variando as partes enviadas por cenário; mais um segundo usuário confirmado com canal próprio.

#### 2.1. parte-faltando-retorna-422

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. Enviar só a parte 1 e chamar POST /videos/:publicId/upload/complete com Bearer do dono
    - expect: status `422` com `error: "UPLOAD_INCOMPLETE"`
    - expect: o vídeo continua `uploading` e nenhum job é criado

#### 2.2. soma-diferente-do-declarado-retorna-422

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. Enviar a parte 1 com 64 MiB e a parte 2 com 2 MiB (total diferente de `sizeBytes`) e chamar POST /videos/:publicId/upload/complete
    - expect: status `422` com `error: "UPLOAD_INCOMPLETE"`
    - expect: nenhum job é criado

#### 2.3. outro-canal-recebe-404

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos/:publicId/upload/complete com Bearer do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
    - expect: o vídeo continua `uploading` e nenhum job é criado

#### 2.4. sessao-expirada-recebe-409

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. Atualizar no banco o vídeo para `processing_status = 'upload_expired'`
  2. POST /videos/:publicId/upload/complete com Bearer do dono
    - expect: status `409` com `error: "UPLOAD_SESSION_EXPIRED"`
