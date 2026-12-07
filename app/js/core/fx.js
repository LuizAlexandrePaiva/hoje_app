// Contas em dólar: cotação e conversão para reais. Funções puras.
//
// O saldo de uma conta em dólar fica guardado em centavos de dólar. Todo
// cálculo do app é feito em reais: `inBRL` devolve o estado com esses saldos
// já convertidos pela cotação guardada em `state.fx`.
//
// A cotação é um inteiro: reais por dólar × 10.000 (R$ 5,4321 → 54321).

export const RATE_SCALE = 10000;
/** Faixa aceita para a cotação: de R$ 1,00 a R$ 100,00 por dólar. */
export const RATE_MIN = 1 * RATE_SCALE;
export const RATE_MAX = 100 * RATE_SCALE;

export const NO_RATE = 'Sem cotação do dólar. Atualize ou digite a cotação em Ajustes.';

export const isUSD = (account) => account?.currency === 'USD';

export function validRate(rate) {
  return Number.isInteger(rate) && rate >= RATE_MIN && rate <= RATE_MAX;
}

/** Cotação guardada no estado, ou 0 quando ainda não há nenhuma. */
export function rateOf(state) {
  const rate = state?.fx?.rate;
  return validRate(rate) ? rate : 0;
}

/** Centavos de dólar → centavos de real. Sem cotação, 0. */
export function usdToBRL(cents, rate) {
  return validRate(rate) ? Math.round((cents * rate) / RATE_SCALE) : 0;
}

/** Centavos de real → centavos de dólar. Sem cotação, 0. */
export function brlToUSD(cents, rate) {
  return validRate(rate) ? Math.round((cents * RATE_SCALE) / rate) : 0;
}

export function hasUSD(state) {
  return (state?.accounts || []).some(isUSD);
}

export function usdAccountIds(state) {
  return new Set((state?.accounts || []).filter(isUSD).map((a) => a.id));
}

/** Para converter valores previstos: { rate, ids } das contas em dólar, ou null se não há nenhuma. */
export function fxOf(state) {
  const ids = usdAccountIds(state);
  return ids.size ? { rate: rateOf(state), ids } : null;
}

/**
 * O estado com os saldos das contas em dólar convertidos para reais (o saldo
 * original fica em `usd`). Não muta e pode ser chamada mais de uma vez: o
 * estado já convertido volta como está. Sem cotação, o dólar vale zero.
 */
export function inBRL(state) {
  if (!state || state.inBRL || !hasUSD(state)) return state;
  const rate = rateOf(state);
  return {
    ...state,
    inBRL: true,
    accounts: state.accounts.map((a) => (isUSD(a) ? { ...a, usd: a.balance, balance: usdToBRL(a.balance, rate) } : a)),
  };
}

/** Saldo de uma conta em reais, pela cotação do estado. */
export function balanceBRL(state, account) {
  if (!account) return 0;
  return isUSD(account) ? usdToBRL(account.balance, rateOf(state)) : account.balance;
}

/** Número de uma fonte de cotação (5.4321) → inteiro do app, ou 0 se não for uma cotação plausível. */
export function rateFromNumber(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  const rate = Math.round(n * RATE_SCALE);
  return validRate(rate) ? rate : 0;
}

/** Cotação digitada ("5,43", "5.4321") → inteiro do app, ou 0 se inválida. */
export function parseRate(text) {
  const s = String(text ?? '').trim().replace(/^R\$\s*/, '').replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(s)) return 0;
  return rateFromNumber(Number(s));
}

/** 54321 → "5,4321" (quatro casas, como a cotação é divulgada). */
export function rateToInput(rate) {
  if (!validRate(rate)) return '';
  return `${Math.floor(rate / RATE_SCALE)},${String(rate % RATE_SCALE).padStart(4, '0')}`;
}

export function formatRate(rate) {
  return validRate(rate) ? `R$ ${rateToInput(rate)}` : 'sem cotação';
}

const isISOTime = (t) => typeof t === 'string' && !Number.isNaN(Date.parse(t));

