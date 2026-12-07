// Contas em dólar no cálculo: tudo o que o app decide é em reais. Cada teste
// compara o cenário com uma conta em dólar ao mesmo cenário com o valor já em
// reais: os números têm de ser os mesmos.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeDailyBudget, computeTomorrowBudget, withDelta } from '../app/js/core/budget.js';
import { expandOccurrences, openEvents, occurrenceByKey, pendingConfirmations } from '../app/js/core/schedule.js';
import { projectBalance } from '../app/js/core/projection.js';
import { coverageDays, suggestRefill, suggestSurplus } from '../app/js/core/refill.js';
import { suggestSaving, openSavings } from '../app/js/core/savings.js';
import { applyTransaction, revertTransaction } from '../app/js/data/ledger.js';
import { TODAY, scenario } from './fixtures.js';

const RATE = 55000; // R$ 5,50 por dólar (inventada)
const FX = { rate: RATE, at: '2026-10-26T15:00:00.000Z', fetchedAt: '2026-10-26T15:00:00.000Z', source: 'teste' };

/** O cenário de sempre mais uma conta de gasto: em dólar (US$ 400) ou o mesmo valor em reais (R$ 2.200). */
function withAccount(usd, rate = RATE) {
  const s = scenario();
  s.fx = rate ? { ...FX, rate } : null;
  s.accounts.push(usd
    ? { id: 'ext', name: 'Conta no Exterior', kind: 'spending', balance: 40000, currency: 'USD' }
    : { id: 'ext', name: 'Conta no Exterior', kind: 'spending', balance: 220000 });
  return s;
}

/** Uma receita mensal na conta nova: US$ 300 ou R$ 1.650, dia 15. */
function withIncome(usd) {
  const s = withAccount(usd);
  s.incomes.push({ id: 'freela', name: 'Cliente de Fora', amount: usd ? 30000 : 165000, accountId: 'ext',
    rule: { type: 'fixedDay', day: 15 }, exceptions: usd ? { '2026-12': 50000 } : { '2026-12': 275000 }, since: TODAY });
  return s;
}

const pick = (b) => [b.dailyBudget, b.remainingToday, b.spendableNow, b.spendableStart, b.limitingDay, b.untilLimit.incomes, b.untilLimit.outflows, b.shortfall];

test('saldo em dólar entra no limite convertido: US$ 400 a R$ 5,50 valem R$ 2.200', () => {
  const base = computeDailyBudget(scenario(), TODAY);
  const usd = computeDailyBudget(withAccount(true), TODAY);
  const brl = computeDailyBudget(withAccount(false), TODAY);
  assert.equal(base.dailyBudget, 16993); // critério de aceitação de sempre
  assert.deepEqual(pick(usd), pick(brl));
  assert.equal(usd.spendableNow, 237900 + 220000);
  // com mais saldo, o dia mais apertado deixa de ser a véspera do salário: a folga se espalha pelos 12 meses
  assert.deepEqual([usd.dailyBudget, usd.limitingDay], [21665, '2027-09-07']);
});

test('o limite acompanha a cotação; sem cotação, o dólar não conta', () => {
  assert.equal(computeDailyBudget(withAccount(true, 60000), TODAY).dailyBudget, 21728); // US$ 400 = R$ 2.400
  assert.equal(computeDailyBudget(withAccount(true, 50000), TODAY).dailyBudget, 21512); // US$ 400 = R$ 2.000
  assert.equal(computeDailyBudget(withAccount(true, 0), TODAY).dailyBudget, 16993);
});

test('receita em dólar: prevista em reais pela cotação de agora, com o valor em dólar junto', () => {
  const s = withIncome(true);
  const occ = expandOccurrences(s, '2026-11-01', '2026-12-31').filter((e) => e.sourceId === 'freela');
  assert.deepEqual(occ.map((e) => [e.date, e.amount, e.usd]), [['2026-11-15', 165000, 30000], ['2026-12-15', 275000, 50000]]);
  // receita em reais não ganha `usd`
  assert.equal(expandOccurrences(s, '2026-11-01', '2026-11-30').find((e) => e.sourceId === 'sal').usd, undefined);
  assert.deepEqual(pick(computeDailyBudget(s, TODAY)), pick(computeDailyBudget(withIncome(false), TODAY)));
  assert.deepEqual(pick(computeTomorrowBudget(s, TODAY)), pick(computeTomorrowBudget(withIncome(false), TODAY)));
  const byKey = occurrenceByKey(s, 'income:freela:2026-11');
  assert.deepEqual([byKey.amount, byKey.usd], [165000, 30000]);
});

