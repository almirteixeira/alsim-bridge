// protocolo.js — fonte única do contrato alsim-bridge (F0 do PLANO-bridge-api-client-side.md §3)
// Uso no browser: <script src="protocolo.js"></script> → window.AlSimProtocol
// Umo no Node:   const P = require('./protocolo.js')
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AlSimProtocol = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION = 1;

  const TYPE = {
    HELLO: 'hello',       // client/bridge → relay: { role: 'sim' | 'control' }
    WELCOME: 'welcome',   // relay → quem conectou: { peers }
    SET: 'set',           // control → sim: { path, value } ou { inputs: {...} }
    GET: 'get',           // control → sim: { path }
    STATE: 'state',       // sim → (relay → controls): { t, outputs, inputs?, meta? }
    ACK: 'ack',           // sim → control: { ok: true }
    STEP: 'step',         // control → sim (lockstep): { dt?, inputs } → resposta STATE
    RUN: 'run',           // control → sim: pré-simula { duration, inputs?, controller? } → STATE + samples
    RESET: 'reset',       // control → sim: {}
    ERROR: 'error'        // qualquer: { code, message }
  };

  const ERROR = {
    BAD_ENVELOPE: 'bad_envelope',
    BAD_VERSION: 'bad_version',
    BAD_PATH: 'bad_path',
    NO_SIM: 'no_sim',
    SIM_TAKEN: 'sim_taken',
    NO_PEER: 'no_peer'
  };

  // Caminhos aceitos por SET/GET (§3.2): inflag:<nome> | param:<blocoId>.<chave> | outflags | meta
  const PATH_RE = /^(inflag:[A-Za-z0-9_\-]+|param:[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+|outflags|meta)$/;

  let _seq = 0;
  function nextId() {
    _seq = (_seq + 1) % 1e9;
    return 'm' + Date.now().toString(36) + '-' + _seq;
  }

  // Monta o envelope comum: { v, id, type, room, payload }
  function msg(type, room, payload, id) {
    return {
      v: VERSION,
      id: id || nextId(),
      type: type,
      room: room || '',
      payload: payload || {}
    };
  }

  function isEnvelope(x) {
    return !!x && typeof x === 'object' &&
      x.v === VERSION &&
      typeof x.id === 'string' && x.id.length > 0 &&
      typeof x.type === 'string' &&
      typeof x.room === 'string';
  }

  function isPath(p) {
    return typeof p === 'string' && PATH_RE.test(p);
  }

  // Resposta carrega o mesmo id do pedido (correlação pedido↔resposta)
  function reply(req, type, payload) {
    return msg(type, req.room, payload, req.id);
  }

  function errorReply(req, code, message) {
    return reply(req, TYPE.ERROR, { code: code, message: message || code });
  }

  // Monta um STATE a partir dos outflags lidos no bridge
  function state(t, outputs, inputs, meta) {
    const p = { t: t, outputs: outputs || {} };
    if (inputs) p.inputs = inputs;
    if (meta) p.meta = meta;
    return p;
  }

  return {
    VERSION: VERSION,
    TYPE: TYPE,
    ERROR: ERROR,
    PATH_RE: PATH_RE,
    nextId: nextId,
    msg: msg,
    reply: reply,
    errorReply: errorReply,
    isEnvelope: isEnvelope,
    isPath: isPath,
    state: state
  };
});
