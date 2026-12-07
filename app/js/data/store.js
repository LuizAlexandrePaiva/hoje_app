// Estado do app salvo no aparelho (localStorage) + ações que o modificam.
// Nenhum dado pessoal vive no código: tudo vem do assistente de configuração.

import { applyTransaction, revertTransaction } from './ledger.js';
import { todayISO, isValidISO } from '../core/dates.js';
import { DEFAULT_REFILL } from '../core/refill.js';
import { parseInvoiceKey, sanitizeInvoices, invoiceDatesOf, validItemDate } from '../core/invoice.js';
import { isUSD, rateOf, legsFor, legsFromBRL, sanitizeFx, fresherFx, validLegs, validRate } from '../core/fx.js';

const KEY = 'hoje:v1';
export const SCHEMA_VERSION = 1;
/** Tamanho máximo de um nome (lançamento ou gasto de fatura). */
export const NAME_MAX = 60;

export function emptyState(today = todayISO()) {
  return {
    version: SCHEMA_VERSION,
    setupDone: false,
    setupStep: 0,
    createdAt: today,
    accounts: [],
    settings: {
      defaultAccountId: null,
      reserveAccountId: null,
      refill: { ...DEFAULT_REFILL },
      surplusEnabled: true,
      cushion: 0, // margem de segurança: centavos que o limite nunca usa
      savingsEnabled: true, // sugerir quanto guardar de cada receita
      savingsAccountId: null, // última conta de meta usada como destino
    },
    incomes: [],
    expenses: [],
    goals: [],
    contributions: [],
    settled: {},
    moved: {}, // datas mudadas de ocorrências: { chave: 'AAAA-MM-DD' }
    invoices: {}, // faturas de cartão: { chave da ocorrência: { items: [{ id, name, amount, date? }], closed? } }
    invoiceDates: {}, // cópia dos dias de compra, à prova de aparelho ainda na 2.0.0 (ver core/invoice.js)
    fx: null, // cotação do dólar: { rate, at, fetchedAt, source } (ver core/fx.js)
    transactions: [],
  };
}

export function newId(prefix = 'x') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

let state = null;
const listeners = new Set();
const fxListeners = new Set();

export function getState() {
  return state;
}

export function load() {
  let raw = null;
  try {
    raw = localStorage.getItem(KEY);
    state = raw ? normalize(JSON.parse(raw)) : emptyState();
  } catch {
    // Nunca sobrescreve dados que não conseguiu ler: guarda uma cópia antes
    try { if (raw) localStorage.setItem(`${KEY}:ilegivel:${Date.now()}`, raw); } catch { /* sem espaço */ }
    state = emptyState();
  }
  return state;
}

function save() {
  localStorage.setItem(KEY, JSON.stringify(state));
}

/**
 * Grava só a cotação, sem regravar o resto do que está guardado. A cotação
 * chega sozinha, sem ação do dono: se outra aba ou janela do app lançou algo
 * nesse meio-tempo, uma gravação do estado inteiro apagaria o que ela fez.
 */
