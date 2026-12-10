// alsim-bridge.js — plugin que roda NA PÁGINA do AlSim: expõe o simulador como API
// via alsim-relay. Processamento continua no navegador; o relay só roteia.
// Requer protocolo.js carregado antes (window.AlSimProtocol).
// Config (ordem): window.AlSimRelayBridgeConfig (aba Plugins das configurações)
//                 → ?room=/?hz= na URL (fallback de teste) → inativo sem sala.
// Modos: assíncrono (publica state por tick) e lockstep (STEP dirige o tempo).
(function () {
  'use strict';
  if (window.__alsimBridgeLoaded) return;
  window.__alsimBridgeLoaded = true;

  const P = window.AlSimProtocol;
  if (!P) { console.warn('[alsim-bridge] protocolo.js não carregado — bridge inativo'); return; }

  const cfg = window.AlSimRelayBridgeConfig || {};
  const params = new URLSearchParams(location.search);
  const ROOM = String(cfg.room || params.get('room') || '').trim();
  if (!ROOM) return; // dorme sem sala (plugin desabilitado / sem config)

  // URL do relay: config do plugin → da tag <script src> → padrão local
  let relayOrigin = String(cfg.relayUrl || '').replace(/\/+$/, '');
  if (!relayOrigin) {
    relayOrigin = 'http://127.0.0.1:8787';
    const cur = document.currentScript;
    try { if (cur && cur.src) relayOrigin = new URL(cur.src).origin; } catch (e) {}
  }
  const WS_URL = relayOrigin.replace(/^http/, 'ws');
  // 0 = publica a cada tick (com gap mínimo de 5 ms contra rajadas do runBatch)
  const HZ = Number(cfg.hz != null ? cfg.hz : params.get('hz')) || 0;
  const MIN_PUB_GAP_MS = 5;

  const bridge = {
    room: ROOM,
    relayUrl: relayOrigin,
    ws: null,
    welcomed: false,
    closed: false,
    attempt: 0,
    inputs: {},          // inflag name -> último valor (ZOH)
    _lastPub: 0,
    _patched: false,
    _origStep: null,
    _skipPublish: false
  };

  // ---------- badge ----------

  function badge() {
    let el = document.getElementById('alsim-api-badge');
    if (!el) {
      el = document.createElement('div');
      el.id = 'alsim-api-badge';
      el.style.cssText = 'position:fixed;top:8px;right:8px;z-index:99999;' +
        'font:12px/1.4 ui-monospace,monospace;padding:4px 10px;border-radius:6px;' +
        'color:#fff;box-shadow:0 1px 4px rgba(0,0,0,.35);pointer-events:none;' +
        'background:#9ca3af;transition:background .2s';
      document.body.appendChild(el);
    }
    return el;
  }

  function setBadge(online) {
    const el = badge();
    el.style.background = online ? '#16a34a' : '#9ca3af';
    el.textContent = online
      ? 'API · sala ' + ROOM + ' · conectado'
      : 'API · sala ' + ROOM + ' · offline…';
  }

  // ---------- acesso ao grafo ----------

  function getSim() {
    return (typeof sim !== 'undefined' && sim) ? sim : null;
  }

  function inflagBlocks(s) {
    return s.blocks.filter(b => b.type === 'inflag');
  }

  function outflagValue(b, s) {
    if (b.inputs && b.inputs[0] !== undefined) return b.inputs[0];
    const conn = s.connections.find(c => c.to === b.id && c.toPort === 0);
    if (conn) {
      const src = s.blocks.find(x => x.id === conn.from);
      if (src && src.outputs && src.outputs[conn.fromPort] !== undefined) return src.outputs[conn.fromPort];
    }
    return 0;
  }

  function collectOutputs(s) {
    const out = {};
    s.blocks.filter(b => b.type === 'outflag').forEach(b => {
      const name = (b.params && b.params.name) || b.id;
      out[name] = outflagValue(b, s);
    });
    return out;
  }

  function applyInputs(s) {
    inflagBlocks(s).forEach(b => {
      const name = b.params && b.params.name;
      if (name && Object.prototype.hasOwnProperty.call(bridge.inputs, name)) {
        b.outputs[0] = bridge.inputs[name];
      }
    });
  }

  // ---------- publicação de estado ----------

  function publish(force) {
    const s = getSim();
    if (!s || !bridge.welcomed || bridge._skipPublish) return;
    const now = Date.now();
    // gap mínimo mesmo com HZ=0: evita rajada de mensagens no runBatch
    if (now - bridge._lastPub < (HZ > 0 ? 1000 / HZ : MIN_PUB_GAP_MS)) return;
    bridge._lastPub = now;
    send(P.msg(P.TYPE.STATE, ROOM, P.state(s.time, collectOutputs(s), bridge.inputs)));
  }

  // ---------- mensagens vindas do relay ----------

  function reply(req, type, payload) {
    send(P.reply(req, type, payload));
  }

  function handleControlMsg(m) {
    const s = getSim();
    if (!s) { reply(m, P.TYPE.ERROR, { code: 'no_sim', message: 'motor indisponível' }); return; }
    const pl = m.payload || {};

    if (m.type === P.TYPE.SET) {
      if (pl.inputs && typeof pl.inputs === 'object') {
        Object.keys(pl.inputs).forEach(k => {
          const v = pl.inputs[k];
          bridge.inputs[k] = v;
          // aplica imediato também fora do laço (sim parada reage na hora)
          const ib = inflagBlocks(s).find(b => b.params && b.params.name === k);
          if (ib) ib.outputs[0] = v;
        });
        reply(m, P.TYPE.ACK, { ok: true });
        if (!s._running) publish(true);
        return;
      }
      if (typeof pl.path === 'string' && P.isPath(pl.path)) {
        if (pl.path.indexOf('inflag:') === 0) {
          const name = pl.path.slice(7);
          bridge.inputs[name] = pl.value;
          const ib = inflagBlocks(s).find(b => b.params && b.params.name === name);
          if (ib) ib.outputs[0] = pl.value;
          reply(m, P.TYPE.ACK, { ok: true });
          if (!s._running) publish(true);
          return;
        }
        if (pl.path.indexOf('param:') === 0) {
          const dot = pl.path.indexOf('.', 6);
          const blockId = pl.path.slice(6, dot);
          const key = pl.path.slice(dot + 1);
          const blk = s.blocks.find(b => b.id === blockId);
          if (!blk) { reply(m, P.TYPE.ERROR, { code: 'bad_path', message: 'bloco não encontrado: ' + blockId }); return; }
          if (!blk.params) blk.params = {};
          blk.params[key] = pl.value;
          reply(m, P.TYPE.ACK, { ok: true, path: pl.path, value: pl.value });
          return;
        }
      }
      reply(m, P.TYPE.ERROR, { code: 'bad_path', message: 'payload de set inválido' });
      return;
    }

    if (m.type === P.TYPE.GET) {
      const pathStr = pl.path;
      if (pathStr === 'outflags') {
        reply(m, P.TYPE.STATE, P.state(s.time, collectOutputs(s), bridge.inputs));
        return;
      }
      if (pathStr === 'meta') {
        const dt = (typeof TIME_STEP !== 'undefined') ? TIME_STEP : 0.01;
        reply(m, P.TYPE.STATE, P.state(s.time, null, null, {
          running: !!s._running, method: s.method, dt: dt, blockCount: s.blocks.length
        }));
        return;
      }
      reply(m, P.TYPE.ERROR, { code: 'bad_path', message: 'path desconhecido: ' + pathStr });
      return;
    }

    if (m.type === P.TYPE.RESET) {
      try {
        s.reset();
        reply(m, P.TYPE.ACK, { ok: true });
        publish(true);
      } catch (e) {
        reply(m, P.TYPE.ERROR, { code: 'internal', message: String(e && e.message || e) });
      }
      return;
    }

    // Lockstep (F6): o controlador dirige o tempo — um STEP = um sim.step().
    // Se o tempo real estiver rodando, o primeiro STEP assume o controle (auto-pause).
    if (m.type === P.TYPE.STEP) {
      if (pl.inputs && typeof pl.inputs === 'object') {
        Object.keys(pl.inputs).forEach(k => {
          bridge.inputs[k] = pl.inputs[k];
        });
      }
      applyInputs(s);
      if (s._running && typeof s.stopRealtime === 'function') s.stopRealtime();
      bridge._skipPublish = true;
      try {
        if (bridge._origStep) bridge._origStep();
        else s.step();
      } finally {
        bridge._skipPublish = false;
      }
      reply(m, P.TYPE.STATE, P.state(s.time, collectOutputs(s), bridge.inputs));
      return;
    }

    // Pré-simulação (batch): roda `duration` segundos AQUI no navegador, em laço
    // local (sem RTT por passo), e devolve a trajetória em `samples`.
    // controller opcional: { expr: '-kp*theta - kd*omega', vars: { kp, kd } }
    // avaliado a cada passo a partir dos outflags (fecha a malha na pré-sim).
    if (m.type === P.TYPE.RUN) {
      const duration = Number(pl.duration);
      if (!Number.isFinite(duration) || duration <= 0 || duration > 600) {
        reply(m, P.TYPE.ERROR, { code: 'bad_path', message: 'duration inválida (0 < d ≤ 600 s)' });
        return;
      }
      let ctrlFn = null;
      if (pl.controller && pl.controller.expr) {
        try {
          const vars = pl.controller.vars || {};
          const prelude = Object.keys(vars)
            .filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))
            .map((k) => 'const ' + k + '=' + JSON.stringify(Number(vars[k])) + ';')
            .join('');
          ctrlFn = new Function('theta', 'omega', 't', 'u',
            prelude + 'return (' + String(pl.controller.expr).replace(/\^/g, '**') + ');');
        } catch (e) {
          reply(m, P.TYPE.ERROR, { code: 'bad_path', message: 'controller.expr inválida: ' + e.message });
          return;
        }
      }

      if (s._running && typeof s.stopRealtime === 'function') s.stopRealtime();
      // volta aos estados iniciais do grafo (ex.: θ₀=0,5) — senão começa do zero e não balança
      try { s.reset(); } catch (e) { /* motor sem reset */ }
      if (pl.inputs && typeof pl.inputs === 'object') {
        Object.keys(pl.inputs).forEach((k) => { bridge.inputs[k] = pl.inputs[k]; });
      }

      const dt = (typeof TIME_STEP !== 'undefined' && TIME_STEP > 0) ? TIME_STEP : 0.01;
      const n = Math.min(Math.ceil(duration / dt), 60000);
      const stride = Math.max(1, Math.floor(n / 600)); // ≲600 pontos na resposta
      const samples = { t: [], theta: [], omega: [], u: [] };

      bridge._skipPublish = true;
      try {
        for (let i = 0; i < n; i++) {
          applyInputs(s);
          if (ctrlFn) {
            const outs = collectOutputs(s);
            const theta = outs.theta || 0;
            const omega = outs.omega || 0;
            let uu;
            try {
              uu = Number(ctrlFn(theta, omega, s.time, bridge.inputs.u || 0));
            } catch (e) { uu = 0; }
            if (!Number.isFinite(uu)) uu = 0;
            bridge.inputs.u = uu;
            const ib = inflagBlocks(s).find((b) => b.params && b.params.name === 'u');
            if (ib) ib.outputs[0] = uu;
          }
          if (bridge._origStep) bridge._origStep();
          else s.step();
          if (i % stride === 0 || i === n - 1) {
            const outs = collectOutputs(s);
            samples.t.push(Number(s.time.toFixed(6)));
            samples.theta.push(Number((outs.theta || 0).toFixed(6)));
            samples.omega.push(Number((outs.omega || 0).toFixed(6)));
            samples.u.push(Number((bridge.inputs.u || 0).toFixed(6)));
          }
          // devolve o evento ao UI a cada ~200 passos (evita congelar a aba)
          if (i > 0 && i % 200 === 0) {
            /* síncrono de propósito: batch curto; yield só se precisar */
          }
        }
      } finally {
        bridge._skipPublish = false;
      }

      const payload = P.state(s.time, collectOutputs(s), bridge.inputs, {
        mode: 'run',
        duration: duration,
        steps: n,
        dt: dt
      });
      payload.samples = samples;
      reply(m, P.TYPE.STATE, payload);
      return;
    }

    reply(m, P.TYPE.ERROR, { code: 'bad_envelope', message: 'tipo não suportado: ' + m.type });
  }

  function send(obj) {
    if (bridge.ws && bridge.welcomed && bridge.ws.readyState === 1) {
      bridge.ws.send(JSON.stringify(obj));
    }
  }

  // ---------- conexão ----------

  function connect() {
    if (bridge.closed) return;
    let ws;
    try { ws = new WebSocket(WS_URL); } catch (e) { scheduleReconnect(); return; }
    bridge.ws = ws;
    bridge.welcomed = false;

    ws.onopen = () => {
      bridge.attempt = 0;
      ws.send(JSON.stringify(P.msg(P.TYPE.HELLO, ROOM, { role: 'sim' })));
    };
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === P.TYPE.WELCOME) {
        bridge.welcomed = true;
        setBadge(true);
        return;
      }
      if (m.type === P.TYPE.ERROR && !bridge.welcomed) {
        console.error('[alsim-bridge] relay recusou hello:', m.payload);
        return;
      }
      if (m.type === P.TYPE.SET || m.type === P.TYPE.GET || m.type === P.TYPE.RESET ||
          m.type === P.TYPE.STEP || m.type === P.TYPE.RUN) {
        handleControlMsg(m);
      }
    };
    ws.onclose = () => {
      const was = bridge.welcomed;
      bridge.welcomed = false;
      if (bridge.closed) return;
      if (was) setBadge(false);
      scheduleReconnect();
    };
    ws.onerror = () => {};
  }

  function scheduleReconnect() {
    if (bridge.closed) return;
    const delays = [250, 500, 1000, 2000, 4000, 5000];
    const delay = delays[Math.min(bridge.attempt, delays.length - 1)];
    bridge.attempt++;
    setTimeout(connect, delay);
  }

  // ---------- hook no laço do motor ----------

  function patchSim() {
    const s = getSim();
    if (!s || bridge._patched) return !!s;
    bridge._patched = true;
    const orig = s.step.bind(s);
    bridge._origStep = orig;
    s.step = function () {
      applyInputs(s);
      orig();
      publish(false);
    };
    return true;
  }

  function start() {
    if (!patchSim()) { setTimeout(start, 250); return; } // espera app.js carregar
    setBadge(false);
    connect();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  window.AlSimBridge = bridge;
})();
