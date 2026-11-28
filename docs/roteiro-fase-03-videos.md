# StreamTube · Roteiro da Fase 03 com o workflow das aulas

**Execute o roteiro com o Codex a partir da raiz do fork. Comece pela suíte inicial do backend.** Na revisão de 20/11/2026, o checkout já estava em `feature/phase-03-videos`, no mesmo commit de `dev` e `origin/dev` (`8459b2f`). Os serviços `nestjs-api`, `db` e `mailpit` estavam ativos, o PostgreSQL estava saudável e havia um `.env` local.

O objetivo é demonstrar que o dono de um canal consegue iniciar um vídeo como rascunho, enviar até 10 GB com retomada, acompanhar o processamento e acessar o resultado por uma URL única. O avaliador deve conseguir reproduzir o streaming e o download usando um cliente HTTP. A Fase 04 cuida de publicação e visibilidade, e a Fase 05 introduz o player do frontend. [Plano do projeto](project-plan.md) · [Diagrama de arquitetura](diagrams/software-arch.mermaid)

## Como as aulas orientam esta execução

A transcrição e o resumo de *Desenvolvimento de Software e Aplicações com IA* descrevem duas gerações do workflow. Luiz introduz **Research → Plan → Implement (RPI)** no backend e depois divide o planejamento em etapas com artefatos próprios. Para esta entrega, use os comandos da pipeline atual do fork. Os números e títulos das aulas abaixo permitem localizar o mesmo assunto nos dois materiais.

| Evidência da aula | Aplicação na Fase 03 |
|---|---|
| Na aula 75, a arquitetura do StreamTube já prevê storage, fila e worker de vídeo. Na aula 97, Luiz questiona a recomendação da IA sobre Passport ao considerar o caso concreto de autenticação. | Trate S3/MinIO e o worker como parte da arquitetura herdada. Peça alternativas para a fila e escolha com base no comportamento necessário quando um job falha ou é entregue duas vezes. [Arquitetura do StreamTube](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17642) · [Testando a skill de pesquisa](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17700) |
| As aulas 141–142 explicam a passagem da antiga `plan-phase` para o workflow expandido. Na aula 145, o planejamento do OpenAPI tem três decisões abertas, mesmo sem inconsistências documentais. | Revise decisões pendentes separadamente das contradições. Só gere o plano executável depois do ciclo `validate → resolve → validate`. [Workflow expandido](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17941) · [Planejamento do OpenAPI](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17944) |
| Nas aulas 110 e 147, plano, progresso e subagentes de leitura permitem trabalhar com uma parte do problema de cada vez. | Deixe a skill acionar os leitores. Ao retomar a execução, carregue o SI pendente, seus contratos e o resultado anterior. [Gestão da janela de contexto](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17720) · [Subagents do workflow](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17946) |
| Na aula 114, Luiz pergunta se o teste perceberia a remoção de uma constraint `UNIQUE`. Na 115, uma chamada real falha porque o template de e-mail está ausente em `dist`. A 119 usa as observações de execução para revisar a fundação de IA. | Prove a unicidade no PostgreSQL migrado. Rode um vídeo real pelo worker empacotado e examine o resultado como usuário. Use um desvio observado para corrigir teste, código ou instrução na origem. [Revisão da implementação](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17896) · [Primeiro teste humano](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17897) · [Feedback pós-implementação](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17901) |

As aulas fornecem o método. O enunciado e o código delimitam a entrega. As opções de fila, upload e streaming a seguir são propostas para pesquisar. As escolhas aprovadas ficam nas decisões técnicas (TDs) do fork.

## 1. Confirmar a base e executar os testes iniciais

**Resultado em 23/11/2026.** Após corrigir a limpeza do enum no teste de migrações, passaram os 144 testes unitários e de integração e os 52 testes e2e. O Jest encerrou normalmente e o banco ficou com as duas migrações aplicadas. Após as correções dos 150 erros e 40 avisos de lint, os mesmos 196 testes passaram novamente no Compose com banco e Mailpit isolados. `npm run lint` encerrou com zero erros e zero avisos. `npx tsc --noEmit` e `npm run build` também passaram.