function saveFx(fx) {
  let stored = null;
  try { stored = JSON.parse(localStorage.getItem(KEY)); } catch { stored = null; }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return save();
  stored.fx = fx;
  localStorage.setItem(KEY, JSON.stringify(stored));
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Executa uma mutação, salva e avisa a interface. */
export function commit(mutator) {
  const result = mutator(state);
  state.invoiceDates = invoiceDatesOf(state.invoices); // a cópia das datas acompanha cada gravação
  save();
  listeners.forEach((fn) => fn(state));
  return result;
}

// ---------- cotação do dólar ----------

/** Avisa quando a cotação guardada muda: fn(fx, mudouOValor). */
export function subscribeFx(fn) {
  fxListeners.add(fn);
  return () => fxListeners.delete(fn);
}

/**
 * Guarda a cotação do dólar. Não passa por `commit` de propósito: a cotação
 * muda sozinha várias vezes por dia, e cada `commit` marca o backup da nuvem
 * como pendente. Ela segue para a nuvem junto com a próxima mudança de verdade.
 */
export function setFx(fx) {
  const next = sanitizeFx(fx);
  if (!next) return null;
  const changed = state.fx?.rate !== next.rate;
  state.fx = next;
  saveFx(next);
  fxListeners.forEach((fn) => fn(next, changed));
  return next;
}

// ---------- validação / backup ----------

function normalize(data) {
  if (!data || typeof data !== 'object') throw new Error('O arquivo não é um backup do Hoje.');
  const base = emptyState(data.createdAt);
  const s = { ...base, ...data };
  s.settings = { ...base.settings, ...(data.settings || {}) };
  s.settings.refill = { ...DEFAULT_REFILL, ...(s.settings.refill || {}) };
  s.settings.cushion = Number.isInteger(s.settings.cushion) && s.settings.cushion > 0 ? s.settings.cushion : 0;
  for (const k of ['accounts', 'incomes', 'expenses', 'goals', 'contributions', 'transactions']) {
    if (!Array.isArray(s[k])) s[k] = [];
  }
  if (!s.settled || typeof s.settled !== 'object') s.settled = {};
  if (!s.moved || typeof s.moved !== 'object') s.moved = {};
  for (const a of s.accounts) {
    if (typeof a.id !== 'string' || !Number.isInteger(a.balance)) throw new Error('O backup tem uma conta com dados incompletos.');
    if (a.currency !== 'USD') delete a.currency; // sem o campo, a conta é em reais
    // conta em dólar é sempre de gasto. O saldo dela está em dólar: tirar a moeda
    // faria dólar virar real um por um, então o que se corrige é o tipo.
    else if (a.kind !== 'spending') a.kind = 'spending';
  }
  for (const t of s.transactions) {
    if (t && t.usd != null && !validLegs(t.usd)) delete t.usd;
    if (t && t.usdRate != null && !(t.usd && validRate(t.usdRate))) delete t.usdRate;
  }
  s.fx = sanitizeFx(s.fx);
  s.invoices = sanitizeInvoices(s.invoices, s.expenses, NAME_MAX, s.invoiceDates);
  s.invoiceDates = invoiceDatesOf(s.invoices);
  return s;
}

export function exportJSON() {
  return JSON.stringify({ app: 'hoje', exportedAt: new Date().toISOString(), ...state }, null, 2);
}

export function importJSON(text) {
  const data = JSON.parse(text);
  // só troca os dados por algo que tem a forma de um backup (antes, um JSON qualquer apagava tudo)
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.accounts) || (data.app && data.app !== 'hoje')) {
    throw new Error('O arquivo não é um backup do Hoje.');
  }
  replaceState(data);
}

/** Troca todos os dados (backup de arquivo ou da nuvem). */
export function replaceState(data) {
  const copy = { ...data };
  delete copy.app;
  delete copy.exportedAt;
  const next = normalize(copy);
  next.setupDone = next.setupDone || next.accounts.length > 0;
  // a cotação não vem só do backup: fica a mais recente entre a deste aparelho e a que chegou
  next.fx = fresherFx(state?.fx, next.fx);
  commit(() => { state = next; });
}

export function resetAll() {
  localStorage.removeItem(KEY);
  state = emptyState();
  listeners.forEach((fn) => fn(state));
}

// ---------- ações ----------

export function getAccount(id) {
  return state.accounts.find((a) => a.id === id) || null;
}

function tx(fields) {
  return { id: newId('t'), createdAt: new Date().toISOString(), date: todayISO(), ...fields };
}

const usdAccount = (id) => isUSD(getAccount(id));

/**
 * Valores de um lançamento conforme a moeda das contas: `amount` chega na moeda
 * da conta (a de origem, se houver) e sai { amount em reais, usd? } (ver legsFor).
 * Conta em dólar sem cotação guardada: lança erro e nada é gravado.
 */
function money({ from = null, to = null, amount, received = null }) {
  return legsFor({
    fromUSD: usdAccount(from), toUSD: usdAccount(to), hasFrom: !!from, hasTo: !!to, amount, received, rate: rateOf(state),
  });
}

/** Valor em reais saindo de `from` (aporte, poupança, fatura): conta em dólar perde o equivalente pela cotação. */
function moneyBRL({ from, amount }) {
  return legsFromBRL({ fromUSD: usdAccount(from), amount, rate: rateOf(state) });
}

/** Gasto lançado agora. `amount` na moeda da conta. */
export function addSpend(amount, desc = '', accountId = state.settings.defaultAccountId) {
  const legs = money({ from: accountId, amount });
  return commit((s) => applyTransaction(s, tx({ type: 'spend', ...legs, from: accountId, desc })));
}

