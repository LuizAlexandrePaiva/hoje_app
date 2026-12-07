import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rateSources, parseAwesome, parsePtax, parseSgs, parseFrankfurter, readRate, firstRate, sourceLabel, STALE_MS } from '../app/js/core/rates.js';
import { handleCambio } from '../netlify/lib/cambio-core.mjs';

// Respostas no formato de cada fonte, com valores inventados.
const NOW = new Date('2026-12-07T19:00:00.000Z'); // 16h em Brasília
const awesome = (bid = '5.4321', ts = '1796670000') => ({ USDBRL: { code: 'USD', codein: 'BRL', bid, ask: '5.4330', timestamp: ts, create_date: '2026-12-07 15:20:00' } });
const ptax = (compra = 5.4012, quando = '2026-12-07 13:08:17.76025') => ({ value: [{ paridadeCompra: 1, paridadeVenda: 1, cotacaoCompra: compra, cotacaoVenda: compra + 0.0006, dataHoraCotacao: quando, tipoBoletim: 'Fechamento' }] });
const sgs = (valor = '5.4012', data = '07/12/2026') => [{ data, valor }];
const frank = (rate = 5.4018, date = '2026-12-07') => ({ date, base: 'USD', quote: 'BRL', rate });

test('cada fonte: leitura do preço de compra e da hora', () => {
  assert.deepEqual(parseAwesome(awesome()), { rate: 54321, at: new Date(1796670000 * 1000).toISOString() });
  assert.deepEqual(parsePtax(ptax()), { rate: 54012, at: '2026-12-07T16:08:17.000Z' }); // 13h08 de Brasília
  assert.deepEqual(parseSgs(sgs()), { rate: 54012, at: '2026-12-07T16:10:00.000Z' });
  assert.deepEqual(parseSgs([{ data: '04/12/2026', valor: '5.30' }, { data: '07/12/2026', valor: '5.40' }]).rate, 54000); // o mais recente vem por último
  assert.deepEqual(parseFrankfurter(frank()), { rate: 54018, at: '2026-12-07T16:10:00.000Z' });
});

test('PTAX: vale o fechamento do dia mais recente, mesmo que não seja a última linha', () => {
  const row = (compra, quando, tipo) => ({ cotacaoCompra: compra, cotacaoVenda: compra + 0.0006, dataHoraCotacao: quando, tipoBoletim: tipo });
  // um intermediário carimbado depois do fechamento não toma o lugar dele
  assert.deepEqual(parsePtax({ value: [
    row(5.41, '2026-12-07 14:01:59.1', 'Intermediário'), row(5.4012, '2026-12-07 13:08:53.2', 'Fechamento'), row(5.39, '2026-12-07 12:07:45.1', 'Intermediário'),
  ] }), { rate: 54012, at: '2026-12-07T16:08:53.000Z' });
  // antes do fechamento, o boletim mais novo; o fechamento de ontem não conta
  assert.deepEqual(parsePtax({ value: [
    row(5.43, '2026-12-08 11:06:05.2', 'Intermediário'), row(5.42, '2026-12-08 10:12:29.0', 'Abertura'), row(5.4012, '2026-12-07 13:08:17.7', 'Fechamento'),
  ] }), { rate: 54300, at: '2026-12-08T14:06:05.000Z' });
  // linha sem número é ignorada
  assert.equal(parsePtax({ value: [row(null, '2026-12-08 11:06:05.2', 'Intermediário'), row(5.42, '2026-12-08 10:12:29.0', 'Abertura')] }).rate, 54200);
});