Na raiz, confira `git status --short --branch` e `git rev-list --left-right --count dev...HEAD`. Para o checkout inspecionado, o contador era `0 0`. Continue na feature existente. Ao reproduzir em outro clone, parta de uma `dev` que já contenha `nestjs-project/src/auth/` e `.claude/skills/plan-build/`. Faça commits curtos na feature e abra o PR para `dev`. [Instruções do Codex na raiz](../AGENTS.md) · [Convenções do projeto](../CLAUDE.md)

Execute o bloco em uma **stack de desenvolvimento com banco descartável**. A suíte de migrations remove e recria tabelas. A aplicação lê `DB_NAME` e o helper de integração lê `DB_DATABASE`. Se usar um banco de teste com nome próprio, aponte as duas variáveis para ele e aplique nele as migrations. [Teste de migrations](../nestjs-project/src/database/migrations.integration-spec.ts) · [Helper de testes](../nestjs-project/src/test/create-test-data-source.ts)

```bash
cd nestjs-project
if [ ! -f .env ]; then
  sed 's/^MAIL_FROM=.*/MAIL_FROM=noreply@streamtube.com/' .env.example > .env
fi
docker compose config --quiet
docker compose up -d
docker compose ps
docker compose exec db pg_isready -U streamtube
docker compose exec nestjs-api npm ci
docker compose exec nestjs-api npm run migration:run
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e -- --runInBand
docker compose exec nestjs-api npx tsc --noEmit
docker compose exec nestjs-api npm run lint
git diff --stat
```

O ajuste de `MAIL_FROM` permite criar um `.env` válido a partir do exemplo versionado. Para um `.env` existente, preserve os valores locais e corrija a linha só se o Compose apontar erro. Use `db` e `mailpit` como hosts internos. Rode as suítes em sequência porque compartilham banco. O lint usa `--fix`, então examine o diff. Anote comandos e resultados para a comparação final. [Scripts do backend](../nestjs-project/package.json) · [Instruções do Codex para o backend](../nestjs-project/AGENTS.md)

## 2. Preparar a sessão de IA e definir suas fontes