/** Receita avulsa que já caiu: entra no saldo agora. `amount` na moeda da conta. */
export function addIncome(amount, desc = '', accountId = state.settings.defaultAccountId) {
  const legs = money({ to: accountId, amount });
  return commit((s) => applyTransaction(s, tx({ type: 'income', ...legs, to: accountId, desc })));
}

/**
 * Transferência. `amount` na moeda da conta de origem; entre moedas diferentes,
 * `received` é o que chegou, na moeda da conta de destino (sem ele, vale a cotação).
 */
export function transfer(from, to, amount, desc = '', received = null) {
  const legs = money({ from, to, amount, received });
  return commit((s) => applyTransaction(s, tx({ type: 'transfer', ...legs, from, to, desc })));
}

/** Ajuste manual para conferir com o banco: registra a diferença. `newBalance` na moeda da conta. */
export function adjustBalance(accountId, newBalance) {
  const acc = getAccount(accountId);
  const delta = newBalance - acc.balance;
  if (delta === 0) return null;
  const legs = money({ to: accountId, amount: delta });
  return commit((s) => applyTransaction(s, tx({ type: 'adjust', ...legs, to: accountId, desc: 'Ajuste de saldo' })));
}

/**
 * Confirma uma ocorrência prevista (Recebeu? / Pagou? / Fez o aporte?).
 * `amount` na moeda da conta da receita ou despesa; aporte e fatura de cartão são sempre em reais.
 */
export function confirmOccurrence(event, { amount, date }) {
  const legs = event.kind === 'contribution' || event.isCard ? moneyBRL({ from: event.accountId, amount })
    : event.kind === 'income' ? money({ to: event.accountId, amount })
      : money({ from: event.accountId, amount });
  const base = { ...legs, date: isValidISO(date) ? date : todayISO(), ref: event.key, desc: event.name };
  const fields =
    event.kind === 'income' ? { type: 'income', to: event.accountId }
      : event.kind === 'expense' ? { type: 'expense', from: event.accountId }
        : { type: 'contribution', from: event.accountId, to: event.toAccountId };
  return commit((s) => applyTransaction(s, tx({ ...base, ...fields })));
}

/** Muda a data prevista de uma ocorrência (receita veio antes/depois, conta adiada). */
export function moveOccurrence(event, date) {
  commit((s) => {
    if (event.kind === 'contribution') {
      const c = s.contributions.find((x) => x.id === event.sourceId);
      if (c) c.date = date;
    } else if (date === event.originalDate) {
      delete s.moved[event.key];
    } else {
      s.moved[event.key] = date;
    }
  });
}

/** "Não veio este mês": fecha a ocorrência sem mexer em saldo. */
export function skipOccurrence(event) {
  commit((s) => { s.settled[event.key] = { date: todayISO(), amount: 0, skipped: true }; });
}

/** Guarda parte de uma receita: transferência da conta dela para uma conta de meta. `amount` em reais. */
export function saveFromIncome(incomeId, amount, toAccountId) {
  // uma poupança por receita, valor inteiro positivo e destino fora do orçamento; senão nada muda
  const source = state.transactions.find((t) => t.id === incomeId && t.type === 'income');
  const ok = source
    && !state.transactions.some((t) => t.savingOf === incomeId)
    && Number.isSafeInteger(amount) && amount > 0 && getAccount(toAccountId)?.kind === 'goal';
  if (!ok) return null;
  const legs = moneyBRL({ from: source.to, amount }); // receita em conta em dólar: sai o equivalente em dólar
  return commit((s) => {
    const inc = s.transactions.find((t) => t.id === incomeId && t.type === 'income');
    if (!inc) return null;
    delete inc.savingSkipped;
    s.settings.savingsAccountId = toAccountId;
    return applyTransaction(s, tx({
      type: 'transfer', ...legs, from: inc.to, to: toAccountId,
      desc: inc.desc ? `Poupança: ${inc.desc}`.slice(0, NAME_MAX) : 'Poupança', savingOf: inc.id,
    }));
  });
}

/** "Desta vez não": dispensa (ou reabre) a sugestão de poupança de uma receita. */
export function skipSaving(incomeId, skipped = true) {
  commit((s) => {
    const inc = s.transactions.find((t) => t.id === incomeId);
    if (!inc) return;
    if (skipped) inc.savingSkipped = true; else delete inc.savingSkipped;
  });
}