test('resposta fora do formato, vazia ou com número absurdo não vira cotação', () => {
  for (const bad of [null, {}, { USDBRL: {} }, { USDBRL: { bid: 'abc' } }, { USDBRL: { bid: '0.18' } }, { BRLUSD: { bid: '5.4' } }]) assert.equal(parseAwesome(bad), null);
  for (const bad of [null, {}, { value: [] }, { value: [{ cotacaoCompra: null }] }, { value: [{ cotacaoCompra: 540 }] }]) assert.equal(parsePtax(bad), null);
  for (const bad of [null, [], [{}], [{ valor: '' }], { valor: '5.4' }]) assert.equal(parseSgs(bad), null);
  for (const bad of [null, {}, { base: 'EUR', quote: 'BRL', rate: 6 }, { base: 'USD', quote: 'BRL' }, { base: 'USD', quote: 'BRL', rate: 540 }]) assert.equal(parseFrankfurter(bad), null);
});

test('endereços: PTAX pede um período em datas de Brasília, de 10 dias atrás até amanhã', () => {
  const src = rateSources(NOW);
  assert.deepEqual(src.map((s) => s.name), ['awesomeapi', 'bcb-ptax', 'bcb-sgs', 'frankfurter']);
  const url = src[1].url;
  assert.ok(url.includes("@dataInicial='11-27-2026'") && url.includes("@dataFinalCotacao='12-08-2026'"), url);
  // 23h de domingo em Brasília já é segunda em UTC: a data continua a de Brasília
  const late = rateSources(new Date('2026-12-07T02:30:00.000Z'))[1].url;
  assert.ok(late.includes("@dataFinalCotacao='12-07-2026'"), late);
  for (const s of src) assert.ok(s.url.startsWith('https://'));
  assert.equal(sourceLabel('manual'), 'digitada por você');
  assert.equal(sourceLabel('bcb-ptax'), 'Banco Central (PTAX)');
  assert.equal(sourceLabel('outra'), 'automática');
});

test('readRate: hora ausente ou no futuro vira a hora da busca', () => {
  const [a] = rateSources(NOW);
  assert.deepEqual(readRate(a, awesome('5.50', '1796670000'), NOW), { rate: 55000, at: new Date(1796670000 * 1000).toISOString(), source: 'awesomeapi' });
  assert.equal(readRate(a, awesome('5.50', ''), NOW).at, NOW.toISOString());
  assert.equal(readRate(a, awesome('5.50', String(NOW.getTime() / 1000 + 86400)), NOW).at, NOW.toISOString());
  assert.equal(readRate(a, { nada: 1 }, NOW), null);
  assert.equal(readRate({ name: 'x', parse: () => { throw new Error('quebrou'); } }, {}, NOW), null);
});

test('firstRate: a primeira fonte que responde vence; falha passa para a próxima', async () => {
  const src = rateSources(NOW);
  const ts = String(Math.floor(NOW.getTime() / 1000) - 120);
  const all = { awesomeapi: awesome('5.4321', ts), 'bcb-ptax': ptax(), 'bcb-sgs': sgs(), frankfurter: frank() };
  const calls = [];
  const loader = (answers) => async (s) => { calls.push(s.name); const a = answers[s.name]; if (a instanceof Error) throw a; return a; };
  assert.deepEqual(await firstRate(src, loader(all), NOW), { rate: 54321, at: new Date(Number(ts) * 1000).toISOString(), source: 'awesomeapi' });
  assert.deepEqual(calls, ['awesomeapi']);
  calls.length = 0;
  const errors = [];
  const got = await firstRate(src, loader({ ...all, awesomeapi: new Error('HTTP 429'), 'bcb-ptax': { value: [] } }), NOW, errors);
  assert.deepEqual([got.rate, got.source], [54012, 'bcb-sgs']);
  assert.deepEqual(calls, ['awesomeapi', 'bcb-ptax', 'bcb-sgs']);
  assert.deepEqual(errors, ['awesomeapi: HTTP 429', 'bcb-ptax: resposta sem cotação']);
  assert.equal(await firstRate(src, loader({ awesomeapi: new Error('x'), 'bcb-ptax': new Error('x'), 'bcb-sgs': new Error('x'), frankfurter: new Error('x') }), NOW), null);
});

