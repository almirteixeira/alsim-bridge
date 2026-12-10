'use strict';
// Teste do alsim-client.js (F2) contra o alsim-relay real + um mock de sim.
// Uso: node test/client-test.js   (Node 24+ com WebSocket global)
const { spawn } = require('child_process');
const path = require('path');
const http = require('http');
const AlSimClient = require('../alsim-client.js');

const PORT = 8792;
const ROOM = 'client01';
const RELAY = path.join(__dirname, '..', '..', 'alsim-relay', 'src', 'server.js');
const WS_URL = `ws://127.0.0.1:${PORT}`;

function assert(cond, msg) {
  if (!cond) { console.error('FALHOU:', msg); process.exitCode = 1; throw new Error(msg); }
  console.log('ok:', msg);
}

function get(pathname) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: pathname }, (res) => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    }).on('error', reject);
  });
}

function wait(ms) { return new Promise(r => setTimeout(r, ms)); }

async function main() {
  const server = spawn(process.execPath, [RELAY], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let server2 = null;
  server.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 50; i++) {
    try { await get('/'); break; } catch (e) { await wait(100); }
  }

  try {
    // mock de sim: recebe set, responde ack; publica state periódico
    const sim = new WebSocket(WS_URL);
    const simMsgs = [];
    await new Promise((res, rej) => { sim.onopen = res; sim.onerror = rej; });
    sim.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      simMsgs.push(m);
      if (m.type === 'hello') {
        sim.send(JSON.stringify({ v: 1, id: 'w0', type: 'welcome', room: m.room, payload: { peers: { sim: true, controls: 0 } } }));
      } else if (m.type === 'set' || m.type === 'reset') {
        sim.send(JSON.stringify({ v: 1, id: m.id, type: 'ack', room: m.room, payload: { ok: true, echoed: m.payload } }));
      } else if (m.type === 'step') {
        // lockstep: responde com state correlacionado (F6)
        sim.send(JSON.stringify({
          v: 1, id: m.id, type: 'state', room: m.room,
          payload: { t: 1.5, outputs: { theta: 0.3 }, inputs: (m.payload && m.payload.inputs) || {} }
        }));
      } else if (m.type === 'run') {
        // pré-simulação: devolve samples sintéticos
        const dur = (m.payload && m.payload.duration) || 1;
        sim.send(JSON.stringify({
          v: 1, id: m.id, type: 'state', room: m.room,
          payload: {
            t: dur, outputs: { theta: 0, omega: 0 }, inputs: {},
            meta: { mode: 'run', duration: dur },
            samples: { t: [0, dur / 2, dur], theta: [0.5, 0.2, 0], omega: [0, -0.3, 0], u: [0, -0.4, 0] }
          }
        }));
      } else if (m.type === 'get') {
        sim.send(JSON.stringify({ v: 1, id: m.id, type: 'state', room: m.room, payload: { t: 42, outputs: { theta: 0.5 }, meta: { dt: 0.01 } } }));
      }
    };
    sim.send(JSON.stringify({ v: 1, id: 'hs', type: 'hello', room: ROOM, payload: { role: 'sim' } }));

    // 1. connect resolve no welcome
    const client = await AlSimClient.connect(WS_URL, ROOM, { timeout: 5000 });
    assert(client.connected === true, 'connect() resolveu e client.connected=true');

    // 2. setInputs → ack
    const ack = await client.setInputs({ u: 0.7 });
    assert(ack.ok === true && ack.echoed.inputs.u === 0.7, 'setInputs resolve com ack do sim');

    // 3. setParam → ack
    const ack2 = await client.setParam('param:abc.kp', 2.5);
    assert(ack2.ok === true && ack2.echoed.path === 'param:abc.kp', 'setParam resolve com ack');

    // 4. get → state payload
    const st = await client.get('meta');
    assert(st.t === 42 && st.meta.dt === 0.01, 'get resolve com o payload do state');

    // 5. reset → ack
    const ack3 = await client.reset();
    assert(ack3.ok === true, 'reset resolve com ack');

    // 5b. step (lockstep F6) → state correlacionado com inputs ecoados
    const stepSt = await client.step({ u: 1.25 });
    assert(stepSt.t === 1.5 && stepSt.inputs.u === 1.25, 'step resolve com o state do sim (inputs ecoados)');

    // 5c. run (pré-simulação) → state com samples
    const runSt = await client.run({
      duration: 10,
      controller: { expr: '-kp*theta', vars: { kp: 1.5 } }
    });
    assert(runSt.samples && runSt.samples.t.length === 3, 'run devolve samples da trajetória');
    assert(runSt.samples.theta[0] === 0.5, 'samples têm theta inicial');

    // 6. onState recebe pushes do sim
    const pushPromise = new Promise((resolve) => {
      const off = client.onState((payload) => { if (payload.t === 7.77) { off(); resolve(payload); } });
    });
    sim.send(JSON.stringify({ v: 1, id: 'spush', type: 'state', room: ROOM, payload: { t: 7.77, outputs: { theta: 1 } } }));
    const pushed = await pushPromise;
    assert(pushed.outputs.theta === 1, 'onState recebeu o push do sim');

    // 7. no_sim: set sem sim na sala rejeita com código no_sim
    sim.close();
    await wait(200);
    let noSimCode = null;
    try { await client.setInputs({ u: 1 }); } catch (e) { noSimCode = e.code; }
    assert(noSimCode === 'no_sim', 'set sem sim rejeita com code=no_sim');

    // 8. fila durante queda do relay: mata o server, set enfileira, server volta, flush
    server.kill();
    await wait(400); // control detecta o close e marca não-welcomed
    const queued = client.setInputs({ u: 9.9 }); // deve enfileirar (não rejeitar)

    server2 = spawn(process.execPath, [RELAY], {
      env: { ...process.env, PORT: String(PORT) },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    server2.stderr.on('data', (d) => process.stderr.write(d));
    for (let i = 0; i < 50; i++) {
      try { await get('/'); break; } catch (e) { await wait(100); }
    }

    // reabre o mock na mesma sala (ele também reconecta)
    const sim2 = new WebSocket(WS_URL);
    await new Promise((res, rej) => { sim2.onopen = res; sim2.onerror = rej; });
    const gotSet = new Promise((resolve) => {
      sim2.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'hello') {
          sim2.send(JSON.stringify({ v: 1, id: 'w1', type: 'welcome', room: m.room, payload: { peers: { sim: true, controls: 1 } } }));
        } else if (m.type === 'set') {
          sim2.send(JSON.stringify({ v: 1, id: m.id, type: 'ack', room: m.room, payload: { ok: true, echoed: m.payload } }));
          resolve(m);
        }
      };
    });
    sim2.send(JSON.stringify({ v: 1, id: 'hs2', type: 'hello', room: ROOM, payload: { role: 'sim' } }));

    const flushed = await queued;            // resolve quando o client reconecta e o sim responde
    const flushedSet = await gotSet;
    assert(flushed.ok === true, 'set enfileirado resolveu após reconexão do relay');
    assert(flushedSet.payload.inputs.u === 9.9, 'set enfileirado foi enviado ao sim reconectado');

    client.close();
    sim2.close();
    console.log('\nCLIENT OK — alsim-client passou em todos os testes');
  } finally {
    try { server.kill(); } catch (e) {}
    try { if (server2) server2.kill(); } catch (e) {}
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