test('receita única e despesa fixa em conta em dólar também são convertidas', () => {
  const make = (usd) => {
    const s = withAccount(usd);
    s.incomes.push({ id: 'venda', name: 'Venda', amount: usd ? 10000 : 55000, accountId: 'ext', rule: { type: 'once', date: '2026-11-03' } });
    s.expenses.push({ id: 'assin', name: 'Assinatura', amount: usd ? 2000 : 11000, accountId: 'ext', day: 5, exceptions: {}, since: TODAY });
    return s;
  };
  const ev = openEvents(make(true), TODAY, '2026-11-10').filter((e) => e.accountId === 'ext');
  assert.deepEqual(ev.map((e) => [e.kind, e.amount, e.usd]), [['income', 55000, 10000], ['expense', 11000, 2000]]);
  assert.deepEqual(pick(computeDailyBudget(make(true), TODAY)), pick(computeDailyBudget(make(false), TODAY)));
});

test('receita em dólar atrasada espera confirmação como qualquer outra', () => {
  const s = withIncome(true);
  const pend = pendingConfirmations(s, '2026-11-16');
  assert.deepEqual(pend.filter((e) => e.sourceId === 'freela').map((e) => [e.amount, e.usd, e.overdue]), [[165000, 30000, true]]);
  const a = computeDailyBudget(s, '2026-11-16');
  const b = computeDailyBudget(withIncome(false), '2026-11-16');
  assert.deepEqual([a.dailyBudget, a.remainingToday, a.heldToday, a.safeBudget], [b.dailyBudget, b.remainingToday, b.heldToday, b.safeBudget]);
});

test('aporte saindo de conta em dólar continua em reais', () => {
  const s = withAccount(true);
  s.contributions[0].fromAccountId = 'ext';
  const c = expandOccurrences(s, '2026-11-01', '2026-11-30').find((e) => e.kind === 'contribution');
  assert.deepEqual([c.amount, c.usd], [160000, undefined]);
});

test('linha do tempo: o saldo previsto parte do total em reais', () => {
  const a = projectBalance(withIncome(true), TODAY, computeDailyBudget(withIncome(true), TODAY));
  const b = projectBalance(withIncome(false), TODAY, computeDailyBudget(withIncome(false), TODAY));
  assert.equal(a.start, b.start);
  assert.deepEqual(a.points.map((p) => p.balance), b.points.map((p) => p.balance));
});

test('withDelta: o valor é em reais mesmo quando a conta é em dólar, e o estado original não muda', () => {
  const s = withAccount(true);
  const after = withDelta(s, 'ext', -55000); // saem R$ 550 (US$ 100)
  assert.equal(computeDailyBudget(after, TODAY).dailyBudget, computeDailyBudget(withDelta(withAccount(false), 'ext', -55000), TODAY).dailyBudget);
  assert.equal(s.accounts.find((a) => a.id === 'ext').balance, 40000);
  // duas mudanças em sequência não convertem duas vezes
  const twice = withDelta(withDelta(s, 'ext', -55000), 'cc', 1000);
  assert.equal(twice.accounts.find((a) => a.id === 'ext').balance, 165000);
});

test('lançamentos: a conta em dólar anda em dólar, o valor do lançamento fica em reais', () => {
  const s = withAccount(true);
  const ext = () => s.accounts.find((a) => a.id === 'ext').balance;
  const cc = () => s.accounts.find((a) => a.id === 'cc').balance;
  applyTransaction(s, { id: 'g1', type: 'spend', date: TODAY, amount: 5500, usd: { from: 1000 }, from: 'ext' });
  assert.equal(ext(), 39000);
  applyTransaction(s, { id: 'r1', type: 'income', date: TODAY, amount: 165000, usd: { to: 30000 }, to: 'ext' });
  assert.equal(ext(), 69000);
  applyTransaction(s, { id: 't1', type: 'transfer', date: TODAY, amount: 54000, usd: { from: 10000 }, from: 'ext', to: 'cc' });
  assert.deepEqual([ext(), cc()], [59000, 6400 + 54000]);
  applyTransaction(s, { id: 't2', type: 'transfer', date: TODAY, amount: 11000, usd: { to: 2000 }, from: 'cc', to: 'ext' });
  assert.deepEqual([ext(), cc()], [61000, 6400 + 54000 - 11000]);
  for (const id of ['t2', 't1', 'r1', 'g1']) revertTransaction(s, id);
  assert.deepEqual([ext(), cc()], [40000, 6400]);
});

