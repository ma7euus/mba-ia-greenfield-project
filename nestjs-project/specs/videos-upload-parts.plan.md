---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: nestjs-project/test/videos-upload-parts.e2e-spec.ts
---

# Upload Parts Endpoints Test Plan

## Application Overview

`POST /videos/:publicId/upload/parts` emite URLs pré-assinadas de `UploadPart` para o cliente enviar partes direto ao storage, e `GET /videos/:publicId/upload/parts` lista as partes que o storage já confirmou. Juntas, permitem retomar um upload interrompido reenviando só as partes faltantes. Só o dono do vídeo opera a sessão, e só enquanto ela está `uploading` e dentro do prazo.

## Test Scenarios

### 1. Envio e retomada

**Setup:** `beforeAll` sobe o `AppModule` real (Postgres, MinIO e pg-boss do Compose) com os pipes e filtros globais de `main.ts`; o ambiente de teste aponta o endpoint público do storage para o serviço `minio` do Compose, para que o processo Jest consiga seguir as URLs pré-assinadas. `beforeEach` roda `cleanAllTables`, cria um usuário confirmado com canal, obtém o `access_token` e chama `POST /videos` com `sizeBytes` de 2 partes (64 MiB + 1 MiB).

#### 1.1. emite-urls-que-aceitam-put-direto

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos/:publicId/upload/parts com Bearer do dono e `{ "partNumbers": [1, 2] }`
    - expect: status `200` com `parts` contendo `partNumber` 1 e 2, cada um com `url` e `expiresAt`
  2. PUT na `url` da parte 1 com 64 MiB de bytes
    - expect: o storage responde `200` com header `ETag`

#### 1.2. retoma-reenviando-so-a-parte-faltante

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. Pedir URLs das partes 1 e 2 e enviar só a parte 1 (64 MiB) por PUT
    - expect: PUT aceito pelo storage
  2. GET /videos/:publicId/upload/parts com Bearer do dono
    - expect: status `200` com `partSize: 67108864`, `partCount: 2` e `parts` contendo apenas `partNumber: 1` com `size: 67108864`
  3. Enviar a parte 2 (1 MiB) pela URL já emitida e chamar GET /videos/:publicId/upload/parts de novo
    - expect: `parts` contém `partNumber` 1 e 2, com os tamanhos enviados

### 2. Regras de sessão e autorização

**Setup:** mesmo do grupo 1, mais um segundo usuário confirmado com canal próprio.

#### 2.1. rejeita-part-number-fora-do-intervalo

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos/:publicId/upload/parts com Bearer do dono e `{ "partNumbers": [3] }` num vídeo com `partCount: 2`
    - expect: status `422` com `error: "INVALID_PART_NUMBER"`

#### 2.2. outro-canal-recebe-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos/:publicId/upload/parts com Bearer do segundo usuário e `{ "partNumbers": [1] }`
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  2. GET /videos/:publicId/upload/parts com Bearer do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`

#### 2.3. sessao-expirada-recebe-409

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. Atualizar no banco o `upload_expires_at` do vídeo para um instante no passado
  2. POST /videos/:publicId/upload/parts com Bearer do dono e `{ "partNumbers": [1] }`
    - expect: status `409` com `error: "UPLOAD_SESSION_EXPIRED"`
  3. GET /videos/:publicId/upload/parts com Bearer do dono
    - expect: status `409` com `error: "UPLOAD_SESSION_EXPIRED"`
