// Fontes da cotação do dólar (reais por dólar). Só o que é puro: os endereços
// e a leitura de cada resposta. Quem faz a requisição é a função /api/cambio
// (netlify/lib/cambio-core.mjs) e, se ela falhar, o próprio app (data/rates.js).
//
// Todas são públicas e não pedem chave. Vale o preço de compra (quanto se
// recebe em reais por um dólar), que é o que o app precisa para dizer quanto
// valem os dólares guardados. A última reserva (Frankfurter) só publica o de
// venda do Banco Central, R$ 0,0006 acima.

import { rateFromNumber, validRate } from './fx.js';

const pad = (n) => String(n).padStart(2, '0');

/** Data no fuso de Brasília (sem horário de verão desde 2019), deslocada em `days`. */
function brDate(now, days = 0) {
  const d = new Date(now.getTime() - 3 * 3600 * 1000 + days * 86400 * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}

/** MM-DD-AAAA, como a API do Banco Central pede. */
const bcbDate = ({ y, m, d }) => `${pad(m)}-${pad(d)}-${y}`;

const isoOrNull = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/** AwesomeAPI: dólar comercial durante o pregão. { USDBRL: { bid: "5.4321", timestamp: "1765130000" } } */
export function parseAwesome(json) {
  const q = json?.USDBRL;
  const rate = rateFromNumber(q?.bid);
  if (!rate) return null;
  return { rate, at: isoOrNull(Number(q.timestamp) * 1000) };
}

/**
 * Banco Central, PTAX (Olinda): os boletins mais recentes, do mais novo para o
 * mais antigo (abertura, intermediários e fechamento, só em dia útil).
 * { value: [{ cotacaoCompra: 5.4321, dataHoraCotacao: "2026-12-07 13:08:17.76", tipoBoletim: "Fechamento" }] }
 * Vale o fechamento do dia mais recente, quando já saiu: é a PTAX oficial, e nem
 * sempre é a última linha (já houve boletim intermediário carimbado depois dele).
 * Antes do fechamento, vale o boletim mais novo. A hora vem no fuso de Brasília,
 * sem indicação de fuso.
 */
export function parsePtax(json) {
  const rows = (Array.isArray(json?.value) ? json.value : []).filter((r) => rateFromNumber(r?.cotacaoCompra));
  if (!rows.length) return null;
  const when = (r) => String(r.dataHoraCotacao || '');
  const day = when(rows[0]).slice(0, 10);
  const row = rows.find((r) => when(r).startsWith(day) && String(r.tipoBoletim || '').startsWith('Fechamento')) || rows[0];
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(when(row));
  return { rate: rateFromNumber(row.cotacaoCompra), at: m ? isoOrNull(Date.parse(`${m[1]}T${m[2]}-03:00`)) : null };
}

/**
 * Banco Central, séries temporais (SGS 10813, dólar compra): o fechamento do
 * último dia útil. [{ data: "07/12/2026", valor: "5.4321" }] (o mais recente por último).
 */
export function parseSgs(json) {
  const row = Array.isArray(json) ? json[json.length - 1] : null;
  const rate = rateFromNumber(row?.valor);
  if (!rate) return null;
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(row.data || ''));
  // o fechamento sai pouco depois das 13h de Brasília
  return { rate, at: m ? isoOrNull(Date.parse(`${m[3]}-${m[2]}-${m[1]}T13:10:00-03:00`)) : null };
}

/**
 * Frankfurter com os dados do Banco Central: o fechamento da PTAX (venda) servido
 * por outra infraestrutura. { date: "2026-12-07", base: "USD", quote: "BRL", rate: 5.6706 }
 */
export function parseFrankfurter(json) {
  if (json?.base !== 'USD' || json?.quote !== 'BRL') return null;
  const rate = rateFromNumber(json?.rate);
  if (!rate) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(json.date || ''));
  return { rate, at: m ? isoOrNull(Date.parse(`${m[0]}T13:10:00-03:00`)) : null };
}

/**
 * As fontes, na ordem de preferência: primeiro a que acompanha o pregão,
 * depois as oficiais do Banco Central, por fim a mesma PTAX servida por terceiros.
 * `browser`: dá para chamar direto do navegador (a resposta libera outras origens).
 */
export function rateSources(now = new Date()) {
  const from = bcbDate(brDate(now, -10));
  const to = bcbDate(brDate(now, 1));
  return [
    { name: 'awesomeapi', label: 'AwesomeAPI', browser: true, parse: parseAwesome,
      url: 'https://economia.awesomeapi.com.br/json/last/USD-BRL' },
    { name: 'bcb-ptax', label: 'Banco Central (PTAX)', browser: true, parse: parsePtax,
      url: 'https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/'
        + 'CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)'
        + `?@moeda='USD'&@dataInicial='${from}'&@dataFinalCotacao='${to}'&$top=5&$orderby=dataHoraCotacao%20desc&$format=json` },
    { name: 'bcb-sgs', label: 'Banco Central', browser: true, parse: parseSgs,
      url: 'https://api.bcb.gov.br/dados/serie/bcdata.sgs.10813/dados/ultimos/1?formato=json' },
    { name: 'frankfurter', label: 'Banco Central, via Frankfurter', browser: true, parse: parseFrankfurter,
      url: 'https://api.frankfurter.dev/v2/rate/USD/BRL?providers=BCB' },
  ];
}

/** Nome da fonte para mostrar em Ajustes. */
export function sourceLabel(name) {
  if (name === 'manual') return 'digitada por você';
  return rateSources().find((s) => s.name === name)?.label || 'automática';
}

/**
 * Cotação mais velha que isto faz o app tentar as outras fontes antes de aceitar.
 * O Banco Central fica sem boletim no fim de semana e nos feriados (no Carnaval,
 * pouco mais de 5 dias): uma semana cobre a maior pausa do ano.
 */
export const STALE_MS = 7 * 24 * 3600 * 1000;

/**
 * Lê a resposta de uma fonte: { rate, at, source } ou null. Hora ausente,
 * inválida ou no futuro vira a hora da busca.
 */
export function readRate(source, json, now = new Date()) {
  let got = null;
  try { got = source.parse(json); } catch { got = null; }
  if (!got || !validRate(got.rate)) return null;
  const t = got.at ? Date.parse(got.at) : NaN;
  // hora plausível: de 2020 para cá e não mais que 5 minutos à frente do relógio
  const plausible = Number.isFinite(t) && t >= Date.UTC(2020, 0, 1) && t <= now.getTime() + 5 * 60 * 1000;
  const at = plausible ? new Date(Math.min(t, now.getTime())).toISOString() : now.toISOString();
  return { rate: got.rate, at, source: source.name };
}

/**
 * Percorre as fontes em ordem com `load(source)` (que devolve o JSON ou lança) e
 * fica com a primeira cotação recente. Se a primeira que respondeu estiver velha
 * (fonte fora do ar servindo dado antigo), segue adiante e fica com a mais nova.
 * Devolve { rate, at, source } ou null; `errors` recebe o motivo de cada falha.
 */
export async function firstRate(sources, load, now = new Date(), errors = []) {
  let best = null;
  for (const source of sources) {
    let got = null;
    try {
      got = readRate(source, await load(source), now);
      if (!got) errors.push(`${source.name}: resposta sem cotação`);
    } catch (e) {
      errors.push(`${source.name}: ${e?.message || e}`);
    }
    if (!got) continue;
    if (!best || Date.parse(got.at) > Date.parse(best.at)) best = got;
    if (now.getTime() - Date.parse(best.at) <= STALE_MS) break;
  }
  return best;
}