test('gasto em dólar de hoje desconta do dia os reais do lançamento', () => {
  const s = withAccount(true);
  const before = computeDailyBudget(s, TODAY);
  applyTransaction(s, { id: 'g1', type: 'spend', date: TODAY, amount: 5500, usd: { from: 1000 }, from: 'ext' });
  const after = computeDailyBudget(s, TODAY);
  assert.equal(after.spentToday, 5500);
  assert.equal(after.dailyBudget, before.dailyBudget); // o limite do dia não muda com o gasto
  assert.equal(after.remainingToday, before.remainingToday - 5500);
});

test('resgate e cobertura: reserva em dólar vale pelo saldo convertido', () => {
  const make = (usd) => { const s = withAccount(usd); s.settings.reserveAccountId = 'ext'; return s; };
  const a = suggestRefill(make(true), TODAY, computeDailyBudget(make(true), TODAY));
  const b = suggestRefill(make(false), TODAY, computeDailyBudget(make(false), TODAY));
  assert.deepEqual([a.show, a.amount, a.raw, a.coverage, a.cappedByReserve], [b.show, b.amount, b.raw, b.coverage, b.cappedByReserve]);
  assert.equal(a.amount > 0 && a.amount % 5000 === 0, true); // sugerido em reais, em múltiplos de R$ 50
  // reserva em dólar menor que o resgate: limita ao saldo convertido
  const small = make(true);
  small.accounts.find((x) => x.id === 'ext').balance = 10000; // US$ 100 = R$ 550
  const r = suggestRefill(small, TODAY, computeDailyBudget(small, TODAY));
  assert.deepEqual([r.amount, r.cappedByReserve], [55000, true]);
});

test('conta dos gastos do dia em dólar: cobertura e excedente pelos reais', () => {
  const make = (usd) => { const s = withAccount(usd); s.settings.defaultAccountId = 'ext'; s.settings.reserveAccountId = 'cdb'; return s; };
  const bu = computeDailyBudget(make(true), TODAY);
  const bb = computeDailyBudget(make(false), TODAY);
  assert.equal(coverageDays(make(true), TODAY, bu), coverageDays(make(false), TODAY, bb));
  assert.deepEqual(suggestSurplus(make(true), TODAY, bu), suggestSurplus(make(false), TODAY, bb));
});

test('poupança de receita em dólar: 10% do que entrou em reais', () => {
  const make = (usd) => {
    const s = withAccount(usd);
    applyTransaction(s, usd
      ? { id: 'rx', type: 'income', date: TODAY, createdAt: `${TODAY}T15:00:00.000Z`, amount: 165000, usd: { to: 30000 }, to: 'ext', desc: 'Cliente de Fora' }
      : { id: 'rx', type: 'income', date: TODAY, createdAt: `${TODAY}T15:00:00.000Z`, amount: 165000, to: 'ext', desc: 'Cliente de Fora' });
    return s;
  };
  const u = make(true);
  const b = make(false);
  const su = suggestSaving(u, TODAY, u.transactions[0]);
  const sb = suggestSaving(b, TODAY, b.transactions[0]);
  assert.deepEqual([su.amount, su.cap, su.reason, su.limitedBy, su.limit, su.limitAfter], [sb.amount, sb.cap, sb.reason, sb.limitedBy, sb.limit, sb.limitAfter]);
  assert.equal(su.cap, 16500); // 10% de R$ 1.650
  assert.deepEqual(openSavings(u, TODAY).map((o) => o.amount), openSavings(b, TODAY).map((o) => o.amount));
});