test('firstRate: fonte servindo dado velho não vence uma mais nova', async () => {
  const src = rateSources(NOW);
  const old = String(Math.floor((NOW.getTime() - STALE_MS - 3600 * 1000) / 1000));
  const got = await firstRate(src, async (s) => ({ awesomeapi: awesome('5.00', old), 'bcb-ptax': ptax() })[s.name], NOW);
  assert.deepEqual([got.rate, got.source], [54012, 'bcb-ptax']);
  // Carnaval: o Banco Central passa 5 dias sem boletim e continua valendo, sem ir adiante
  const calls = [];
  const carnival = await firstRate(src.slice(1), async (s) => { calls.push(s.name); return ptax(5.4012, '2026-12-02 13:04:00.0'); }, NOW);
  assert.deepEqual([carnival.source, calls], ['bcb-ptax', ['bcb-ptax']]);
  // só a velha respondeu: melhor ela do que nenhuma
  const only = await firstRate(src, async (s) => { if (s.name !== 'awesomeapi') throw new Error('fora'); return awesome('5.00', old); }, NOW);
  assert.deepEqual([only.rate, only.source], [50000, 'awesomeapi']);
});

const fakeFetch = (answers, seen = []) => async (url, opts) => {
  seen.push({ url: String(url), opts });
  const host = new URL(url).host;
  const a = answers[host];
  if (a === undefined) throw new Error('rede');
  if (typeof a === 'number') return new Response('', { status: a });
  return new Response(JSON.stringify(a), { status: 200, headers: { 'content-type': 'application/json' } });
};
const get = (method = 'GET') => new Request('https://hoje.test/api/cambio', { method });

test('/api/cambio: devolve a cotação da primeira fonte, sem cache no navegador', async () => {
  const ts = String(Math.floor(NOW.getTime() / 1000) - 60);
  const seen = [];
  const res = await handleCambio(get(), { fetch: fakeFetch({ 'economia.awesomeapi.com.br': awesome('5.4321', ts) }, seen), now: () => NOW });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { rate: 5.4321, at: new Date(Number(ts) * 1000).toISOString(), source: 'awesomeapi' });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('netlify-cdn-cache-control'), 'public, max-age=60');
  assert.equal(seen.length, 1);
  // nada que identifique o app ou a pessoa vai para a fonte
  assert.deepEqual(Object.keys(seen[0].opts.headers), ['accept']);
});

test('/api/cambio: cai para o Banco Central quando a primeira fonte recusa', async () => {
  const res = await handleCambio(get(), { fetch: fakeFetch({ 'economia.awesomeapi.com.br': 429, 'olinda.bcb.gov.br': ptax() }), now: () => NOW });
  assert.deepEqual(await res.json(), { rate: 5.4012, at: '2026-12-07T16:08:17.000Z', source: 'bcb-ptax' });
});

test('/api/cambio: a chave da AwesomeAPI, quando existe, vai só para ela', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const seen = [];
    await handleCambio(get(), { fetch: fakeFetch({ 'economia.awesomeapi.com.br': 429, 'olinda.bcb.gov.br': ptax() }, seen), now: () => NOW, awesomeKey: 'chave-de-teste' });
    assert.deepEqual(seen.map((c) => [new URL(c.url).host, c.opts.headers['x-api-key']]), [
      ['economia.awesomeapi.com.br', 'chave-de-teste'],
      ['olinda.bcb.gov.br', undefined],
    ]);
  } finally { console.warn = warn; }
});

test('/api/cambio: 502 quando nenhuma fonte responde; só aceita GET', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const res = await handleCambio(get(), { fetch: fakeFetch({}), now: () => NOW });
    assert.equal(res.status, 502);
    assert.deepEqual(await res.json(), { error: 'unavailable' });
    assert.equal(res.headers.get('netlify-cdn-cache-control'), null); // falha não fica guardada na rede
  } finally { console.warn = warn; }
  assert.equal((await handleCambio(get('POST'), { fetch: fakeFetch({}) })).status, 405);
});
