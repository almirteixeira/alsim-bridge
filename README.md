# alsim-bridge

Lado browser do bridge do AlSim — duas faces do **mesmo protocolo**, um repo só:

| Arquivo | Papel | Onde carrega |
|---------|-------|--------------|
| `protocolo.js` | Fonte única do contrato (envelope, tipos, erros) | ambos os lados |
| `alsim-client.js` | Biblioteca da **página de controle** (`connect`, `setInputs`, `setParam`, `get`, `reset`, `onState`, `onPeers`) | site externo que controla o AlSim |
| `alsim-bridge.js` | **Plugin do AlSim**: conecta no relay como `sim`, aplica inputs/params, lê outflags, publica state, badge na UI | aba do simulador (servido pelo relay em `/bridge/`) |

Junto com o repo irmão **[alsim-relay](https://github.com/almirteixeira/alsim-relay)** (Node),
forma a API temporária do AlSim descrita em `../PLANO-bridge-api-client-side.md`.
O processamento da simulação **nunca sai do navegador** — o relay só roteia.

## Rodar a demo (pêndulo invertido)

```bash
# terminal 1 — relay (também serve estes scripts em /bridge/)
cd ../alsim-relay && npm install && npm start          # ws://127.0.0.1:8787

# terminal 2 — AlSim
cd .. && cd alsim && python -m http.server 8000        # abra http://localhost:8000/?room=demo123

# terminal 3 — página de controle (outra origem)
python -m http.server 5500                             # na raiz deste repo
# abra http://localhost:5500/demo/controle-pendulo.html?room=demo123
```

Na aba do AlSim: **Importar** `demo/pendulo-graph.json` (botão de importar do AlSim),
dê **play** na simulação. O badge verde "API · sala demo123 · conectado" aparece no
canto superior direito. Na página de controle, mova os sliders kp/kd — o pêndulo
deve se estabilizar.

> O AlSim só carrega o bridge quando a URL tem `?room=<id>` (loader no `index.html`).
> Sem relay rodando, o AlSim funciona normalmente (os scripts falham em silêncio).

## Testes

```bash
node test/client-test.js    # alsim-client contra o relay real (exige ../alsim-relay com npm install)
```

## Status

- [x] F0 — `protocolo.js`
- [x] F2 — `alsim-client.js`
- [x] F3 — `alsim-bridge.js`
- [x] F4 — demo `controle-pendulo.html` + `pendulo-graph.json`
- [ ] F5 — sanitização avançada de payload
- [ ] F6 — modo lockstep (`step`)

## Modos de operação (ambos no escopo)

- **Assíncrono (F3, atual):** AlSim roda normal; bridge publica `state` por tick e
  aceita `set` a qualquer momento.
- **Lockstep (F6):** o controlador dirige o tempo via `step` (mesmo contrato do
  `exportController()` do AlSim).
