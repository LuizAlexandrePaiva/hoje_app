import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RATE_SCALE, isUSD, validRate, rateOf, usdToBRL, brlToUSD, hasUSD, inBRL, balanceBRL,
  rateFromNumber, parseRate, rateToInput, formatRate, sanitizeFx, fresherFx, legsFor, legsFromBRL, validLegs, NO_RATE,
} from '../app/js/core/fx.js';
import { formatUSD, formatUSDShort, formatMoney, formatSigned, currencySymbol, parseBRL } from '../app/js/core/money.js';

const RATE = 55000; // R$ 5,50 por dólar: cotação inventada, redonda para conferir de cabeça
const fx = (rate = RATE, fetchedAt = '2026-10-26T15:00:00.000Z') => ({ rate, at: fetchedAt, fetchedAt, source: 'teste' });
const state = (rate = RATE) => ({
  fx: rate ? fx(rate) : null,
  accounts: [
    { id: 'cc', kind: 'spending', balance: 10000 },
    { id: 'usd', kind: 'spending', balance: 40000, currency: 'USD' },
  ],
});

test('cotação é um inteiro: reais por dólar × 10.000, entre R$ 1 e R$ 100', () => {
  assert.equal(RATE_SCALE, 10000);
  assert.ok(validRate(54321));
  for (const bad of [0, 9999, 1000001, 5.43, '54321', null, NaN]) assert.equal(validRate(bad), false);
  assert.equal(rateOf(state()), RATE);
  assert.equal(rateOf({ fx: { rate: 5.5 } }), 0);
  assert.equal(rateOf({}), 0);
});

test('conversão em centavos inteiros, arredondada; sem cotação vale zero', () => {
  assert.equal(usdToBRL(40000, RATE), 220000); // US$ 400 → R$ 2.200
  assert.equal(usdToBRL(1, 54321), 5); // US$ 0,01 a R$ 5,4321 → R$ 0,05
  assert.equal(usdToBRL(1999, 54321), 10859); // US$ 19,99 → R$ 108,59 (108,5877)
  assert.equal(usdToBRL(-1000, RATE), -5500);
  assert.equal(brlToUSD(220000, RATE), 40000);
  assert.equal(brlToUSD(115000, 54321), 21170); // R$ 1.150 → US$ 211,70 (211,7045)
  assert.equal(usdToBRL(40000, 0), 0);
  assert.equal(brlToUSD(40000, 0), 0);
});

test('inBRL converte só o saldo das contas em dólar, não muta e é idempotente', () => {
  const s = state();
  const out = inBRL(s);
  assert.deepEqual(out.accounts.map((a) => a.balance), [10000, 220000]);
  assert.equal(out.accounts[1].usd, 40000);
  assert.equal(out.accounts[1].currency, 'USD'); // a conta continua marcada: receitas dela ainda são convertidas
  assert.equal(s.accounts[1].balance, 40000);
  assert.equal(inBRL(out), out);
  // sem conta em dólar, o estado volta como veio
  const reais = { accounts: [{ id: 'cc', kind: 'spending', balance: 1 }] };
  assert.equal(inBRL(reais), reais);
  // sem cotação, o dólar vale zero no cálculo
  assert.deepEqual(inBRL(state(0)).accounts.map((a) => a.balance), [10000, 0]);
});

test('isUSD, hasUSD e balanceBRL', () => {
  const s = state();
  assert.equal(isUSD(s.accounts[0]), false);
  assert.equal(isUSD(s.accounts[1]), true);
  assert.equal(hasUSD(s), true);
  assert.equal(hasUSD({ accounts: [s.accounts[0]] }), false);
  assert.equal(balanceBRL(s, s.accounts[0]), 10000);
  assert.equal(balanceBRL(s, s.accounts[1]), 220000);
  assert.equal(balanceBRL(s, null), 0);
});

test('cotação de fonte e cotação digitada viram o inteiro do app', () => {
  assert.equal(rateFromNumber(5.4321), 54321);
  assert.equal(rateFromNumber('5.70679105'), 57068);
  assert.equal(rateFromNumber(0.18), 0); // real por dólar invertido: recusa
  assert.equal(rateFromNumber('abc'), 0);
  assert.equal(rateFromNumber(null), 0);
  assert.equal(parseRate('5,43'), 54300);
  assert.equal(parseRate('5.4321'), 54321);
  assert.equal(parseRate('R$ 5,5'), 55000);
  assert.equal(parseRate('6'), 60000);
  for (const bad of ['', '5,43210', '0,50', '500', '5,4,3', '-5']) assert.equal(parseRate(bad), 0);
  assert.equal(rateToInput(54300), '5,4300');
  assert.equal(formatRate(54321), 'R$ 5,4321');
  assert.equal(formatRate(0), 'sem cotação');
});

test('sanitizeFx aceita só cotação válida com data; fresherFx fica com a buscada por último', () => {
  assert.equal(sanitizeFx(null), null);
  assert.equal(sanitizeFx({ rate: 5.5, fetchedAt: '2026-10-26T15:00:00Z' }), null);
  assert.equal(sanitizeFx({ rate: RATE }), null);
  assert.deepEqual(sanitizeFx({ rate: RATE, at: '2026-10-26T15:00:00Z', lixo: 1 }),
    { rate: RATE, at: '2026-10-26T15:00:00Z', fetchedAt: '2026-10-26T15:00:00Z', source: 'manual' });
  const old = fx(50000, '2026-10-25T10:00:00.000Z');
  const recent = fx(56000, '2026-10-26T10:00:00.000Z');
  assert.equal(fresherFx(old, recent).rate, 56000);
  assert.equal(fresherFx(recent, old).rate, 56000);
  assert.equal(fresherFx(null, old).rate, 50000);
  assert.equal(fresherFx(old, { rate: 1 }).rate, 50000);
  assert.equal(fresherFx(null, null), null);
});

