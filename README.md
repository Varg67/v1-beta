# KiStates

App do Kindroid Workshop que acompanha as necessidades fictícias (Needs) dos Kins, depois de uma entrevista que o usuário inicia pelo painel.

## Estrutura

- `kin.json`: manifesto do app (gatilho de hora em hora, run de 1 min, painel, actions e grants).
- `run/`: ponto de entrada (`clockEntry.js`) e os runtimes do relógio, dos Needs e da comunicação com o `kin` CLI.
- `src/core/`: regras puras do relógio (`clockEngine.js`), da comunicação e dos Needs (`needs/` e `needs/balance/`).
- `screen/`: painel (`index.html` com scripts clássicos, sem módulos).
- `sample/`: exemplos dos arquivos de estado que o app grava no Workshop. O código não os lê.
- `docs/error-codes.md`: tabela dos códigos de erro que aparecem no fim de cada run e em Needs diagnostics.
- `test/`: testes com `node:test`. `needs-sim.test.mjs` roda o app completo (entrevista e dias de ticks) com um Kin falso, cooperativo ou caótico, no lugar do `kin` CLI.

## Requisitos

Node 20.10 ou mais novo (o código usa `import ... with { type: 'json' }`).

## Comandos

```sh
npm run check   # node --check em todos os .js
npm test        # testes em test/
```

## Cuidados

- O cron do gatilho em `kin.json` precisa ser igual a `CLOCK_SCHEDULE_CRON` em `src/core/clockEngine.js` (`0 * * * *`). O relógio conta ciclos de 60 min, então o gatilho continua de hora em hora. `npm test` acusa se os dois divergirem.
- Os grants ficam só com o que o app usa (`kin:read`, para as Asks). Se algum código passar a ler o chat, volte a declarar `chat:read:<dias>`.