/** Desfaz um "Não veio" / "Pular": a ocorrência volta a ser prevista. */
export function unskipOccurrence(event) {
  commit((s) => { if (s.settled[event.key]?.skipped) delete s.settled[event.key]; });
}

/** Dá ou troca o nome de um lançamento (vazio remove o nome). */
export function renameTransaction(id, name) {
  commit((s) => {
    const t = s.transactions.find((x) => x.id === id);
    if (t) t.desc = String(name || '').trim().slice(0, NAME_MAX);
  });
}

export function deleteTransaction(id) {
  return commit((s) => revertTransaction(s, id));
}

const PREFIX = { accounts: 'a', incomes: 'i', expenses: 'e', goals: 'g', contributions: 'c' };

export function upsert(collection, item) {
  return commit((s) => {
    const list = s[collection];
    const idx = item.id ? list.findIndex((x) => x.id === item.id) : -1;
    if (collection === 'accounts') {
      // a moeda é escolhida ao criar e não muda mais; só conta de gasto pode ser em dólar
      const usd = idx >= 0 ? isUSD(list[idx]) : item.currency === 'USD' && item.kind === 'spending';
      if (usd) Object.assign(item, { currency: 'USD', kind: 'spending' }); else delete item.currency;
    }
    if (collection === 'expenses' && item.isCard && isUSD(s.accounts.find((a) => a.id === item.accountId))) {
      throw new Error('Cartão não sai de conta em dólar. Escolha uma conta em reais.');
    }
    if (!item.id) item.id = newId(PREFIX[collection] || 'x');
    if (idx >= 0) list[idx] = { ...list[idx], ...item };
    else list.push(item);
    if (collection === 'accounts') fixAccountRoles(s);
    return item;
  });
}

export function remove(collection, id) {
  commit((s) => {
    s[collection] = s[collection].filter((x) => x.id !== id);
    if (collection === 'goals') s.contributions = s.contributions.filter((c) => c.goalId !== id);
    if (collection === 'expenses') {
      // as faturas do cartão saem junto com a despesa
      for (const key of Object.keys(s.invoices)) if (parseInvoiceKey(key)?.expenseId === id) delete s.invoices[key];
    }
    if (collection === 'accounts') fixAccountRoles(s);
  });
}

/** O que impede apagar uma conta (itens que a usam). */
export function accountUsage(id) {
  // nomes do que depende da conta, prontos para uma frase: "Salário, Fatura do cartão e 1 aporte planejado"
  const uses = [];
  state.incomes.filter((x) => x.accountId === id).forEach((x) => uses.push(x.name));
  state.expenses.filter((x) => x.accountId === id).forEach((x) => uses.push(x.name));
  state.goals.filter((x) => x.accountId === id).forEach((x) => uses.push(`a meta ${x.name}`));
  const contribs = state.contributions.filter((x) => x.fromAccountId === id).length;
  if (contribs) uses.push(contribs === 1 ? '1 aporte planejado' : `${contribs} aportes planejados`);
  return uses;
}

/** Garante conta padrão e de reserva válidas (contas de gasto). */
/**
 * Garante uma conta de gastos do dia válida e uma reserva coerente.
 * Ao cadastrar contas (autoReserve) a reserva é escolhida sozinha; quando a
 * pessoa muda os papéis, "sem reserva" é respeitado.
 */
function fixAccountRoles(s, { autoReserve = true } = {}) {
  const spending = s.accounts.filter((a) => a.kind === 'spending');
  const ok = (id) => spending.some((a) => a.id === id);
  if (!ok(s.settings.defaultAccountId)) s.settings.defaultAccountId = spending[0]?.id || null;
  const reserve = s.settings.reserveAccountId;
  const invalid = !ok(reserve) || reserve === s.settings.defaultAccountId;
  if (invalid && (autoReserve || reserve)) {
    s.settings.reserveAccountId = autoReserve ? spending.find((a) => a.id !== s.settings.defaultAccountId)?.id || null : null;
  }
}

export function updateSettings(patch) {
  commit((s) => {
    Object.assign(s.settings, patch);
    if (patch.refill) s.settings.refill = { ...s.settings.refill, ...patch.refill };
    fixAccountRoles(s, { autoReserve: false });
  });
}

