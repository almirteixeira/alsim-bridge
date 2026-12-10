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
# terminal 1 — relay
cd ../alsim-relay && npm install && npm start          # ws://127.0.0.1:8787

# terminal 2 — AlSim
cd .. && cd alsim && python -m http.server 8000        # abra http://localhost:8000/

# terminal 3 — página de controle (outra origem)
python -m http.server 5500                             # na raiz deste repo
# abra http://localhost:5500/demo/controle-pendulo.html?room=<sala>
```

**Configuração no AlSim (aba de plugins):** Configurações (Ctrl+H) → 🧩 Plugins →
habilitar **AlSim Relay**, informar URL do relay e a **sala** (deixe vazio para
gerar uma) → **Salvar** (a página recarrega e o badge verde aparece no canto).
Na aba do AlSim: **Importar** `demo/pendulo-graph.json`, dê **play**. Na página de
controle use a mesma `?room=`. Movendo kp/kd, o pêndulo estabiliza.

> O botão **⏭ Avançar 1 passo (lockstep)** pausa o tempo real do AlSim e executa
> um `sim.step()` por clique — o controlador assume o comando do tempo.

## Testes

```bash
node test/client-test.js    # alsim-client contra o relay real (exige ../alsim-relay com npm install)
```

## Status

- [x] F0 — `protocolo.js`
- [x] F2 — `alsim-client.js`
- [x] F3 — `alsim-bridge.js`
- [x] F4 — demo `controle-pendulo.html` + `pendulo-graph.json`
- [x] F6 — modo lockstep (`client.step` + handler STEP com auto-pause)
- [ ] F5 — sanitização avançada de payload

## Modos de operação (ambos disponíveis)

- **Assíncrono:** AlSim roda normal; bridge publica `state` por tick e aceita
  `set` a qualquer momento.
- **Lockstep:** `client.step(inputs)` executa um passo por chamada e devolve o
  estado; o primeiro step pausa o tempo real do AlSim (controlador dirige o tempo).

## Integração como plugin do AlSim

Os scripts `protocolo.js`/`alsim-bridge.js` deste repo são **vendorizados** em
`alsim/assets/plugins/relay-bridge/` (o plugin carrega de lá, sem depender do
relay para os scripts). **Ao atualizar este repo, recopie os dois arquivos** para
a pasta do plugin.
