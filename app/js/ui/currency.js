// Contas em dólar na interface: como mostrar saldos, lançamentos e a cotação.
// Regra do app: o valor em dólar nunca aparece sozinho; os reais vêm junto.

import { h } from './dom.js';
import { icon } from './icons.js';
import * as store from '../data/store.js';
import { isUSD, rateOf, usdToBRL, balanceBRL, formatRate, hasUSD } from '../core/fx.js';
import { formatBRL, formatUSD } from '../core/money.js';
import { todayISO, addDays, formatDayMonth, TIME_ZONE } from '../core/dates.js';

const timeFmt = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: TIME_ZONE });

/** 'USD' para conta em dólar; undefined (reais) para as demais. Serve aos formatadores de money.js. */
export const currencyOf = (account) => (isUSD(account) ? 'USD' : undefined);

/** Saldo em uma frase: "US$ 400,00 (R$ 2.200,00)" em conta em dólar; "R$ 64,00" nas outras. */
export function balanceText(account, state = store.getState()) {
  if (!isUSD(account)) return formatBRL(account.balance);
  return rateOf(state) ? `${formatUSD(account.balance)} (${formatBRL(balanceBRL(state, account))})` : formatUSD(account.balance);
}

/** Saldo no fim de uma linha de lista: em conta em dólar, o valor em dólar e, embaixo, em reais. */
export function balanceValue(account, state = store.getState()) {
  const neg = account.balance < 0 ? 'neg' : '';
  if (!isUSD(account)) return h('span', { class: neg }, formatBRL(account.balance));
  return h('span', { class: 'li-pair' },
    h('span', { class: neg }, formatUSD(account.balance)),
    h('span', { class: 'li-pair-sub' }, rateOf(state) ? formatBRL(balanceBRL(state, account)) : 'sem cotação'));
}

/**
 * Ocorrência em dólar sem cotação guardada: não há valor em reais para mostrar
 * (o `amount` dela vem zerado), e as telas escrevem "sem cotação" no lugar.
 */
export const noRate = (event, state = store.getState()) => event?.usd != null && !rateOf(state);

/** Quanto um lançamento moveu em dólar ("US$ 12,50"), ou null se foi só em reais. */
export function usdNote(tx) {
  const cents = tx?.usd?.from ?? tx?.usd?.to;
  return cents == null ? null : formatUSD(Math.abs(cents));
}

/** "R$ 67,90 pela cotação de agora": o equivalente em reais de um valor em dólar digitado. */
export function nowInBRL(cents, state = store.getState()) {
  const rate = rateOf(state);
  return rate ? `${formatBRL(usdToBRL(cents, rate))} pela cotação de agora` : 'Sem cotação do dólar';
}

/** De quando é a cotação: "hoje às 14:32", "ontem às 17:00", "5 de dez". */
export function quoteWhen(fx, today = todayISO()) {
  if (!fx) return '';
  const d = new Date(fx.at);
  const day = todayISO(d);
  const time = timeFmt.format(d);
  if (day === today) return `hoje às ${time}`;
  if (day === addDays(today, -1)) return `ontem às ${time}`;
  return formatDayMonth(day, Number(today.slice(0, 4)));
}

/** Cotação buscada há mais de um dia e meio: a atualização automática não está chegando. */
const STALE_AFTER_MS = 36 * 3600 * 1000;
export function quoteIsStale(fx, now = Date.now()) {
  return !!fx && fx.source !== 'manual' && now - Date.parse(fx.fetchedAt) > STALE_AFTER_MS;
}

/** "Dólar a R$ 5,4321, cotação de hoje às 14:32." */
export function rateLine(state = store.getState()) {
  const fx = state.fx;
  if (!rateOf(state)) return 'Sem cotação do dólar.';
  const kind = fx.source === 'manual' ? 'cotação digitada' : 'cotação de';
  return `Dólar a ${formatRate(fx.rate)}, ${kind} ${quoteWhen(fx)}.`;
}

/**
 * Aviso para quando há conta em dólar e nenhuma cotação: o dólar está valendo
 * zero no limite. Âmbar, porque o app precisa de você. null quando está tudo certo.
 */
export function noRateCard(ctx) {
  if (!hasUSD(ctx.state) || rateOf(ctx.state)) return null;
  return h('section', { class: 'card alert' },
    h('div', { class: 'alert-head' },
      icon('alert', { size: 22 }),
      h('span', { class: 'li-main' },
        h('span', { class: 'li-title' }, 'Sem cotação do dólar'),
        h('span', { class: 'li-sub' }, 'As contas em dólar estão fora do limite até a cotação chegar.'))),
    h('button', { class: 'btn warn block', onclick: () => ctx.navigate('#/ajustes') }, 'Ver em Ajustes'));
}