Volte à raiz com `cd ..`. O Codex lê o `AGENTS.md` da raiz ao abrir uma nova sessão nesse diretório. Para trabalhar no backend, siga também o `nestjs-project/AGENTS.md` e as regras por caminho indicadas ali. As sete etapas do curso estão em `.agents/skills/` como links para as skills de `.claude/skills/`. Assim, as duas ferramentas usam os mesmos templates e arquivos de referência. [Instruções do fork](../AGENTS.md) · [AGENTS.md na documentação da OpenAI](https://learn.chatgpt.com/docs/agent-configuration/agents-md) · [Skills na documentação da OpenAI](https://learn.chatgpt.com/docs/build-skills)

**No terminal**, abra `codex` na raiz e confirme a confiança no projeto se a CLI solicitar. A configuração de MCP do fork depende dessa confiança. Em outro terminal na mesma raiz, confira os servidores e autorize o Context7 na primeira utilização.

```bash
codex mcp list
codex mcp login context7
```

O resultado de `list` mostra a configuração. A prova de conexão é a chamada a cada servidor. O Codex inicia o MCP `postgres` por `docker compose exec -T` no serviço `nestjs-api`, que usa a senha do `.env` local para alcançar o PostgreSQL no host `db`. Mantenha esses dois containers ativos. O MCP `context7` usa o endpoint OAuth remoto. Conclua o login no navegador e abra uma nova sessão `codex` na raiz. [Configuração dos MCPs do fork](../.codex/config.toml) · [MCP na documentação da OpenAI](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [Context7 para Codex](https://context7.com/docs/clients/codex)

O adaptador PostgreSQL preserva o pacote de desenvolvimento do projeto, `@modelcontextprotocol/server-postgres`, fixado em `0.6.2`. O mantenedor arquivou esse pacote. Seu uso aqui é a inspeção do banco descartável do Compose. [Servidor PostgreSQL do projeto MCP](https://github.com/modelcontextprotocol/servers-archived/tree/main/src/postgres)

**No chat do Codex**, abra `/skills` ou digite `$` para localizar as sete skills usadas nas seções 3, 4 e 6. Abra `/mcp` para inspecionar os servidores disponíveis. As chamadas com `$nome-da-skill` deste roteiro são mensagens para o agente. Se a integração do PhpStorm apresentar outra interface, abra a CLI no terminal do IDE na raiz do fork.

> Indique quais instruções de AGENTS.md se aplicam à raiz e ao backend e mostre o caminho local da skill de research. Use a ferramenta do MCP postgres para executar SELECT 1 AS ok e listar as tabelas da Fase 02. Consulte a versão de TypeORM no lockfile e use as ferramentas do MCP context7 para resolver o ID da biblioteca e consultar a documentação de transações para essa versão. Mostre o valor de ok, os nomes das tabelas encontradas, o ID usado e a referência obtida. Se uma ferramenta falhar ou a versão disponível diferir, diga qual chamada falhou ou qual versão retornou. Omita credenciais e tokens.

Antes do research, confira se a resposta contém o resultado das duas consultas. Se o Postgres falhar, verifique os containers e `pg_isready` da seção 1. Se o Context7 falhar, confira o login e teste a consulta novamente em uma sessão nova. Use a mesma verificação para as bibliotecas escolhidas quando chegar ao `plan-resolve`.

Para registrar a migração no fork, faça um commit da fundação na feature antes do research. O Git preserva os sete links relativos para as skills.

```bash
git add AGENTS.md nestjs-project/AGENTS.md .agents/skills .codex/config.toml docs/roteiro-fase-03-videos.md
git diff --cached --stat
git commit -m "Porta o workflow da Fase 03 para o Codex"
```

**No Claude Code**, os mesmos prompts usam `/research`, `/plan-context` e assim por diante. A configuração desse cliente usa `CLAUDE.md` e `.mcp.json`. Confira os dois MCPs no cliente escolhido antes de iniciar. O formato dos artefatos é comum. [MCP no Claude Code](https://code.claude.com/docs/en/mcp) · [Context7 para Claude Code](https://context7.com/docs/clients/claude-code)

**Prompt de abertura da fase**

> Vamos executar a Fase 03 do backend. Use a Fase 03 e os pontos de atenção de docs/project-plan.md como fonte das capacidades. Consulte o diagrama, as decisões das fases anteriores, as regras de NestJS e a pasta phase-02-auth como referência de formato. Mostre o que já existe, o que é obrigatório e qual decisão ainda depende de mim. Siga os contratos dos leitores conforme as instruções da skill e do AGENTS.md. Use docs/decisions/technical-decisions-phase-03-videos.md como destino das TDs e docs/phases/phase-03-videos/ para os artefatos da fase.

Há um detalhe de nomenclatura no fork. A skill atual de research sugere filename com slug descritivo sem número, enquanto o desafio exige `technical-decisions-phase-03-videos.md`. Informe o caminho exigido, `scope_type: phase`, `related_phases: [3]` e a pasta de saída `phase-03-videos`. Mantenha esses caminhos também em uma sessão nova. Se a descoberta automática duplicar o prefixo, indique os caminhos explicitamente e confira as referências geradas antes de avançar. [Skill de research](../.claude/skills/research/SKILL.md) · [Pipeline do repositório](../.claude/skills/plan-pipeline/SKILL.md)

## 3. Research · decidir o que muda a arquitetura

No chat, envie `$research fase 03 — upload e processamento de vídeos`. O arquivo a revisar é `docs/decisions/technical-decisions-phase-03-videos.md`. Use a estrutura da Fase 02 para registrar capacidade, alternativas, trade-offs, recomendação e escolha por TD. [Decisões da Fase 02](decisions/technical-decisions-phase-02-auth.md)

> Para cada decisão aberta, apresente opções viáveis para este Compose, as fontes oficiais e uma consequência operacional que mudaria sua recomendação. Descreva o caminho dos bytes e o caminho do job. Quando uma operação puder falhar pela metade, indique o que ficará no banco, no storage e na fila. Identifique as escolhas que precisam da minha revisão.

| Decisão a investigar | Pergunta para decidir |
|---|---|
| Fila | Compare, por exemplo, BullMQ com Redis e RabbitMQ. Como o Nest publica, como o worker confirma, o que persiste após reinício e como uma reentrega afeta um vídeo já processado? Qual custo de operação se justifica neste projeto? |
| Upload de 10 GB e retomada | Avalie multipart direto e pré-assinado no S3/MinIO. Fixe o limite em bytes, partes, expiração e como retomar as partes confirmadas. Quem valida o tamanho real e encerra ou limpa uma sessão abandonada? [Multipart do S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html) |
| Uso do storage | Defina bucket, chaves do original e thumbnail e quem pode operar cada chave. Como o cliente alcança uma URL assinada se a API usa um hostname interno do Compose? Teste a URL no ambiente em que o cliente a usará. |
| Worker e estados | Defina como o serviço separado inicia ffprobe e FFmpeg, quais entradas sustenta, como limita uso de memória/disco e quando limpa temporários. Em qual transição duração, metadados e thumbnail passam a estar disponíveis? O que caracteriza falha definitiva? |
| Conclusão e enfileiramento | A confirmação chega duas vezes, ou o banco confirma e a fila está indisponível. Como o job é recuperado e como o consumidor evita duplicar efeitos? Compare mecanismos proporcionais ao problema, como outbox ou reconciliação persistida. |
| URL, streaming e download | Decida identificador curto e estável, constraint no banco e tratamento de colisão. Defina quem lê cada estado, como entregar bytes parciais e como solicitar o download. Se houver redirecionamento assinado, especifique qual componente devolve cada resposta HTTP. [Range no HTTP](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests) |

Na revisão, peça ao agente para defender a segunda opção da fila e indicar em que cenário ela seria preferível. Escolha ou peça nova pesquisa. A skill pode deixar `Decision` pendente nessa primeira saída. Leve as escolhas para o `plan-resolve`, que as grava nas TDs e atualiza o contexto.

## 4. Plan · transformar perguntas em contratos verificáveis

Execute uma etapa por vez e abra o artefato antes de continuar. A pasta de trabalho é `docs/phases/phase-03-videos/`.

| Etapa | Prompt no Codex | O que revisar |
|---|---|---|
| Consolidar | `$plan-context 03` | `context.md` relaciona as nove capacidades do plano às TDs, identifica o backend afetado e herda canal 1:1, JWT global, exceções de domínio, migrations e convenções de teste. A retomada após queda aparece nos pontos de atenção do plano geral. |
| Validar | `$plan-validate 03` | `validation.md` registra inconsistências, ambiguidades, decisões pendentes e dependências com IDs. Confirme a consequência operacional de cada lacuna. |
| Resolver | `$plan-resolve 03` | Revise as alternativas e responda às escolhas. Confira a alteração nas TDs e no contexto. Em `library-refs.md`, fixe pacote, versão, referência oficial via Context7 e API que o SI usará. Para os binários FFmpeg/ffprobe, registre a versão da imagem/binário e as opções consultadas na documentação oficial. |
| Revalidar | `$plan-validate 03` | Se houver uma decisão técnica inteira ausente, retorne ao research, reconsolide o contexto e revalide. Para escolhas pendentes, itere resolve e validação. Avance quando o arquivo registrar `status: clean` e as bibliotecas novas tiverem suas referências. |
| Construir | `$plan-build 03` | Na pausa da primeira parte, revise as Technical Specifications. Continue na mesma sessão ou retome com o mesmo comando para gerar os SIs, o Dependency Map e os Deliverables em `phase-03-videos.md`. |
| Derivar cenários, quando aplicável | `$plan-test-specs 03` | Use quando o plano moderno indicar `test_specs_aware: true` e houver campos `Test Specs` a materializar. No backend, essas specs orientam testes HTTP com Supertest. |

**Exercício de revisão antes de aceitar `clean`.** Na aula 107, a criação automática de um nickname revela um comportamento que o planejamento inicial deixou implícito. Faça a mesma leitura para a confirmação do upload. [Identificando detalhes obscuros](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17717)

> O storage concluiu o arquivo e a API caiu antes de responder. O cliente repete a confirmação e o worker recebe a mensagem duas vezes. Mostre qual TD define o identificador da operação, o estado recuperável, o efeito esperado no banco e o teste que distinguirá sucesso de duplicação. Se uma escolha estiver implícita, registre a pendência. Aponte também o que ocorre se outro canal tentar confirmar esse upload.

## 5. Revisar o plano antes de autorizar código

Confira as cinco **Technical Specifications** na primeira parte do build:

- **Data Model.** Vídeo com ID, FK para canal, título, status, chaves do original e do thumbnail, duração e unidade, metadados, identificador único da URL e nulabilidade por estado. Qualquer coluna de tamanho em bytes deve comportar o limite definido.
- **API Contracts.** Para iniciar, retomar, confirmar, consultar, obter thumbnail, reproduzir e baixar, explicite método, rota, ator, payload, resposta, headers e exemplos de erro. Identifique as operações feitas diretamente no storage.
- **Authorization Matrix.** Cruze dono do canal, outro usuário e visitante com operação e estado. Derive o canal do JWT e da relação existente. Registre a política de leitura aprovada para esta fase.
- **Error Catalog.** Cubra excesso de tamanho, sessão inválida, partes inconsistentes, mídia ilegível, acesso indevido, estado incompatível e intervalo insatisfatível. Diferencie o contrato do filtro de domínio das respostas emitidas pelo storage.
- **Events/Messages.** Registre produtor, gatilho, payload, consumidor, semântica de entrega e vínculo com a TD. Defina como identificar repetição, quando tentar novamente e em que momento gravar erro terminal. [Template de eventos do projeto](../.claude/skills/plan-build/templates/tech-specs/events-messages.md)

Na segunda parte, peça uma decomposição revisável. O quadro é uma **proposta de ordem e dependências** a ajustar às TDs aprovadas. A skill vigente limita cada SI a cinco ações técnicas e cinco arquivos de teste. Divida um SI que ultrapassar esses limites e atualize seu mapa. [Decomposição do build](../.claude/skills/plan-build/phase-b.md) · [Plano de referência](phases/phase-02-auth/phase-02-auth.md)

| SI proposto | Depende de | Entrega e evidência |
|---|---|---|
| SI-03.1 · Serviços do Compose | Base verde | MinIO e fila prontos. Um cliente dentro da rede consegue gravar/ler um objeto e publicar/consumir uma mensagem de teste. |
| SI-03.2 · Modelo e migration | Schema da Fase 02 | Aplicar, reverter e reaplicar a migration. Verificar FK e tentar gravar o mesmo identificador público duas vezes no PostgreSQL migrado. |
| SI-03.3 · Rascunho e sessão | 1, 2 | O dono inicia o upload e vê seu rascunho no banco antes do primeiro byte. Outro canal não consegue operar a sessão. |
| SI-03.4 · Partes e retomada | 3 | Cliente envia direto ao storage, interrompe, consulta as partes recebidas e termina a mesma sessão. Exercitar o limite declarado e o efetivamente recebido. |
| SI-03.5 · Confirmação e fila | 1, 2, 4 | Confirmar duas vezes e simular falha de publicação entre banco e fila. O processamento volta a acontecer segundo a TD de recuperação. |
| SI-03.6 · Worker | 1, 2, 5 | Serviço próprio no Compose consome o job. Vídeo válido produz duração, metadados e thumbnail legível. Mídia inválida chega a erro e reentrega preserva o resultado. |
| SI-03.7 · Leitura e download | 2, 6 | URL estável, acesso por estado, thumbnail, streaming parcial e download exercitados conforme os contratos. |
| SI-03.8 · Aceite e documentação | 1–7 | Ensaio do limite real, suíte de regressão, build e instruções de IA coerentes com o que roda. |

Faça uma leitura da fase de ponta a ponta: selecione a capacidade **retomar após queda**, encontre a TD que descreve a sessão, localize a operação em API Contracts, o SI que a implementa e a verificação nos Deliverables. Repita para as demais capacidades. Uma lacuna nessa cadeia indica precisamente qual artefato revisar.

## 6. Implement · executar, revisar e retomar por SI

Na sessão do Codex aberta na raiz, envie `$implement 03` em modo padrão. Em cada pausa, compare o diff com o SI e abra os resultados de teste. Para uma nova sessão, envie novamente `$implement 03` com o caminho do plano e do `progress.md`, retomando pelo primeiro SI pendente cujas dependências estejam verdes. [Skill de implementação](../.claude/skills/implement/SKILL.md) · [Exemplo de progresso](phases/phase-02-auth/progress.md)

> Execute o próximo SI liberado. Leia suas TDs, a seção de contrato aplicável, o guia de testes do backend e a documentação da versão resolvida no lockfile. Rode os testes do SI dentro do Compose. Mostre a mudança observável, o resultado e qualquer desvio. Atualize status, testes e observações em progress.md antes de propor o próximo SI.

- **Persistência.** Registre o módulo em `AppModule` e siga os padrões de serviços, repositórios e transações de `auth/` e `channels/`. Após definir a entidade, gere a migration de `nestjs-project/` com `docker compose exec nestjs-api npm run migration:generate -- src/database/migrations/CreateVideos`. Revise o SQL. O teste existente importa explicitamente duas migrations e espera quatro tabelas. Atualize essas verificações e a limpeza na ordem das FKs. [Regras de migrations](../.claude/rules/typeorm-migrations.md)
- **Testes com valor.** O resumo da aula 65 propõe escolher o nível de teste pelo risco que ele cobre. Use `*.spec.ts` para regras puras de tamanho ou transição, `*.integration-spec.ts` para constraints, storage, fila e worker reais, e `test/*.e2e-spec.ts` para o contrato HTTP com Supertest. Uma fixture de vídeo pequena facilita a repetição. Para cada caso, pergunte qual defeito ele detectaria. Por exemplo, um teste que apenas compara dois IDs gerados pode passar mesmo após alguém remover o índice único. [Worth vs NOT worth testing](https://plataforma.fullcycle.com.br/courses/a091b0fe-a5c6-4287-a3d3-1ec61defcfd3/430/224/283/conteudos?capitulo=283&conteudo=17597) · [Guia de testes do backend](../.claude/skills/testing-guide-nestjs-project/SKILL.md)
- **Falha durante um SI.** Preserve a evidência, corrija a causa e rode de novo os mesmos arquivos. Se o código contrariar a spec, corrija o código. Se descobrir uma decisão de produto ou arquitetura ainda em aberto, atualize TD/contexto, revalide e faça o build refletir a mudança antes de continuar. Registre o ocorrido nas observações do SI. Use esse histórico para atualizar contratos OpenAPI e instruções a partir do comportamento verificado.

## 7. Teste humano · fazer um upload como usuário do sistema

No fechamento, suba a stack final com `docker compose up -d --build`, confira `docker compose ps` e os logs do worker. Na base atual o container da API inicia com `tail`. Se o Compose final mantiver esse comportamento, inicie o servidor com `docker compose exec -d nestjs-api npm run start:dev`. Use o cadastro, a confirmação e o login de `api.http` para obter um JWT. Percorra os endpoints definidos no plano com um cliente que permita enviar partes e examinar headers. [Cliente HTTP do projeto](../nestjs-project/api.http)

1. **Antes dos bytes.** Inicie dois vídeos com o mesmo título. Verifique o rascunho, o canal no banco e dois identificadores distintos. Tente operar uma das sessões com a conta de outro canal e compare a resposta com a matriz de autorização.
2. **Durante o envio.** Envie uma parte direto ao MinIO, interrompa a conexão e retome a mesma sessão. Mostre quais partes foram preservadas. Faça uma chamada autenticada à API enquanto os bytes ainda estão sendo enviados.
3. **Depois da confirmação.** Repita a confirmação, acompanhe fila, logs e estado persistido. Confira duração/metadados contra a mídia de teste e abra o thumbnail. Repita com arquivo inválido e com a falha de fila/worker escolhida no research.
4. **Reprodução e download.** Faça `GET` com `Range: bytes=0-1023` em um vídeo maior que esse intervalo. Siga eventual redirecionamento e confira `206`, `Content-Range` e 1.024 bytes. Exercite um intervalo fora do arquivo (`416`) e abra a mídia para verificar o início da reprodução antes da transferência completa. No download, confira `Content-Disposition: attachment` e compare o arquivo recebido com o original.
5. **Ensaio de 10 GB.** Execute o mesmo fluxo com um vídeo válido no limite de bytes da TD. Registre bytes realmente armazenados, a resposta da API durante o envio e o estado final do processamento. Exercite também máximo + 1 byte e divergência entre o tamanho declarado e o recebido. Guarde comando e resultado no progresso, com tokens e assinaturas omitidos.

## 8. Fechar a entrega e devolver o aprendizado ao projeto

Execute em `nestjs-project/` a suíte completa e os comandos de qualidade. O build complementa a DoD e verifica o empacotamento usado na demonstração da API e do worker.

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e -- --runInBand
docker compose exec nestjs-api npx tsc --noEmit
docker compose exec nestjs-api npm run lint
docker compose exec nestjs-api npm run build
git diff --check
```

Revise eventuais alterações do lint e repita os testes afetados. Atualize a seção de vídeos nas instruções de IA da raiz e de `nestjs-project/` com os serviços, endpoints, estados, variáveis e comandos que de fato funcionaram. No Codex, revise os dois `AGENTS.md` e suas referências ao conteúdo compartilhado nos `CLAUDE.md`. Mantenha o detalhe em uma fonte por escopo para que as duas ferramentas descrevam a mesma implementação. Se uma falha recorrente mostrou que uma instrução existente estava errada, corrija-a no escopo correspondente e cite o SI onde ela foi observada. Isso aplica o feedback da aula 119 sem acumular regras especulativas.

Confira os seis arquivos da entrega:

```text
docs/decisions/technical-decisions-phase-03-videos.md
docs/phases/phase-03-videos/context.md
docs/phases/phase-03-videos/validation.md
docs/phases/phase-03-videos/library-refs.md
docs/phases/phase-03-videos/phase-03-videos.md
docs/phases/phase-03-videos/progress.md
```

Na revisão final, confira `status: clean`, a contagem de SIs concluídos e as evidências de cada Deliverable. Revise `git status --short` e `git diff --stat dev...HEAD`, publique a feature com `git push -u origin feature/phase-03-videos` e abra o PR no fork com base `dev`. Inclua os links para decisões, plano e progresso e os passos para o avaliador repetir o upload, o processamento, o streaming e o download.
