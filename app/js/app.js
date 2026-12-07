import * as store from './data/store.js';
import { todayISO } from './core/dates.js';
import { computeDailyBudget, computeTomorrowBudget } from './core/budget.js';
import { suggestRefill, suggestSurplus } from './core/refill.js';
import { openSavings } from './core/savings.js';
import { afterSheetClosed, toast, fitText } from './ui/dom.js';
import * as sync from './data/sync.js';
import * as rates from './data/rates.js';
import { conflictSheet } from './ui/backup.js';
import { iconSVG } from './ui/icons.js';
import { renderToday } from './ui/screens/today.js';
import { renderSpend } from './ui/screens/spend.js';
import { renderTimeline } from './ui/screens/timeline.js';
import { renderAccounts } from './ui/screens/accounts.js';
import { renderGoals } from './ui/screens/goals.js';
import { renderSettings } from './ui/screens/settings.js';
import { renderSetup } from './ui/screens/setup.js';

const ROUTES = {
  '#/hoje': renderToday,
  '#/gasto': renderSpend,
  '#/receita': (ctx) => renderSpend({ ...ctx, mode: 'income' }),
  '#/linha': renderTimeline,
  '#/contas': renderAccounts,
  '#/metas': renderGoals,
  '#/ajustes': renderSettings,
};
const FULLSCREEN = new Set(['#/gasto', '#/receita']);

const main = document.getElementById('main');
const tabbar = document.getElementById('tabbar');
let currentDay = todayISO();

function navigate(hash, { replace = false } = {}) {
  afterSheetClosed(() => {
    if (location.hash === hash) return render();
    if (replace) location.replace(hash);
    else location.hash = hash;
  });
}

function buildContext(state) {
  const today = todayISO();
  currentDay = today;
  const ctx = { state, today, navigate, prevRoute: main.dataset.route };
  if (state.setupDone) {
    ctx.budget = computeDailyBudget(state, today);
    ctx.tomorrow = computeTomorrowBudget(state, today);
    ctx.refill = suggestRefill(state, today, ctx.budget);
    ctx.surplus = suggestSurplus(state, today, ctx.budget);
    ctx.savings = openSavings(state, today);
  }
  return ctx;
}

/**
 * A cotação do dólar muda sozinha, a qualquer momento. Refazer a tela nessa
 * hora não pode atrapalhar quem está no meio de algo: com folha aberta, na
 * tela de lançar ou com um campo em foco, a tela espera (`stale`) e é refeita
 * no próximo minuto livre ou na próxima mudança de verdade.
 */
let stale = false;
const canRender = () => !document.querySelector('.sheet') && !FULLSCREEN.has(main.dataset.route)
  && !document.activeElement?.matches?.('input, textarea, select');
function softRender() {
  if (canRender()) render(); else stale = true;
}

function render() {
  stale = false;
  const state = store.getState();
  const ctx = buildContext(state);
  let route = location.hash;
  let view;
  if (!state.setupDone) {
    view = renderSetup(ctx);
    route = '#/setup';
  } else {
    if (!ROUTES[route]) route = '#/hoje';
    view = ROUTES[route](ctx);
  }
  const keepScroll = main.dataset.route === route;
  const y = window.scrollY;
  main.replaceChildren(view);
  fitText(main);
  main.dataset.route = route;
  window.scrollTo(0, keepScroll ? y : 0);
  tabbar.hidden = !state.setupDone || FULLSCREEN.has(route);
  document.body.classList.toggle('no-tabbar', tabbar.hidden);
  for (const a of tabbar.querySelectorAll('a')) {
    a.classList.toggle('active', a.getAttribute('href') === route);
    if (a.getAttribute('href') === route) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

// Recalcula quando o dia vira (meia-noite em São Paulo) ou o app volta à frente.
function checkDay() {
  if (todayISO() !== currentDay) render();
  else if (stale && canRender()) render();
}

for (const a of tabbar.querySelectorAll('a[data-icon]')) a.insertAdjacentHTML('afterbegin', iconSVG(a.dataset.icon, a.classList.contains('tab-add') ? 28 : 24));

store.load();
store.subscribe(render);
sync.init({ onConflict: conflictSheet, onRemoteApplied: () => toast('Dados atualizados da nuvem') });
// telas que mostram o estado do backup
sync.onStatus(() => { if (['#/ajustes', '#/setup'].includes(main.dataset.route)) render(); });
// cotação do dólar: os valores em reais acompanham; Ajustes mostra também o andamento da busca
// (Contas e Ajustes mostram também a hora da cotação, que muda mesmo com o valor igual)
store.subscribeFx((fx, changed) => { if (changed || ['#/ajustes', '#/contas'].includes(main.dataset.route)) softRender(); });
// tela que esperou uma folha fechar para ser refeita: fechar folha passa pelo "voltar".
// A pausa deixa a folha de origem reabrir e o toque em curso terminar.
window.addEventListener('popstate', () => setTimeout(() => { if (stale && canRender()) render(); }, 300));
rates.onStatus(() => { if (main.dataset.route === '#/ajustes') softRender(); });
rates.init();
window.addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDay(); });
setInterval(checkDay, 60 * 1000);
window.addEventListener('resize', () => fitText());
// valores grandes são medidos de novo quando a fonte do app termina de carregar
document.fonts?.ready.then(() => fitText());
document.fonts?.addEventListener?.('loadingdone', () => fitText());
render();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('SW não registrado', e));
  });
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
