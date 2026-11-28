# StreamTube no Codex

Leia o [CLAUDE.md compartilhado](CLAUDE.md) para Git Flow, escopo, consulta de documentação e Definition of Done. Para trabalho em `nestjs-project/`, inclusive em sessões abertas na raiz, leia também as [instruções do backend](nestjs-project/AGENTS.md). Confira o estado implementado no código e no Compose. O [diagrama](docs/diagrams/software-arch.mermaid) inclui componentes planejados.

## Skills e regras do curso

- As sete skills do fluxo RPI estão em `.agents/skills/`, com links relativos às fontes em `.claude/skills/`. Execute a etapa solicitada pelo usuário. Uma invocação como `/plan-validate 03` na documentação do curso corresponde a `$plan-validate 03` no chat do Codex. Leia o `SKILL.md` da etapa e as referências que ele indicar, relativas ao diretório da skill original. As convenções comuns de planejamento estão em [.claude/skills/plan-pipeline/SKILL.md](.claude/skills/plan-pipeline/SKILL.md).
- Antes de editar, consulte o frontmatter `paths` das [rules](.claude/rules/) e aplique as que correspondem aos arquivos envolvidos. Quando uma etapa indicar outra skill interna, leia o respectivo `.claude/skills/<nome>/SKILL.md`.
- Use busca e leitura local para `Glob`, `Grep` e `Read`. Quando a etapa solicitar um subagente de leitura, delegue a leitura com o perfil correspondente em [.claude/agents/](.claude/agents/) e incorpore o resultado no formato pedido. Se a sessão não oferecer delegação, execute a mesma leitura delimitada e produza o mesmo resumo. O usuário invoca a etapa.
- Para `AskUserQuestion`, apresente as opções no chat e use a resposta do usuário para registrar a escolha. Preserve as pausas de revisão do build e da implementação. Para listas internas de tarefas, use o acompanhamento disponível na sessão. O registro durável da implementação é o `progress.md` da fase.

## Fase 03 de vídeos

Use `03` como número, `videos` como slug da pasta e `phase-03-videos` como nome da fase. Para a descoberta de arquivos, inclusive nos prompts dos leitores, aplique este mapeamento:

- Documento de decisões: `docs/decisions/technical-decisions-phase-03-videos.md`, com `scope_type: phase` e `related_phases: [3]`. As referências externas a TDs desse arquivo usam `phase-03-videos/TD-NN`.
- Diretório de todos os estágios: `docs/phases/phase-03-videos/`. O plano dentro dele se chama `phase-03-videos.md`.

Siga research → contexto → validação → resolução → revalidação → build → specs de teste quando indicadas → implementação SI a SI. Preserve os templates, as dependências e os registros de origem das skills. Faça a consulta real ao Context7 para fixar bibliotecas. Gere o plano a partir de uma validação atual com `status: clean`. Antes de avançar de SI, verifique o resultado dos testes previstos e registre-o no progresso. O [roteiro](docs/roteiro-fase-03-videos.md) reúne os prompts e os critérios de aceite.
