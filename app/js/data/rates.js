// Cotação do dólar sempre atual: busca ao abrir o app, quando ele volta para a
// frente, quando a internet volta e a cada poucos minutos enquanto está aberto.
// Só trabalha quando existe conta em dólar.
//
// Caminho: a função /api/cambio do próprio site; se ela não trouxer a cotação
// do pregão (ou falhar), o app pergunta direto às fontes públicas que aceitam
// chamada do navegador. A última cotação fica guardada no aparelho (state.fx),
// então o app abre e calcula mesmo sem internet.

import * as store from './store.js';
import { hasUSD, rateFromNumber, validRate } from '../core/fx.js';
import { rateSources, firstRate } from '../core/rates.js';

const API = '/api/cambio';
const EVERY_MS = 5 * 60 * 1000; // com o app aberto
const MIN_GAP_MS = 60 * 1000; // nunca mais de uma busca por minuto, fora "Atualizar agora"
const TIMEOUT_MS = 8000;
/** A fonte que acompanha o pregão: as outras são o fechamento do dia. */
const LIVE = 'awesomeapi';

let status = { state: 'idle', triedAt: null, error: null }; // idle | loading | ok | error
let inFlight = null;
let lastTry = 0;
const listeners = new Set();

export function getStatus() {
  return status;
}

/** Avisa quando uma busca começa ou termina (a tela de Ajustes mostra o estado). */
export function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function setStatus(next) {
  status = { ...status, ...next };
  listeners.forEach((fn) => fn(status));
}

async function getJSON(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    // sem cabeçalhos próprios: assim a chamada direta às fontes não precisa de consulta prévia (CORS)
    const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** A cotação pela função do site: { rate, at, source } ou null. */
async function fromServer(now) {
  try {
    const data = await getJSON(API);
    const rate = rateFromNumber(data?.rate);
    const t = Date.parse(data?.at);
    if (!rate || !Number.isFinite(t)) return null;
    return { rate, at: new Date(Math.min(t, now.getTime())).toISOString(), source: String(data.source || 'auto') };
  } catch {
    return null;
  }
}

/** Direto das fontes, do navegador: só as que liberam outras origens. */
function fromSources(now, names) {
  const sources = rateSources(now).filter((s) => s.browser && (!names || names.includes(s.name)));
  return firstRate(sources, (s) => getJSON(s.url), now);
}

async function fetchRate() {
  const now = new Date();
  const server = await fromServer(now);
  if (server?.source === LIVE) return server;
  // a função não trouxe a cotação do pregão: tenta a fonte direto, daqui
  const live = await fromSources(now, [LIVE]);
  // a direta só vale se não for mais velha que a da função (fonte fora do ar servindo dado antigo)
  if (live && (!server || Date.parse(live.at) >= Date.parse(server.at))) return live;
  return server || live || fromSources(now, null);
}

/**
 * Busca a cotação e guarda. Sem `force`, só quando há conta em dólar e a
 * última tentativa foi há mais de um minuto. Devolve a cotação guardada
 * ({ rate, at, fetchedAt, source }) ou null se não deu.
 */
export function refresh({ force = false } = {}) {
  if (inFlight) return inFlight;
  if (!force && (!hasUSD(store.getState()) || Date.now() - lastTry < MIN_GAP_MS)) return Promise.resolve(null);
  lastTry = Date.now();
  setStatus({ state: 'loading', error: null });
  inFlight = (async () => {
    let saved = null;
    try {
      const got = await fetchRate();
      if (got && validRate(got.rate)) saved = store.setFx({ ...got, fetchedAt: new Date().toISOString() });
    } catch { /* tratado abaixo como falha */ }
    const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    setStatus(saved
      ? { state: 'ok', triedAt: saved.fetchedAt, error: null }
      : { state: 'error', triedAt: new Date().toISOString(), error: offline ? 'offline' : 'unavailable' });
    return saved;
  })().finally(() => { inFlight = null; });
  return inFlight;
}

/** Cotação digitada: vale até a próxima busca automática que der certo. */
export function setManual(rate) {
  const now = new Date().toISOString();
  return store.setFx({ rate, at: now, fetchedAt: now, source: 'manual' });
}

/** Liga a atualização automática. Chame uma vez, depois de store.load(). */
export function init() {
  // a internet voltou: tenta já, sem esperar o intervalo mínimo (a última tentativa falhou por falta dela)
  window.addEventListener('online', () => { if (hasUSD(store.getState())) refresh({ force: true }); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, EVERY_MS);
  // conta em dólar que chega depois (cadastro, backup do arquivo ou da nuvem): busca na hora.
  // A cotação que vem num backup pode ter dias, porque guardar a cotação não envia o backup.
  store.subscribe(() => {
    const fx = store.getState().fx;
    if (!fx || Date.now() - Date.parse(fx.fetchedAt) > EVERY_MS) refresh();
  });
  refresh();
}