/**
 * Papel de uma conta de gasto: 'spend' (gastos do dia), 'reserve' (de onde
 * vêm os resgates) ou 'none'. Trocar a de gastos com a reserva inverte as duas.
 * Devolve a conta que assumiu os gastos do dia, se mudou por consequência.
 */
export function setAccountRole(id, role) {
  return commit((s) => {
    const st = s.settings;
    const others = s.accounts.filter((a) => a.kind === 'spending' && a.id !== id);
    if (role === 'spend') {
      if (st.reserveAccountId === id) st.reserveAccountId = st.defaultAccountId !== id ? st.defaultAccountId : null;
      st.defaultAccountId = id;
      return null;
    }
    let moved = null;
    if (st.defaultAccountId === id) {
      if (!others.length) return null; // sempre existe uma conta para os gastos do dia
      st.defaultAccountId = others[0].id;
      moved = others[0];
    }
    if (role === 'reserve') st.reserveAccountId = id;
    else if (st.reserveAccountId === id) st.reserveAccountId = null;
    fixAccountRoles(s, { autoReserve: false });
    return moved;
  });
}

export function setSetupStep(step) {
  commit((s) => { s.setupStep = step; });
}

export function finishSetup() {
  commit((s) => { s.setupDone = true; delete s.setupStep; });
}

// ---------- faturas de cartão ----------

/** A fatura da chave (ou null). Lança se a despesa não existe mais ou deixou de ser cartão. */
function invoiceOf(s, key) {
  const p = parseInvoiceKey(key);
  const exp = p && s.expenses.find((e) => e.id === p.expenseId);
  if (!exp || !exp.isCard) throw new Error('Esta fatura não existe mais.');
  return s.invoices[key] || null;
}

/** Nome, valor e dia da compra já conferidos. `date` vazio (ou ausente) quer dizer sem data. */
function cleanItem({ name, amount, date } = {}) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Informe o valor.');
  const hasDate = date != null && date !== '';
  if (hasDate && !validItemDate(date)) throw new Error('Informe uma data válida.');
  return { name: String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX), amount, date: hasDate ? date : null };
}

/** Grava os campos conferidos no gasto; sem data, a chave `date` não existe. */
function writeItem(item, { name, amount, date }) {
  item.name = name;
  item.amount = amount;
  if (date) item.date = date; else delete item.date;
  return item;
}

/** Lança um gasto na fatura (o primeiro cria a fatura). `at` é a posição, para desfazer uma remoção. */
export function addInvoiceItem(key, input, at = null) {
  const clean = cleanItem(input);
  return commit((s) => {
    const inv = invoiceOf(s, key) || { items: [] };
    const item = writeItem({ id: newId('it') }, clean);
    const i = Number.isInteger(at) && at >= 0 && at <= inv.items.length ? at : inv.items.length;
    inv.items.splice(i, 0, item);
    s.invoices[key] = inv;
    return item;
  });
}

/** Troca nome, valor e dia da compra de um gasto. Devolve o gasto, ou null se ele não existe mais. */
export function updateInvoiceItem(key, itemId, input) {
  const clean = cleanItem(input);
  return commit((s) => {
    const item = invoiceOf(s, key)?.items.find((x) => x.id === itemId);
    return item ? writeItem(item, clean) : null;
  });
}

/**
 * Remove um gasto; sem gastos, a fatura deixa de existir.
 * Devolve { item, index, closed } (o que "Desfazer" precisa) ou null.
 */
export function removeInvoiceItem(key, itemId) {
  return commit((s) => {
    const inv = invoiceOf(s, key);
    const index = inv ? inv.items.findIndex((x) => x.id === itemId) : -1;
    if (index < 0) return null;
    const closed = inv.closed === true;
    const [item] = inv.items.splice(index, 1);
    if (!inv.items.length) delete s.invoices[key];
    return { item, index, closed };
  });
}

/** Fecha a fatura (o mês passa a valer a soma dos gastos) ou reabre. Devolve se mudou. */
export function setInvoiceClosed(key, closed) {
  return commit((s) => {
    const inv = invoiceOf(s, key);
    if (!inv || (inv.closed === true) === !!closed) return false;
    if (closed) inv.closed = true; else delete inv.closed;
    return true;
  });
}
