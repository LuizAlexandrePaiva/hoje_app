// /api/cambio: a cotação do dólar para o app. Busca nas fontes públicas, na
// ordem de app/js/core/rates.js, e devolve a primeira que responder:
//   200 { rate: 5.4321, at: "<ISO de quando é o preço>", source: "awesomeapi" }
//   502 { error: "unavailable" } quando nenhuma respondeu
// Sem estado e sem dado de ninguém: só repassa um número público.
//
// A AwesomeAPI (a única que acompanha o pregão) recusa chamadas sem chave vindas
// de servidores de nuvem, que dividem o mesmo endereço (HTTP 429, "QuotaExceeded").
// Com a variável AWESOMEAPI_KEY no Netlify (chave gratuita do site deles), a
// função manda a chave e passa a receber a cotação do pregão. Sem ela, responde
// com o Banco Central e o app tenta a AwesomeAPI direto do aparelho.

import { rateSources, firstRate } from '../../app/js/core/rates.js';
import { RATE_SCALE } from '../../app/js/core/fx.js';

const SOURCE_TIMEOUT_MS = 3000;
/** Depois disto não começa outra fonte: a função tem de responder antes do limite do servidor. */
const TOTAL_BUDGET_MS = 8000;

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
});

export async function handleCambio(req, { fetch: doFetch = fetch, now = () => new Date(), awesomeKey = '' } = {}) {
  if (req.method !== 'GET') return json(405, { error: 'method' }, { allow: 'GET' });
  const started = now();
  const errors = [];
  const load = async (source) => {
    if (now().getTime() - started.getTime() > TOTAL_BUDGET_MS) throw new Error('sem tempo');
    const headers = { accept: 'application/json' };
    // a chave só vai para o endereço fixo da própria AwesomeAPI
    if (awesomeKey && source.name === 'awesomeapi') headers['x-api-key'] = awesomeKey;
    const res = await doFetch(source.url, { headers, signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
  const got = await firstRate(rateSources(started), load, started, errors);
  if (!got) {
    console.warn('cambio: nenhuma fonte respondeu', errors.join(' | '));
    return json(502, { error: 'unavailable' });
  }
  if (errors.length) console.warn('cambio: fontes que falharam', errors.join(' | '));
  return json(200, { rate: got.rate / RATE_SCALE, at: got.at, source: got.source }, {
    // o navegador nunca guarda; a rede do Netlify repete a resposta por um minuto,
    // o que poupa as fontes se o app pedir várias vezes seguidas
    'netlify-cdn-cache-control': 'public, max-age=60',
  });
}
