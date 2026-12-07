import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { scenario, TODAY } from './fixtures.js';
import { NO_RATE } from '../app/js/core/fx.js';
import { occurrenceByKey } from '../app/js/core/schedule.js';

// localStorage mínimo para a store rodar no Node
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const store = await import('../app/js/data/store.js');

const RATE = 55000; // R$ 5,50 por dólar (inventada)
const FX = { rate: RATE, at: '2026-10-26T15:00:00.000Z', fetchedAt: '2026-10-26T15:00:00.000Z', source: 'teste' };
const bal = (id) => store.getAccount(id).balance;

function seed({ fx = FX } = {}) {
  const s = scenario();
  s.fx = fx;
  s.accounts.push({ id: 'ext', name: 'Conta no Exterior', kind: 'spending', balance: 40000, currency: 'USD' });
  s.incomes.push({ id: 'freela', name: 'Cliente de Fora', amount: 30000, accountId: 'ext', rule: { type: 'fixedDay', day: 15 }, exceptions: {}, since: TODAY });
  s.expenses.push({ id: 'assin', name: 'Assinatura', amount: 2000, accountId: 'ext', day: 5, exceptions: {}, since: TODAY });
  mem.clear();
  mem.set('hoje:v1', JSON.stringify(s));
  store.load();
}

beforeEach(() => seed());

test('gasto e receita em dólar: valor digitado em dólar, lançamento guardado em reais', () => {
  const g = store.addSpend(1000, 'Livro', 'ext');
  assert.deepEqual([g.amount, g.usd, bal('ext')], [5500, { from: 1000 }, 39000]);
  const r = store.addIncome(30000, 'Freela', 'ext');
  assert.deepEqual([r.amount, r.usd, bal('ext')], [165000, { to: 30000 }, 69000]);
  store.deleteTransaction(g.id);
  store.deleteTransaction(r.id);
  assert.equal(bal('ext'), 40000);
  // em conta em reais nada muda
  const n = store.addSpend(1000, 'Café');
  assert.deepEqual([n.amount, n.usd], [1000, undefined]);
});

test('o valor em reais do lançamento não muda quando a cotação muda depois', () => {
  const g = store.addSpend(1000, 'Livro', 'ext');
  store.setFx({ ...FX, rate: 60000, fetchedAt: '2026-10-27T15:00:00.000Z' });
  assert.equal(store.getState().transactions.find((t) => t.id === g.id).amount, 5500);
  assert.equal(store.addSpend(1000, 'Outro', 'ext').amount, 6000);
});

test('transferência entre moedas: os dois valores ficam registrados', () => {
  const t = store.transfer('ext', 'cc', 10000, 'Câmbio', 54000); // saíram US$ 100, chegaram R$ 540
  assert.deepEqual([t.amount, t.usd, bal('ext'), bal('cc')], [54000, { from: 10000 }, 30000, 6400 + 54000]);
  const back = store.transfer('cc', 'ext', 11000, '', 1990); // saíram R$ 110, chegaram US$ 19,90
  assert.deepEqual([back.amount, back.usd, bal('ext'), bal('cc')], [11000, { to: 1990 }, 31990, 6400 + 54000 - 11000]);
  // sem informar o que chegou, vale a cotação
  const auto = store.transfer('ext', 'cc', 2000);
  assert.deepEqual([auto.amount, auto.usd], [11000, { from: 2000 }]);
  // entre contas em reais, como sempre
  const same = store.transfer('cdb', 'cc', 5000);
  assert.deepEqual([same.amount, same.usd], [5000, undefined]);
});

test('ajuste de saldo em conta em dólar: o saldo novo é em dólar', () => {
  const t = store.adjustBalance('ext', 45000);
  assert.deepEqual([t.amount, t.usd, bal('ext')], [27500, { to: 5000 }, 45000]);
  const down = store.adjustBalance('ext', 44000);
  assert.deepEqual([down.amount, down.usd, bal('ext')], [-5500, { to: -1000 }, 44000]);
  assert.equal(store.adjustBalance('ext', 44000), null);
});

test('confirmar receita e despesa de conta em dólar: valor em dólar, registro em reais', () => {
  const inc = occurrenceByKey(store.getState(), 'income:freela:2026-11');
  assert.deepEqual([inc.amount, inc.usd], [165000, 30000]);
  const t = store.confirmOccurrence(inc, { amount: 31000, date: TODAY }); // vieram US$ 310
  assert.deepEqual([t.amount, t.usd, bal('ext')], [170500, { to: 31000 }, 71000]);
  assert.equal(store.getState().settled['income:freela:2026-11'].amount, 170500);
  const exp = occurrenceByKey(store.getState(), 'expense:assin:2026-11');
  const p = store.confirmOccurrence(exp, { amount: 2000, date: TODAY });
  assert.deepEqual([p.amount, p.usd, bal('ext')], [11000, { from: 2000 }, 69000]);
});

