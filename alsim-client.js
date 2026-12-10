// alsim-client.js — biblioteca da página de controle (lado do controlador).
// Conecta no alsim-relay e fala o protocolo do protocolo.js.
// Browser: <script src="protocolo.js"></script><script src="alsim-client.js"></script>
// Node:    const AlSimClient = require('./alsim-client.js')
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./protocolo.js'));
  else root.AlSimClient = factory(root.AlSimProtocol);
})(typeof self !== 'undefined' ? self : this, function (P) {
  'use strict';

  const REPLY_TIMEOUT = 5000;
  const CONNECT_TIMEOUT = 10000;
  const BACKOFF = [250, 500, 1000, 2000, 4000, 5000];

  class AlSimClient {
    /**
     * @param {string} url ex.: 'ws://127.0.0.1:8787'
     * @param {string} room sala do simulador (id aleatório = token)
     * @param {{timeout?:number}} [opts]
     * @returns {Promise<AlSimClient>} resolve no primeiro welcome
     */
    static connect(url, room, opts) {
      const c = new AlSimClient(url, room, opts);
      return c._connectPromise;
    }

    constructor(url, room, opts) {
      this.url = url;
      this.room = room;
      this.opts = opts || {};
      this._ws = null;
      this._welcomed = false;
      this._closed = false;
      this._attempt = 0;
      this._pending = new Map();   // id -> {resolve, reject, timer}
      this._outbox = [];           // set/reset enfileirados enquanto reconecta
      this._stateCbs = new Set();
      this._peersCbs = new Set();
      this._peers = { sim: false, controls: 0 };
      this._connectPromise = new Promise((resolve, reject) => {
        this._resolveConnect = resolve;
        this._rejectConnect = reject;
      });
      const timeout = this.opts.timeout || CONNECT_TIMEOUT;
      this._connectTimer = setTimeout(() => {
        if (!this._welcomed) {
          this._closed = true;
          if (this._ws) try { this._ws.close(); } catch (e) {}
          this._rejectConnect(new Error('timeout conectando em ' + url));
        }
      }, timeout);
      this._open();
    }

    // ---------- API pública ----------

    /** cb receives every STATE (push ou resposta de get). Retorna unsubscribe. */
    onState(cb) {
      this._stateCbs.add(cb);
      return () => this._stateCbs.delete(cb);
    }

    /** cb receives {sim, controls} em cada welcome/peer change. Retorna unsubscribe. */
    onPeers(cb) {
      this._peersCbs.add(cb);
      return () => this._peersCbs.delete(cb);
    }

    /** Escreve as inflag: setInputs({ u: 0.7 }) → Promise<ack payload> */
    setInputs(inputs) {
      return this._request(P.TYPE.SET, { inputs: inputs });
    }

    /** setParam('param:<blocoId>.<chave>', 2.5) → Promise<ack payload> */
    setParam(path, value) {
      return this._request(P.TYPE.SET, { path: path, value: value });
    }

    /** get('outflags' | 'meta') → Promise<state payload> */
    get(path) {
      return this._request(P.TYPE.GET, { path: path });
    }

    /** reset() → Promise<ack payload> */
    reset() {
      return this._request(P.TYPE.RESET, {});
    }

    /**
     * Modo lockstep (F6): executa UM passo de simulação no AlSim e resolve com
     * o estado resultante { t, outputs, inputs }. Auto-pausa o tempo real lá.
     * @param {object} [inputs] valores das inflag para este passo (ex.: { u: 0.7 })
     * @returns {Promise<object>} payload do state
     */
    step(inputs) {
      const payload = {};
      if (inputs && typeof inputs === 'object') payload.inputs = inputs;
      return this._request(P.TYPE.STEP, payload);
    }

    /**
     * Pré-simulação em batch (o AlSim roda `duration` segundos em laço local e
     * devolve `samples` — trajetória para reproduzir aqui sem RTT por passo).
     * @param {{duration:number, inputs?:object, controller?:{expr:string, vars?:object}}} opts
     * @returns {Promise<object>} state payload com samples { t, theta, omega, u }
     */
    run(opts) {
      const o = opts || {};
      const payload = { duration: o.duration };
      if (o.inputs && typeof o.inputs === 'object') payload.inputs = o.inputs;
      if (o.controller && o.controller.expr) payload.controller = o.controller;
      return this._request(P.TYPE.RUN, payload, (o.timeoutMs || 30000));
    }

    close() {
      this._closed = true;
      clearTimeout(this._connectTimer);
      this._pending.forEach((p) => {
        clearTimeout(p.timer);
        p.reject(new Error('client fechado'));
      });
      this._pending.clear();
      if (this._ws) try { this._ws.close(); } catch (e) {}
    }

    get peers() { return this._peers; }
    get connected() { return this._welcomed && !this._closed; }

    // ---------- internos ----------

    _open() {
      if (this._closed) return;
      let ws;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        this._scheduleReconnect();
        return;
      }
      this._ws = ws;
      this._welcomed = false;

      ws.onopen = () => {
        this._attempt = 0;
        ws.send(JSON.stringify(P.msg(P.TYPE.HELLO, this.room, { role: 'control' })));
      };
      ws.onmessage = (ev) => this._onMessage(ev.data);
      ws.onclose = () => this._onClose();
      ws.onerror = () => { /* close dispara depois */ };
    }

    _onMessage(raw) {
      let m;
      try { m = JSON.parse(raw); } catch (e) { return; }
      if (!m || typeof m !== 'object') return;

      if (m.type === P.TYPE.WELCOME) {
        const first = !this._welcomed;
        this._welcomed = true;
        this._attempt = 0;
        this._peers = (m.payload && m.payload.peers) || this._peers;
        this._peersCbs.forEach((cb) => { try { cb(this._peers); } catch (e) {} });
        if (first) {
          clearTimeout(this._connectTimer);
          this._resolveConnect(this);
          this._flushOutbox();
        } else {
          this._flushOutbox();
        }
        return;
      }

      if (m.type === P.TYPE.STATE) {
        const p = m.id && this._pending.get(m.id);
        if (p) {
          this._pending.delete(m.id);
          clearTimeout(p.timer);
          p.resolve(m.payload);
        }
        this._stateCbs.forEach((cb) => { try { cb(m.payload, m.id); } catch (e) {} });
        return;
      }

      if (m.type === P.TYPE.ACK) {
        const p = m.id && this._pending.get(m.id);
        if (p) {
          this._pending.delete(m.id);
          clearTimeout(p.timer);
          p.resolve(m.payload);
        }
        return;
      }

      if (m.type === P.TYPE.ERROR) {
        const p = m.id && this._pending.get(m.id);
        const error = Object.assign(new Error((m.payload && m.payload.message) || 'error'), m.payload);
        if (p) {
          this._pending.delete(m.id);
          clearTimeout(p.timer);
          p.reject(error);
        }
        return;
      }
    }

    _onClose() {
      const was = this._welcomed;
      this._welcomed = false;
      if (this._closed) return;
      // pendências em voo morrem — o chamador decide reenviar
      this._pending.forEach((p) => {
        clearTimeout(p.timer);
        p.reject(new Error('conexão perdida'));
      });
      this._pending.clear();
      if (was) this._peersCbs.forEach((cb) => { try { cb({ sim: false, controls: 0 }); } catch (e) {} });
      this._scheduleReconnect();
    }

    _scheduleReconnect() {
      if (this._closed) return;
      const delay = BACKOFF[Math.min(this._attempt, BACKOFF.length - 1)];
      this._attempt++;
      setTimeout(() => this._open(), delay);
    }

    _flushOutbox() {
      const box = this._outbox;
      this._outbox = [];
      box.forEach((raw) => { if (this._ws && this._ws.readyState === 1) this._ws.send(raw); });
    }

    /**
     * Envia e espera a resposta correlacionada por id.
     * set/reset ficam na fila se estiver reconectando; get/run/step são rejeitados fora de conexão.
     * @param {string} timeoutMs opcional (ex.: run com batch longo)
     */
    _request(type, payload, timeoutMs) {
      const m = P.msg(type, this.room, payload);
      return new Promise((resolve, reject) => {
        if (this._closed) { reject(new Error('client fechado')); return; }
        const timer = setTimeout(() => {
          this._pending.delete(m.id);
          reject(new Error('timeout esperando resposta de ' + type));
        }, timeoutMs || this.opts.replyTimeout || REPLY_TIMEOUT);
        this._pending.set(m.id, { resolve, reject, timer });
        const raw = JSON.stringify(m);
        if (this._ws && this._welcomed && this._ws.readyState === 1) {
          this._ws.send(raw);
        } else if (type === P.TYPE.SET || type === P.TYPE.RESET) {
          this._outbox.push(raw);   // fila até o welcome (§4.3)
        } else {
          clearTimeout(timer);
          this._pending.delete(m.id);
          reject(new Error('não conectado'));
        }
      });
    }
  }

  return AlSimClient;
});
