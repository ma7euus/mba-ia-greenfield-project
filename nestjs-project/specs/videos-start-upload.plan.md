---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: nestjs-project/test/videos-start-upload.e2e-spec.ts
---

# POST /videos Test Plan

## Application Overview

`POST /videos` inicia o upload de um vídeo: cria o rascunho no canal do usuário autenticado e abre a sessão multipart no storage antes do primeiro byte. A resposta informa o `publicId` (URL única), o título padrão derivado do nome do arquivo e os parâmetros da sessão (`partSize`, `partCount`, `uploadExpiresAt`) que o cliente usa para enviar as partes direto ao storage.

## Test Scenarios

### 1. Início do upload

**Setup:** `beforeAll` sobe o `AppModule` real (Postgres, MinIO e pg-boss do Compose) com `ValidationPipe`, `DomainExceptionFilter` e `ValidationExceptionFilter` como em `main.ts`; `beforeEach` roda `cleanAllTables` e cria um usuário confirmado com canal (cadastro + confirmação via Mailpit + login) para obter o `access_token`.

#### 1.1. cria-rascunho-com-sessao

**Covers AC:** #1, #2
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos com Bearer do dono e body `{ "fileName": "aula.mp4", "sizeBytes": 104857600, "contentType": "video/mp4" }`
    - expect: status `201`
    - expect: body com `title: "aula"`, `status: "draft"`, `processingStatus: "uploading"`, `sizeBytes: 104857600`, `partSize: 67108864`, `partCount: 2`, `publicId` com 11 caracteres e `uploadExpiresAt` ISO-8601
  2. Consultar a tabela `videos` pelo `publicId` retornado, sem ter enviado nenhuma parte
    - expect: uma linha com `channel_id` igual ao canal do dono, `processing_status = 'uploading'` e `upload_id` não nulo

#### 1.2. dois-uploads-mesmo-nome-geram-publicids-distintos

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos duas vezes com o mesmo body `{ "fileName": "aula.mp4", "sizeBytes": 1048576, "contentType": "video/mp4" }`
    - expect: as duas respostas com status `201`
    - expect: os dois `publicId` são diferentes e a tabela `videos` tem duas linhas para o canal

### 2. Validação e autenticação

**Setup:** mesmo do grupo 1.

#### 2.1. rejeita-tamanho-acima-do-limite

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos com Bearer do dono e `sizeBytes: 10737418241`
    - expect: status `400` no envelope de validação
    - expect: nenhuma linha criada em `videos`

#### 2.2. rejeita-content-type-que-nao-e-video

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos com Bearer do dono e `contentType: "image/png"`
    - expect: status `400` no envelope de validação
    - expect: nenhuma linha criada em `videos`

#### 2.3. exige-autenticacao

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-11-29T01:06:50Z

**Steps:**
  1. POST /videos sem header `Authorization` e com body válido
    - expect: status `401`
    - expect: nenhuma linha criada em `videos`