test('aporte e poupança saindo de conta em dólar: valor em reais, sai o equivalente em dólar', () => {
  const s = store.getState();
  const event = { key: 'contribution:ap1', kind: 'contribution', name: 'Aporte: Viagem de Férias', accountId: 'ext', toAccountId: 'fundo' };
  const c = store.confirmOccurrence(event, { amount: 110000, date: TODAY }); // R$ 1.100 = US$ 200
  assert.deepEqual([c.amount, c.usd, bal('ext'), bal('fundo')], [110000, { from: 20000 }, 20000, 390000 + 110000]);
  const r = store.addIncome(30000, 'Freela', 'ext'); // entram US$ 300 = R$ 1.650
  const p = store.saveFromIncome(r.id, 16500, 'fundo'); // guarda R$ 165 = US$ 30
  assert.deepEqual([p.amount, p.usd, p.savingOf, bal('ext')], [16500, { from: 3000 }, r.id, 20000 + 30000 - 3000]);
  assert.equal(s.accounts.find((a) => a.id === 'fundo').balance, 390000 + 110000 + 16500);
});

test('sem cotação, lançamento em conta em dólar é recusado e nada muda', () => {
  seed({ fx: null });
  assert.throws(() => store.addSpend(1000, 'Livro', 'ext'), { message: NO_RATE });
  assert.throws(() => store.addIncome(1000, '', 'ext'), { message: NO_RATE });
  assert.throws(() => store.adjustBalance('ext', 1), { message: NO_RATE });
  assert.throws(() => store.transfer('ext', 'cc', 1000), { message: NO_RATE });
  assert.equal(bal('ext'), 40000);
  assert.equal(store.getState().transactions.length, 0);
  // troca com os dois valores informados não depende da cotação
  const t = store.transfer('ext', 'cc', 10000, '', 54000);
  assert.deepEqual([t.amount, bal('ext')], [54000, 30000]);
  // contas em reais seguem funcionando
  assert.equal(store.addSpend(500, 'Café').amount, 500);
});

test('moeda da conta: escolhida ao criar, só em conta de gasto, e não muda depois', () => {
  const nova = store.upsert('accounts', { name: 'Corretora', kind: 'spending', balance: 5000, currency: 'USD' });
  assert.equal(store.getAccount(nova.id).currency, 'USD');
  // editar o nome mantém a moeda, mesmo sem mandar o campo
  store.upsert('accounts', { id: nova.id, name: 'Corretora X', kind: 'spending' });
  assert.equal(store.getAccount(nova.id).currency, 'USD');
  // conta em dólar não vira conta de meta nem conta em reais
  store.upsert('accounts', { id: nova.id, name: 'Corretora X', kind: 'goal', currency: undefined });
  assert.deepEqual([store.getAccount(nova.id).kind, store.getAccount(nova.id).currency], ['spending', 'USD']);
  // conta em reais não vira conta em dólar
  store.upsert('accounts', { id: 'cc', name: 'Conta Corrente', kind: 'spending', currency: 'USD' });
  assert.equal(store.getAccount('cc').currency, undefined);
  // conta de meta nova não pode ser em dólar
  const meta = store.upsert('accounts', { name: 'Reserva', kind: 'goal', balance: 0, currency: 'USD' });
  assert.equal(store.getAccount(meta.id).currency, undefined);
});

test('cartão de crédito não sai de conta em dólar', () => {
  assert.throws(() => store.upsert('expenses', { name: 'Cartão', amount: 1000, accountId: 'ext', day: 10, isCard: true }), /conta em dólar/);
  assert.equal(store.getState().expenses.some((e) => e.name === 'Cartão'), false);
  assert.ok(store.upsert('expenses', { name: 'Cartão', amount: 1000, accountId: 'cc', day: 10, isCard: true }).id);
});

