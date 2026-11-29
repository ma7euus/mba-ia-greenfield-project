---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.11
target_file: nestjs-project/test/videos-read.e2e-spec.ts
---

# Video Read, Stream, Download and Thumbnail Test Plan

## Application Overview

`GET /videos/:publicId` devolve ao dono o estado do vídeo e o resultado do processamento. `GET /videos/:publicId/stream`, `/download` e `/thumbnail` autorizam o dono e redirecionam (`302`) para URLs pré-assinadas de curta duração; o storage atende `Range` (`206`/`416`) e, no download, devolve `Content-Disposition: attachment`. Usuários de outro canal recebem `404` e anônimos `401`.

## Test Scenarios

### 1. Consulta e entrega de bytes do dono

**Setup:** `beforeAll` sobe o `AppModule` real (Postgres, MinIO e pg-boss do Compose) com os pipes e filtros globais de `main.ts`; o endpoint público do storage aponta para o serviço `minio` do Compose no ambiente de teste. `beforeEach` roda `cleanAllTables`, cria um usuário confirmado com canal, faz o upload completo de um vídeo de fixture pequeno (> 1.024 bytes) pelo fluxo `POST /videos` → partes → `complete`, e coloca o vídeo em `ready` gravando `duration_seconds`, `metadata` e `thumbnail_key` e enviando um JPEG para `videos/{id}/thumbnail.jpg`.

#### 1.1. consulta-retorna-estado-e-resultado

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. GET /videos/:publicId com Bearer do dono
    - expect: status `200` com `processingStatus: "ready"`, `durationSeconds` igual ao gravado e `hasThumbnail: true`

#### 1.2. stream-redireciona-e-storage-atende-range

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. GET /videos/:publicId/stream com Bearer do dono, sem seguir redirects
    - expect: status `302` com header `Location`
  2. GET no `Location` com `Range: bytes=0-1023`
    - expect: status `206`, header `Content-Range: bytes 0-1023/<tamanho>` e corpo com 1.024 bytes iguais aos primeiros bytes da fixture
  3. GET no `Location` com um `Range` que começa depois do fim do arquivo
    - expect: status `416`

#### 1.3. download-traz-attachment-e-arquivo-identico

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. GET /videos/:publicId/download com Bearer do dono, sem seguir redirects
    - expect: status `302` com header `Location`
  2. GET no `Location`
    - expect: status `200` com `Content-Disposition` contendo `attachment`
    - expect: corpo byte a byte igual à fixture enviada

### 2. Disponibilidade por estado e autorização

**Setup:** mesmo do grupo 1, mais um vídeo do mesmo dono ainda em `uploading` (só `POST /videos`) e um segundo usuário confirmado com canal próprio.

#### 2.1. stream-antes-do-original-retorna-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. GET /videos/:publicId/stream do vídeo em `uploading`, com Bearer do dono
    - expect: status `409` com `error: "VIDEO_NOT_AVAILABLE"`

#### 2.2. thumbnail-antes-de-ready-retorna-409

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. Concluir o upload de um vídeo (estado `queued`, sem processar) e chamar GET /videos/:publicId/thumbnail com Bearer do dono
    - expect: status `409` com `error: "VIDEO_NOT_READY"`

#### 2.3. outro-canal-recebe-404-e-anonimo-401

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. Chamar GET /videos/:publicId, `/stream`, `/download` e `/thumbnail` do vídeo `ready` com Bearer do segundo usuário
    - expect: cada uma retorna `404` com `error: "VIDEO_NOT_FOUND"`
  2. Chamar as mesmas quatro rotas sem header `Authorization`
    - expect: cada uma retorna `401`
