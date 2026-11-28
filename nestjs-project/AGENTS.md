# Backend StreamTube no Codex

Leia o [guia compartilhado do backend](CLAUDE.md) para inicialização, rede, arquitetura, testes e arquivos de ambiente. Aplique as rules da raiz conforme seus globs. Antes de implementar com uma biblioteca, confronte a versão do lockfile com a documentação oficial via Context7.

Execute os comandos a partir de `nestjs-project/`. Use o serviço `nestjs-api` para npm, npx, TypeScript e Jest, e `db` como hostname do PostgreSQL entre containers. Confira a prontidão com `docker compose ps` e `docker compose exec db pg_isready -U streamtube`. O container atual permite executar a suíte via Supertest sem iniciar o servidor de desenvolvimento.

Durante cada SI, rode os arquivos de teste afetados. Na verificação final execute em sequência:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e -- --runInBand
docker compose exec nestjs-api npx tsc --noEmit
docker compose exec nestjs-api npm run lint
docker compose exec nestjs-api npm run build
```

Passe `--runInBand` também ao e2e. O [script do pacote](package.json) usa um banco compartilhado e chama Jest sem essa flag. Siga o [guia de testes NestJS](../.claude/skills/testing-guide-nestjs-project/SKILL.md) para escolher entre `*.spec.ts`, `*.integration-spec.ts` e `*.e2e-spec.ts`.