test('cotação: guardar não marca mudança de dados; backup traz a cotação e fica a mais recente', () => {
  let commits = 0;
  let fxCalls = [];
  const off = store.subscribe(() => { commits++; });
  const offFx = store.subscribeFx((fx, changed) => fxCalls.push([fx.rate, changed]));
  store.setFx({ ...FX, rate: 56000, fetchedAt: '2026-10-27T10:00:00.000Z' });
  store.setFx({ ...FX, rate: 56000, fetchedAt: '2026-10-27T10:05:00.000Z' });
  assert.equal(commits, 0); // quem observa os dados (backup na nuvem) não é avisado
  assert.deepEqual(fxCalls, [[56000, true], [56000, false]]);
  assert.equal(JSON.parse(mem.get('hoje:v1')).fx.rate, 56000); // mas fica salva no aparelho
  assert.equal(store.setFx({ rate: 5.6 }), null);
  assert.equal(store.getState().fx.rate, 56000);
  // backup com cotação mais antiga: a deste aparelho fica
  const remote = JSON.parse(store.exportJSON());
  remote.fx = { ...FX, rate: 50000, fetchedAt: '2026-10-20T10:00:00.000Z' };
  store.replaceState(remote);
  assert.equal(store.getState().fx.rate, 56000);
  // backup com cotação mais nova: vale a do backup
  remote.fx = { ...FX, rate: 58000, fetchedAt: '2026-10-28T10:00:00.000Z' };
  store.replaceState(remote);
  assert.equal(store.getState().fx.rate, 58000);
  off(); offFx();
});

test('backup: moeda inválida e `usd` malformado são descartados; os válidos ficam', () => {
  const data = JSON.parse(store.exportJSON());
  data.accounts.push({ id: 'x', name: 'X', kind: 'spending', balance: 1, currency: 'EUR' });
  data.transactions.push({ id: 't1', type: 'spend', date: TODAY, amount: 100, from: 'ext', usd: { from: '10' } });
  data.transactions.push({ id: 't2', type: 'spend', date: TODAY, amount: 5500, from: 'ext', usd: { from: 1000 } });
  data.fx = { rate: 'abc' };
  store.importJSON(JSON.stringify(data));
  assert.equal(store.getAccount('x').currency, undefined);
  assert.equal(store.getAccount('ext').currency, 'USD');
  assert.equal(store.getState().transactions.find((t) => t.id === 't1').usd, undefined);
  assert.deepEqual(store.getState().transactions.find((t) => t.id === 't2').usd, { from: 1000 });
  assert.equal(store.getState().fx.rate, RATE); // cotação inválida do arquivo: fica a do aparelho
});

test('backup: conta em dólar marcada como de meta volta a ser de gasto, sem perder a moeda', () => {
  const data = JSON.parse(store.exportJSON());
  data.accounts.find((a) => a.id === 'ext').kind = 'goal';
  store.importJSON(JSON.stringify(data));
  assert.deepEqual([store.getAccount('ext').kind, store.getAccount('ext').currency, bal('ext')], ['spending', 'USD', 40000]);
});

test('lançamento em dólar guarda a cotação usada; a inválida de um backup é descartada', () => {
  const g = store.addSpend(300, 'Café', 'ext');
  assert.equal(g.usdRate, RATE);
  // troca com outro valor que chegou: a cotação da troca não é a guardada
  assert.equal(store.transfer('ext', 'cc', 10000, '', 54000).usdRate, undefined);
  const data = JSON.parse(store.exportJSON());
  data.transactions.push({ id: 't3', type: 'spend', date: TODAY, amount: 5500, from: 'ext', usd: { from: 1000 }, usdRate: 'x' });
  data.transactions.push({ id: 't4', type: 'spend', date: TODAY, amount: 5500, from: 'cc', usdRate: RATE });
  store.importJSON(JSON.stringify(data));
  const tx = (id) => store.getState().transactions.find((t) => t.id === id);
  assert.deepEqual([tx(g.id).usdRate, tx('t3').usdRate, tx('t4').usdRate], [RATE, undefined, undefined]);
});

test('guardar a cotação não regrava o resto: o que outra aba lançou continua lá', () => {
  // outra aba do app gravou um gasto depois que esta carregou
  const other = JSON.parse(mem.get('hoje:v1'));
  other.transactions.push({ id: 'outra', type: 'spend', date: TODAY, amount: 1234, from: 'cc' });
  other.accounts.find((a) => a.id === 'cc').balance -= 1234;
  mem.set('hoje:v1', JSON.stringify(other));
  store.setFx({ ...FX, rate: 56000, fetchedAt: '2026-10-27T10:00:00.000Z' });
  const kept = JSON.parse(mem.get('hoje:v1'));
  assert.ok(kept.transactions.some((t) => t.id === 'outra'));
  assert.equal(kept.fx.rate, 56000);
});