test('legsFor: valor em reais congelado e os centavos de dólar de cada lado', () => {
  // só reais: nada muda
  assert.deepEqual(legsFor({ amount: 5000, rate: RATE, hasTo: false }), { amount: 5000 });
  // gasto em dólar (só origem)
  assert.deepEqual(legsFor({ fromUSD: true, hasTo: false, amount: 1000, rate: RATE }), { amount: 5500, usd: { from: 1000 }, usdRate: RATE });
  // receita ou ajuste em dólar (só destino)
  assert.deepEqual(legsFor({ toUSD: true, hasFrom: false, amount: 30000, rate: RATE }), { amount: 165000, usd: { to: 30000 }, usdRate: RATE });
  assert.deepEqual(legsFor({ toUSD: true, hasFrom: false, amount: -200, rate: RATE }), { amount: -1100, usd: { to: -200 }, usdRate: RATE });
  // dólar → dólar
  assert.deepEqual(legsFor({ fromUSD: true, toUSD: true, amount: 1000, rate: RATE }), { amount: 5500, usd: { from: 1000, to: 1000 }, usdRate: RATE });
  // dólar → real: os reais são o que chegou (informado) ou a conversão
  assert.deepEqual(legsFor({ fromUSD: true, amount: 10000, received: 54000, rate: RATE }), { amount: 54000, usd: { from: 10000 } });
  assert.deepEqual(legsFor({ fromUSD: true, amount: 10000, rate: RATE }), { amount: 55000, usd: { from: 10000 }, usdRate: RATE });
  // valor que chegou informado, mas igual ao da cotação (o app preencheu): a cotação fica registrada
  assert.deepEqual(legsFor({ fromUSD: true, amount: 10000, received: 55000, rate: RATE }), { amount: 55000, usd: { from: 10000 }, usdRate: RATE });
  // resgate de R$ 1.150 saindo de dólar a 5,4321: US$ 211,70 valem R$ 1.149,98, e ainda é a cotação guardada
  assert.deepEqual(legsFor({ fromUSD: true, amount: 21170, received: 115000, rate: 54321 }), { amount: 115000, usd: { from: 21170 }, usdRate: 54321 });
  // real → dólar: os reais são o que saiu
  assert.deepEqual(legsFor({ toUSD: true, amount: 55000, received: 9900, rate: RATE }), { amount: 55000, usd: { to: 9900 } });
  assert.deepEqual(legsFor({ toUSD: true, amount: 55000, rate: RATE }), { amount: 55000, usd: { to: 10000 }, usdRate: RATE });
});

test('sem cotação: lançamento em dólar é recusado, menos a troca com os dois valores informados', () => {
  assert.throws(() => legsFor({ fromUSD: true, hasTo: false, amount: 1000, rate: 0 }), { message: NO_RATE });
  assert.throws(() => legsFor({ fromUSD: true, toUSD: true, amount: 1000, rate: 0 }), { message: NO_RATE });
  assert.throws(() => legsFor({ fromUSD: true, amount: 1000, rate: 0 }), { message: NO_RATE });
  assert.deepEqual(legsFor({ fromUSD: true, amount: 10000, received: 54000, rate: 0 }), { amount: 54000, usd: { from: 10000 } });
  assert.deepEqual(legsFor({ amount: 5000, rate: 0 }), { amount: 5000 });
  assert.throws(() => legsFromBRL({ fromUSD: true, amount: 1000, rate: 0 }), { message: NO_RATE });
});

test('legsFromBRL: valor em reais saindo de conta em dólar', () => {
  assert.deepEqual(legsFromBRL({ fromUSD: false, amount: 10000, rate: RATE }), { amount: 10000 });
  assert.deepEqual(legsFromBRL({ fromUSD: true, amount: 11000, rate: RATE }), { amount: 11000, usd: { from: 2000 }, usdRate: RATE });
});

test('validLegs', () => {
  assert.ok(validLegs({ from: 100 }));
  assert.ok(validLegs({ to: -5 }));
  assert.ok(validLegs({ from: 1, to: 1 }));
  for (const bad of [null, {}, [], { from: '1' }, { to: 1.5 }, 'x']) assert.equal(validLegs(bad), false);
});

test('formatos em dólar: US$, vírgula decimal e o sinal de menos do app', () => {
  assert.equal(formatUSD(123456), 'US$ 1.234,56');
  assert.equal(formatUSD(-100), '−US$ 1,00');
  assert.equal(formatUSD(0), 'US$ 0,00');
  assert.equal(formatUSDShort(120000), 'US$ 1.200');
  assert.equal(formatUSDShort(120050), 'US$ 1.200,50');
  assert.equal(formatMoney(5000, 'USD'), 'US$ 50,00');
  assert.equal(formatMoney(5000), 'R$ 50,00');
  assert.equal(formatMoney(5000, undefined, { short: true }), 'R$ 50');
  assert.equal(formatSigned(1250, -1, { currency: 'USD' }), '−US$ 12,50');
  assert.equal(formatSigned(1250, 1), '+R$ 12,50');
  assert.equal(currencySymbol('USD'), 'US$');
  assert.equal(currencySymbol(), 'R$');
  assert.equal(parseBRL('US$ 1.234,56'), 123456); // o mesmo leitor serve para os dois
});
