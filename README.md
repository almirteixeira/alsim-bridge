# alsim-bridge

Lado browser do bridge do AlSim — duas faces do **mesmo protocolo**, um repo só:

| Arquivo | Papel | Onde carrega |
|---------|-------|--------------|
| `protocolo.js` | Fonte única do contrato (envelope, tipos, erros) | ambos os lados |
| `alsim-client.js` | Biblioteca da **página de controle** (`connect`, `setInputs`, `setParam`, `onState`, `reset`) | site externo que controla o AlSim |
| `alsim-bridge.js` | **Plugin do AlSim**: conecta no relay como `sim`, aplica inputs/params, lê outflags, publica state | aba do simulador (`<script>` extra) |

Junto com o repo irmão **alsim-relay** (Node), forma a API temporária do AlSim
descrita em `../PLANO-bridge-api-client-side.md`. O processamento da simulação
**nunca sai do navegador** — o relay só roteia.

## Status

- [x] F0 — `protocolo.js`
- [ ] F3 — `alsim-bridge.js`
- [ ] F2 — `alsim-client.js`
- [ ] F4 — demo `controle-pendulo.html`

## Modos de operação (ambos no escopo)

- **Assíncrono (F3):** AlSim roda normal; bridge publica `state` por tick e aceita
  `set` a qualquer momento.
- **Lockstep (F6):** o controlador dirige o tempo via `step` (mesmo contrato do
  `exportController()` do AlSim).