/**
 * Cotação guardada, conferida: { rate, at, fetchedAt, source } ou null.
 * `at` é de quando é o preço; `fetchedAt`, quando o app o buscou (ou quando foi digitado).
 */
export function sanitizeFx(fx) {
  if (!fx || typeof fx !== 'object' || !validRate(fx.rate)) return null;
  const fetchedAt = isISOTime(fx.fetchedAt) ? fx.fetchedAt : isISOTime(fx.at) ? fx.at : null;
  if (!fetchedAt) return null;
  return {
    rate: fx.rate,
    at: isISOTime(fx.at) ? fx.at : fetchedAt,
    fetchedAt,
    source: typeof fx.source === 'string' ? fx.source.slice(0, 40) : 'manual',
  };
}

/** Entre duas cotações guardadas, a buscada (ou digitada) por último. */
export function fresherFx(a, b) {
  const x = sanitizeFx(a);
  const y = sanitizeFx(b);
  if (!x || !y) return x || y;
  return Date.parse(y.fetchedAt) > Date.parse(x.fetchedAt) ? y : x;
}

/** `usd` de um lançamento guardado: só { from?, to? } com centavos inteiros. */
export function validLegs(usd) {
  if (!usd || typeof usd !== 'object' || Array.isArray(usd)) return false;
  const ok = (v) => v === undefined || Number.isSafeInteger(v);
  return ok(usd.from) && ok(usd.to) && (usd.from !== undefined || usd.to !== undefined);
}

/**
 * Valor em reais que sai de uma conta (aporte, poupança): se a conta é em
 * dólar, `usd.from` leva o que sai dela pela cotação.
 */
export function legsFromBRL({ fromUSD = false, amount, rate = 0 }) {
  if (!fromUSD) return { amount };
  if (!validRate(rate)) throw new Error(NO_RATE);
  return { amount, usd: { from: brlToUSD(amount, rate) }, usdRate: rate };
}

/**
 * Valores de um lançamento que toca conta em dólar. `amount` vem na moeda da
 * conta de origem (ou, sem origem, da de destino). Devolve { amount, usd? }:
 * `amount` sempre em reais (congelado na cotação do lançamento) e `usd` com os
 * centavos de dólar de cada lado em dólar: { from?, to? }.
 * Entre moedas diferentes, `received` é o que chegou na moeda do destino; sem
 * ele, vale a conversão pela cotação.
 * `usdRate` acompanha quando a conversão foi pela cotação guardada (não dá para
 * recuperá-la depois a partir dos centavos arredondados); numa troca com o valor
 * que chegou informado, só quando os dois valores batem com a cotação.
 * Lança erro quando precisa da cotação e não há.
 */
export function legsFor({ fromUSD = false, toUSD = false, amount, received = null, rate = 0, hasFrom = true, hasTo = true }) {
  const from = hasFrom && fromUSD;
  const to = hasTo && toUSD;
  if (!from && !to) return { amount };
  const need = () => { if (!validRate(rate)) throw new Error(NO_RATE); };
  if (from && to) { need(); return { amount: usdToBRL(amount, rate), usd: { from: amount, to: amount }, usdRate: rate }; }
  // os dois valores de uma troca saíram da cotação guardada (a menos do arredondamento de centavos)?
  const atRate = (usd, brl) => validRate(rate) && (usdToBRL(usd, rate) === brl || brlToUSD(brl, rate) === usd);
  const withRate = (out, usd, brl) => (atRate(usd, brl) ? { ...out, usdRate: rate } : out);
  if (from && hasTo) {
    // dólar → real: o valor em reais é o que chegou
    if (received == null) need();
    const brl = received ?? usdToBRL(amount, rate);
    return withRate({ amount: brl, usd: { from: amount } }, amount, brl);
  }
  if (to && hasFrom) {
    // real → dólar: o valor em reais é o que saiu
    if (received == null) need();
    const usd = received ?? brlToUSD(amount, rate);
    return withRate({ amount, usd: { to: usd } }, usd, amount);
  }
  // um lado só (gasto, receita, despesa, ajuste)
  need();
  return { amount: usdToBRL(amount, rate), usd: from ? { from: amount } : { to: amount }, usdRate: rate };
}
