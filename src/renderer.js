import {
  MESES_CURTOS,
  MESES_COMPLETOS,
  formatBRL,
  formatNum,
  formatPct,
  extractYearMonth,
  getAvailableYears,
  getBaseLancamentosFC,
  getContasReceberConsolidado,
  computeFluxoCaixa,
  computeDashboardRankings,
  computeDREPeriodo,
  computeDREComparativaAnual,
  computeProdutosMetrics,
  computeInsumosMetrics,
  computeInsumoConsumoMedioPorProdutos,
  computeFichaTecnicaMetrics,
  computeBancosSaldo,
  computeBancoPeriodo,
  filterMovimentosBanco,
  sincronizarOrdensMRP,
  nextCode
} from './engine.js';
import {
  renderBarChartEntradasSaidas,
  renderLineChartSaldoAcumulado,
  renderDonutChartCurvaABC
} from './charts.js';

const VIEW_META = {
  menu: { title: 'Menu Inicial', subtitle: 'Navegação, Cadastros, Ficha Técnica, DRE Mensal, Automação e Indicadores' },
  dashboard: { title: 'Dashboard Executivo Interativo', subtitle: 'KPIs em tempo real, evolução mensal de caixa e distribuição da Curva ABC' },
  vendas: { title: 'Cadastro e Registro de Vendas', subtitle: 'Grava a venda, calcula custo/margem, baixa o estoque e integra Contas a Receber e Caixa' },
  receber: { title: 'Contas a Receber', subtitle: 'Títulos manuais e faturamentos automáticos vinculados às vendas' },
  pagar: { title: 'Contas a Pagar', subtitle: 'Obrigações pagas e pendentes com baixa por banco e saldo ao vivo' },
  bancos: { title: 'Bancos e Contas Bancárias', subtitle: 'Cadastro de bancos, saldo inicial, baixas realizadas e saldo ao vivo por conta' },
  fluxo: { title: 'Fluxo de Caixa Matricial por Categoria', subtitle: 'Matriz mensal de Entradas, Saídas, Saldo Líquido e Saldo Acumulado' },
  'base-fc': { title: 'Base Analítica de Lançamentos (FC)', subtitle: 'Consolidação automática de Fluxo de Caixa, Vendas (Receita & CMV) e Contas a Pagar' },
  dre: { title: 'DRE e Indicadores', subtitle: 'Demonstrativo do Resultado do Exercício por Caixa e Visão Gerencial por Competência' },
  produtos: { title: 'Produtos e Estoque (LEC / PP / ES / Curva ABC)', subtitle: 'Gestão de estoque, Lote Econômico de Compra, Ponto de Pedido e classificação ABC' },
  insumos: { title: 'Cadastro de Insumos de Estoque', subtitle: 'Matérias-primas e componentes consumidos pela Ficha Técnica no Acabamento' },
  ficha: { title: 'Ficha Técnica (BOM)', subtitle: 'Composição de insumos por produto acabado e custo de produção' },
  movimentacao: { title: 'Movimentações de Estoque', subtitle: 'Entradas, Saídas e Acabamento com baixa automática de insumos da Ficha Técnica' },
  clientes: { title: 'Cadastro de Clientes', subtitle: 'Base de clientes pessoa física e jurídica' },
  fornecedores: { title: 'Cadastro de Fornecedores', subtitle: 'Base de fornecedores e contatos comerciais' },
  'plano-contas': { title: 'Plano de Contas', subtitle: 'Classificação contábil de Receitas, Custos, Impostos e Despesas' }
};

let db = null;
let currentView = 'menu';
let currentCsvExport = { filename: 'sigma.csv', rows: [] };

const state = {
  dashAno: 2026,
  dashMes: 0,
  dashStatus: 'Todos',
  fcAno: 2026,
  fcStatus: 'Todos',
  dreAno: 2024,
  dreMes: 2, // Fevereiro por padrão como na planilha
  dreTab: 'caixa',
  fichaTab: 'itens',
  selectedBanco: '',
  bancosAno: 'Todos',
  bancosMes: 0,
  search: {}
};

// ---------------- Helpers UI ----------------
function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(msg, type = 'success') {
  const box = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

const WEB_STORAGE_KEY = 'sigma_ferragens_db_v1';
const SEED_JSON_URL = new URL('../data/seed_data.json', import.meta.url).href;

function downloadBrowserBlob(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const platformAPI = window.sigmaAPI || {
  async loadDb() {
    try {
      const saved = localStorage.getItem(WEB_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && Array.isArray(parsed.produtos) && Array.isArray(parsed.bancos)) {
          return parsed;
        }
      }
    } catch (_) {
      // Fallback para seed_data.json caso localStorage esteja indisponível/corrompido
    }
    const resp = await fetch(SEED_JSON_URL, { cache: 'no-store' });
    if (!resp.ok) throw new Error(`Falha ao carregar base inicial (${resp.status})`);
    const seed = await resp.json();
    try { localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(seed)); } catch (_) {}
    return seed;
  },
  async saveDb(data) {
    try {
      localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(data));
      return true;
    } catch (err) {
      console.warn('Não foi possível salvar no localStorage:', err);
      return false;
    }
  },
  async resetDb() {
    const resp = await fetch(SEED_JSON_URL, { cache: 'no-store' });
    if (!resp.ok) throw new Error('Falha ao recarregar dados originais');
    const seed = await resp.json();
    try { localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(seed)); } catch (_) {}
    return seed;
  },
  async exportCsv({ defaultName, csvContent }) {
    downloadBrowserBlob(defaultName || 'sigma.csv', '\uFEFF' + (csvContent || ''), 'text/csv;charset=utf-8;');
    return { canceled: false, filePath: defaultName || 'sigma.csv' };
  },
  async printPdf() {
    window.print();
    return { canceled: false, filePath: 'Impressão / Salvar como PDF do navegador' };
  },
  async exportBackup(data) {
    const name = `sigma_ferragens_backup_${new Date().toISOString().slice(0, 10)}.json`;
    downloadBrowserBlob(name, JSON.stringify(data, null, 2), 'application/json;charset=utf-8;');
    return { canceled: false, filePath: name };
  },
  async importBackup() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.json,application/json';
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (!file) return resolve({ canceled: true });
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const data = JSON.parse(String(reader.result || '{}'));
            if (!data.produtos || !data.bancos) throw new Error('Arquivo JSON inválido.');
            try { localStorage.setItem(WEB_STORAGE_KEY, JSON.stringify(data)); } catch (_) {}
            resolve({ canceled: false, data });
          } catch (err) {
            reject(err);
          }
        };
        reader.onerror = () => reject(new Error('Erro ao ler o arquivo selecionado.'));
        reader.readAsText(file, 'utf-8');
      });
      input.click();
    });
  }
};

async function persistDb(msg) {
  await platformAPI.saveDb(db);
  if (msg) toast(msg, 'success');
}

function openModal(title, html, onMount) {
  document.getElementById('modal-title').textContent = title;
  const body = document.getElementById('modal-body');
  body.innerHTML = html;
  document.getElementById('modal-backdrop').style.display = 'flex';
  if (onMount) onMount(body);
  enhanceContainer(body);
}

function closeModal() {
  document.getElementById('modal-backdrop').style.display = 'none';
}

function setCsvData(filename, headers, rows) {
  const escapeCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [headers.map(escapeCell).join(';'), ...rows.map(r => r.map(escapeCell).join(';'))];
  currentCsvExport = { filename, csvContent: lines.join('\r\n') };
}

function navigate(view) {
  currentView = view;
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  const meta = VIEW_META[view] || VIEW_META.menu;
  document.getElementById('page-title').textContent = meta.title;
  document.getElementById('page-subtitle').textContent = meta.subtitle;
  document.getElementById('btn-back-menu').style.display = view === 'menu' ? 'none' : 'inline-flex';
  renderCurrentView();
}

function ordenarCurvaABC() {
  const prodMetrics = computeProdutosMetrics(db);
  const orderMap = new Map(
    [...prodMetrics.rows]
      .sort((a, b) => b.consumoAnualRS - a.consumoAnualRS)
      .map((r, idx) => [r.codigo, idx])
  );
  db.produtos.sort((a, b) => (orderMap.get(a.codigo) ?? 9999) - (orderMap.get(b.codigo) ?? 9999));
}

// ---------------- Global UI Enhancers (Ordenação de Selects e Tabelas) ----------------
let isEnhancingDom = false;

function isSentinelOption(opt) {
  const val = String(opt.value ?? '');
  const txt = String(opt.textContent ?? '').trim();
  return val === '' || val === 'Todos' || val === 'Todas' || val === '__TODOS__' || txt.startsWith('- (');
}

function isMonthSelect(sel) {
  if (sel.id === 'dre-mes' || sel.id === 'bco-mes') return true;
  const opts = Array.from(sel.options).filter(o => !isSentinelOption(o) && o.value !== '0');
  if (opts.length !== 12) return false;
  return opts.every(o => /^\d{1,2}$/.test(o.value) && Number(o.value) >= 1 && Number(o.value) <= 12);
}

function sortSelectOptions(sel) {
  if (!sel || sel.dataset.selectSorted === '1') return;
  const opts = Array.from(sel.options);
  if (opts.length <= 1) {
    sel.dataset.selectSorted = '1';
    return;
  }

  const prevVal = sel.value;
  const hasExplicitSelected = Boolean(sel.querySelector('option[selected]'));

  if (isMonthSelect(sel)) {
    const sentinels = opts.filter(o => isSentinelOption(o) || o.value === '0');
    const months = opts.filter(o => !isSentinelOption(o) && o.value !== '0')
      .sort((a, b) => Number(a.value) - Number(b.value));
    opts.forEach(o => o.remove());
    for (const o of [...sentinels, ...months]) sel.appendChild(o);
  } else {
    const sentinels = opts.filter(isSentinelOption);
    const regular = opts.filter(o => !isSentinelOption(o)).sort((a, b) =>
      a.textContent.trim().localeCompare(b.textContent.trim(), 'pt-BR', { sensitivity: 'base', numeric: true })
    );
    opts.forEach(o => o.remove());
    for (const o of [...sentinels, ...regular]) sel.appendChild(o);
  }

  if (hasExplicitSelected || prevVal === '' || prevVal === 'Todos' || prevVal === 'Todas' || prevVal === '0') {
    if (Array.from(sel.options).some(o => o.value === prevVal)) {
      sel.value = prevVal;
    }
  } else if (sel.options.length > 0) {
    sel.selectedIndex = 0;
  }
  sel.dataset.selectSorted = '1';
}

function parseSortCellValue(td) {
  if (!td) return { type: 'empty', val: '' };
  const raw = String(td.textContent ?? '').replace(/\u00A0/g, ' ').trim();
  if (!raw || raw === '-' || raw === '—') return { type: 'empty', val: '' };

  // ISO date or datetime: YYYY-MM-DD[ HH:MM:SS]
  const isoMatch = raw.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?$/);
  if (isoMatch) {
    return { type: 'date', val: `${isoMatch[1]} ${isoMatch[2] || '00:00:00'}` };
  }

  // BR date: DD/MM/YYYY
  const brDate = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (brDate) {
    return { type: 'date', val: `${brDate[3]}-${brDate[2]}-${brDate[1]}` };
  }

  // Currency, percentage or formatted Brazilian numbers (e.g. "+R$ 1.259,80", "-R$ 400,00", "18,5%", "1.234", "20 un.")
  const numCandidate = raw
    .replace(/R\$/gi, '')
    .replace(/\b(un\.?|m²|m2|kg|pc|lt|br|d)\b/gi, '')
    .replace(/%/g, '')
    .replace(/\s+/g, '')
    .trim();

  if (/^[+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+)?$/.test(numCandidate)) {
    const normalized = numCandidate.replace(/\./g, '').replace(',', '.');
    const parsed = Number(normalized);
    if (Number.isFinite(parsed)) return { type: 'num', val: parsed };
  }
  if (/^[+-]?\d+\.\d+$/.test(numCandidate)) {
    const parsed = Number(numCandidate);
    if (Number.isFinite(parsed)) return { type: 'num', val: parsed };
  }

  return { type: 'str', val: raw };
}

function sortTableByColumn(table, colIdx, dir) {
  const tbody = table.tBodies[0];
  if (!tbody) return;
  const allRows = Array.from(tbody.rows);
  const fixedRows = [];
  const sortableRows = [];

  for (const tr of allRows) {
    const isColspanPlaceholder = tr.cells.length === 1 && tr.cells[0].colSpan > 1;
    if (tr.classList.contains('total-row') || isColspanPlaceholder) {
      fixedRows.push(tr);
    } else {
      sortableRows.push(tr);
    }
  }
  if (sortableRows.length <= 1) return;

  const mult = dir === 'desc' ? -1 : 1;
  sortableRows.sort((rowA, rowB) => {
    const a = parseSortCellValue(rowA.cells[colIdx]);
    const b = parseSortCellValue(rowB.cells[colIdx]);
    if (a.type === 'empty' && b.type === 'empty') return 0;
    if (a.type === 'empty') return 1;
    if (b.type === 'empty') return -1;

    if (a.type === 'num' && b.type === 'num') return (a.val - b.val) * mult;
    if (a.type === 'date' && b.type === 'date') return a.val.localeCompare(b.val) * mult;
    return String(a.val).localeCompare(String(b.val), 'pt-BR', { sensitivity: 'base', numeric: true }) * mult;
  });

  isEnhancingDom = true;
  try {
    for (const tr of sortableRows) tbody.appendChild(tr);
    for (const tr of fixedRows) tbody.appendChild(tr);
  } finally {
    isEnhancingDom = false;
  }

  const ths = Array.from(table.tHead ? table.tHead.querySelectorAll('th') : []);
  ths.forEach((th, idx) => {
    if (!th.classList.contains('sortable-th')) return;
    const ind = th.querySelector('.sort-ind');
    if (idx === colIdx) {
      th.dataset.sortDir = dir;
      th.classList.toggle('sort-asc', dir === 'asc');
      th.classList.toggle('sort-desc', dir === 'desc');
      if (ind) ind.textContent = dir === 'asc' ? '▲' : '▼';
    } else {
      delete th.dataset.sortDir;
      th.classList.remove('sort-asc', 'sort-desc');
      if (ind) ind.textContent = '⇅';
    }
  });
}

function enhanceContainer(container) {
  if (!container || isEnhancingDom) return;
  isEnhancingDom = true;
  try {
    container.querySelectorAll('select').forEach(sel => sortSelectOptions(sel));

    container.querySelectorAll('table').forEach(table => {
      const theadRow = table.tHead && table.tHead.rows[table.tHead.rows.length - 1];
      if (!theadRow) return;
      Array.from(theadRow.cells).forEach((th, colIdx) => {
        if (th.dataset.sortableReady === '1') return;
        const label = th.textContent.replace(/[⇅▲▼]/g, '').trim();
        if (!label || /^a[cç][oõ]es$/i.test(label) || th.colSpan > 1) return;
        th.classList.add('sortable-th');
        th.dataset.sortableReady = '1';
        th.dataset.colIdx = String(colIdx);
        th.title = `Ordenar por ${label} (crescente / decrescente)`;
        const ind = document.createElement('span');
        ind.className = 'sort-ind';
        ind.textContent = '⇅';
        th.appendChild(ind);
      });
    });
  } finally {
    isEnhancingDom = false;
  }
}

function attachDelegatedUiEnhancers(container) {
  if (!container || container.dataset.uiEnhanced === '1') return;
  container.dataset.uiEnhanced = '1';

  container.addEventListener('click', e => {
    const th = e.target.closest('th.sortable-th');
    if (!th || !container.contains(th)) return;
    const table = th.closest('table');
    if (!table) return;
    const colIdx = Number(th.dataset.colIdx ?? th.cellIndex);
    const nextDir = th.dataset.sortDir === 'asc' ? 'desc' : 'asc';
    sortTableByColumn(table, colIdx, nextDir);
  });

  const observer = new MutationObserver(() => {
    if (!isEnhancingDom) enhanceContainer(container);
  });
  observer.observe(container, { childList: true, subtree: true });
}

function setupGlobalUiEnhancers() {
  attachDelegatedUiEnhancers(document.getElementById('main-content'));
  attachDelegatedUiEnhancers(document.getElementById('modal-body'));
}

// ---------------- Renderers ----------------
function renderCurrentView() {
  const root = document.getElementById('main-content');
  if (!db) return;

  switch (currentView) {
    case 'menu': renderMenuInicial(root); break;
    case 'dashboard': renderDashboard(root); break;
    case 'vendas': renderVendas(root); break;
    case 'receber': renderContasReceber(root); break;
    case 'pagar': renderContasPagar(root); break;
    case 'bancos': renderBancos(root); break;
    case 'fluxo': renderFluxoCaixa(root); break;
    case 'base-fc': renderBaseLancamentosFC(root); break;
    case 'dre': renderDRE(root); break;
    case 'produtos': renderProdutos(root); break;
    case 'insumos': renderInsumos(root); break;
    case 'ficha': renderFichaTecnica(root); break;
    case 'movimentacao': renderMovimentacoes(root); break;
    case 'clientes': renderClientes(root); break;
    case 'fornecedores': renderFornecedores(root); break;
    case 'plano-contas': renderPlanoContas(root); break;
    default: renderMenuInicial(root);
  }
  enhanceContainer(root);
}

// 1. MENU INICIAL
function renderMenuInicial(root) {
  const fc = computeFluxoCaixa(db, state.fcAno, state.fcStatus);
  const prod = computeProdutosMetrics(db);
  const dre = computeDREPeriodo(db, state.dreAno, state.dreMes);
  const ins = computeInsumosMetrics(db);

  const modules = [
    { view: 'fluxo', icon: '💹', title: 'Fluxo de Caixa', desc: 'Matriz Mensal (Entradas, Saídas e Saldo)' },
    { view: 'produtos', icon: '📦', title: 'Produtos e Estoque', desc: 'Custo de Pedido, LEC, ES, PP e Curva ABC' },
    { view: 'insumos', icon: '🔩', title: 'Insumos', desc: 'Cadastro de Insumos e Saldo de Estoque' },
    { view: 'ficha', icon: '🧩', title: 'Ficha Técnica', desc: 'Insumos por Produto Acabado e Baixa no Acabamento' },
    { view: 'movimentacao', icon: '🔄', title: 'Movimentação de Estoque', desc: 'Entradas, Acabamento de Produtos e Saídas/Vendas' },
    { view: 'vendas', icon: '🛒', title: 'Vendas', desc: 'Histórico de Vendas, Margem Bruta e Baixa Automática' },
    { view: 'pagar', icon: '📤', title: 'Contas a Pagar', desc: 'Obrigações Pagas, Pendentes e Baixa por Banco' },
    { view: 'bancos', icon: '🏦', title: 'Bancos e Contas', desc: 'Cadastro de Bancos e Saldo Ao Vivo por Conta' },
    { view: 'receber', icon: '📥', title: 'Contas a Receber', desc: 'Recebimentos e Títulos em Aberto' },
    { view: 'dre', icon: '📑', title: 'DRE e Indicadores', desc: 'DRE com Filtro por Mês/Ano e Competência' },
    { view: 'dashboard', icon: '📊', title: 'Dashboard', desc: 'Painel Executivo Geral com Gráficos' },
    { view: 'clientes', icon: '👥', title: 'Cadastro de Clientes', desc: 'Base de Clientes e Contatos' },
    { view: 'fornecedores', icon: '🏭', title: 'Cadastro de Fornecedores', desc: 'Base de Fornecedores e Contatos' },
    { view: 'plano-contas', icon: '🗂️', title: 'Plano de Contas', desc: 'Classificação de Receitas e Despesas' },
    { view: 'base-fc', icon: '📒', title: 'Base Lançamentos FC', desc: 'Razão analítico consolidado do Fluxo de Caixa' }
  ];

  setCsvData('sigma_indicadores_resumo.csv', ['Indicador', 'Valor'], [
    [`Entradas Fluxo de Caixa (${state.fcAno})`, fc.totalEntradasAno.toFixed(2)],
    [`Saídas Fluxo de Caixa (${state.fcAno})`, fc.totalSaidasAno.toFixed(2)],
    [`Saldo Acumulado (${state.fcAno})`, fc.saldoFinalAno.toFixed(2)],
    ['Valor Consumo Anual Curva ABC', prod.totais.totalConsumoAnualRS.toFixed(2)],
    ['Total de Itens em Estoque (Un.)', prod.totais.totalUnidades],
    [`Lucro Líquido DRE (${MESES_COMPLETOS[state.dreMes]}/${state.dreAno})`, dre.lucroLiquido.toFixed(2)]
  ]);

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card dark">
        <div class="kpi-label">Entradas Fluxo (${state.fcAno})</div>
        <div class="kpi-value">${formatBRL(fc.totalEntradasAno)}</div>
        <div class="kpi-sub">Filtro: ${state.fcStatus}</div>
      </div>
      <div class="kpi-card dark">
        <div class="kpi-label">Saídas Fluxo (${state.fcAno})</div>
        <div class="kpi-value">${formatBRL(fc.totalSaidasAno)}</div>
        <div class="kpi-sub">Filtro: ${state.fcStatus}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Saldo Acumulado (${state.fcAno})</div>
        <div class="kpi-value ${fc.saldoFinalAno >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(fc.saldoFinalAno)}</div>
        <div class="kpi-sub">Entradas - Saídas no ano</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Consumo Anual Curva ABC</div>
        <div class="kpi-value">${formatBRL(prod.totais.totalConsumoAnualRS)}</div>
        <div class="kpi-sub">${formatNum(prod.totais.totalUnidades)} un. em estoque (${formatBRL(prod.totais.totalValorEstoque)})</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Lucro Líquido DRE (${MESES_COMPLETOS[state.dreMes]}/${state.dreAno})</div>
        <div class="kpi-value ${dre.lucroLiquido >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(dre.lucroLiquido)}</div>
        <div class="kpi-sub">Margem: ${formatPct(dre.pctLucroLiquido)} · Insumos alerta: ${ins.totalAlertas}</div>
      </div>
    </div>

    <div class="menu-grid">
      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">📁 Módulos, Cadastros e Ficha Técnica</span>
        </div>
        <div class="panel-body">
          <div class="module-cards-grid">
            ${modules.map(m => `
              <button class="module-card" data-nav="${m.view}">
                <span class="module-card-icon">${m.icon}</span>
                <div>
                  <div class="module-card-title">${m.title}</div>
                  <div class="module-card-desc">${m.desc}</div>
                </div>
              </button>
            `).join('')}
          </div>
        </div>
      </div>

      <div>
        <div class="panel">
          <div class="panel-header dark">
            <span class="panel-title">⚡ Ações Rápidas (Automações)</span>
          </div>
          <div class="panel-body">
            <div class="quick-actions-list">
              <button class="quick-action-btn highlight" id="qa-venda">🛒 Registrar Venda</button>
              <button class="quick-action-btn" id="qa-produto">➕ Cadastrar Produto</button>
              <button class="quick-action-btn" id="qa-cliente">➕ Cadastrar Cliente</button>
              <button class="quick-action-btn" id="qa-fornecedor">➕ Cadastrar Fornecedor</button>
              <button class="quick-action-btn" id="qa-banco">🏦 Cadastrar Banco</button>
              <button class="quick-action-btn" id="qa-abc">⚙ Ordenar Curva ABC</button>
              <button class="quick-action-btn" id="qa-atualizar">⚡ Atualizar Sistema</button>
            </div>
            <div style="border-top:1px solid #E5E7EB;padding-top:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
              <span style="font-size:12px;color:#6B7280;">Deseja restaurar os dados originais da planilha?</span>
              <button class="btn btn-danger btn-sm" id="qa-reset">↺ Restaurar Planilha</button>
            </div>
          </div>
        </div>

        <div class="panel">
          <div class="panel-header">
            <span class="panel-title">🚨 Alertas Operacionais e MRP em Tempo Real</span>
          </div>
          <div class="panel-body">
            ${renderAlertsSummary(prod, ins)}
          </div>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-top:16px;">
      <div class="panel-header dark">
        <span class="panel-title">🎓 Integrantes do Grupo de Trabalho</span>
        <span class="badge badge-dark">Sigma Ferragens · Projeto Integrado</span>
      </div>
      <div class="panel-body">
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;">
          ${[
            'Ademar Junior Aquino Almeida',
            'Igor Ismael de Souza Silva',
            'Leandro José Batista',
            'Juan Santos Dionízio'
          ].map((nome, idx) => `
            <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;border:1px solid #E5E7EB;border-left:4px solid #F8A818;border-radius:8px;background:#FFFDF7;">
              <span class="badge badge-dark">${idx + 1}</span>
              <strong style="color:#1E2126;font-size:13px;">${nome}</strong>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-nav]').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.nav));
  });
  root.querySelector('#qa-venda').addEventListener('click', () => openQuickVendaModal());
  root.querySelector('#qa-produto').addEventListener('click', () => { navigate('produtos'); });
  root.querySelector('#qa-cliente').addEventListener('click', () => { navigate('clientes'); });
  root.querySelector('#qa-fornecedor').addEventListener('click', () => { navigate('fornecedores'); });
  root.querySelector('#qa-banco').addEventListener('click', () => { navigate('bancos'); });
  root.querySelector('#qa-abc').addEventListener('click', async () => {
    ordenarCurvaABC();
    await persistDb('Curva ABC ordenada por Consumo Anual decrescente!');
    renderCurrentView();
  });
  root.querySelector('#qa-atualizar').addEventListener('click', () => {
    renderCurrentView();
    toast('Todos os cálculos e indicadores atualizados!', 'success');
  });
  root.querySelector('#qa-reset').addEventListener('click', async () => {
    if (!confirm('Restaurar todos os dados para o estado original da planilha? As alterações locais serão substituídas.')) return;
    db = await platformAPI.resetDb();
    sincronizarOrdensMRP(db);
    await platformAPI.saveDb(db);
    toast('Dados restaurados a partir da base original!', 'success');
    renderCurrentView();
  });
}

function renderAlertsSummary(prod, ins) {
  const prodCrit = prod.rows.filter(r => r.statusNivel !== 'ok');
  const insCrit = ins.rows.filter(r => r.alerta !== 'OK');
  const receberPend = getContasReceberConsolidado(db).filter(c => c.status === 'Pendente');
  const pagarPend = (db.contasPagar || []).filter(c => c.status === 'Pendente');
  const opsPend = (db.ordensProducao || []).filter(o => o.status === 'Pendente');
  const ocsPend = (db.ordensCompraInsumos || []).filter(o => o.status === 'Pendente');

  return `
    <div style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span>📥 Contas a Receber Pendentes (${receberPend.length})</span>
        <strong class="val-pos">${formatBRL(receberPend.reduce((s,c)=>s+Number(c.valor||0),0))}</strong>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span>📤 Contas a Pagar Pendentes (${pagarPend.length})</span>
        <strong class="val-neg">${formatBRL(pagarPend.reduce((s,c)=>s+Number(c.valor||0),0))}</strong>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span>📦 Produtos p/ Reposição (PP / Mín.)</span>
        <span class="badge ${prodCrit.length ? 'badge-crit' : 'badge-ok'}">${prodCrit.length} item(ns)</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span>🔩 Insumos Abaixo do Mínimo</span>
        <span class="badge ${insCrit.length ? 'badge-warn' : 'badge-ok'}">${insCrit.length} item(ns)</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span>🏭 Ordens de Produção (OP) Pendentes</span>
        <span class="badge ${opsPend.length ? 'badge-info' : 'badge-ok'}">${opsPend.length} OP(s)</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <span>🛒 Ordens de Compra Insumos (OC)</span>
        <span class="badge ${ocsPend.length ? 'badge-warn' : 'badge-ok'}">${ocsPend.length} OC(s)</span>
      </div>
      <button class="btn btn-secondary btn-sm" data-nav="movimentacao" style="margin-top:4px;">⚙ Abrir Ordens MRP (OP / OC)</button>
    </div>
  `;
}

// 2. DASHBOARD
function renderDashboard(root) {
  const years = getAvailableYears(db);
  const fc = computeFluxoCaixa(db, state.dashAno, state.dashStatus);
  const prod = computeProdutosMetrics(db);
  const rank = computeDashboardRankings(db, state.dashAno, state.dashMes, state.dashStatus);
  const classeA = prod.resumoABC.find(c => c.classe === 'Classe A') || { qtdItens: 0 };

  const hasMesFilter = Number(state.dashMes) > 0;
  const anoLabel = String(state.dashAno) === 'Todos' ? 'Todos os Anos' : String(state.dashAno);
  const mesLabel = hasMesFilter ? MESES_COMPLETOS[Number(state.dashMes)] : 'Todos os Meses';
  const periodoLabel = `${mesLabel} / ${anoLabel}`;

  const entradasKpi = hasMesFilter ? fc.totalEntradasMes[Number(state.dashMes) - 1] : fc.totalEntradasAno;
  const saidasKpi = hasMesFilter ? fc.totalSaidasMes[Number(state.dashMes) - 1] : fc.totalSaidasAno;
  const saldoKpi = hasMesFilter ? fc.saldoMes[Number(state.dashMes) - 1] : fc.saldoFinalAno;

  const topCli = rank.topClientes[0] || null;
  const topForn = rank.topFornecedores[0] || null;
  const topProd = rank.topProdutos[0] || null;
  const topBco = rank.vendasPorBanco[0] || null;
  const topPagto = rank.vendasPorPagamento[0] || null;

  setCsvData(`dashboard_${state.dashAno}_${state.dashMes}_${state.dashStatus}.csv`,
    ['Mês', 'Entradas (R$)', 'Saídas (R$)', 'Saldo Mês (R$)', 'Saldo Acumulado (R$)'],
    MESES_CURTOS.map((m, i) => [
      m,
      fc.totalEntradasMes[i].toFixed(2),
      fc.totalSaidasMes[i].toFixed(2),
      fc.saldoMes[i].toFixed(2),
      fc.saldoAcumulado[i].toFixed(2)
    ])
  );

  root.innerHTML = `
    <div class="filters-bar">
      <div class="filter-group">
        <label>Ano:</label>
        <select id="dash-ano">
          <option value="Todos" ${String(state.dashAno) === 'Todos' ? 'selected' : ''}>Todos os Anos</option>
          ${years.map(y => `<option value="${y}" ${String(y) === String(state.dashAno) ? 'selected' : ''}>${y}</option>`).join('')}
        </select>
      </div>
      <div class="filter-group">
        <label>Mês:</label>
        <select id="dash-mes">
          ${MESES_COMPLETOS.map((m, idx) => `<option value="${idx}" ${Number(state.dashMes) === idx ? 'selected' : ''}>${m}</option>`).join('')}
        </select>
      </div>
      <div class="filter-group">
        <label>Status:</label>
        <select id="dash-status">
          ${['Todos', 'Realizado', 'Previsto', 'Pago', 'Pendente', 'Concluida'].map(s =>
            `<option value="${s}" ${s === state.dashStatus ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
      </div>
      ${(hasMesFilter || String(state.dashAno) === 'Todos') ? `<button class="btn btn-secondary btn-sm" id="dash-reset-filtros">Limpar Período</button>` : ''}
      <div style="margin-left:auto;display:flex;gap:8px;">
        <button class="btn btn-secondary btn-sm" data-nav="fluxo">💹 Fluxo de Caixa</button>
        <button class="btn btn-secondary btn-sm" data-nav="produtos">📦 Produtos &amp; LEC</button>
        <button class="btn btn-secondary btn-sm" data-nav="dre">📑 DRE Mensal</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card dark">
        <div class="kpi-label">Entradas (${esc(periodoLabel)})</div>
        <div class="kpi-value">${formatBRL(entradasKpi)}</div>
      </div>
      <div class="kpi-card dark">
        <div class="kpi-label">Saídas (${esc(periodoLabel)})</div>
        <div class="kpi-value">${formatBRL(saidasKpi)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Saldo (${esc(periodoLabel)})</div>
        <div class="kpi-value ${saldoKpi >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(saldoKpi)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Vendas no Período (${rank.totais.qtdVendas})</div>
        <div class="kpi-value val-pos">${formatBRL(rank.totais.valorVendido)}</div>
        <div class="kpi-sub">Ticket Médio: ${formatBRL(rank.totais.ticketMedio)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Valor Estoque Produtos</div>
        <div class="kpi-value">${formatBRL(prod.totais.totalValorEstoque)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Itens Classe A (ABC)</div>
        <div class="kpi-value">${classeA.qtdItens}</div>
      </div>
    </div>

    <!-- Destaques de Rankings do Período -->
    <div class="kpi-grid" style="margin-top:-6px;">
      <div class="kpi-card" style="border-left:4px solid #F59E0B;">
        <div class="kpi-label">🏆 Top Cliente (${esc(periodoLabel)})</div>
        <div style="font-size:15px;font-weight:800;color:#1E2126;margin:4px 0;">${esc(topCli ? topCli.nome : '-')}</div>
        <div class="kpi-sub">${topCli ? `${formatBRL(topCli.valor)} · ${topCli.qtd} compra(s) (${formatPct(topCli.pct)})` : 'Sem compras no período'}</div>
      </div>
      <div class="kpi-card" style="border-left:4px solid #3B82F6;">
        <div class="kpi-label">🏭 Top Fornecedor (${esc(periodoLabel)})</div>
        <div style="font-size:15px;font-weight:800;color:#1E2126;margin:4px 0;">${esc(topForn ? topForn.nome : '-')}</div>
        <div class="kpi-sub">${topForn ? `${formatBRL(topForn.valor)} · ${topForn.qtd} título(s) (${formatPct(topForn.pct)})` : 'Sem compras no período'}</div>
      </div>
      <div class="kpi-card" style="border-left:4px solid #10B981;">
        <div class="kpi-label">📦 Produto Mais Vendido</div>
        <div style="font-size:15px;font-weight:800;color:#1E2126;margin:4px 0;">${esc(topProd ? topProd.descricao : '-')}</div>
        <div class="kpi-sub">${topProd ? `${formatNum(topProd.qtdVendida)} un. · ${formatBRL(topProd.valor)} (${formatPct(topProd.pct)})` : 'Sem vendas no período'}</div>
      </div>
      <div class="kpi-card" style="border-left:4px solid #8B5CF6;">
        <div class="kpi-label">🏦 Banco que Mais Vendeu</div>
        <div style="font-size:15px;font-weight:800;color:#1E2126;margin:4px 0;">${esc(topBco ? topBco.nome : '-')}</div>
        <div class="kpi-sub">${topBco ? `${formatBRL(topBco.valor)} · ${topBco.qtd} venda(s) (${formatPct(topBco.pct)})` : 'Sem vendas no período'}</div>
      </div>
      <div class="kpi-card" style="border-left:4px solid #EC4899;">
        <div class="kpi-label">💳 Pagamento Mais Usado</div>
        <div style="font-size:15px;font-weight:800;color:#1E2126;margin:4px 0;">${esc(topPagto ? topPagto.nome : '-')}</div>
        <div class="kpi-sub">${topPagto ? `${formatBRL(topPagto.valor)} · ${topPagto.qtd} venda(s) (${formatPct(topPagto.pct)})` : 'Sem vendas no período'}</div>
      </div>
    </div>

    <!-- Rankings Comerciais Detalhados -->
    <div class="menu-grid">
      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">🏆 Top Clientes (Que Mais Compram) · ${esc(periodoLabel)}</span>
          <span style="font-size:12px;color:#FFD818;">${rank.topClientes.length} cliente(s)</span>
        </div>
        <div class="table-wrap" style="max-height:310px;">
          <table>
            <thead>
              <tr><th>#</th><th>Cliente</th><th class="num">Compras</th><th class="num">Ticket Médio</th><th class="num">Total Comprado</th><th class="num">% Part.</th></tr>
            </thead>
            <tbody>
              ${rank.topClientes.length ? rank.topClientes.map((c, idx) => `
                <tr>
                  <td><strong>${idx + 1}º</strong></td>
                  <td><strong>${esc(c.nome)}</strong></td>
                  <td class="num">${c.qtd}</td>
                  <td class="num">${formatBRL(c.ticketMedio)}</td>
                  <td class="num val-pos"><strong>${formatBRL(c.valor)}</strong></td>
                  <td class="num">${formatPct(c.pct)}</td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="text-align:center;color:#6B7280;padding:16px;">Nenhuma venda registrada neste período.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">🏭 Top Fornecedores (Compras Contas a Pagar) · ${esc(periodoLabel)}</span>
          <span style="font-size:12px;color:#FFD818;">${rank.topFornecedores.length} fornecedor(es)</span>
        </div>
        <div class="table-wrap" style="max-height:310px;">
          <table>
            <thead>
              <tr><th>#</th><th>Fornecedor</th><th class="num">Títulos</th><th class="num">Últ. Compra</th><th class="num">Total Comprado</th><th class="num">% Part.</th></tr>
            </thead>
            <tbody>
              ${rank.topFornecedores.length ? rank.topFornecedores.map((f, idx) => `
                <tr>
                  <td><strong>${idx + 1}º</strong></td>
                  <td><strong>${esc(f.nome)}</strong></td>
                  <td class="num">${f.qtd}</td>
                  <td class="num">${esc(f.ultimaData)}</td>
                  <td class="num val-neg"><strong>${formatBRL(f.valor)}</strong></td>
                  <td class="num">${formatPct(f.pct)}</td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="text-align:center;color:#6B7280;padding:16px;">Nenhuma compra de fornecedor neste período.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">📦 Top Produtos Vendidos · ${esc(periodoLabel)}</span>
          <span style="font-size:12px;color:#FFD818;">${formatNum(rank.totais.qtdUnidadesVendidas)} un. vendidas</span>
        </div>
        <div class="table-wrap" style="max-height:310px;">
          <table>
            <thead>
              <tr><th>#</th><th>Código</th><th>Produto</th><th class="num">Qtd.</th><th class="num">Faturamento</th><th class="num">Margem</th><th class="num">% Part.</th></tr>
            </thead>
            <tbody>
              ${rank.topProdutos.length ? rank.topProdutos.map((p, idx) => `
                <tr>
                  <td><strong>${idx + 1}º</strong></td>
                  <td><strong>${esc(p.codigo)}</strong></td>
                  <td>${esc(p.descricao)}</td>
                  <td class="num"><strong>${formatNum(p.qtdVendida)}</strong></td>
                  <td class="num val-pos"><strong>${formatBRL(p.valor)}</strong></td>
                  <td class="num">${formatBRL(p.margem)}</td>
                  <td class="num">${formatPct(p.pct)}</td>
                </tr>
              `).join('') : `<tr><td colspan="7" style="text-align:center;color:#6B7280;padding:16px;">Nenhum produto vendido neste período.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">🏦 Por Qual Banco Mais Vendeu · ${esc(periodoLabel)}</span>
          <span style="font-size:12px;color:#FFD818;">${rank.vendasPorBanco.length} canal(is)</span>
        </div>
        <div class="table-wrap" style="max-height:310px;">
          <table>
            <thead>
              <tr><th>#</th><th>Banco / Conta</th><th class="num">Vendas</th><th class="num">Ticket Médio</th><th class="num">Total Vendido</th><th class="num">% Part.</th></tr>
            </thead>
            <tbody>
              ${rank.vendasPorBanco.length ? rank.vendasPorBanco.map((b, idx) => `
                <tr>
                  <td><strong>${idx + 1}º</strong></td>
                  <td><strong>${esc(b.nome)}</strong> ${b.codigo !== '-' ? `<span class="badge badge-info">${esc(b.codigo)}</span>` : ''}</td>
                  <td class="num">${b.qtd}</td>
                  <td class="num">${formatBRL(b.ticketMedio)}</td>
                  <td class="num val-pos"><strong>${formatBRL(b.valor)}</strong></td>
                  <td class="num">${formatPct(b.pct)}</td>
                </tr>
              `).join('') : `<tr><td colspan="6" style="text-align:center;color:#6B7280;padding:16px;">Nenhuma venda registrada neste período.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="panel" style="margin-bottom:18px;">
      <div class="panel-header dark">
        <span class="panel-title">💳 Vendas por Tipo de Pagamento · ${esc(periodoLabel)}</span>
        <span style="font-size:12px;color:#FFD818;">Total: ${formatBRL(rank.totais.valorVendido)} (${rank.totais.qtdVendas} vendas)</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>#</th><th>Tipo / Forma de Pagamento</th><th class="num">Qtd. Vendas</th><th class="num">Ticket Médio</th><th class="num">Total Vendido (R$)</th><th class="num">% Participação</th></tr>
          </thead>
          <tbody>
            ${rank.vendasPorPagamento.length ? rank.vendasPorPagamento.map((pg, idx) => `
              <tr>
                <td><strong>${idx + 1}º</strong></td>
                <td><span class="badge badge-dark">${esc(pg.nome)}</span></td>
                <td class="num">${pg.qtd}</td>
                <td class="num">${formatBRL(pg.ticketMedio)}</td>
                <td class="num val-pos"><strong>${formatBRL(pg.valor)}</strong></td>
                <td class="num">${formatPct(pg.pct)}</td>
              </tr>
            `).join('') : `<tr><td colspan="6" style="text-align:center;color:#6B7280;padding:16px;">Nenhuma venda registrada neste período.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>

    <div class="charts-grid">
      <div class="chart-card">
        <h3>Fluxo de Caixa Mensal (${esc(anoLabel)}): Entradas vs. Saídas (R$)</h3>
        <div id="chart-bar-fc"></div>
      </div>
      <div class="chart-card">
        <h3>Evolução do Saldo Acumulado de Caixa (R$)</h3>
        <div id="chart-line-saldo"></div>
      </div>
      <div class="chart-card">
        <h3>Curva ABC (% Consumo Anual)</h3>
        <div id="chart-donut-abc"></div>
      </div>
    </div>

    <div class="menu-grid">
      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">Evolução Mensal de Caixa (${esc(anoLabel)} · ${state.dashStatus})</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Mês</th>
                <th class="num">Entradas (R$)</th>
                <th class="num">Saídas (R$)</th>
                <th class="num">Saldo Mês (R$)</th>
                <th class="num">Saldo Acum. (R$)</th>
              </tr>
            </thead>
            <tbody>
              ${MESES_CURTOS.map((m, i) => `
                <tr class="${hasMesFilter && Number(state.dashMes) === i + 1 ? 'highlight-row' : ''}">
                  <td><strong>${m}</strong></td>
                  <td class="num val-pos">${formatBRL(fc.totalEntradasMes[i])}</td>
                  <td class="num val-neg">${formatBRL(fc.totalSaidasMes[i])}</td>
                  <td class="num ${fc.saldoMes[i] >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(fc.saldoMes[i])}</td>
                  <td class="num ${fc.saldoAcumulado[i] >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(fc.saldoAcumulado[i])}</td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td class="num">${formatBRL(fc.totalEntradasAno)}</td>
                <td class="num">${formatBRL(fc.totalSaidasAno)}</td>
                <td class="num">${formatBRL(fc.saldoFinalAno)}</td>
                <td class="num">${formatBRL(fc.saldoFinalAno)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">Distribuição da Curva ABC de Estoque</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Classe ABC</th>
                <th class="num">Qtd. Itens</th>
                <th class="num">% Itens</th>
                <th class="num">Consumo Anual</th>
                <th class="num">% Consumo</th>
                <th>Prioridade</th>
              </tr>
            </thead>
            <tbody>
              ${prod.resumoABC.map(c => `
                <tr>
                  <td><span class="badge ${c.classe === 'Classe A' ? 'badge-abc-a' : c.classe === 'Classe B' ? 'badge-abc-b' : 'badge-abc-c'}">${c.classe}</span></td>
                  <td class="num">${c.qtdItens}</td>
                  <td class="num">${formatPct(c.pctItens)}</td>
                  <td class="num">${formatBRL(c.consumoAnual)}</td>
                  <td class="num">${formatPct(c.pctConsumo)}</td>
                  <td>${c.prioridade}</td>
                </tr>
              `).join('')}
            </tbody>
            <tfoot>
              <tr>
                <td>Total</td>
                <td class="num">${prod.totais.totalItens}</td>
                <td class="num">100,0%</td>
                <td class="num">${formatBRL(prod.totais.totalConsumoAnualRS)}</td>
                <td class="num">100,0%</td>
                <td>100% Estoque</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  `;

  root.querySelector('#dash-ano').addEventListener('change', e => {
    state.dashAno = e.target.value === 'Todos' ? 'Todos' : Number(e.target.value);
    renderDashboard(root);
  });
  root.querySelector('#dash-mes').addEventListener('change', e => {
    state.dashMes = Number(e.target.value);
    renderDashboard(root);
  });
  root.querySelector('#dash-status').addEventListener('change', e => {
    state.dashStatus = e.target.value;
    renderDashboard(root);
  });
  root.querySelector('#dash-reset-filtros')?.addEventListener('click', () => {
    state.dashAno = 2026;
    state.dashMes = 0;
    renderDashboard(root);
  });
  root.querySelectorAll('[data-nav]').forEach(btn => btn.addEventListener('click', () => navigate(btn.dataset.nav)));

  renderBarChartEntradasSaidas(root.querySelector('#chart-bar-fc'), MESES_CURTOS, fc.totalEntradasMes, fc.totalSaidasMes);
  renderLineChartSaldoAcumulado(root.querySelector('#chart-line-saldo'), MESES_CURTOS, fc.saldoAcumulado);
  renderDonutChartCurvaABC(root.querySelector('#chart-donut-abc'), prod.resumoABC);
  enhanceContainer(root);
}

// 3. VENDAS
function buildVendaFormHtml(prefix = 'vf') {
  const sugCod = nextCode(db.vendas, 'VD');
  const today = new Date().toISOString().slice(0, 10);
  const bancosData = computeBancosSaldo(db);
  return `
    <div class="form-grid">
      <div class="field">
        <label>Código Venda</label>
        <input id="${prefix}-codigo" value="${sugCod}" />
      </div>
      <div class="field">
        <label>Data</label>
        <input type="date" id="${prefix}-data" value="${today}" />
      </div>
      <div class="field">
        <label>Cliente</label>
        <select id="${prefix}-cliente">
          ${(db.clientes || []).map(c => `<option value="${esc(c.razaoSocial)}">${esc(c.razaoSocial)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>Produto</label>
        <select id="${prefix}-produto">
          ${(db.produtos || []).map(p => `<option value="${esc(p.codigo)}">${esc(p.codigo)} — ${esc(p.descricao)} (${formatBRL(p.precoVenda)})</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>Quantidade</label>
        <input type="number" min="1" step="1" id="${prefix}-qtd" value="1" />
      </div>
      <div class="field">
        <label>Forma Pagamento</label>
        <select id="${prefix}-pagto">
          ${['PIX', 'A Vista', 'Cartao Debito', 'Cartao Credito', 'Boleto 30D', 'Transferencia'].map(f => `<option value="${f}" ${f === 'PIX' ? 'selected' : ''}>${f}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>Banco de Entrada</label>
        <select id="${prefix}-banco">
          <option value="">- (Sem vínculo bancário)</option>
          ${[...bancosData.ativos].sort((a, b) => a.banco.localeCompare(b.banco, 'pt-BR', { sensitivity: 'base' })).map((b, idx) => `<option value="${esc(b.codigo)}" ${idx === 0 ? 'selected' : ''}>${esc(b.banco)} (${formatBRL(b.saldoAtual)})</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>Status</label>
        <select id="${prefix}-status">
          ${['Concluida', 'Pendente', 'Cancelada'].map(s => `<option value="${s}" ${s === 'Concluida' ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label>Observações</label>
        <input id="${prefix}-obs" placeholder="Ex: Venda balcão" />
      </div>
      <div class="field">
        <button class="btn btn-primary" id="${prefix}-submit">✔ REGISTRAR VENDA</button>
      </div>
    </div>
    <div id="${prefix}-preview" style="margin-top:8px;font-size:12px;color:#78350F;font-weight:600;"></div>
  `;
}

async function handleRegistrarVenda(prefix = 'vf') {
  const codigo = document.getElementById(`${prefix}-codigo`).value.trim();
  const data = document.getElementById(`${prefix}-data`).value;
  const cliente = document.getElementById(`${prefix}-cliente`).value;
  const codProd = document.getElementById(`${prefix}-produto`).value;
  const qtd = Number(document.getElementById(`${prefix}-qtd`).value);
  const formaPagamento = document.getElementById(`${prefix}-pagto`).value;
  const bancoCodigo = document.getElementById(`${prefix}-banco`).value;
  const bInfo = getBancoInfo(bancoCodigo);
  const status = document.getElementById(`${prefix}-status`).value;
  const obs = document.getElementById(`${prefix}-obs`).value.trim();

  if (!codigo || !data || !codProd || qtd <= 0) {
    toast('Preencha Código, Data, Produto e Quantidade válida!', 'error');
    return false;
  }
  const prod = db.produtos.find(p => p.codigo === codProd);
  const precoU = prod ? Number(prod.precoVenda || 0) : 0;
  const custoU = prod ? Number(prod.custo || 0) : 0;
  const nomeProd = prod ? prod.descricao : codProd;
  const valorTotal = Number((qtd * precoU).toFixed(2));

  db.vendas.unshift({
    codigo,
    data,
    cliente,
    formaPagamento,
    bancoCodigo,
    bancoNome: bInfo ? bInfo.banco : '',
    valorTotal,
    custoTotal: Number((qtd * custoU).toFixed(2)),
    status,
    observacoes: `${obs ? obs + ' ' : ''}(${codProd} x${qtd})`
  });

  // Baixa automática no estoque (Movimentação de Estoque)
  const nextId = Math.max(0, ...(db.movimentacoes || []).map(m => Number(m.id || 0))) + 1;
  const nowStr = `${data} ${new Date().toTimeString().slice(0, 8)}`;
  db.movimentacoes.push({
    id: nextId,
    data: nowStr,
    codProduto: codProd,
    nomeProduto: nomeProd,
    tipo: 'Saida',
    quantidade: qtd,
    valorUnitario: precoU,
    motivo: `Venda ${codigo}`
  });

  const mrpRes = sincronizarOrdensMRP(db, { data });
  const msgMrp = (mrpRes.novasOPs.length || mrpRes.novasOCs.length)
    ? ` | ⚙️ MRP: ${mrpRes.novasOPs.length} OP e ${mrpRes.novasOCs.length} OC gerada(s)!`
    : '';
  const entraAgora = status === 'Concluida' && formaPagamento !== 'Boleto 30D' && formaPagamento !== 'Boleto';
  const msgBanco = bInfo
    ? (entraAgora ? ` | +${formatBRL(valorTotal)} no ${bInfo.banco}` : ` | Banco previsto: ${bInfo.banco} (aguardando recebimento)`)
    : '';
  await persistDb(`Venda ${codigo} registrada e ${qtd} un. de ${codProd} baixadas!${msgBanco}${msgMrp}`);
  return true;
}

function attachVendaPreview(container, prefix = 'vf') {
  enhanceContainer(container);
  const bancosData = computeBancosSaldo(db);
  const update = () => {
    const cod = container.querySelector(`#${prefix}-produto`).value;
    const qtd = Number(container.querySelector(`#${prefix}-qtd`).value || 0);
    const bancoCod = container.querySelector(`#${prefix}-banco`).value;
    const status = container.querySelector(`#${prefix}-status`).value;
    const pagto = container.querySelector(`#${prefix}-pagto`).value;
    const prod = db.produtos.find(p => p.codigo === cod);
    const prev = container.querySelector(`#${prefix}-preview`);
    if (prod && prev) {
      const total = qtd * Number(prod.precoVenda || 0);
      const custo = qtd * Number(prod.custo || 0);
      const b = bancosData.ativos.find(x => x.codigo === bancoCod);
      const entraAgora = status === 'Concluida' && pagto !== 'Boleto 30D' && pagto !== 'Boleto';
      let bancoTxt = '';
      if (b) {
        bancoTxt = entraAgora
          ? ` · ${b.banco}: ${formatBRL(b.saldoAtual)} → ${formatBRL(b.saldoAtual + total)}`
          : ` · ${b.banco} (Pendente/Boleto: entra ao dar baixa no Contas a Receber)`;
      }
      prev.textContent = `Prévia: Total ${formatBRL(total)} · Custo ${formatBRL(custo)} · Margem ${formatBRL(total - custo)}${bancoTxt}`;
    }
  };
  container.querySelector(`#${prefix}-produto`).addEventListener('change', update);
  container.querySelector(`#${prefix}-qtd`).addEventListener('input', update);
  container.querySelector(`#${prefix}-banco`).addEventListener('change', update);
  container.querySelector(`#${prefix}-status`).addEventListener('change', update);
  container.querySelector(`#${prefix}-pagto`).addEventListener('change', update);
  update();
}

function openQuickVendaModal() {
  openModal('🛒 Registrar Nova Venda (Baixa Automática de Estoque)', buildVendaFormHtml('mvf'), body => {
    attachVendaPreview(body, 'mvf');
    body.querySelector('#mvf-submit').addEventListener('click', async () => {
      if (await handleRegistrarVenda('mvf')) {
        closeModal();
        renderCurrentView();
      }
    });
  });
}

function renderVendas(root) {
  const q = (state.search.vendas || '').toLowerCase();
  const list = (db.vendas || []).filter(v =>
    !q || [v.codigo, v.cliente, v.formaPagamento, v.status, v.observacoes].some(f => String(f || '').toLowerCase().includes(q))
  );
  const totVal = list.reduce((s, v) => s + Number(v.valorTotal || 0), 0);
  const totCusto = list.reduce((s, v) => s + Number(v.custoTotal || 0), 0);

  setCsvData('sigma_vendas.csv', ['Código', 'Data', 'Cliente', 'Pagamento', 'Banco', 'Valor Total', 'Custo Total', 'Status', 'Observações'],
    list.map(v => {
      const bInfo = getBancoInfo(v.bancoCodigo);
      return [v.codigo, v.data, v.cliente, v.formaPagamento, bInfo ? bInfo.banco : (v.bancoNome || '-'), v.valorTotal, v.custoTotal, v.status, v.observacoes];
    })
  );

  root.innerHTML = `
    <div class="form-card">
      <div class="form-card-header">
        <span class="form-card-title">Formulário de Cadastro Rápido — Registrar Venda e Baixar Estoque</span>
      </div>
      ${buildVendaFormHtml('vf')}
    </div>

    <div class="filters-bar">
      <div class="filter-group" style="flex:1;">
        <label>Buscar:</label>
        <input id="search-vendas" style="width:280px;" placeholder="Código, cliente, status, banco..." value="${esc(state.search.vendas || '')}" />
      </div>
      <div><strong>${list.length}</strong> vendas · Total: <strong class="val-pos">${formatBRL(totVal)}</strong> · Margem Bruta: <strong>${formatBRL(totVal - totCusto)}</strong></div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Código</th>
              <th>Data</th>
              <th>Cliente</th>
              <th>Pagamento</th>
              <th>Banco</th>
              <th class="num">Valor Total</th>
              <th class="num">Custo Total</th>
              <th class="num">Margem</th>
              <th>Status</th>
              <th>Observações</th>
              <th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${list.map(v => {
              const idx = db.vendas.indexOf(v);
              const margem = Number(v.valorTotal || 0) - Number(v.custoTotal || 0);
              const badge = v.status === 'Concluida' ? 'badge-ok' : v.status === 'Pendente' ? 'badge-warn' : 'badge-crit';
              const bInfo = getBancoInfo(v.bancoCodigo);
              const bLabel = bInfo ? bInfo.banco : (v.bancoNome || '');
              return `
                <tr>
                  <td><strong>${esc(v.codigo)}</strong></td>
                  <td>${esc(v.data)}</td>
                  <td>${esc(v.cliente)}</td>
                  <td>${esc(v.formaPagamento)}</td>
                  <td>${bLabel ? `<span class="badge badge-info">🏦 ${esc(bLabel)}</span>` : '<span style="color:#9CA3AF;">-</span>'}</td>
                  <td class="num">${formatBRL(v.valorTotal)}</td>
                  <td class="num">${formatBRL(v.custoTotal)}</td>
                  <td class="num val-pos">${formatBRL(margem)}</td>
                  <td><span class="badge ${badge}">${esc(v.status)}</span></td>
                  <td>${esc(v.observacoes)}</td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-secondary btn-sm" data-banco-venda="${idx}" title="Definir/Alterar banco">🏦</button>
                    <button class="btn btn-secondary btn-sm" data-toggle-venda="${idx}" title="Alternar Concluída/Pendente">↻</button>
                    <button class="btn btn-danger btn-sm" data-del-venda="${idx}" title="Excluir venda">✕</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  attachVendaPreview(root, 'vf');
  root.querySelector('#vf-submit').addEventListener('click', async () => {
    if (await handleRegistrarVenda('vf')) renderVendas(root);
  });
  root.querySelector('#search-vendas').addEventListener('input', e => {
    state.search.vendas = e.target.value;
    renderVendas(root);
  });
  root.querySelectorAll('[data-banco-venda]').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = db.vendas[Number(btn.dataset.bancoVenda)];
      const bancosData = computeBancosSaldo(db);
      openModal(`🏦 Banco da Venda · ${v.codigo}`, `
        <div class="field">
          <label>Banco onde o valor (${formatBRL(v.valorTotal)}) entra</label>
          <select id="vb-sel">
            <option value="">- (Sem vínculo)</option>
            ${bancosData.rows.map(b => `<option value="${esc(b.codigo)}" ${b.codigo === v.bancoCodigo ? 'selected' : ''}>${esc(b.codigo)} — ${esc(b.banco)} (Saldo: ${formatBRL(b.saldoAtual)})</option>`).join('')}
          </select>
        </div>
        <div style="margin-top:16px;text-align:right;">
          <button class="btn btn-primary" id="vb-save">✔ Salvar Banco</button>
        </div>
      `, body => {
        body.querySelector('#vb-save').addEventListener('click', async () => {
          const cod = body.querySelector('#vb-sel').value;
          const bInfo = getBancoInfo(cod);
          v.bancoCodigo = cod;
          v.bancoNome = bInfo ? bInfo.banco : '';
          await persistDb(`Banco da venda ${v.codigo} atualizado!`);
          closeModal();
          renderVendas(root);
        });
      });
    });
  });
  root.querySelectorAll('[data-toggle-venda]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const v = db.vendas[Number(btn.dataset.toggleVenda)];
      v.status = v.status === 'Concluida' ? 'Pendente' : 'Concluida';
      await persistDb(`Status da venda ${v.codigo} atualizado para ${v.status}.`);
      renderVendas(root);
    });
  });
  root.querySelectorAll('[data-del-venda]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delVenda);
      const v = db.vendas[idx];
      if (!confirm(`Excluir a venda ${v.codigo}?`)) return;
      db.vendas.splice(idx, 1);
      await persistDb(`Venda ${v.codigo} removida.`);
      renderVendas(root);
    });
  });
}

function getBancoInfo(bancoCodigo) {
  if (!bancoCodigo) return null;
  return (db.bancos || []).find(b => b.codigo === bancoCodigo) || null;
}

function renderBancosLiveStrip(bancosData, selectedCodigo = '', clickable = false) {
  const ativos = bancosData.ativos || [];
  if (!ativos.length) {
    return `<div class="filters-bar" style="justify-content:space-between;">
      <span>Nenhum banco ativo cadastrado.</span>
      <button class="btn btn-primary btn-sm" id="btn-goto-bancos-empty">🏦 Cadastrar Banco</button>
    </div>`;
  }
  return `
    <div class="bancos-live-grid">
      <div class="banco-live-card ${selectedCodigo === '__TODOS__' ? 'selected' : ''}" ${clickable ? 'data-select-banco="__TODOS__"' : ''} style="background:var(--sigma-dark);color:#fff;border-left-color:var(--sigma-yellow);${clickable ? 'cursor:pointer;' : ''}">
        <div class="banco-live-top">
          <span class="banco-live-name" style="color:var(--sigma-yellow);"><span class="live-dot"></span>Saldo Consolidado</span>
          <span class="badge badge-dark">${ativos.length} conta(s) · Todos</span>
        </div>
        <div class="banco-live-meta" style="color:#D1D5DB;">${clickable ? 'Clique para ver mensal de todos os bancos' : 'Soma ao vivo dos bancos ativos'}</div>
        <div class="banco-live-balance" style="color:${bancosData.saldoConsolidado >= 0 ? '#FFD818' : '#F87171'};">${formatBRL(bancosData.saldoConsolidado)}</div>
        <div class="banco-live-breakdown" style="border-top-color:#363B44;color:#D1D5DB;">
          <span>Mês Ant.: ${formatBRL(bancosData.consolidado?.saldoMesAnterior ?? 0)}</span>
          <span>${esc(bancosData.consolidado?.ultimoMesLabel || 'Últ.')}: ${Number(bancosData.consolidado?.resultadoUltimoMes || 0) >= 0 ? '+' : ''}${formatBRL(bancosData.consolidado?.resultadoUltimoMes || 0)}</span>
        </div>
      </div>
      ${ativos.map(b => `
        <div class="banco-live-card ${selectedCodigo === b.codigo ? 'selected' : ''}" ${clickable ? `data-select-banco="${esc(b.codigo)}" style="cursor:pointer;"` : ''}>
          <div class="banco-live-top">
            <span class="banco-live-name"><span class="live-dot"></span>${esc(b.banco)}</span>
            <span class="badge badge-info">${esc(b.codigo)}</span>
          </div>
          <div class="banco-live-meta">${esc(b.tipo)} · Ag ${esc(b.agencia)} · Cc ${esc(b.conta)}</div>
          <div class="banco-live-balance ${b.saldoAtual >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(b.saldoAtual)}</div>
          <div class="banco-live-breakdown">
            <span title="Saldo acumulado até o fim do mês anterior">Mês Ant.: ${formatBRL(b.saldoMesAnterior ?? b.saldoInicial)}</span>
            <span title="Saldo líquido do último mês (${esc(b.ultimoMesLabel || '')})">${esc(b.ultimoMesLabel || 'Últ.')}: ${Number(b.resultadoUltimoMes || 0) >= 0 ? '+' : ''}${formatBRL(b.resultadoUltimoMes || 0)}</span>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}

// 4. CONTAS A RECEBER
function renderContasReceber(root) {
  const sugCod = nextCode(getContasReceberConsolidado(db), 'CR');
  const q = (state.search.receber || '').toLowerCase();
  const statusF = state.search.receberStatus || 'Todos';
  const all = getContasReceberConsolidado(db);
  const bancosData = computeBancosSaldo(db);
  const list = all.filter(c => {
    if (statusF !== 'Todos' && c.status !== statusF) return false;
    return !q || [c.codigo, c.cliente, c.descricao, c.refVenda, c.bancoNome].some(f => String(f || '').toLowerCase().includes(q));
  });

  const totalRec = all.filter(c => c.status === 'Recebido').reduce((s, c) => s + Number(c.valor || 0), 0);
  const totalPend = all.filter(c => c.status === 'Pendente').reduce((s, c) => s + Number(c.valor || 0), 0);

  setCsvData('sigma_contas_receber.csv', ['Código', 'Cliente', 'Descrição', 'Vencimento', 'Valor', 'Status', 'Data Recebimento', 'Forma', 'Banco', 'Ref. Venda'],
    list.map(c => [c.codigo, c.cliente, c.descricao, c.vencimento, c.valor, c.status, c.dataRecebimento, c.formaRecebimento, c.bancoNome || '-', c.refVenda])
  );

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Total Recebido</div>
        <div class="kpi-value val-pos">${formatBRL(totalRec)}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Pendente a Receber</div>
        <div class="kpi-value val-neg">${formatBRL(totalPend)}</div>
      </div>
      <div class="kpi-card dark">
        <div class="kpi-label">Total Geral Títulos</div>
        <div class="kpi-value">${formatBRL(totalRec + totalPend)}</div>
      </div>
    </div>

    <div class="form-card">
      <div class="form-card-header">
        <span class="form-card-title">Lançar Novo Título a Receber</span>
      </div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="cr-codigo" value="${sugCod}" /></div>
        <div class="field">
          <label>Cliente</label>
          <select id="cr-cliente">
            ${(db.clientes || []).map(c => `<option value="${esc(c.razaoSocial)}">${esc(c.razaoSocial)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Descrição</label><input id="cr-desc" placeholder="Ex: Faturamento pedido" /></div>
        <div class="field"><label>Vencimento</label><input type="date" id="cr-venc" value="${new Date().toISOString().slice(0,10)}" /></div>
        <div class="field"><label>Valor (R$)</label><input type="number" step="0.01" id="cr-valor" /></div>
        <div class="field">
          <label>Status</label>
          <select id="cr-status"><option value="Pendente">Pendente</option><option value="Recebido">Recebido</option></select>
        </div>
        <div class="field">
          <label>Forma Recebimento</label>
          <select id="cr-forma">
            ${['PIX', 'A Vista', 'Cartao Debito', 'Cartao Credito', 'Boleto 30D', 'Transferencia'].map(f => `<option value="${f}">${f}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Banco Destino</label>
          <select id="cr-banco">
            <option value="">- (Sem vínculo)</option>
            ${bancosData.ativos.map(b => `<option value="${esc(b.codigo)}">${esc(b.banco)} (${formatBRL(b.saldoAtual)})</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Ref. Venda</label><input id="cr-ref" placeholder="Ex: VD-041" /></div>
        <div class="field"><button class="btn btn-primary" id="cr-submit">✔ REGISTRAR</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group">
        <label>Buscar:</label>
        <input id="search-cr" placeholder="Código, cliente, ref..." value="${esc(state.search.receber || '')}" />
      </div>
      <div class="filter-group">
        <label>Status:</label>
        <select id="filter-cr-status">
          ${['Todos', 'Pendente', 'Recebido'].map(s => `<option value="${s}" ${s === statusF ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Código</th>
              <th>Cliente</th>
              <th>Descrição</th>
              <th>Vencimento</th>
              <th class="num">Valor (R$)</th>
              <th>Status</th>
              <th>Data Receb.</th>
              <th>Forma</th>
              <th>Banco</th>
              <th>Ref. Venda</th>
              <th>Ação</th>
            </tr>
          </thead>
          <tbody>
            ${list.map(c => {
              const bInfo = getBancoInfo(c.bancoCodigo);
              return `
                <tr>
                  <td><strong>${esc(c.codigo)}</strong></td>
                  <td>${esc(c.cliente)}</td>
                  <td>${esc(c.descricao)}</td>
                  <td>${esc(c.vencimento)}</td>
                  <td class="num">${formatBRL(c.valor)}</td>
                  <td><span class="badge ${c.status === 'Recebido' ? 'badge-ok' : 'badge-warn'}">${esc(c.status)}</span></td>
                  <td>${esc(c.dataRecebimento || '-')}</td>
                  <td>${esc(c.formaRecebimento)}</td>
                  <td>${bInfo ? `<span class="badge badge-info">${esc(bInfo.banco)}</span>` : '<span style="color:#9CA3AF;">-</span>'}</td>
                  <td>${esc(c.refVenda || '-')}</td>
                  <td style="white-space:nowrap;">
                    ${c.status === 'Pendente' ? `<button class="btn btn-success btn-sm" data-receber="${esc(c.codigo)}">✔ Receber</button>` : ''}
                    ${c.origem === 'Manual' ? `<button class="btn btn-danger btn-sm" data-del-cr="${c._idx}">✕</button>` : ''}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#cr-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#cr-codigo').value.trim();
    const valor = Number(root.querySelector('#cr-valor').value || 0);
    const status = root.querySelector('#cr-status').value;
    const bancoCodigo = root.querySelector('#cr-banco').value;
    const bInfo = getBancoInfo(bancoCodigo);
    if (!codigo || valor <= 0) return toast('Informe Código e Valor maior que zero.', 'error');
    db.contasReceberManuais.unshift({
      codigo,
      cliente: root.querySelector('#cr-cliente').value,
      descricao: root.querySelector('#cr-desc').value.trim() || `Título ${codigo}`,
      vencimento: root.querySelector('#cr-venc').value,
      valor,
      status,
      dataRecebimento: status === 'Recebido' ? new Date().toISOString().slice(0, 10) : '-',
      formaRecebimento: root.querySelector('#cr-forma').value,
      bancoCodigo,
      bancoNome: bInfo ? bInfo.banco : '',
      refVenda: root.querySelector('#cr-ref').value.trim() || '-'
    });
    await persistDb(`Conta a Receber ${codigo} registrada!`);
    renderContasReceber(root);
  });

  root.querySelector('#search-cr').addEventListener('input', e => { state.search.receber = e.target.value; renderContasReceber(root); });
  root.querySelector('#filter-cr-status').addEventListener('change', e => { state.search.receberStatus = e.target.value; renderContasReceber(root); });

  root.querySelectorAll('[data-receber]').forEach(btn => {
    btn.addEventListener('click', () => {
      const cod = btn.dataset.receber;
      const item = all.find(c => c.codigo === cod);
      if (!item) return;
      const today = new Date().toISOString().slice(0, 10);
      openModal(`📥 Receber Título · ${cod}`, `
        <div style="margin-bottom:12px;font-size:13px;">
          <strong>${esc(item.cliente)}</strong> — ${esc(item.descricao)}<br/>
          Valor: <strong class="val-pos">${formatBRL(item.valor)}</strong>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Banco de Recebimento</label>
            <select id="rec-banco">
              <option value="">- (Sem vínculo bancário)</option>
              ${bancosData.ativos.map(b => `<option value="${esc(b.codigo)}" ${b.codigo === item.bancoCodigo ? 'selected' : ''}>${esc(b.banco)} (Saldo: ${formatBRL(b.saldoAtual)})</option>`).join('')}
            </select>
          </div>
          <div class="field"><label>Data Recebimento</label><input type="date" id="rec-data" value="${today}" /></div>
          <div class="field">
            <label>Forma Recebimento</label>
            <select id="rec-forma">
              ${['PIX', 'A Vista', 'Cartao Debito', 'Cartao Credito', 'Boleto 30D', 'Transferencia'].map(f => `<option value="${f}" ${f === item.formaRecebimento ? 'selected' : ''}>${f}</option>`).join('')}
            </select>
          </div>
        </div>
        <div style="margin-top:16px;text-align:right;">
          <button class="btn btn-success" id="rec-confirm">✔ Confirmar Recebimento</button>
        </div>
      `, body => {
        body.querySelector('#rec-confirm').addEventListener('click', async () => {
          const bancoCodigo = body.querySelector('#rec-banco').value;
          const bInfo = getBancoInfo(bancoCodigo);
          const dataRec = body.querySelector('#rec-data').value || today;
          const forma = body.querySelector('#rec-forma').value;
          const manual = db.contasReceberManuais.find(c => c.codigo === cod);
          if (manual) {
            manual.status = 'Recebido';
            manual.dataRecebimento = dataRec;
            manual.formaRecebimento = forma;
            manual.bancoCodigo = bancoCodigo;
            manual.bancoNome = bInfo ? bInfo.banco : '';
          } else {
            if (item.refVenda) {
              const v = db.vendas.find(x => x.codigo === item.refVenda);
              if (v) v.status = 'Concluida';
            }
            db.contasReceberManuais.unshift({
              ...item,
              status: 'Recebido',
              dataRecebimento: dataRec,
              formaRecebimento: forma,
              bancoCodigo,
              bancoNome: bInfo ? bInfo.banco : ''
            });
          }
          await persistDb(`Título ${cod} recebido${bInfo ? ' no ' + bInfo.banco : ''}!`);
          closeModal();
          renderContasReceber(root);
        });
      });
    });
  });

  root.querySelectorAll('[data-del-cr]').forEach(btn => {
    btn.addEventListener('click', async () => {
      db.contasReceberManuais.splice(Number(btn.dataset.delCr), 1);
      await persistDb('Título removido.');
      renderContasReceber(root);
    });
  });
}

// 5. CONTAS A PAGAR (COM COLUNA DE BANCO, BAIXA POR BANCO E SALDO AO VIVO)
function openBaixaContaPagarModal(idx, onDone) {
  const cp = db.contasPagar[idx];
  const bancosData = computeBancosSaldo(db);
  const ativos = bancosData.ativos;
  const today = new Date().toISOString().slice(0, 10);
  const defaultBanco = cp.bancoCodigo || (ativos[0] ? ativos[0].codigo : '');

  openModal(`🏦 Baixa de Conta a Pagar · ${cp.codigo}`, `
    <div style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px;padding:12px;margin-bottom:14px;">
      <div style="font-weight:700;font-size:13.5px;">${esc(cp.descricao)}</div>
      <div style="font-size:12px;color:#6B7280;margin-top:2px;">
        Fornecedor: <strong>${esc(cp.fornecedor)}</strong> · Vencimento: <strong>${esc(cp.vencimento)}</strong> · Conta: ${esc(cp.contaContabil)}
      </div>
      <div style="margin-top:6px;font-size:15px;">Valor da Baixa: <strong class="val-neg">${formatBRL(cp.valor)}</strong></div>
    </div>

    <div class="form-grid">
      <div class="field">
        <label>Banco / Conta da Baixa</label>
        <select id="bx-banco">
          ${ativos.length ? ativos.map(b => `<option value="${esc(b.codigo)}" ${b.codigo === defaultBanco ? 'selected' : ''}>${esc(b.codigo)} — ${esc(b.banco)} (Saldo: ${formatBRL(b.saldoAtual)})</option>`).join('') : '<option value="">Nenhum banco ativo cadastrado</option>'}
        </select>
      </div>
      <div class="field">
        <label>Data do Pagamento</label>
        <input type="date" id="bx-data" value="${today}" />
      </div>
      <div class="field">
        <label>Forma de Pagamento</label>
        <select id="bx-forma">
          ${['PIX', 'Boleto', 'Transferencia', 'Debito Auto', 'Cartao Credito', 'Dinheiro'].map(f => `<option value="${f}" ${f === cp.formaPagamento ? 'selected' : ''}>${f}</option>`).join('')}
        </select>
      </div>
    </div>

    <div id="bx-preview" style="margin-top:14px;padding:10px 12px;border-radius:8px;background:#FFFBEB;border:1px solid #FCD34D;font-size:12.5px;"></div>

    <div style="margin-top:16px;display:flex;justify-content:space-between;align-items:center;gap:10px;">
      <button class="btn btn-secondary btn-sm" id="bx-cad-banco">🏦 Gerenciar Bancos</button>
      <button class="btn btn-success" id="bx-confirm">✔ Confirmar Baixa no Banco</button>
    </div>
  `, body => {
    const sel = body.querySelector('#bx-banco');
    const prev = body.querySelector('#bx-preview');
    const updatePreview = () => {
      const b = ativos.find(x => x.codigo === sel.value);
      if (!b) {
        prev.innerHTML = 'Cadastre um banco ativo para controlar o saldo ao vivo na baixa.';
        return;
      }
      const novoSaldo = b.saldoAtual - Number(cp.valor || 0);
      prev.innerHTML = `
        <strong>Simulação Ao Vivo (${esc(b.banco)}):</strong><br/>
        Saldo atual: <strong>${formatBRL(b.saldoAtual)}</strong> → Saldo após baixa: <strong class="${novoSaldo >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(novoSaldo)}</strong>
      `;
    };
    sel.addEventListener('change', updatePreview);
    updatePreview();

    body.querySelector('#bx-cad-banco').addEventListener('click', () => {
      closeModal();
      navigate('bancos');
    });

    body.querySelector('#bx-confirm').addEventListener('click', async () => {
      const bancoCodigo = sel.value;
      const bInfo = getBancoInfo(bancoCodigo);
      cp.status = 'Pago';
      cp.dataPagamento = body.querySelector('#bx-data').value || today;
      cp.formaPagamento = body.querySelector('#bx-forma').value;
      cp.bancoCodigo = bancoCodigo;
      cp.bancoNome = bInfo ? bInfo.banco : '';
      await persistDb(`Baixa de ${cp.codigo} (${formatBRL(cp.valor)}) efetuada${bInfo ? ' no ' + bInfo.banco : ''}!`);
      closeModal();
      onDone();
    });
  });
}

function renderContasPagar(root) {
  const sugCod = nextCode(db.contasPagar, 'CP');
  const q = (state.search.pagar || '').toLowerCase();
  const statusF = state.search.pagarStatus || 'Todos';
  const bancoF = state.search.pagarBanco || 'Todos';
  const bancosData = computeBancosSaldo(db);

  const all = db.contasPagar || [];
  const list = all.filter(c => {
    if (statusF !== 'Todos' && c.status !== statusF) return false;
    if (bancoF === '__SEM__' && c.bancoCodigo) return false;
    if (bancoF !== 'Todos' && bancoF !== '__SEM__' && c.bancoCodigo !== bancoF) return false;
    const bInfo = getBancoInfo(c.bancoCodigo);
    const bName = bInfo ? bInfo.banco : (c.bancoNome || '');
    return !q || [c.codigo, c.fornecedor, c.descricao, c.contaContabil, bName].some(f => String(f || '').toLowerCase().includes(q));
  });

  const totPago = all.filter(c => c.status === 'Pago').reduce((s, c) => s + Number(c.valor || 0), 0);
  const totPend = all.filter(c => c.status === 'Pendente').reduce((s, c) => s + Number(c.valor || 0), 0);

  setCsvData('sigma_contas_pagar.csv', ['Código', 'Fornecedor', 'Descrição', 'Conta Contábil', 'Banco', 'Vencimento', 'Valor', 'Status', 'Data Pagamento', 'Forma'],
    list.map(c => {
      const bInfo = getBancoInfo(c.bancoCodigo);
      return [c.codigo, c.fornecedor, c.descricao, c.contaContabil, bInfo ? bInfo.banco : (c.bancoNome || '-'), c.vencimento, c.valor, c.status, c.dataPagamento, c.formaPagamento];
    })
  );

  root.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
      <strong style="font-size:12.5px;text-transform:uppercase;color:#4B5563;letter-spacing:0.4px;">🏦 Saldo Ao Vivo dos Bancos</strong>
      <button class="btn btn-dark btn-sm" id="cp-goto-bancos">🏦 Cadastrar / Gerenciar Bancos</button>
    </div>
    ${renderBancosLiveStrip(bancosData, bancoF !== 'Todos' && bancoF !== '__SEM__' ? bancoF : '', true)}

    <div class="kpi-grid">
      <div class="kpi-card"><div class="kpi-label">Total Pago</div><div class="kpi-value">${formatBRL(totPago)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Pendente a Pagar</div><div class="kpi-value val-neg">${formatBRL(totPend)}</div></div>
      <div class="kpi-card dark"><div class="kpi-label">Total Contas a Pagar</div><div class="kpi-value">${formatBRL(totPago + totPend)}</div></div>
    </div>

    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Lançar Nova Conta a Pagar</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="cp-codigo" value="${sugCod}" /></div>
        <div class="field">
          <label>Fornecedor</label>
          <select id="cp-forn">
            <option value="-">- (Despesa Geral)</option>
            ${(db.fornecedores || []).map(f => `<option value="${esc(f.razaoSocial)}">${esc(f.razaoSocial)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Descrição</label><input id="cp-desc" placeholder="Ex: Reposição ferragens" /></div>
        <div class="field">
          <label>Conta Contábil</label>
          <select id="cp-conta">
            ${(db.planoContas || []).filter(p => p.natureza === 'Devedora').map(p => `<option value="${esc(p.nome)}">${esc(p.nome)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Banco / Conta</label>
          <select id="cp-banco">
            <option value="">- (Definir na baixa)</option>
            ${bancosData.ativos.map(b => `<option value="${esc(b.codigo)}">${esc(b.banco)} (${formatBRL(b.saldoAtual)})</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Vencimento</label><input type="date" id="cp-venc" value="${new Date().toISOString().slice(0,10)}" /></div>
        <div class="field"><label>Valor (R$)</label><input type="number" step="0.01" id="cp-valor" /></div>
        <div class="field">
          <label>Status</label>
          <select id="cp-status"><option value="Pendente" selected>Pendente</option><option value="Pago">Pago</option></select>
        </div>
        <div class="field">
          <label>Forma Pagamento</label>
          <select id="cp-forma">
            ${['PIX', 'Boleto', 'Transferencia', 'Debito Auto', 'Cartao Credito', 'Dinheiro'].map(f => `<option value="${f}">${f}</option>`).join('')}
          </select>
        </div>
        <div class="field"><button class="btn btn-primary" id="cp-submit">✔ REGISTRAR</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group"><label>Buscar:</label><input id="search-cp" placeholder="Código, fornecedor, conta, banco..." value="${esc(state.search.pagar || '')}" /></div>
      <div class="filter-group">
        <label>Status:</label>
        <select id="filter-cp-status">
          ${['Todos', 'Pendente', 'Pago'].map(s => `<option value="${s}" ${s === statusF ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="filter-group">
        <label>Banco:</label>
        <select id="filter-cp-banco">
          <option value="Todos" ${bancoF === 'Todos' ? 'selected' : ''}>Todos</option>
          <option value="__SEM__" ${bancoF === '__SEM__' ? 'selected' : ''}>Sem banco vinculado</option>
          ${(db.bancos || []).map(b => `<option value="${esc(b.codigo)}" ${bancoF === b.codigo ? 'selected' : ''}>${esc(b.banco)}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Código</th><th>Fornecedor</th><th>Descrição</th><th>Conta Contábil</th><th>Banco / Conta</th><th>Vencimento</th><th class="num">Valor (R$)</th><th>Status</th><th>Data Pagto</th><th>Forma</th><th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${list.map(c => {
              const idx = db.contasPagar.indexOf(c);
              const bInfo = getBancoInfo(c.bancoCodigo);
              const bLabel = bInfo ? bInfo.banco : (c.bancoNome || '');
              return `
                <tr>
                  <td><strong>${esc(c.codigo)}</strong></td>
                  <td>${esc(c.fornecedor)}</td>
                  <td>${esc(c.descricao)}</td>
                  <td>${esc(c.contaContabil)}</td>
                  <td>${bLabel ? `<span class="badge badge-info">🏦 ${esc(bLabel)}</span>` : '<span style="color:#9CA3AF;">-</span>'}</td>
                  <td>${esc(c.vencimento)}</td>
                  <td class="num">${formatBRL(c.valor)}</td>
                  <td><span class="badge ${c.status === 'Pago' ? 'badge-ok' : 'badge-warn'}">${esc(c.status)}</span></td>
                  <td>${esc(c.dataPagamento || '-')}</td>
                  <td>${esc(c.formaPagamento)}</td>
                  <td style="white-space:nowrap;">
                    ${c.status === 'Pendente'
                      ? `<button class="btn btn-success btn-sm" data-pagar="${idx}" title="Dar baixa por banco">✔ Baixa</button>`
                      : `<button class="btn btn-secondary btn-sm" data-banco-cp="${idx}" title="Alterar banco da baixa">🏦</button>
                         <button class="btn btn-secondary btn-sm" data-reabrir-cp="${idx}" title="Estornar para Pendente">↺</button>`
                    }
                    <button class="btn btn-danger btn-sm" data-del-cp="${idx}" title="Excluir">✕</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#cp-goto-bancos')?.addEventListener('click', () => navigate('bancos'));
  root.querySelector('#btn-goto-bancos-empty')?.addEventListener('click', () => navigate('bancos'));
  root.querySelectorAll('[data-select-banco]').forEach(card => {
    card.addEventListener('click', () => {
      const cod = card.dataset.selectBanco;
      state.search.pagarBanco = state.search.pagarBanco === cod ? 'Todos' : cod;
      renderContasPagar(root);
    });
  });

  root.querySelector('#cp-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#cp-codigo').value.trim();
    const valor = Number(root.querySelector('#cp-valor').value || 0);
    const status = root.querySelector('#cp-status').value;
    const bancoCodigo = root.querySelector('#cp-banco').value;
    const bInfo = getBancoInfo(bancoCodigo);
    if (!codigo || valor <= 0) return toast('Informe Código e Valor maior que zero.', 'error');
    if (status === 'Pago' && !bancoCodigo && bancosData.ativos.length) {
      toast('Dica: selecione o banco para descontar do saldo ao vivo.', 'warn');
    }
    db.contasPagar.unshift({
      codigo,
      fornecedor: root.querySelector('#cp-forn').value,
      descricao: root.querySelector('#cp-desc').value.trim() || `Conta ${codigo}`,
      contaContabil: root.querySelector('#cp-conta').value,
      bancoCodigo,
      bancoNome: bInfo ? bInfo.banco : '',
      vencimento: root.querySelector('#cp-venc').value,
      valor,
      status,
      dataPagamento: status === 'Pago' ? new Date().toISOString().slice(0, 10) : '-',
      formaPagamento: root.querySelector('#cp-forma').value
    });
    await persistDb(`Conta a Pagar ${codigo} registrada!`);
    renderContasPagar(root);
  });

  root.querySelector('#search-cp').addEventListener('input', e => { state.search.pagar = e.target.value; renderContasPagar(root); });
  root.querySelector('#filter-cp-status').addEventListener('change', e => { state.search.pagarStatus = e.target.value; renderContasPagar(root); });
  root.querySelector('#filter-cp-banco').addEventListener('change', e => { state.search.pagarBanco = e.target.value; renderContasPagar(root); });

  root.querySelectorAll('[data-pagar]').forEach(btn => {
    btn.addEventListener('click', () => openBaixaContaPagarModal(Number(btn.dataset.pagar), () => renderContasPagar(root)));
  });

  root.querySelectorAll('[data-banco-cp]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.bancoCp);
      const cp = db.contasPagar[idx];
      openModal(`🏦 Vincular / Alterar Banco · ${cp.codigo}`, `
        <div class="field">
          <label>Banco que realizou o pagamento (${formatBRL(cp.valor)})</label>
          <select id="chg-banco">
            <option value="">- (Sem banco vinculado)</option>
            ${bancosData.rows.map(b => `<option value="${esc(b.codigo)}" ${b.codigo === cp.bancoCodigo ? 'selected' : ''}>${esc(b.codigo)} — ${esc(b.banco)} (Saldo: ${formatBRL(b.saldoAtual)})</option>`).join('')}
          </select>
        </div>
        <div style="margin-top:16px;text-align:right;">
          <button class="btn btn-primary" id="chg-banco-save">✔ Salvar Banco</button>
        </div>
      `, body => {
        body.querySelector('#chg-banco-save').addEventListener('click', async () => {
          const cod = body.querySelector('#chg-banco').value;
          const bInfo = getBancoInfo(cod);
          cp.bancoCodigo = cod;
          cp.bancoNome = bInfo ? bInfo.banco : '';
          await persistDb(`Banco da conta ${cp.codigo} atualizado!`);
          closeModal();
          renderContasPagar(root);
        });
      });
    });
  });

  root.querySelectorAll('[data-reabrir-cp]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const cp = db.contasPagar[Number(btn.dataset.reabrirCp)];
      cp.status = 'Pendente';
      cp.dataPagamento = '-';
      await persistDb(`Baixa de ${cp.codigo} estornada para Pendente (saldo do banco recomposto)!`);
      renderContasPagar(root);
    });
  });

  root.querySelectorAll('[data-del-cp]').forEach(btn => {
    btn.addEventListener('click', async () => {
      db.contasPagar.splice(Number(btn.dataset.delCp), 1);
      await persistDb('Conta a pagar removida.');
      renderContasPagar(root);
    });
  });
}

// 5B. BANCOS E CONTAS BANCÁRIAS
function renderBancos(root) {
  const bancosData = computeBancosSaldo(db);
  const years = getAvailableYears(db);
  const sugCod = nextCode(db.bancos, 'BCO');
  if (!state.selectedBanco) {
    state.selectedBanco = '__TODOS__';
  }
  const isTodos = state.selectedBanco === '__TODOS__';
  const selected = isTodos
    ? bancosData.consolidado
    : (bancosData.rows.find(b => b.codigo === state.selectedBanco) || bancosData.consolidado);
  const hasPeriodFilter = (state.bancosAno && state.bancosAno !== 'Todos') || Number(state.bancosMes) > 0;
  const periodoLabel = !hasPeriodFilter
    ? 'Todo o Período'
    : `${Number(state.bancosMes) > 0 ? MESES_COMPLETOS[Number(state.bancosMes)] : 'Todos os Meses'} / ${state.bancosAno === 'Todos' ? 'Todos os Anos' : state.bancosAno}`;

  const bancosRowsPeriodo = bancosData.rows.map(b => ({
    ...b,
    periodo: computeBancoPeriodo(b, state.bancosAno, state.bancosMes)
  }));
  const consPeriodo = computeBancoPeriodo(bancosData.consolidado, state.bancosAno, state.bancosMes);
  const selPeriodo = isTodos ? consPeriodo : computeBancoPeriodo(selected, state.bancosAno, state.bancosMes);

  const totalEntradasPeriodoAtivos = consPeriodo.totalEntradas;
  const totalSaidasPeriodoAtivos = consPeriodo.totalSaidas;
  const totalMovsPeriodo = bancosRowsPeriodo.reduce((s, b) => s + b.periodo.movimentos.length, 0);

  setCsvData('sigma_bancos_contas.csv',
    ['Código', 'Banco', 'Agência', 'Conta', 'Tipo', 'Titular', `Saldo Inicial (${periodoLabel})`, `Entradas (${periodoLabel})`, `Baixas (${periodoLabel})`, 'Movimentos (Período)', `Saldo Final (${periodoLabel})`, 'Saldo Ao Vivo Atual', 'Status'],
    bancosRowsPeriodo.map(b => [
      b.codigo, b.banco, b.agencia, b.conta, b.tipo, b.titular,
      b.periodo.saldoInicialPeriodo != null ? b.periodo.saldoInicialPeriodo.toFixed(2) : '-',
      b.periodo.totalEntradas.toFixed(2), b.periodo.totalSaidas.toFixed(2),
      b.periodo.movimentos.length,
      b.periodo.saldoFinalPeriodo != null ? b.periodo.saldoFinalPeriodo.toFixed(2) : '-',
      b.saldoAtual.toFixed(2), b.status
    ])
  );

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card dark"><div class="kpi-label">Saldo Ao Vivo Consolidado</div><div class="kpi-value">${formatBRL(bancosData.saldoConsolidado)}</div><div class="kpi-sub">${bancosData.ativos.length} conta(s) ativa(s)</div></div>
      <div class="kpi-card"><div class="kpi-label">Entradas (${esc(periodoLabel)})</div><div class="kpi-value val-pos">${formatBRL(totalEntradasPeriodoAtivos)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Baixas (${esc(periodoLabel)})</div><div class="kpi-value val-neg">${formatBRL(totalSaidasPeriodoAtivos)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Total Bancos Cadastrados</div><div class="kpi-value">${bancosData.rows.length}</div></div>
    </div>

    ${renderBancosLiveStrip(bancosData, selected ? selected.codigo : '', true)}

    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Cadastrar Novo Banco / Conta Bancária</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="bco-cod" value="${sugCod}" /></div>
        <div class="field"><label>Nome do Banco</label><input id="bco-nome" placeholder="Ex: Bradesco, Nubank, Santander" /></div>
        <div class="field"><label>Agência</label><input id="bco-ag" placeholder="Ex: 0001" /></div>
        <div class="field"><label>Número da Conta</label><input id="bco-cc" placeholder="Ex: 12345-6" /></div>
        <div class="field">
          <label>Tipo de Conta</label>
          <select id="bco-tipo">
            <option value="Conta Corrente">Conta Corrente</option>
            <option value="Conta Digital">Conta Digital</option>
            <option value="Poupança">Poupança</option>
            <option value="Caixa Interno">Caixa Interno</option>
          </select>
        </div>
        <div class="field"><label>Titular</label><input id="bco-tit" value="Sigma Ferragens Ltda" /></div>
        <div class="field"><label>Saldo Inicial Jan/24 (R$)</label><input id="bco-saldo" type="number" step="0.01" value="0" /></div>
        <div class="field"><label>Status</label><select id="bco-st"><option value="Ativo">Ativo</option><option value="Inativo">Inativo</option></select></div>
        <div class="field"><button class="btn btn-primary" id="bco-submit">✔ CADASTRAR BANCO</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group">
        <label>Banco (Mensal / Extrato):</label>
        <select id="bco-sel">
          <option value="__TODOS__" ${isTodos ? 'selected' : ''}>Todos os Bancos Ativos (${bancosData.ativos.length})</option>
          ${bancosData.rows.map(b => `<option value="${esc(b.codigo)}" ${!isTodos && selected && selected.codigo === b.codigo ? 'selected' : ''}>${esc(b.banco)} (${esc(b.codigo)})</option>`).join('')}
        </select>
      </div>
      <div class="filter-group">
        <label>Ano (Tabelas):</label>
        <select id="bco-ano">
          <option value="Todos" ${state.bancosAno === 'Todos' ? 'selected' : ''}>Todos os Anos</option>
          ${years.map(y => `<option value="${y}" ${String(state.bancosAno) === String(y) ? 'selected' : ''}>${y}</option>`).join('')}
        </select>
      </div>
      <div class="filter-group">
        <label>Mês (Tabelas):</label>
        <select id="bco-mes">
          ${MESES_COMPLETOS.map((m, idx) => `<option value="${idx}" ${Number(state.bancosMes) === idx ? 'selected' : ''}>${m}</option>`).join('')}
        </select>
      </div>
      ${hasPeriodFilter ? `<button class="btn btn-secondary btn-sm" id="bco-clear-filters">Limpar Período</button>` : ''}
      ${!isTodos ? `<button class="btn btn-dark btn-sm" id="bco-ver-todos">🏦 Ver Todos os Bancos</button>` : ''}
      <div style="margin-left:auto;font-size:12px;color:#4B5563;">
        Visão: <strong>${esc(selected.banco)}</strong> · Período: <strong>${esc(periodoLabel)}</strong> · Movs: <strong>${selPeriodo.movimentos.length}</strong>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header dark">
        <span class="panel-title">🏦 Contas Bancárias Cadastradas · ${esc(periodoLabel)}</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Código</th><th>Banco</th><th>Agência</th><th>Conta</th><th>Tipo</th><th>Titular</th><th class="num">${hasPeriodFilter ? 'Saldo Inicial (Período)' : 'Saldo Inicial (Jan/24)'}</th><th class="num">Entradas (${hasPeriodFilter ? 'Período' : 'Total'})</th><th class="num">Baixas (${hasPeriodFilter ? 'Período' : 'Total'})</th><th class="num">Movs.</th><th class="num">${hasPeriodFilter ? 'Saldo Final (Período)' : 'Saldo Ao Vivo'}</th><th>Status</th><th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${bancosRowsPeriodo.map(b => {
              const iniTxt = b.periodo.saldoInicialPeriodo != null ? formatBRL(b.periodo.saldoInicialPeriodo) : '-';
              const finVal = b.periodo.saldoFinalPeriodo;
              const finTxt = finVal != null ? formatBRL(finVal) : '-';
              const finCls = finVal == null ? '' : (finVal >= 0 ? 'val-pos' : 'val-neg');
              return `
              <tr class="${!isTodos && selected && selected.codigo === b.codigo ? 'highlight-row' : ''}">
                <td><strong>${esc(b.codigo)}</strong></td>
                <td><strong>${esc(b.banco)}</strong></td>
                <td>${esc(b.agencia)}</td>
                <td>${esc(b.conta)}</td>
                <td>${esc(b.tipo)}</td>
                <td>${esc(b.titular)}</td>
                <td class="num">${iniTxt}</td>
                <td class="num val-pos">${formatBRL(b.periodo.totalEntradas)}</td>
                <td class="num val-neg">${formatBRL(b.periodo.totalSaidas)}</td>
                <td class="num">${b.periodo.movimentos.length}</td>
                <td class="num ${finCls}"><strong>${finTxt}</strong></td>
                <td><span class="badge ${b.status === 'Ativo' ? 'badge-ok' : 'badge-crit'}">${esc(b.status)}</span></td>
                <td style="white-space:nowrap;">
                  <button class="btn btn-secondary btn-sm" data-ext-bco="${esc(b.codigo)}" title="Ver Mensal e Extrato deste banco">📄</button>
                  <button class="btn btn-secondary btn-sm" data-edit-bco="${b._index}" title="Editar / Ajustar Saldo Inicial">✎</button>
                  <button class="btn btn-secondary btn-sm" data-tog-bco="${b._index}" title="Ativar/Inativar">↻</button>
                  <button class="btn btn-danger btn-sm" data-del-bco="${b._index}" title="Excluir">✕</button>
                </td>
              </tr>
              `;
            }).join('')}
            <tr class="total-row">
              <td colspan="6">CONSOLIDADO (BANCOS ATIVOS)</td>
              <td class="num">${consPeriodo.saldoInicialPeriodo != null ? formatBRL(consPeriodo.saldoInicialPeriodo) : '-'}</td>
              <td class="num val-pos">${formatBRL(consPeriodo.totalEntradas)}</td>
              <td class="num val-neg">${formatBRL(consPeriodo.totalSaidas)}</td>
              <td class="num">${consPeriodo.movimentos.length}</td>
              <td class="num ${(consPeriodo.saldoFinalPeriodo ?? 0) >= 0 ? 'val-pos' : 'val-neg'}">${consPeriodo.saldoFinalPeriodo != null ? formatBRL(consPeriodo.saldoFinalPeriodo) : '-'}</td>
              <td colspan="2">${bancosData.ativos.length} ativo(s)</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    ${selected ? `
      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">📅 Evolução Mensal Acumulada (Mês a Mês) — ${esc(selected.banco)} · ${esc(periodoLabel)}</span>
          <span style="font-size:12px;color:#D1D5DB;">Saldo Inicial de cada mês = Saldo Final do mês anterior (base Jan/2024: ${formatBRL(selected.saldoInicial)})</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Competência</th><th class="num">Saldo Inicial (Mês Ant.)</th><th class="num">Entradas</th><th class="num">Baixas / Saídas</th><th class="num">Resultado (+/-)</th><th class="num">Saldo Final (Acumulado)</th><th class="num">Movs.</th>
              </tr>
            </thead>
            <tbody>
              ${selPeriodo.fechamentoMensal.length ? selPeriodo.fechamentoMensal.map(m => `
                <tr>
                  <td><strong>${esc(m.ym)}</strong> <span style="color:#6B7280;font-size:11px;">(${esc(m.label)})</span></td>
                  <td class="num">${formatBRL(m.saldoInicial)}</td>
                  <td class="num val-pos">${formatBRL(m.entradas)}</td>
                  <td class="num val-neg">${formatBRL(m.saidas)}</td>
                  <td class="num ${m.resultado >= 0 ? 'val-pos' : 'val-neg'}">${m.resultado >= 0 ? '+' : ''}${formatBRL(m.resultado)}</td>
                  <td class="num ${m.saldoFinal >= 0 ? 'val-pos' : 'val-neg'}"><strong>${formatBRL(m.saldoFinal)}</strong></td>
                  <td class="num">${m.qtdMovimentos}</td>
                </tr>
              `).join('') : `<tr><td colspan="7" style="text-align:center;color:#6B7280;padding:18px;">Nenhum fechamento mensal encontrado para ${esc(periodoLabel)}.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">📄 Extrato — ${esc(selected.banco)}${isTodos ? '' : ` (${esc(selected.codigo)})`} · ${esc(periodoLabel)} · ${selPeriodo.movimentos.length} lanç.</span>
          <div style="display:flex;align-items:center;gap:10px;font-size:12px;">
            <span>Entradas: <strong class="val-pos">${formatBRL(selPeriodo.totalEntradas)}</strong> · Baixas: <strong class="val-neg">${formatBRL(selPeriodo.totalSaidas)}</strong> · Saldo Ao Vivo: <strong>${formatBRL(selected.saldoAtual)}</strong></span>
            <button class="btn btn-primary btn-sm" id="bco-goto-cp">📤 Ir para Contas a Pagar</button>
          </div>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Data</th><th>Código</th>${isTodos ? '<th>Banco</th>' : ''}<th>Origem</th><th>Descrição</th><th>Entidade</th><th>Forma</th><th>Tipo</th><th class="num">Valor (R$)</th></tr>
            </thead>
            <tbody>
              ${selPeriodo.movimentos.length ? selPeriodo.movimentos.map(m => `
                <tr>
                  <td>${esc(m.data)}</td>
                  <td><strong>${esc(m.codigo)}</strong></td>
                  ${isTodos ? `<td><span class="badge badge-info">${esc(m.bancoNome || m.bancoCodigo || '-')}</span></td>` : ''}
                  <td><span class="badge badge-dark">${esc(m.origem)}</span></td>
                  <td>${esc(m.descricao)}</td>
                  <td>${esc(m.entidade)}</td>
                  <td>${esc(m.forma)}</td>
                  <td><span class="badge ${m.tipo === 'Entrada' ? 'badge-ok' : 'badge-crit'}">${esc(m.tipo)}</span></td>
                  <td class="num ${m.tipo === 'Entrada' ? 'val-pos' : 'val-neg'}">${m.tipo === 'Entrada' ? '+' : '-'}${formatBRL(m.valor)}</td>
                </tr>
              `).join('') : `<tr><td colspan="${isTodos ? 9 : 8}" style="text-align:center;color:#6B7280;padding:18px;">Nenhum movimento encontrado para ${esc(selected.banco)} em ${esc(periodoLabel)}.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}
  `;

  root.querySelector('#bco-sel').addEventListener('change', e => {
    state.selectedBanco = e.target.value;
    renderBancos(root);
  });
  root.querySelector('#bco-ver-todos')?.addEventListener('click', () => {
    state.selectedBanco = '__TODOS__';
    renderBancos(root);
  });
  root.querySelector('#bco-ano').addEventListener('change', e => {
    state.bancosAno = e.target.value;
    renderBancos(root);
  });
  root.querySelector('#bco-mes').addEventListener('change', e => {
    state.bancosMes = Number(e.target.value);
    renderBancos(root);
  });
  root.querySelector('#bco-clear-filters')?.addEventListener('click', () => {
    state.bancosAno = 'Todos';
    state.bancosMes = 0;
    renderBancos(root);
  });

  root.querySelectorAll('[data-select-banco]').forEach(el => {
    el.addEventListener('click', () => { state.selectedBanco = el.dataset.selectBanco; renderBancos(root); });
  });
  root.querySelectorAll('[data-ext-bco]').forEach(btn => {
    btn.addEventListener('click', () => { state.selectedBanco = btn.dataset.extBco; renderBancos(root); });
  });
  root.querySelector('#bco-goto-cp')?.addEventListener('click', () => navigate('pagar'));

  root.querySelector('#bco-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#bco-cod').value.trim();
    const banco = root.querySelector('#bco-nome').value.trim();
    if (!codigo || !banco) return toast('Preencha Código e Nome do Banco!', 'error');
    if ((db.bancos || []).some(b => b.codigo === codigo)) return toast('Código de banco já existe!', 'error');
    db.bancos.push({
      codigo,
      banco,
      agencia: root.querySelector('#bco-ag').value.trim() || '-',
      conta: root.querySelector('#bco-cc').value.trim() || '-',
      tipo: root.querySelector('#bco-tipo').value,
      titular: root.querySelector('#bco-tit').value.trim() || 'Sigma Ferragens Ltda',
      saldoInicial: Number(root.querySelector('#bco-saldo').value || 0),
      status: root.querySelector('#bco-st').value
    });
    state.selectedBanco = codigo;
    await persistDb(`Banco ${banco} (${codigo}) cadastrado!`);
    renderBancos(root);
  });

  root.querySelectorAll('[data-edit-bco]').forEach(btn => {
    btn.addEventListener('click', () => {
      const b = db.bancos[Number(btn.dataset.editBco)];
      openModal(`Editar Banco · ${b.codigo}`, `
        <div class="form-grid">
          <div class="field"><label>Nome do Banco</label><input id="eb-nome" value="${esc(b.banco)}" /></div>
          <div class="field"><label>Agência</label><input id="eb-ag" value="${esc(b.agencia)}" /></div>
          <div class="field"><label>Conta</label><input id="eb-cc" value="${esc(b.conta)}" /></div>
          <div class="field"><label>Tipo</label><input id="eb-tipo" value="${esc(b.tipo)}" /></div>
          <div class="field"><label>Titular</label><input id="eb-tit" value="${esc(b.titular)}" /></div>
          <div class="field"><label>Saldo Inicial (R$)</label><input id="eb-saldo" type="number" step="0.01" value="${b.saldoInicial}" /></div>
        </div>
        <div style="margin-top:16px;text-align:right;">
          <button class="btn btn-primary" id="eb-save">✔ Salvar Alterações</button>
        </div>
      `, body => {
        body.querySelector('#eb-save').addEventListener('click', async () => {
          b.banco = body.querySelector('#eb-nome').value.trim() || b.banco;
          b.agencia = body.querySelector('#eb-ag').value.trim() || '-';
          b.conta = body.querySelector('#eb-cc').value.trim() || '-';
          b.tipo = body.querySelector('#eb-tipo').value.trim() || b.tipo;
          b.titular = body.querySelector('#eb-tit').value.trim() || b.titular;
          b.saldoInicial = Number(body.querySelector('#eb-saldo').value || 0);
          await persistDb(`Dados do banco ${b.banco} atualizados!`);
          closeModal();
          renderBancos(root);
        });
      });
    });
  });

  root.querySelectorAll('[data-tog-bco]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const b = db.bancos[Number(btn.dataset.togBco)];
      b.status = b.status === 'Ativo' ? 'Inativo' : 'Ativo';
      await persistDb(`Status de ${b.banco}: ${b.status}`);
      renderBancos(root);
    });
  });

  root.querySelectorAll('[data-del-bco]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delBco);
      if (!confirm(`Excluir a conta bancária ${db.bancos[idx].banco}?`)) return;
      db.bancos.splice(idx, 1);
      await persistDb('Banco removido.');
      renderBancos(root);
    });
  });
  enhanceContainer(root);
}

// 6. FLUXO DE CAIXA MATRICIAL
function renderFluxoCaixa(root) {
  const years = getAvailableYears(db);
  const fc = computeFluxoCaixa(db, state.fcAno, state.fcStatus);

  const csvRows = [
    ...fc.entradasRows.map(r => ['Entrada', r.categoria, ...r.meses.map(v => v.toFixed(2)), r.total.toFixed(2)]),
    ['Total Entradas', 'Total Geral Entradas', ...fc.totalEntradasMes.map(v => v.toFixed(2)), fc.totalEntradasAno.toFixed(2)],
    ...fc.saidasRows.map(r => ['Saída', r.categoria, ...r.meses.map(v => v.toFixed(2)), r.total.toFixed(2)]),
    ['Total Saídas', 'Total Geral Saídas', ...fc.totalSaidasMes.map(v => v.toFixed(2)), fc.totalSaidasAno.toFixed(2)],
    ['Resumo', 'Saldo Líquido do Mês', ...fc.saldoMes.map(v => v.toFixed(2)), fc.saldoFinalAno.toFixed(2)],
    ['Resumo', 'Saldo Acumulado no Ano', ...fc.saldoAcumulado.map(v => v.toFixed(2)), fc.saldoFinalAno.toFixed(2)]
  ];
  setCsvData(`fluxo_caixa_${state.fcAno}_${state.fcStatus}.csv`, ['Tipo', 'Categoria', ...MESES_CURTOS, 'Total Geral'], csvRows);

  const renderMatrixRows = (rows, cls) => rows.map(r => `
    <tr>
      <td>${esc(r.categoria)}</td>
      ${r.meses.map(v => `<td class="num ${v > 0 ? cls : ''}">${v === 0 ? '-' : formatNum(v, 2)}</td>`).join('')}
      <td class="num"><strong>${formatBRL(r.total)}</strong></td>
    </tr>
  `).join('');

  root.innerHTML = `
    <div class="filters-bar">
      <div class="filter-group">
        <label>Ano:</label>
        <select id="fc-ano">
          ${years.map(y => `<option value="${y}" ${y === state.fcAno ? 'selected' : ''}>${y}</option>`).join('')}
        </select>
      </div>
      <div class="filter-group">
        <label>Status:</label>
        <select id="fc-status">
          ${['Todos', 'Realizado', 'Previsto', 'Pago', 'Pendente', 'Concluida'].map(s =>
            `<option value="${s}" ${s === state.fcStatus ? 'selected' : ''}>${s}</option>`
          ).join('')}
        </select>
      </div>
      <div style="margin-left:auto;">
        <button class="btn btn-secondary btn-sm" id="fc-open-base">📒 Ver Base Analítica</button>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header dark">
        <span class="panel-title">Entradas (R$) — ${state.fcAno} (${state.fcStatus})</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Categoria</th>
              ${MESES_CURTOS.map(m => `<th class="num">${m}</th>`).join('')}
              <th class="num">Total Geral</th>
            </tr>
          </thead>
          <tbody>${renderMatrixRows(fc.entradasRows, 'val-pos')}</tbody>
          <tfoot>
            <tr>
              <td>Total Geral Entradas</td>
              ${fc.totalEntradasMes.map(v => `<td class="num val-pos">${formatNum(v, 2)}</td>`).join('')}
              <td class="num val-pos">${formatBRL(fc.totalEntradasAno)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header dark">
        <span class="panel-title">Saídas / Despesas (R$) — ${state.fcAno} (${state.fcStatus})</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Categoria</th>
              ${MESES_CURTOS.map(m => `<th class="num">${m}</th>`).join('')}
              <th class="num">Total Geral</th>
            </tr>
          </thead>
          <tbody>${renderMatrixRows(fc.saidasRows, 'val-neg')}</tbody>
          <tfoot>
            <tr>
              <td>Total Geral Saídas</td>
              ${fc.totalSaidasMes.map(v => `<td class="num val-neg">${formatNum(v, 2)}</td>`).join('')}
              <td class="num val-neg">${formatBRL(fc.totalSaidasAno)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>

    <div class="panel">
      <div class="panel-header dark">
        <span class="panel-title">Resumo de Caixa Líquido</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Indicador</th>
              ${MESES_CURTOS.map(m => `<th class="num">${m}</th>`).join('')}
              <th class="num">Total Geral</th>
            </tr>
          </thead>
          <tbody>
            <tr class="highlight-row">
              <td>(=) Saldo Líquido do Mês (Entradas - Saídas)</td>
              ${fc.saldoMes.map(v => `<td class="num ${v >= 0 ? 'val-pos' : 'val-neg'}">${formatNum(v, 2)}</td>`).join('')}
              <td class="num ${fc.saldoFinalAno >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(fc.saldoFinalAno)}</td>
            </tr>
            <tr class="total-row">
              <td>(=) Saldo Acumulado no Ano</td>
              ${fc.saldoAcumulado.map(v => `<td class="num ${v >= 0 ? 'val-pos' : 'val-neg'}">${formatNum(v, 2)}</td>`).join('')}
              <td class="num ${fc.saldoFinalAno >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(fc.saldoFinalAno)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#fc-ano').addEventListener('change', e => { state.fcAno = Number(e.target.value); renderFluxoCaixa(root); });
  root.querySelector('#fc-status').addEventListener('change', e => { state.fcStatus = e.target.value; renderFluxoCaixa(root); });
  root.querySelector('#fc-open-base').addEventListener('click', () => navigate('base-fc'));
}

// 7. BASE LANÇAMENTOS FC
function renderBaseLancamentosFC(root) {
  const sugCod = nextCode(db.lancamentosFC, 'FC');
  const q = (state.search.baseFc || '').toLowerCase();
  const tipoF = state.search.baseFcTipo || 'Todos';
  const anoF = state.search.baseFcAno || 'Todos';
  const baseAll = getBaseLancamentosFC(db).sort((a, b) => String(b.data).localeCompare(String(a.data)));
  const years = getAvailableYears(db);
  const bancosData = computeBancosSaldo(db);

  const list = baseAll.filter(l => {
    if (tipoF !== 'Todos' && l.tipo !== tipoF) return false;
    if (anoF !== 'Todos' && l.ano !== Number(anoF)) return false;
    return !q || [l.codigo, l.categoria, l.descricao, l.entidade, l.origem].some(f => String(f || '').toLowerCase().includes(q));
  });

  setCsvData('sigma_base_lancamentos_fc.csv', ['Código', 'Tipo', 'Data', 'Ano', 'Mês', 'Categoria', 'Descrição', 'Entidade', 'Valor', 'Status', 'Forma', 'Origem'],
    list.map(l => [l.codigo, l.tipo, l.data, l.ano, l.mes, l.categoria, l.descricao, l.entidade, l.valor, l.status, l.formaPagamento, l.origem])
  );

  root.innerHTML = `
    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Novo Lançamento Direto no Fluxo de Caixa</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="fc-add-cod" value="${sugCod}" /></div>
        <div class="field">
          <label>Tipo</label>
          <select id="fc-add-tipo"><option value="Entrada">Entrada</option><option value="Saida">Saida</option></select>
        </div>
        <div class="field"><label>Data</label><input type="date" id="fc-add-data" value="${new Date().toISOString().slice(0,10)}" /></div>
        <div class="field">
          <label>Categoria</label>
          <select id="fc-add-cat">
            ${(db.planoContas || []).map(p => `<option value="${esc(p.nome)}">${esc(p.nome)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Descrição</label><input id="fc-add-desc" placeholder="Descrição do lançamento" /></div>
        <div class="field"><label>Entidade</label><input id="fc-add-ent" placeholder="Cliente/Fornecedor" value="-" /></div>
        <div class="field"><label>Valor (R$)</label><input type="number" step="0.01" id="fc-add-val" /></div>
        <div class="field">
          <label>Status</label>
          <select id="fc-add-status"><option value="Realizado">Realizado</option><option value="Previsto">Previsto</option></select>
        </div>
        <div class="field">
          <label>Pagamento</label>
          <select id="fc-add-pagto"><option value="PIX">PIX</option><option value="Boleto">Boleto</option><option value="Transferencia">Transferencia</option><option value="Dinheiro">Dinheiro</option><option value="Cartao Credito">Cartao Credito</option></select>
        </div>
        <div class="field">
          <label>Banco</label>
          <select id="fc-add-banco">
            <option value="">- (Sem banco)</option>
            ${bancosData.ativos.map(b => `<option value="${esc(b.codigo)}">${esc(b.banco)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><button class="btn btn-primary" id="fc-add-btn">✔ LANÇAR</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group"><label>Buscar:</label><input id="search-bfc" value="${esc(state.search.baseFc || '')}" placeholder="Código, categoria, entidade..." /></div>
      <div class="filter-group">
        <label>Tipo:</label>
        <select id="filter-bfc-tipo"><option value="Todos">Todos</option><option value="Entrada" ${tipoF === 'Entrada' ? 'selected' : ''}>Entrada</option><option value="Saida" ${tipoF === 'Saida' ? 'selected' : ''}>Saida</option></select>
      </div>
      <div class="filter-group">
        <label>Ano:</label>
        <select id="filter-bfc-ano"><option value="Todos">Todos</option>${years.map(y => `<option value="${y}" ${String(anoF) === String(y) ? 'selected' : ''}>${y}</option>`).join('')}</select>
      </div>
      <div style="margin-left:auto;font-size:12px;">Exibindo <strong>${list.length}</strong> lançamentos</div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Código</th><th>Tipo</th><th>Data</th><th>Ano/Mês</th><th>Categoria</th><th>Descrição</th><th>Entidade</th><th class="num">Valor (R$)</th><th>Status</th><th>Forma</th><th>Banco</th><th>Origem</th>
            </tr>
          </thead>
          <tbody>
            ${list.map(l => {
              const bInfo = getBancoInfo(l.bancoCodigo);
              return `
              <tr>
                <td><strong>${esc(l.codigo)}</strong></td>
                <td><span class="badge ${l.tipo === 'Entrada' ? 'badge-ok' : 'badge-crit'}">${esc(l.tipo)}</span></td>
                <td>${esc(l.data)}</td>
                <td>${l.ano}/${String(l.mes).padStart(2, '0')}</td>
                <td>${esc(l.categoria)}</td>
                <td>${esc(l.descricao)}</td>
                <td>${esc(l.entidade)}</td>
                <td class="num ${l.tipo === 'Entrada' ? 'val-pos' : 'val-neg'}">${formatBRL(l.valor)}</td>
                <td><span class="badge badge-info">${esc(l.status)}</span></td>
                <td>${esc(l.formaPagamento)}</td>
                <td>${bInfo ? `<span class="badge badge-info">${esc(bInfo.banco)}</span>` : '-'}</td>
                <td><span class="badge badge-dark">${esc(l.origem)}</span></td>
              </tr>
            `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#fc-add-btn').addEventListener('click', async () => {
    const codigo = root.querySelector('#fc-add-cod').value.trim();
    const data = root.querySelector('#fc-add-data').value;
    const valor = Number(root.querySelector('#fc-add-val').value || 0);
    if (!codigo || !data || valor <= 0) return toast('Informe Código, Data e Valor.', 'error');
    const { ano, mes } = extractYearMonth(data);
    const bancoCodigo = root.querySelector('#fc-add-banco').value;
    const bInfo = getBancoInfo(bancoCodigo);
    db.lancamentosFC.unshift({
      codigo,
      tipo: root.querySelector('#fc-add-tipo').value,
      data,
      ano,
      mes,
      categoria: root.querySelector('#fc-add-cat').value,
      descricao: root.querySelector('#fc-add-desc').value.trim() || codigo,
      entidade: root.querySelector('#fc-add-ent').value.trim() || '-',
      valor,
      status: root.querySelector('#fc-add-status').value,
      formaPagamento: root.querySelector('#fc-add-pagto').value,
      bancoCodigo,
      bancoNome: bInfo ? bInfo.banco : '',
      origem: 'Fluxo de Caixa'
    });
    await persistDb(`Lançamento ${codigo} registrado na Base FC!`);
    renderBaseLancamentosFC(root);
  });

  root.querySelector('#search-bfc').addEventListener('input', e => { state.search.baseFc = e.target.value; renderBaseLancamentosFC(root); });
  root.querySelector('#filter-bfc-tipo').addEventListener('change', e => { state.search.baseFcTipo = e.target.value; renderBaseLancamentosFC(root); });
  root.querySelector('#filter-bfc-ano').addEventListener('change', e => { state.search.baseFcAno = e.target.value; renderBaseLancamentosFC(root); });
}

// 8. DRE E INDICADORES
function renderDRE(root) {
  const years = getAvailableYears(db);
  const p = computeDREPeriodo(db, state.dreAno, state.dreMes);
  const comp = computeDREComparativaAnual(db, state.dreAno);

  if (state.dreTab === 'caixa') {
    setCsvData(`dre_caixa_${state.dreAno}_${MESES_COMPLETOS[state.dreMes]}.csv`,
      ['Estrutura da DRE', 'Valor no Período (R$)', '% Receita Bruta'],
      [
        ['(=) RECEITA BRUTA (ENTRADAS)', p.receitaBruta.toFixed(2), formatPct(p.pctReceitaBruta)],
        ['(-) Deduções e Impostos (Simples Nacional)', p.simplesNacional.toFixed(2), formatPct(p.pctSimples)],
        ['(=) RECEITA LÍQUIDA', p.receitaLiquida.toFixed(2), formatPct(p.pctReceitaLiquida)],
        ['(-) Custo das Mercadorias Vendidas (CMV)', p.cmv.toFixed(2), formatPct(p.pctCmv)],
        ['(=) LUCRO BRUTO', p.lucroBruto.toFixed(2), formatPct(p.pctLucroBruto)],
        ['(-) Despesas Operacionais e Fixas', p.despesasOperacionais.toFixed(2), formatPct(p.pctDespesas)],
        ['(=) LUCRO LÍQUIDO DO PERÍODO', p.lucroLiquido.toFixed(2), formatPct(p.pctLucroLiquido)]
      ]
    );
  }

  root.innerHTML = `
    <div class="tabs">
      <button class="tab-btn ${state.dreTab === 'caixa' ? 'active' : ''}" id="tab-dre-caixa">📑 DRE Operacional (Base Caixa / Filtros)</button>
      <button class="tab-btn ${state.dreTab === 'comp' ? 'active' : ''}" id="tab-dre-comp">📈 DRE Gerencial por Competência (2024–2026)</button>
    </div>

    ${state.dreTab === 'caixa' ? `
      <div class="filters-bar">
        <div class="filter-group">
          <label>Selecionar Mês:</label>
          <select id="dre-mes">
            ${MESES_COMPLETOS.map((m, idx) => `<option value="${idx}" ${idx === state.dreMes ? 'selected' : ''}>${m}</option>`).join('')}
          </select>
        </div>
        <div class="filter-group">
          <label>Ano:</label>
          <select id="dre-ano">
            ${years.map(y => `<option value="${y}" ${y === state.dreAno ? 'selected' : ''}>${y}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">Estrutura da DRE — ${MESES_COMPLETOS[state.dreMes]} / ${state.dreAno}</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Linha da DRE</th><th class="num">Valor no Período (R$)</th><th class="num">% Receita Bruta</th></tr>
            </thead>
            <tbody>
              <tr class="highlight-row"><td>(=) RECEITA BRUTA (ENTRADAS)</td><td class="num val-pos">${formatBRL(p.receitaBruta)}</td><td class="num">${formatPct(p.pctReceitaBruta)}</td></tr>
              <tr><td>(-) Deduções e Impostos (Simples Nacional)</td><td class="num val-neg">${formatBRL(p.simplesNacional)}</td><td class="num">${formatPct(p.pctSimples)}</td></tr>
              <tr><td><strong>(=) RECEITA LÍQUIDA</strong></td><td class="num"><strong>${formatBRL(p.receitaLiquida)}</strong></td><td class="num">${formatPct(p.pctReceitaLiquida)}</td></tr>
              <tr><td>(-) Custo das Mercadorias Vendidas (CMV)</td><td class="num val-neg">${formatBRL(p.cmv)}</td><td class="num">${formatPct(p.pctCmv)}</td></tr>
              <tr class="highlight-row"><td>(=) LUCRO BRUTO</td><td class="num">${formatBRL(p.lucroBruto)}</td><td class="num">${formatPct(p.pctLucroBruto)}</td></tr>
              <tr><td>(-) Despesas Operacionais e Fixas</td><td class="num val-neg">${formatBRL(p.despesasOperacionais)}</td><td class="num">${formatPct(p.pctDespesas)}</td></tr>
              <tr class="total-row"><td>(=) LUCRO LÍQUIDO DO PERÍODO</td><td class="num ${p.lucroLiquido >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(p.lucroLiquido)}</td><td class="num">${formatPct(p.pctLucroLiquido)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">DRE Mensal Comparativa (${state.dreAno})</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Conta</th>
                ${MESES_CURTOS.map(m => `<th class="num">${m}</th>`).join('')}
                <th class="num">Total Ano</th>
              </tr>
            </thead>
            <tbody>
              <tr><td>Receita Bruta</td>${comp.meses.map(m => `<td class="num">${formatNum(m.receitaBruta, 2)}</td>`).join('')}<td class="num"><strong>${formatBRL(comp.total.receitaBruta)}</strong></td></tr>
              <tr><td>(-) Simples Nacional</td>${comp.meses.map(m => `<td class="num">${formatNum(m.simplesNacional, 2)}</td>`).join('')}<td class="num">${formatBRL(comp.total.simplesNacional)}</td></tr>
              <tr><td><strong>(=) Receita Líquida</strong></td>${comp.meses.map(m => `<td class="num">${formatNum(m.receitaLiquida, 2)}</td>`).join('')}<td class="num"><strong>${formatBRL(comp.total.receitaLiquida)}</strong></td></tr>
              <tr><td>(-) CMV</td>${comp.meses.map(m => `<td class="num">${formatNum(m.cmv, 2)}</td>`).join('')}<td class="num">${formatBRL(comp.total.cmv)}</td></tr>
              <tr class="highlight-row"><td>(=) Lucro Bruto</td>${comp.meses.map(m => `<td class="num">${formatNum(m.lucroBruto, 2)}</td>`).join('')}<td class="num">${formatBRL(comp.total.lucroBruto)}</td></tr>
              <tr><td>(-) Despesas Operac./Fixas</td>${comp.meses.map(m => `<td class="num">${formatNum(m.despesasOperacionais, 2)}</td>`).join('')}<td class="num">${formatBRL(comp.total.despesasOperacionais)}</td></tr>
              <tr class="total-row"><td>(=) Resultado Líquido</td>${comp.meses.map(m => `<td class="num ${m.lucroLiquido >= 0 ? 'val-pos' : 'val-neg'}">${formatNum(m.lucroLiquido, 2)}</td>`).join('')}<td class="num ${comp.total.lucroLiquido >= 0 ? 'val-pos' : 'val-neg'}">${formatBRL(comp.total.lucroLiquido)}</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    ` : renderDRECompetenciaHtml()}
  `;

  root.querySelector('#tab-dre-caixa').addEventListener('click', () => { state.dreTab = 'caixa'; renderDRE(root); });
  root.querySelector('#tab-dre-comp').addEventListener('click', () => { state.dreTab = 'comp'; renderDRE(root); });
  if (state.dreTab === 'caixa') {
    root.querySelector('#dre-mes').addEventListener('change', e => { state.dreMes = Number(e.target.value); renderDRE(root); });
    root.querySelector('#dre-ano').addEventListener('change', e => { state.dreAno = Number(e.target.value); renderDRE(root); });
  }
}

function renderDRECompetenciaHtml() {
  const rows = db.dreCompetenciaMensal || [];
  const sumYear = (r, yr) => Object.entries(r.valores || {})
    .filter(([ym]) => ym.startsWith(`${yr}-`))
    .reduce((s, [, v]) => s + Number(v || 0), 0);

  setCsvData('dre_anual_competencia_2024_2026.csv', ['Descrição', 'Classificação', '2024', '2025', '2026', 'Total 24-26'],
    rows.map(r => {
      const y24 = sumYear(r, 2024), y25 = sumYear(r, 2025), y26 = sumYear(r, 2026);
      return [r.descricao, r.classificacao, y24.toFixed(2), y25.toFixed(2), y26.toFixed(2), (y24 + y25 + y26).toFixed(2)];
    })
  );

  return `
    <div class="panel">
      <div class="panel-header dark">
        <span class="panel-title">DRE Anual por Regime de Competência (2024–2026 · Dados da Planilha Executiva)</span>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Descrição da Conta</th>
              <th>Classificação</th>
              <th class="num">2024</th>
              <th class="num">2025</th>
              <th class="num">2026</th>
              <th class="num">Total 24–26</th>
              <th class="num">Var. 24–25</th>
              <th class="num">Var. 25–26</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(r => {
              const y24 = sumYear(r, 2024), y25 = sumYear(r, 2025), y26 = sumYear(r, 2026);
              const tot = y24 + y25 + y26;
              const v2425 = y24 !== 0 ? (y25 - y24) / Math.abs(y24) : 0;
              const v2526 = y25 !== 0 ? (y26 - y25) / Math.abs(y25) : 0;
              const isSub = r.descricao.startsWith('(=)');
              return `
                <tr class="${isSub ? 'highlight-row' : ''}">
                  <td>${esc(r.descricao)}</td>
                  <td><span class="badge badge-info">${esc(r.classificacao)}</span></td>
                  <td class="num">${formatBRL(y24)}</td>
                  <td class="num">${formatBRL(y25)}</td>
                  <td class="num">${formatBRL(y26)}</td>
                  <td class="num"><strong>${formatBRL(tot)}</strong></td>
                  <td class="num ${v2425 >= 0 ? 'val-pos' : 'val-neg'}">${formatPct(v2425)}</td>
                  <td class="num ${v2526 >= 0 ? 'val-pos' : 'val-neg'}">${formatPct(v2526)}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// 9. PRODUTOS E ESTOQUE (LEC / PP / ES / CURVA ABC)
function renderProdutos(root) {
  const params = db.parametrosEstoque;
  const prod = computeProdutosMetrics(db);
  const q = (state.search.produtos || '').toLowerCase();
  const list = prod.rows.filter(r =>
    !q || [r.codigo, r.descricao, r.categoria, r.fornecedor, r.classeABC, r.statusReposicao].some(f => String(f || '').toLowerCase().includes(q))
  );
  const sugCod = nextCode(db.produtos, 'SIG');

  setCsvData('sigma_produtos_estoque_abc.csv',
    ['Código', 'Descrição', 'Categoria', 'Unidade', 'Custo', 'Preço Venda', 'Estoque Atual', 'Est. Mín.', 'Valor Estoque', 'Fornecedor', 'Custo Pedido', 'Lead Time (d)', 'Demanda Anual', 'Consumo Diário', 'Desvio Mensal (σ)', 'LEC', 'ES', 'PP', 'Status Reposição', 'Consumo Anual R$', '% Part.', '% Acum.', 'Classe ABC'],
    list.map(r => [r.codigo, r.descricao, r.categoria, r.unidade, r.custo, r.precoVenda, r.estoqueAtual, r.estoqueMinimo, r.valorEstoque.toFixed(2), r.fornecedor, r.custoPedido, r.leadTimeProduto, r.demandaAnual, r.consumoDiario.toFixed(3), r.desvioMensal.toFixed(2), r.lec, r.estoqueSeguranca, r.pontoPedido, r.statusReposicao, r.consumoAnualRS.toFixed(2), formatPct(r.pctParticipacao), formatPct(r.pctAcumuladoABC), r.classeABC])
  );

  root.innerHTML = `
    <div class="filters-bar">
      <div class="filter-group"><label>Taxa Manut. (i):</label><input id="par-i" type="number" step="0.01" style="width:72px;" value="${params.taxaManutencao}" /></div>
      <div class="filter-group"><label>Lead Time (d):</label><input id="par-lt" type="number" style="width:62px;" value="${params.leadTimeDias}" /></div>
      <div class="filter-group"><label>Fator Z:</label><input id="par-z" type="number" step="0.05" style="width:68px;" value="${params.fatorServicoZ}" /></div>
      <div class="filter-group"><label>Período (d):</label><input id="par-pb" type="number" style="width:68px;" value="${params.periodoBaseDias}" /></div>
      <div class="filter-group"><label>Corte A:</label><input id="par-ca" type="number" step="0.05" style="width:65px;" value="${params.corteClasseA}" /></div>
      <div class="filter-group"><label>Corte B:</label><input id="par-cb" type="number" step="0.05" style="width:65px;" value="${params.corteClasseB}" /></div>
      <button class="btn btn-dark btn-sm" id="btn-save-params">💾 Aplicar Parâmetros</button>
      <button class="btn btn-primary btn-sm" id="btn-sort-abc">⚙ Ordenar Curva ABC</button>
    </div>

    <div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:8px 14px;margin-bottom:14px;font-size:12px;color:#78350F;">
      <strong>Fórmulas por Produto:</strong>
      ES = ⌈Z × σ<sub>mensal</sub> × √(LeadTime / 30)⌉ &nbsp;|&nbsp;
      PP = ⌈(Consumo Diário × LeadTime) + ES⌉ &nbsp;|&nbsp;
      LEC = √(2 × D × CustoPedido / (Custo × i))
    </div>

    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Cadastrar Novo Produto</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="pr-cod" value="${sugCod}" /></div>
        <div class="field"><label>Descrição</label><input id="pr-desc" placeholder="Nome do produto" /></div>
        <div class="field"><label>Categoria</label><input id="pr-cat" placeholder="Ex: Puxadores" /></div>
        <div class="field"><label>Unidade</label><input id="pr-un" value="UN" /></div>
        <div class="field"><label>Custo (R$)</label><input id="pr-custo" type="number" step="0.01" /></div>
        <div class="field"><label>Preço Venda (R$)</label><input id="pr-preco" type="number" step="0.01" /></div>
        <div class="field"><label>Estoque Inicial</label><input id="pr-est" type="number" value="0" /></div>
        <div class="field"><label>Estoque Mínimo</label><input id="pr-min" type="number" value="5" /></div>
        <div class="field">
          <label>Fornecedor</label>
          <select id="pr-forn">
            ${(db.fornecedores || []).map(f => `<option value="${esc(f.razaoSocial)}">${esc(f.razaoSocial)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Custo Pedido (R$)</label><input id="pr-cped" type="number" step="0.01" value="50" /></div>
        <div class="field"><button class="btn btn-primary" id="pr-submit">✔ CADASTRAR</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group" style="flex:1;">
        <label>Buscar Produto:</label>
        <input id="search-prod" style="width:280px;" placeholder="Código, descrição, classe ABC..." value="${esc(state.search.produtos || '')}" />
      </div>
      <div>
        Itens: <strong>${prod.totais.totalItens}</strong> · Estoque Total: <strong>${formatNum(prod.totais.totalUnidades)} un.</strong> · Valor em Estoque: <strong class="val-pos">${formatBRL(prod.totais.totalValorEstoque)}</strong>
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Código</th><th>Descrição</th><th>Categoria</th><th>Un.</th><th class="num">Custo</th><th class="num">Venda</th><th class="num">Est. Atual</th><th class="num">Est. Mín.</th><th class="num">Valor Estoque</th><th>Fornecedor</th><th class="num">C. Pedido</th><th class="num">Dem. Anual</th><th class="num">Cons./Dia</th><th class="num">Desvio (σ)</th><th class="num">LEC</th><th class="num">ES</th><th class="num">PP</th><th>Status Reposição</th><th class="num">Consumo Anual</th><th class="num">% Acum.</th><th>ABC</th><th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${list.map(r => {
              const stCls = r.statusNivel === 'critico' ? 'badge-crit' : r.statusNivel === 'alerta' ? 'badge-warn' : 'badge-ok';
              const abcCls = r.classeABC === 'Classe A' ? 'badge-abc-a' : r.classeABC === 'Classe B' ? 'badge-abc-b' : 'badge-abc-c';
              return `
                <tr>
                  <td><strong>${esc(r.codigo)}</strong></td>
                  <td>${esc(r.descricao)}</td>
                  <td>${esc(r.categoria)}</td>
                  <td>${esc(r.unidade)}</td>
                  <td class="num">${formatBRL(r.custo)}</td>
                  <td class="num">${formatBRL(r.precoVenda)}</td>
                  <td class="num"><strong>${formatNum(r.estoqueAtual)}</strong></td>
                  <td class="num">${formatNum(r.estoqueMinimo)}</td>
                  <td class="num">${formatBRL(r.valorEstoque)}</td>
                  <td>${esc(r.fornecedor)}</td>
                  <td class="num">${formatBRL(r.custoPedido)}</td>
                  <td class="num">${formatNum(r.demandaAnual)}</td>
                  <td class="num">${formatNum(r.consumoDiario, 2)}</td>
                  <td class="num">${formatNum(r.desvioMensal, 2)}</td>
                  <td class="num">${formatNum(r.lec)}</td>
                  <td class="num"><strong>${formatNum(r.estoqueSeguranca)}</strong></td>
                  <td class="num"><strong>${formatNum(r.pontoPedido)}</strong></td>
                  <td><span class="badge ${stCls}">${esc(r.statusReposicao)}</span></td>
                  <td class="num">${formatBRL(r.consumoAnualRS)}</td>
                  <td class="num">${formatPct(r.pctAcumuladoABC)}</td>
                  <td><span class="badge ${abcCls}">${esc(r.classeABC)}</span></td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-secondary btn-sm" data-edit-prod="${r._index}" title="Editar">✎</button>
                    <button class="btn btn-danger btn-sm" data-del-prod="${r._index}" title="Excluir">✕</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#btn-save-params').addEventListener('click', async () => {
    db.parametrosEstoque = {
      taxaManutencao: Number(root.querySelector('#par-i').value || 0.2),
      leadTimeDias: Number(root.querySelector('#par-lt').value || 7),
      fatorServicoZ: Number(root.querySelector('#par-z').value || 1.65),
      periodoBaseDias: Number(root.querySelector('#par-pb').value || 240),
      corteClasseA: Number(root.querySelector('#par-ca').value || 0.8),
      corteClasseB: Number(root.querySelector('#par-cb').value || 0.95)
    };
    await persistDb('Parâmetros de LEC, Estoque de Segurança e Curva ABC atualizados!');
    renderProdutos(root);
  });

  root.querySelector('#btn-sort-abc').addEventListener('click', async () => {
    ordenarCurvaABC();
    await persistDb('Produtos ordenados por Curva ABC (Consumo Anual decrescente)!');
    renderProdutos(root);
  });

  root.querySelector('#pr-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#pr-cod').value.trim();
    const descricao = root.querySelector('#pr-desc').value.trim();
    if (!codigo || !descricao) return toast('Preencha Código e Descrição do produto.', 'error');
    if (db.produtos.some(p => p.codigo === codigo)) return toast('Código de produto já existe!', 'error');
    db.produtos.push({
      codigo,
      descricao,
      categoria: root.querySelector('#pr-cat').value.trim() || 'Geral',
      unidade: root.querySelector('#pr-un').value.trim() || 'UN',
      custo: Number(root.querySelector('#pr-custo').value || 0),
      precoVenda: Number(root.querySelector('#pr-preco').value || 0),
      estoqueInicial: Number(root.querySelector('#pr-est').value || 0),
      usesMovimentacao: true,
      estoqueMinimo: Number(root.querySelector('#pr-min').value || 0),
      fornecedor: root.querySelector('#pr-forn').value,
      custoPedido: Number(root.querySelector('#pr-cped').value || 50),
      incluirNaCurvaABC: true
    });
    await persistDb(`Produto ${codigo} cadastrado com sucesso!`);
    renderProdutos(root);
  });

  root.querySelector('#search-prod').addEventListener('input', e => { state.search.produtos = e.target.value; renderProdutos(root); });

  root.querySelectorAll('[data-del-prod]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delProd);
      if (!confirm(`Excluir produto ${db.produtos[idx].codigo}?`)) return;
      db.produtos.splice(idx, 1);
      await persistDb('Produto removido.');
      renderProdutos(root);
    });
  });

  root.querySelectorAll('[data-edit-prod]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.editProd);
      const p = db.produtos[idx];
      openModal(`Editar Produto · ${p.codigo}`, `
        <div class="form-grid">
          <div class="field"><label>Descrição</label><input id="ep-desc" value="${esc(p.descricao)}" /></div>
          <div class="field"><label>Categoria</label><input id="ep-cat" value="${esc(p.categoria)}" /></div>
          <div class="field"><label>Custo (R$)</label><input id="ep-custo" type="number" step="0.01" value="${p.custo}" /></div>
          <div class="field"><label>Preço Venda (R$)</label><input id="ep-preco" type="number" step="0.01" value="${p.precoVenda}" /></div>
          <div class="field"><label>Estoque Mínimo</label><input id="ep-min" type="number" value="${p.estoqueMinimo}" /></div>
          <div class="field"><label>Custo Pedido (R$)</label><input id="ep-cped" type="number" step="0.01" value="${p.custoPedido}" /></div>
          <div class="field"><label>Lead Time Produto (dias, opcional)</label><input id="ep-lt" type="number" placeholder="Global (${params.leadTimeDias}d)" value="${p.leadTimeDias || ''}" /></div>
        </div>
        <div style="margin-top:16px;text-align:right;">
          <button class="btn btn-primary" id="ep-save">✔ Salvar Alterações</button>
        </div>
      `, body => {
        body.querySelector('#ep-save').addEventListener('click', async () => {
          p.descricao = body.querySelector('#ep-desc').value.trim();
          p.categoria = body.querySelector('#ep-cat').value.trim();
          p.custo = Number(body.querySelector('#ep-custo').value || 0);
          p.precoVenda = Number(body.querySelector('#ep-preco').value || 0);
          p.estoqueMinimo = Number(body.querySelector('#ep-min').value || 0);
          p.custoPedido = Number(body.querySelector('#ep-cped').value || 0);
          const ltVal = Number(body.querySelector('#ep-lt').value || 0);
          if (ltVal > 0) p.leadTimeDias = ltVal; else delete p.leadTimeDias;
          await persistDb(`Produto ${p.codigo} atualizado!`);
          closeModal();
          renderProdutos(root);
        });
      });
    });
  });
}

// 10. INSUMOS
function renderInsumos(root) {
  const params = db.parametrosEstoque || {
    taxaManutencao: 0.2,
    leadTimeDias: 7,
    fatorServicoZ: 1.65,
    periodoBaseDias: 365,
    corteClasseA: 0.8,
    corteClasseB: 0.95
  };
  const ins = computeInsumosMetrics(db);
  const consInsMap = computeInsumoConsumoMedioPorProdutos(db);
  const q = (state.search.insumos || '').toLowerCase();
  const list = ins.rows.filter(r =>
    !q || [r.codigo, r.descricao, r.categoria, r.fornecedor, r.statusReposicao, r.status].some(f => String(f || '').toLowerCase().includes(q))
  );
  const sugCod = nextCode(db.insumos, 'INS');

  setCsvData('sigma_insumos.csv',
    ['Código', 'Descrição', 'Categoria', 'Unidade', 'Custo Unit.', 'Est. Base', 'Est. Mín.', 'Consumo Acab.', 'Saldo Atual', 'Valor Estoque', 'Fornecedor', 'C. Pedido', 'Lead Time (d)', 'Dem. Anual', 'Cons./Dia', 'Cons. Médio Prod. Acabados (/mês)', 'Desvio (σ)', 'LEC', 'ES', 'PP', 'Status Reposição', 'Status'],
    list.map(r => {
      const cm = consInsMap.get(r.codigo) || { mensal: 0 };
      return [
        r.codigo, r.descricao, r.categoria, r.unidade, r.custoUnitario, r.estoqueInicial, r.estoqueMinimo,
        r.consumoAcabamento, r.saldoAtual, r.valorEstoque.toFixed(2), r.fornecedor, r.custoPedido,
        r.leadTimeInsumo, r.demandaAnual, r.consumoDiario.toFixed(3), cm.mensal.toFixed(2), r.desvioMensal.toFixed(2),
        r.lec, r.estoqueSeguranca, r.pontoPedido, r.statusReposicao, r.status
      ];
    })
  );

  root.innerHTML = `
    <div class="filters-bar">
      <div class="filter-group"><label>Taxa Manut. (i):</label><input id="ins-par-i" type="number" step="0.01" style="width:72px;" value="${params.taxaManutencao}" /></div>
      <div class="filter-group"><label>Lead Time (d):</label><input id="ins-par-lt" type="number" style="width:62px;" value="${params.leadTimeDias}" /></div>
      <div class="filter-group"><label>Fator Z:</label><input id="ins-par-z" type="number" step="0.05" style="width:68px;" value="${params.fatorServicoZ}" /></div>
      <div class="filter-group"><label>Período (d):</label><input id="ins-par-pb" type="number" style="width:68px;" value="${params.periodoBaseDias}" /></div>
      <button class="btn btn-dark btn-sm" id="btn-ins-save-params">💾 Aplicar Parâmetros</button>
    </div>

    <div style="background:#FFFBEB;border:1px solid #FDE68A;border-radius:8px;padding:8px 14px;margin-bottom:14px;font-size:12px;color:#78350F;">
      <strong>Fórmulas por Insumo:</strong>
      ES = ⌈Z × σ<sub>mensal</sub> × √(LeadTime / 30)⌉ &nbsp;|&nbsp;
      PP = ⌈(Consumo Diário × LeadTime) + ES⌉ &nbsp;|&nbsp;
      LEC = √(2 × D × CustoPedido / (Custo Unit. × i))
    </div>

    <div class="kpi-grid">
      <div class="kpi-card dark"><div class="kpi-label">Total Insumos Cadastrados</div><div class="kpi-value">${ins.rows.length}</div></div>
      <div class="kpi-card"><div class="kpi-label">Valor Total em Insumos</div><div class="kpi-value val-pos">${formatBRL(ins.totalValorEstoque)}</div></div>
      <div class="kpi-card"><div class="kpi-label">Alertas de Reposição (PP / Mín.)</div><div class="kpi-value ${ins.totalAlertas ? 'val-neg' : 'val-pos'}">${ins.totalAlertas}</div></div>
    </div>

    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Cadastrar Novo Insumo</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="ins-cod" value="${sugCod}" /></div>
        <div class="field"><label>Descrição</label><input id="ins-desc" placeholder="Nome do insumo" /></div>
        <div class="field"><label>Categoria</label><input id="ins-cat" placeholder="Ex: Vedações" /></div>
        <div class="field"><label>Unidade</label><select id="ins-un">${['UN', 'M2', 'BR', 'M', 'KG', 'PC', 'LT'].map(u => `<option value="${u}">${u}</option>`).join('')}</select></div>
        <div class="field"><label>Custo Unit. (R$)</label><input id="ins-custo" type="number" step="0.01" /></div>
        <div class="field"><label>Estoque Inicial</label><input id="ins-est" type="number" step="0.1" value="0" /></div>
        <div class="field"><label>Estoque Mínimo</label><input id="ins-min" type="number" step="0.1" value="10" /></div>
        <div class="field"><label>Custo Pedido (R$)</label><input id="ins-cped" type="number" step="0.01" value="50" /></div>
        <div class="field"><label>Fornecedor</label><select id="ins-forn">${(db.fornecedores || []).map(f => `<option value="${esc(f.razaoSocial)}">${esc(f.razaoSocial)}</option>`).join('')}</select></div>
        <div class="field"><label>Status</label><select id="ins-st"><option value="Ativo">Ativo</option><option value="Inativo">Inativo</option></select></div>
        <div class="field"><button class="btn btn-primary" id="ins-submit">✔ REGISTRAR</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group" style="flex:1;">
        <label>Buscar Insumo:</label>
        <input id="search-ins" style="width:280px;" placeholder="Código, descrição, fornecedor, reposição..." value="${esc(state.search.insumos || '')}" />
      </div>
      <div>
        Exibindo <strong>${list.length}</strong> de <strong>${ins.rows.length}</strong> insumo(s)
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Código</th><th>Descrição</th><th>Categoria</th><th>Un.</th><th class="num">Custo Unit.</th><th class="num">Est. Base</th><th class="num">Est. Mín.</th><th class="num">Consumo Acab.</th><th class="num">Saldo Atual</th><th class="num">Valor Estoque</th><th>Fornecedor</th><th class="num">C. Pedido</th><th class="num">Dem. Anual</th><th class="num">Cons./Dia</th><th class="num">Cons. Médio Prod.</th><th class="num">Desvio (σ)</th><th class="num">LEC</th><th class="num">ES</th><th class="num">PP</th><th>Status Reposição</th><th>Ações</th>
            </tr>
          </thead>
          <tbody>
            ${list.map(r => {
              const stCls = r.statusNivel === 'critico' ? 'badge-crit' : r.statusNivel === 'alerta' ? 'badge-warn' : 'badge-ok';
              const cm = consInsMap.get(r.codigo) || { mensal: 0, produtosResumo: '-' };
              return `
                <tr>
                  <td><strong>${esc(r.codigo)}</strong></td>
                  <td>${esc(r.descricao)}</td>
                  <td>${esc(r.categoria)}</td>
                  <td>${esc(r.unidade)}</td>
                  <td class="num">${formatBRL(r.custoUnitario)}</td>
                  <td class="num">${formatNum(r.estoqueInicial, 1)}</td>
                  <td class="num">${formatNum(r.estoqueMinimo, 1)}</td>
                  <td class="num val-neg">${formatNum(r.consumoAcabamento, 1)}</td>
                  <td class="num"><strong>${formatNum(r.saldoAtual, 1)}</strong></td>
                  <td class="num">${formatBRL(r.valorEstoque)}</td>
                  <td>${esc(r.fornecedor)}</td>
                  <td class="num">${formatBRL(r.custoPedido)}</td>
                  <td class="num">${formatNum(r.demandaAnual)}</td>
                  <td class="num">${formatNum(r.consumoDiario, 2)}</td>
                  <td class="num" title="Produtos: ${esc(cm.produtosResumo)}"><strong>${formatNum(cm.mensal, 1)}</strong>/mês</td>
                  <td class="num">${formatNum(r.desvioMensal, 2)}</td>
                  <td class="num">${formatNum(r.lec)}</td>
                  <td class="num"><strong>${formatNum(r.estoqueSeguranca)}</strong></td>
                  <td class="num"><strong>${formatNum(r.pontoPedido)}</strong></td>
                  <td><span class="badge ${stCls}">${esc(r.statusReposicao)}</span></td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-secondary btn-sm" data-edit-ins="${r._index}" title="Editar">✎</button>
                    <button class="btn btn-danger btn-sm" data-del-ins="${r._index}" title="Excluir">✕</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#btn-ins-save-params').addEventListener('click', async () => {
    db.parametrosEstoque = {
      ...params,
      taxaManutencao: Number(root.querySelector('#ins-par-i').value || 0.2),
      leadTimeDias: Number(root.querySelector('#ins-par-lt').value || 7),
      fatorServicoZ: Number(root.querySelector('#ins-par-z').value || 1.65),
      periodoBaseDias: Number(root.querySelector('#ins-par-pb').value || 365)
    };
    await persistDb('Parâmetros de LEC, ES e PP atualizados!');
    renderInsumos(root);
  });

  root.querySelector('#ins-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#ins-cod').value.trim();
    const descricao = root.querySelector('#ins-desc').value.trim();
    if (!codigo || !descricao) return toast('Informe Código e Descrição.', 'error');
    if (db.insumos.some(i => i.codigo === codigo)) return toast('Código de insumo já existe!', 'error');
    db.insumos.push({
      codigo,
      descricao,
      categoria: root.querySelector('#ins-cat').value.trim() || 'Geral',
      unidade: root.querySelector('#ins-un').value,
      custoUnitario: Number(root.querySelector('#ins-custo').value || 0),
      estoqueInicial: Number(root.querySelector('#ins-est').value || 0),
      estoqueMinimo: Number(root.querySelector('#ins-min').value || 0),
      custoPedido: Number(root.querySelector('#ins-cped').value || 50),
      fornecedor: root.querySelector('#ins-forn').value,
      status: root.querySelector('#ins-st').value
    });
    await persistDb(`Insumo ${codigo} cadastrado!`);
    renderInsumos(root);
  });

  root.querySelector('#search-ins').addEventListener('input', e => {
    state.search.insumos = e.target.value;
    renderInsumos(root);
  });

  root.querySelectorAll('[data-del-ins]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.delIns);
      if (!confirm(`Excluir insumo ${db.insumos[idx].codigo}?`)) return;
      db.insumos.splice(idx, 1);
      await persistDb('Insumo removido.');
      renderInsumos(root);
    });
  });

  root.querySelectorAll('[data-edit-ins]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.editIns);
      const item = db.insumos[idx];
      openModal(`Editar Insumo · ${item.codigo}`, `
        <div class="form-grid">
          <div class="field"><label>Descrição</label><input id="ei-desc" value="${esc(item.descricao)}" /></div>
          <div class="field"><label>Categoria</label><input id="ei-cat" value="${esc(item.categoria)}" /></div>
          <div class="field"><label>Custo Unit. (R$)</label><input id="ei-custo" type="number" step="0.01" value="${item.custoUnitario}" /></div>
          <div class="field"><label>Estoque Mínimo</label><input id="ei-min" type="number" step="0.1" value="${item.estoqueMinimo}" /></div>
          <div class="field"><label>Custo Pedido (R$)</label><input id="ei-cped" type="number" step="0.01" value="${item.custoPedido ?? 50}" /></div>
          <div class="field"><label>Lead Time Insumo (dias, opcional)</label><input id="ei-lt" type="number" placeholder="Global (${params.leadTimeDias}d)" value="${item.leadTimeDias || ''}" /></div>
          <div class="field"><label>Fornecedor</label><select id="ei-forn">${(db.fornecedores || []).map(f => `<option value="${esc(f.razaoSocial)}" ${f.razaoSocial === item.fornecedor ? 'selected' : ''}>${esc(f.razaoSocial)}</option>`).join('')}</select></div>
          <div class="field"><label>Status</label><select id="ei-st"><option value="Ativo" ${item.status === 'Ativo' ? 'selected' : ''}>Ativo</option><option value="Inativo" ${item.status === 'Inativo' ? 'selected' : ''}>Inativo</option></select></div>
        </div>
        <div style="margin-top:16px;text-align:right;">
          <button class="btn btn-primary" id="ei-save">✔ Salvar Alterações</button>
        </div>
      `, body => {
        body.querySelector('#ei-save').addEventListener('click', async () => {
          item.descricao = body.querySelector('#ei-desc').value.trim();
          item.categoria = body.querySelector('#ei-cat').value.trim();
          item.custoUnitario = Number(body.querySelector('#ei-custo').value || 0);
          item.estoqueMinimo = Number(body.querySelector('#ei-min').value || 0);
          item.custoPedido = Number(body.querySelector('#ei-cped').value || 0);
          item.fornecedor = body.querySelector('#ei-forn').value;
          item.status = body.querySelector('#ei-st').value;
          const ltVal = Number(body.querySelector('#ei-lt').value || 0);
          if (ltVal > 0) item.leadTimeDias = ltVal; else delete item.leadTimeDias;
          await persistDb(`Insumo ${item.codigo} atualizado!`);
          closeModal();
          renderInsumos(root);
        });
      });
    });
  });
}

// 11. FICHA TÉCNICA
function renderFichaTecnica(root) {
  const ft = computeFichaTecnicaMetrics(db);
  const sugCod = nextCode(db.fichaTecnica, 'FT');

  setCsvData('sigma_ficha_tecnica.csv',
    ['Código Ficha', 'Cód. Produto', 'Produto Acabado', 'Cód. Insumo', 'Insumo', 'Qtd. p/ Un.', 'Unidade', 'Custo Unit.', 'Custo p/ Un.', 'Estoque Disp. Insumo'],
    ft.rows.map(r => [r.codigo, r.codProduto, r.produto, r.codInsumo, r.insumo, r.qtdPorUnidade, r.unidadeInsumo, r.custoUnitInsumo, r.custoPorUnidade.toFixed(2), r.estoqueDispInsumo])
  );

  root.innerHTML = `
    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Adicionar Insumo à Ficha Técnica de Produto Acabado</span></div>
      <div class="form-grid">
        <div class="field"><label>Código Ficha</label><input id="ft-cod" value="${sugCod}" /></div>
        <div class="field">
          <label>Produto Acabado</label>
          <select id="ft-prod">
            ${(db.produtos || []).map(p => `<option value="${esc(p.codigo)}">${esc(p.codigo)} — ${esc(p.descricao)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Insumo</label>
          <select id="ft-ins">
            ${(db.insumos || []).map(i => `<option value="${esc(i.codigo)}">${esc(i.codigo)} — ${esc(i.descricao)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Qtd. Insumo p/ Un.</label><input id="ft-qtd" type="number" step="0.01" value="1" /></div>
        <div class="field"><button class="btn btn-primary" id="ft-submit">✔ ADICIONAR ITEM</button></div>
      </div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${state.fichaTab === 'itens' ? 'active' : ''}" id="tab-ft-itens">📋 Lista Detalhada (${ft.rows.length})</button>
      <button class="tab-btn ${state.fichaTab === 'resumo' ? 'active' : ''}" id="tab-ft-resumo">🧩 Custo BOM por Produto (${ft.porProduto.length})</button>
    </div>

    ${state.fichaTab === 'itens' ? `
      <div class="panel">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Cód. Ficha</th><th>Cód. Produto</th><th>Produto Acabado</th><th>Cód. Insumo</th><th>Insumo</th><th class="num">Qtd p/ Un.</th><th>Un.</th><th class="num">Custo Unit.</th><th class="num">Custo p/ Un.</th><th class="num">Est. Disp. Insumo</th><th>Ação</th>
              </tr>
            </thead>
            <tbody>
              ${ft.rows.map(r => `
                <tr>
                  <td><strong>${esc(r.codigo)}</strong></td>
                  <td>${esc(r.codProduto)}</td>
                  <td>${esc(r.produto)}</td>
                  <td>${esc(r.codInsumo)}</td>
                  <td>${esc(r.insumo)}</td>
                  <td class="num">${formatNum(r.qtdPorUnidade, 2)}</td>
                  <td>${esc(r.unidadeInsumo)}</td>
                  <td class="num">${formatBRL(r.custoUnitInsumo)}</td>
                  <td class="num"><strong>${formatBRL(r.custoPorUnidade)}</strong></td>
                  <td class="num">${formatNum(r.estoqueDispInsumo, 1)}</td>
                  <td><button class="btn btn-danger btn-sm" data-del-ft="${r._index}">✕</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : `
      <div class="panel">
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Cód. Produto</th><th>Produto Acabado</th><th class="num">Qtd. Insumos</th><th class="num">Custo BOM (Ficha Técnica)</th><th class="num">Preço Venda</th><th class="num">Margem BOM</th></tr>
            </thead>
            <tbody>
              ${ft.porProduto.map(g => {
                const pr = db.produtos.find(p => p.codigo === g.codProduto);
                const pv = pr ? Number(pr.precoVenda || 0) : 0;
                return `
                  <tr>
                    <td><strong>${esc(g.codProduto)}</strong></td>
                    <td>${esc(g.produto)}</td>
                    <td class="num">${g.itens.length}</td>
                    <td class="num"><strong>${formatBRL(g.custoProducaoBOM)}</strong></td>
                    <td class="num">${formatBRL(pv)}</td>
                    <td class="num val-pos">${formatBRL(pv - g.custoProducaoBOM)}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `}
  `;

  root.querySelector('#tab-ft-itens').addEventListener('click', () => { state.fichaTab = 'itens'; renderFichaTecnica(root); });
  root.querySelector('#tab-ft-resumo').addEventListener('click', () => { state.fichaTab = 'resumo'; renderFichaTecnica(root); });

  root.querySelector('#ft-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#ft-cod').value.trim();
    const codProduto = root.querySelector('#ft-prod').value;
    const codInsumo = root.querySelector('#ft-ins').value;
    const qtd = Number(root.querySelector('#ft-qtd').value || 0);
    if (!codigo || qtd <= 0) return toast('Informe Código e Quantidade válida.', 'error');
    const prod = db.produtos.find(p => p.codigo === codProduto);
    const ins = db.insumos.find(i => i.codigo === codInsumo);
    db.fichaTecnica.push({
      codigo,
      codProduto,
      produto: prod ? prod.descricao : codProduto,
      codInsumo,
      insumo: ins ? ins.descricao : codInsumo,
      qtdPorUnidade: qtd,
      unidadeInsumo: ins ? ins.unidade : 'UN',
      custoUnitInsumo: ins ? Number(ins.custoUnitario) : 0
    });
    await persistDb(`Item ${codigo} adicionado à Ficha Técnica!`);
    renderFichaTecnica(root);
  });

  root.querySelectorAll('[data-del-ft]').forEach(btn => {
    btn.addEventListener('click', async () => {
      db.fichaTecnica.splice(Number(btn.dataset.delFt), 1);
      await persistDb('Item da ficha técnica removido.');
      renderFichaTecnica(root);
    });
  });
}

// 12. MOVIMENTAÇÃO DE ESTOQUE
function renderMovimentacoes(root) {
  const q = (state.search.mov || '').toLowerCase();
  const list = [...(db.movimentacoes || [])]
    .sort((a, b) => Number(b.id) - Number(a.id))
    .filter(m => !q || [m.codProduto, m.nomeProduto, m.tipo, m.motivo].some(f => String(f || '').toLowerCase().includes(q)));

  const ops = db.ordensProducao || [];
  const ocs = db.ordensCompraInsumos || [];
  const opsPendentes = ops.filter(o => o.status === 'Pendente');
  const ocsPendentes = ocs.filter(o => o.status === 'Pendente');

  const itemsSelect = [
    ...(db.produtos || []).map(p => ({ codigo: p.codigo, nome: p.descricao, custo: p.custo })),
    ...(db.insumos || []).map(i => ({ codigo: i.codigo, nome: i.descricao, custo: i.custoUnitario }))
  ];

  setCsvData('sigma_movimentacoes_estoque.csv',
    ['ID', 'Data', 'Código', 'Item', 'Tipo', 'Quantidade', 'Valor Unit.', 'Motivo'],
    list.map(m => [m.id, m.data, m.codProduto, m.nomeProduto, m.tipo, m.quantidade, m.valorUnitario, m.motivo])
  );

  root.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card dark">
        <div class="kpi-label">Ordens de Produção (OP) Pendentes</div>
        <div class="kpi-value">${opsPendentes.length}</div>
        <div class="kpi-sub">Total geradas: ${ops.length}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Ordens de Compra Insumos (OC)</div>
        <div class="kpi-value ${ocsPendentes.length ? 'val-neg' : 'val-pos'}">${ocsPendentes.length}</div>
        <div class="kpi-sub">Total geradas: ${ocs.length}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Investimento OCs Pendentes</div>
        <div class="kpi-value val-neg">${formatBRL(ocsPendentes.reduce((s, o) => s + Number(o.valorTotal || 0), 0))}</div>
        <div class="kpi-sub">Vinculado ao consumo médio prod.</div>
      </div>
      <div class="kpi-card" style="display:flex;align-items:center;justify-content:center;">
        <button class="btn btn-primary" id="btn-run-mrp">⚡ Verificar Estoque Mínimo &amp; Gerar Ordens (MRP)</button>
      </div>
    </div>

    <div class="menu-grid">
      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">🏭 Ordens de Produção (OP) · Gatilho Estoque Mínimo</span>
          <span style="font-size:12px;color:#FFD818;">${opsPendentes.length} pendente(s)</span>
        </div>
        <div class="table-wrap" style="max-height:300px;">
          <table>
            <thead>
              <tr><th>OP</th><th>Data</th><th>Produto Acabado</th><th class="num">Est. / Mín.</th><th class="num">Cons./Mês</th><th class="num">Produzir</th><th>Insumos (BOM)</th><th>Status</th><th>Ações</th></tr>
            </thead>
            <tbody>
              ${ops.length ? ops.map((op, idx) => {
                const stCls = op.status === 'Concluida' ? 'badge-ok' : 'badge-warn';
                const bomResumo = (op.insumosNecessarios || []).length
                  ? op.insumosNecessarios.map(i => `${i.codInsumo}: ${i.qtdTotal}${i.unidade}`).join(', ')
                  : 'Sem Ficha Técnica';
                return `
                  <tr>
                    <td><strong>${esc(op.codigo)}</strong></td>
                    <td>${esc(op.data)}</td>
                    <td><strong>${esc(op.codProduto)}</strong> · ${esc(op.produto)}</td>
                    <td class="num">${formatNum(op.estoqueNoGatilho)} / ${formatNum(op.estoqueMinimo)}</td>
                    <td class="num">${formatNum(op.consumoMedioMensal, 1)}</td>
                    <td class="num"><strong>${formatNum(op.qtdProduzir)}</strong></td>
                    <td style="font-size:11px;color:#4B5563;">${esc(bomResumo)}</td>
                    <td><span class="badge ${stCls}">${esc(op.status)}</span></td>
                    <td style="white-space:nowrap;">
                      ${op.status === 'Pendente' ? `<button class="btn btn-primary btn-sm" data-exec-op="${idx}" title="Executar Produção (Acabamento + Baixa BOM)">✔ Executar</button>` : ''}
                      <button class="btn btn-danger btn-sm" data-del-op="${idx}" title="Remover OP">✕</button>
                    </td>
                  </tr>
                `;
              }).join('') : `<tr><td colspan="9" style="text-align:center;color:#6B7280;padding:16px;">Nenhuma Ordem de Produção gerada ainda. Quando um produto acabado atingir o estoque mínimo, a OP é criada automaticamente.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panel-header dark">
          <span class="panel-title">🛒 Ordens de Compra de Insumos (OC) · Consumo Médio Prod.</span>
          <span style="font-size:12px;color:#FFD818;">${ocsPendentes.length} pendente(s)</span>
        </div>
        <div class="table-wrap" style="max-height:300px;">
          <table>
            <thead>
              <tr><th>OC</th><th>Data</th><th>Insumo</th><th>Fornecedor</th><th class="num">Saldo / Mín.</th><th class="num">Cons. Médio Prod.</th><th class="num">Comprar</th><th class="num">Valor Total</th><th>Status</th><th>Ações</th></tr>
            </thead>
            <tbody>
              ${ocs.length ? ocs.map((oc, idx) => {
                const stCls = oc.status === 'Recebida' ? 'badge-ok' : 'badge-crit';
                return `
                  <tr>
                    <td><strong>${esc(oc.codigo)}</strong></td>
                    <td>${esc(oc.data)}</td>
                    <td title="Produtos vinculados: ${esc(oc.produtosVinculados || '-')}"><strong>${esc(oc.codInsumo)}</strong> · ${esc(oc.insumo)}</td>
                    <td>${esc(oc.fornecedor)}</td>
                    <td class="num">${formatNum(oc.saldoNoGatilho, 1)} / ${formatNum(oc.estoqueMinimo, 1)}</td>
                    <td class="num" title="${esc(oc.produtosVinculados || '')}">${formatNum(oc.consumoMedioProdutosMensal, 1)}/mês</td>
                    <td class="num"><strong>${formatNum(oc.qtdComprar)} ${esc(oc.unidade)}</strong></td>
                    <td class="num val-neg"><strong>${formatBRL(oc.valorTotal)}</strong></td>
                    <td><span class="badge ${stCls}">${esc(oc.status)}</span></td>
                    <td style="white-space:nowrap;">
                      ${oc.status === 'Pendente' ? `<button class="btn btn-primary btn-sm" data-rec-oc="${idx}" title="Dar entrada do insumo e lançar em Contas a Pagar">✔ Receber</button>` : ''}
                      <button class="btn btn-danger btn-sm" data-del-oc="${idx}" title="Remover OC">✕</button>
                    </td>
                  </tr>
                `;
              }).join('') : `<tr><td colspan="10" style="text-align:center;color:#6B7280;padding:16px;">Nenhuma Ordem de Compra de insumos gerada ainda.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="form-card">
      <div class="form-card-header">
        <span class="form-card-title">Registrar Movimentação (Se Tipo = Acabamento, baixa automaticamente os Insumos da Ficha Técnica!)</span>
      </div>
      <div class="form-grid">
        <div class="field">
          <label>Produto / Insumo</label>
          <select id="mov-cod">
            ${itemsSelect.map(it => `<option value="${esc(it.codigo)}">${esc(it.codigo)} — ${esc(it.nome)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Tipo</label>
          <select id="mov-tipo">
            <option value="Entrada">Entrada</option>
            <option value="Acabamento">Acabamento (Produção)</option>
            <option value="Saida">Saida</option>
          </select>
        </div>
        <div class="field"><label>Quantidade</label><input id="mov-qtd" type="number" step="0.01" value="1" /></div>
        <div class="field"><label>Valor Unitário (R$)</label><input id="mov-val" type="number" step="0.01" value="${itemsSelect[0]?.custo || 0}" /></div>
        <div class="field"><label>Motivo / OP</label><input id="mov-motivo" placeholder="Ex: OP-004 Acabamento Produto" /></div>
        <div class="field"><button class="btn btn-primary" id="mov-submit">✔ REGISTRAR MOVIMENTAÇÃO</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group" style="flex:1;"><label>Buscar:</label><input id="search-mov" style="width:280px;" placeholder="Código, item, tipo, motivo..." value="${esc(state.search.mov || '')}" /></div>
      <div>Total de registros: <strong>${list.length}</strong></div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>ID</th><th>Data</th><th>Código</th><th>Nome Produto / Insumo</th><th>Tipo</th><th class="num">Quantidade</th><th class="num">Valor Unit.</th><th>Motivo</th></tr>
          </thead>
          <tbody>
            ${list.map(m => {
              const cls = m.tipo === 'Entrada' ? 'badge-ok' : m.tipo === 'Acabamento' ? 'badge-info' : 'badge-crit';
              return `
                <tr>
                  <td><strong>#${m.id}</strong></td>
                  <td>${esc(m.data)}</td>
                  <td><strong>${esc(m.codProduto)}</strong></td>
                  <td>${esc(m.nomeProduto)}</td>
                  <td><span class="badge ${cls}">${esc(m.tipo)}</span></td>
                  <td class="num">${formatNum(m.quantidade, 2)}</td>
                  <td class="num">${formatBRL(m.valorUnitario)}</td>
                  <td>${esc(m.motivo)}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#mov-cod').addEventListener('change', e => {
    const it = itemsSelect.find(x => x.codigo === e.target.value);
    if (it) root.querySelector('#mov-val').value = it.custo;
  });

  root.querySelector('#mov-submit').addEventListener('click', async () => {
    const cod = root.querySelector('#mov-cod').value;
    const tipo = root.querySelector('#mov-tipo').value;
    const qtd = Number(root.querySelector('#mov-qtd').value || 0);
    const valU = Number(root.querySelector('#mov-val').value || 0);
    const motivo = root.querySelector('#mov-motivo').value.trim() || `${tipo} Manual`;
    if (!cod || qtd <= 0) return toast('Informe Item e Quantidade maior que zero.', 'error');

    const item = itemsSelect.find(x => x.codigo === cod);
    const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
    let nextId = Math.max(0, ...(db.movimentacoes || []).map(m => Number(m.id || 0))) + 1;

    db.movimentacoes.push({
      id: nextId,
      data: nowStr,
      codProduto: cod,
      nomeProduto: item ? item.nome : cod,
      tipo,
      quantidade: qtd,
      valorUnitario: valU,
      motivo
    });

    let baixasInsumos = 0;
    if (tipo === 'Acabamento') {
      const fts = (db.fichaTecnica || []).filter(f => f.codProduto === cod);
      for (const f of fts) {
        nextId += 1;
        baixasInsumos += 1;
        const ins = (db.insumos || []).find(i => i.codigo === f.codInsumo);
        db.movimentacoes.push({
          id: nextId,
          data: nowStr,
          codProduto: f.codInsumo,
          nomeProduto: f.insumo,
          tipo: 'Saida',
          quantidade: Number((Number(f.qtdPorUnidade) * qtd).toFixed(4)),
          valorUnitario: ins ? Number(ins.custoUnitario) : Number(f.custoUnitInsumo),
          motivo: `Consumo Ficha Técnica ${cod} (x${qtd})`
        });
      }
    }

    const mrpRes = sincronizarOrdensMRP(db);
    const mrpMsg = (mrpRes.novasOPs.length || mrpRes.novasOCs.length)
      ? ` | ⚙️ MRP: ${mrpRes.novasOPs.length} OP e ${mrpRes.novasOCs.length} OC geradas!`
      : '';
    await persistDb(
      baixasInsumos > 0
        ? `Acabamento de ${cod} registrado + ${baixasInsumos} insumos baixados automaticamente pela Ficha Técnica!${mrpMsg}`
        : `Movimentação registrada com sucesso!${mrpMsg}`
    );
    renderMovimentacoes(root);
  });

  root.querySelector('#btn-run-mrp').addEventListener('click', async () => {
    const res = sincronizarOrdensMRP(db);
    await persistDb(`MRP verificado: ${res.novasOPs.length} nova(s) OP(s) e ${res.novasOCs.length} nova(s) OC(s) de insumos geradas.`);
    renderMovimentacoes(root);
  });

  root.querySelectorAll('[data-exec-op]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const op = db.ordensProducao[Number(btn.dataset.execOp)];
      if (!op || op.status !== 'Pendente') return;
      const insNow = computeInsumosMetrics(db);
      const insMapNow = new Map(insNow.rows.map(r => [r.codigo, r]));
      const faltas = (op.insumosNecessarios || []).filter(req => {
        const cur = insMapNow.get(req.codInsumo);
        return !cur || cur.saldoAtual < Number(req.qtdTotal || 0);
      });
      if (faltas.length) {
        sincronizarOrdensMRP(db);
        await persistDb(null);
        toast(`Insumo(s) insuficiente(s) para ${op.codigo} (${faltas.map(f => f.codInsumo).join(', ')}). Receba a Ordem de Compra primeiro!`, 'error');
        renderMovimentacoes(root);
        return;
      }

      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      let nextId = Math.max(0, ...(db.movimentacoes || []).map(m => Number(m.id || 0))) + 1;
      db.movimentacoes.push({
        id: nextId,
        data: nowStr,
        codProduto: op.codProduto,
        nomeProduto: op.produto,
        tipo: 'Acabamento',
        quantidade: Number(op.qtdProduzir),
        valorUnitario: Number(op.custoUnitario || 0),
        motivo: `Ordem Produção ${op.codigo}`
      });
      for (const req of op.insumosNecessarios || []) {
        nextId++;
        const insRow = insMapNow.get(req.codInsumo);
        db.movimentacoes.push({
          id: nextId,
          data: nowStr,
          codProduto: req.codInsumo,
          nomeProduto: req.insumo,
          tipo: 'Saida',
          quantidade: Number(req.qtdTotal),
          valorUnitario: insRow ? Number(insRow.custoUnitario || 0) : 0,
          motivo: `Consumo ${op.codigo} (${op.codProduto} x${op.qtdProduzir})`
        });
      }
      op.status = 'Concluida';
      op.dataExecucao = nowStr.slice(0, 10);
      sincronizarOrdensMRP(db);
      await persistDb(`Produção ${op.codigo} (${op.qtdProduzir}x ${op.codProduto}) concluída e insumos baixados!`);
      renderMovimentacoes(root);
    });
  });

  root.querySelectorAll('[data-rec-oc]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const oc = db.ordensCompraInsumos[Number(btn.dataset.recOc)];
      if (!oc || oc.status !== 'Pendente') return;
      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      const today = nowStr.slice(0, 10);
      const nextId = Math.max(0, ...(db.movimentacoes || []).map(m => Number(m.id || 0))) + 1;
      db.movimentacoes.push({
        id: nextId,
        data: nowStr,
        codProduto: oc.codInsumo,
        nomeProduto: oc.insumo,
        tipo: 'Entrada',
        quantidade: Number(oc.qtdComprar),
        valorUnitario: Number(oc.custoUnitario || 0),
        motivo: `Recebimento Compra ${oc.codigo}`
      });
      if (Number(oc.valorTotal || 0) > 0) {
        const cpCod = nextCode(db.contasPagar, 'CP');
        db.contasPagar.push({
          codigo: cpCod,
          fornecedor: oc.fornecedor || '-',
          descricao: `Compra Insumos ${oc.codigo} (${oc.codInsumo} x${oc.qtdComprar})`,
          contaContabil: 'Custo das Mercadorias Vendidas',
          vencimento: today,
          valor: Number(oc.valorTotal),
          status: 'Pendente',
          dataPagamento: '-',
          formaPagamento: 'Boleto'
        });
      }
      oc.status = 'Recebida';
      oc.dataRecebimento = today;
      sincronizarOrdensMRP(db);
      await persistDb(`Ordem de Compra ${oc.codigo} recebida (+${oc.qtdComprar} ${oc.unidade} de ${oc.codInsumo}) e lançada em Contas a Pagar!`);
      renderMovimentacoes(root);
    });
  });

  root.querySelectorAll('[data-del-op]').forEach(btn => {
    btn.addEventListener('click', async () => {
      db.ordensProducao.splice(Number(btn.dataset.delOp), 1);
      await persistDb('Ordem de Produção removida.');
      renderMovimentacoes(root);
    });
  });
  root.querySelectorAll('[data-del-oc]').forEach(btn => {
    btn.addEventListener('click', async () => {
      db.ordensCompraInsumos.splice(Number(btn.dataset.delOc), 1);
      await persistDb('Ordem de Compra removida.');
      renderMovimentacoes(root);
    });
  });

  root.querySelector('#search-mov').addEventListener('input', e => { state.search.mov = e.target.value; renderMovimentacoes(root); });
}

// 13. CLIENTES, FORNECEDORES E PLANO DE CONTAS
function renderClientes(root) {
  const sugCod = nextCode(db.clientes, 'CLI');
  const q = (state.search.clientes || '').toLowerCase();
  const list = (db.clientes || []).filter(c =>
    !q || [c.codigo, c.razaoSocial, c.nomeFantasia, c.cpfCnpj, c.cidade].some(f => String(f || '').toLowerCase().includes(q))
  );

  setCsvData('sigma_clientes.csv', ['Código', 'Tipo', 'Razão Social', 'Nome Fantasia', 'CPF/CNPJ', 'Telefone', 'Email', 'Cidade', 'UF', 'Status'],
    list.map(c => [c.codigo, c.tipo, c.razaoSocial, c.nomeFantasia, c.cpfCnpj, c.telefone, c.email, c.cidade, c.uf, c.status])
  );

  root.innerHTML = `
    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Cadastrar Novo Cliente</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="cli-cod" value="${sugCod}" /></div>
        <div class="field"><label>Tipo</label><select id="cli-tipo"><option value="Pessoa Jurídica">Pessoa Jurídica</option><option value="Pessoa Física">Pessoa Física</option></select></div>
        <div class="field"><label>Razão Social / Nome</label><input id="cli-raz" placeholder="Nome completo ou Razão Social" /></div>
        <div class="field"><label>Nome Fantasia</label><input id="cli-fan" placeholder="-" /></div>
        <div class="field"><label>CPF/CNPJ</label><input id="cli-doc" placeholder="00.000.000/0001-00" /></div>
        <div class="field"><label>Telefone</label><input id="cli-tel" placeholder="(32) 99999-9999" /></div>
        <div class="field"><label>Email</label><input id="cli-mail" placeholder="contato@cliente.com" /></div>
        <div class="field"><label>Cidade</label><input id="cli-cid" placeholder="Cidade" /></div>
        <div class="field"><label>UF</label><input id="cli-uf" maxlength="2" style="width:65px;" value="MG" /></div>
        <div class="field"><label>Status</label><select id="cli-st"><option value="Ativo">Ativo</option><option value="Inativo">Inativo</option></select></div>
        <div class="field"><button class="btn btn-primary" id="cli-submit">✔ CADASTRAR</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group" style="flex:1;"><label>Buscar:</label><input id="search-cli" style="width:280px;" placeholder="Nome, CPF/CNPJ, cidade..." value="${esc(state.search.clientes || '')}" /></div>
      <div>Total: <strong>${list.length}</strong> clientes</div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Código</th><th>Tipo</th><th>Razão Social</th><th>Nome Fantasia</th><th>CPF/CNPJ</th><th>Telefone</th><th>Email</th><th>Cidade/UF</th><th>Status</th><th>Ações</th></tr>
          </thead>
          <tbody>
            ${list.map(c => {
              const idx = db.clientes.indexOf(c);
              return `
                <tr>
                  <td><strong>${esc(c.codigo)}</strong></td>
                  <td>${esc(c.tipo)}</td>
                  <td>${esc(c.razaoSocial)}</td>
                  <td>${esc(c.nomeFantasia)}</td>
                  <td>${esc(c.cpfCnpj)}</td>
                  <td>${esc(c.telefone)}</td>
                  <td>${esc(c.email)}</td>
                  <td>${esc(c.cidade)}${c.uf && c.uf !== '-' ? '/' + esc(c.uf) : ''}</td>
                  <td><span class="badge ${c.status === 'Ativo' ? 'badge-ok' : 'badge-crit'}">${esc(c.status)}</span></td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-secondary btn-sm" data-toggle-cli="${idx}" title="Ativar/Inativar">↻</button>
                    <button class="btn btn-danger btn-sm" data-del-cli="${idx}">✕</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#cli-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#cli-cod').value.trim();
    const razaoSocial = root.querySelector('#cli-raz').value.trim();
    if (!codigo || !razaoSocial) return toast('Preencha Código e Razão Social!', 'error');
    db.clientes.push({
      codigo,
      tipo: root.querySelector('#cli-tipo').value,
      razaoSocial,
      nomeFantasia: root.querySelector('#cli-fan').value.trim() || '-',
      cpfCnpj: root.querySelector('#cli-doc').value.trim() || '-',
      telefone: root.querySelector('#cli-tel').value.trim() || '-',
      email: root.querySelector('#cli-mail').value.trim() || '-',
      cidade: root.querySelector('#cli-cid').value.trim() || '-',
      uf: root.querySelector('#cli-uf').value.trim() || '-',
      status: root.querySelector('#cli-st').value
    });
    await persistDb(`Cliente ${razaoSocial} cadastrado!`);
    renderClientes(root);
  });
  root.querySelector('#search-cli').addEventListener('input', e => { state.search.clientes = e.target.value; renderClientes(root); });
  root.querySelectorAll('[data-toggle-cli]').forEach(btn => btn.addEventListener('click', async () => {
    const c = db.clientes[Number(btn.dataset.toggleCli)];
    c.status = c.status === 'Ativo' ? 'Inativo' : 'Ativo';
    await persistDb(`Status de ${c.razaoSocial}: ${c.status}`);
    renderClientes(root);
  }));
  root.querySelectorAll('[data-del-cli]').forEach(btn => btn.addEventListener('click', async () => {
    db.clientes.splice(Number(btn.dataset.delCli), 1);
    await persistDb('Cliente removido.');
    renderClientes(root);
  }));
}

function renderFornecedores(root) {
  const sugCod = nextCode(db.fornecedores, 'FOR');
  const q = (state.search.fornecedores || '').toLowerCase();
  const list = (db.fornecedores || []).filter(f =>
    !q || [f.codigo, f.razaoSocial, f.nomeFantasia, f.cnpj, f.contato].some(v => String(v || '').toLowerCase().includes(q))
  );

  setCsvData('sigma_fornecedores.csv', ['Código', 'Tipo', 'Razão Social', 'Nome Fantasia', 'CNPJ', 'Contato', 'Telefone', 'Email', 'Cidade', 'UF', 'Status'],
    list.map(f => [f.codigo, f.tipo, f.razaoSocial, f.nomeFantasia, f.cnpj, f.contato, f.telefone, f.email, f.cidade, f.uf, f.status])
  );

  root.innerHTML = `
    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Cadastrar Novo Fornecedor</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="for-cod" value="${sugCod}" /></div>
        <div class="field"><label>Tipo</label><select id="for-tipo"><option value="Pessoa Jurídica">Pessoa Jurídica</option><option value="Pessoa Física">Pessoa Física</option></select></div>
        <div class="field"><label>Razão Social</label><input id="for-raz" placeholder="Nome da empresa" /></div>
        <div class="field"><label>Nome Fantasia</label><input id="for-fan" placeholder="-" /></div>
        <div class="field"><label>CNPJ</label><input id="for-cnpj" placeholder="00.000.000/0001-00" /></div>
        <div class="field"><label>Contato</label><input id="for-con" placeholder="Nome do vendedor" /></div>
        <div class="field"><label>Telefone</label><input id="for-tel" placeholder="(31) 99999-9999" /></div>
        <div class="field"><label>Email</label><input id="for-mail" placeholder="vendas@fornecedor.com" /></div>
        <div class="field"><label>Cidade</label><input id="for-cid" placeholder="Cidade" /></div>
        <div class="field"><label>UF</label><input id="for-uf" maxlength="2" style="width:65px;" value="MG" /></div>
        <div class="field"><label>Status</label><select id="for-st"><option value="Ativo">Ativo</option><option value="Inativo">Inativo</option></select></div>
        <div class="field"><button class="btn btn-primary" id="for-submit">✔ CADASTRAR</button></div>
      </div>
    </div>

    <div class="filters-bar">
      <div class="filter-group" style="flex:1;"><label>Buscar:</label><input id="search-for" style="width:280px;" placeholder="Razão social, CNPJ, contato..." value="${esc(state.search.fornecedores || '')}" /></div>
      <div>Total: <strong>${list.length}</strong> fornecedores</div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Código</th><th>Tipo</th><th>Razão Social</th><th>Nome Fantasia</th><th>CNPJ</th><th>Contato</th><th>Telefone</th><th>Email</th><th>Cidade/UF</th><th>Status</th><th>Ações</th></tr>
          </thead>
          <tbody>
            ${list.map(f => {
              const idx = db.fornecedores.indexOf(f);
              return `
                <tr>
                  <td><strong>${esc(f.codigo)}</strong></td>
                  <td>${esc(f.tipo)}</td>
                  <td>${esc(f.razaoSocial)}</td>
                  <td>${esc(f.nomeFantasia)}</td>
                  <td>${esc(f.cnpj)}</td>
                  <td>${esc(f.contato)}</td>
                  <td>${esc(f.telefone)}</td>
                  <td>${esc(f.email)}</td>
                  <td>${esc(f.cidade)}${f.uf && f.uf !== '-' ? '/' + esc(f.uf) : ''}</td>
                  <td><span class="badge ${f.status === 'Ativo' ? 'badge-ok' : 'badge-crit'}">${esc(f.status)}</span></td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-secondary btn-sm" data-toggle-for="${idx}">↻</button>
                    <button class="btn btn-danger btn-sm" data-del-for="${idx}">✕</button>
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#for-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#for-cod').value.trim();
    const razaoSocial = root.querySelector('#for-raz').value.trim();
    if (!codigo || !razaoSocial) return toast('Preencha Código e Razão Social!', 'error');
    db.fornecedores.push({
      codigo,
      tipo: root.querySelector('#for-tipo').value,
      razaoSocial,
      nomeFantasia: root.querySelector('#for-fan').value.trim() || '-',
      cnpj: root.querySelector('#for-cnpj').value.trim() || '-',
      contato: root.querySelector('#for-con').value.trim() || '-',
      telefone: root.querySelector('#for-tel').value.trim() || '-',
      email: root.querySelector('#for-mail').value.trim() || '-',
      cidade: root.querySelector('#for-cid').value.trim() || '-',
      uf: root.querySelector('#for-uf').value.trim() || '-',
      status: root.querySelector('#for-st').value
    });
    await persistDb(`Fornecedor ${razaoSocial} cadastrado!`);
    renderFornecedores(root);
  });
  root.querySelector('#search-for').addEventListener('input', e => { state.search.fornecedores = e.target.value; renderFornecedores(root); });
  root.querySelectorAll('[data-toggle-for]').forEach(btn => btn.addEventListener('click', async () => {
    const f = db.fornecedores[Number(btn.dataset.toggleFor)];
    f.status = f.status === 'Ativo' ? 'Inativo' : 'Ativo';
    await persistDb(`Status de ${f.razaoSocial}: ${f.status}`);
    renderFornecedores(root);
  }));
  root.querySelectorAll('[data-del-for]').forEach(btn => btn.addEventListener('click', async () => {
    db.fornecedores.splice(Number(btn.dataset.delFor), 1);
    await persistDb('Fornecedor removido.');
    renderFornecedores(root);
  }));
}

function renderPlanoContas(root) {
  const sugCod = nextCode(db.planoContas.filter(p => p.codigo.startsWith('DEP')), 'DEP');
  const list = db.planoContas || [];

  setCsvData('sigma_plano_contas.csv', ['Código', 'Nome da Conta', 'Grupo', 'Natureza', 'Tipo', 'Descrição', 'Status'],
    list.map(p => [p.codigo, p.nome, p.grupo, p.natureza, p.tipo, p.descricao, p.status])
  );

  root.innerHTML = `
    <div class="form-card">
      <div class="form-card-header"><span class="form-card-title">Cadastrar Nova Conta Contábil</span></div>
      <div class="form-grid">
        <div class="field"><label>Código</label><input id="pc-cod" value="${sugCod}" /></div>
        <div class="field"><label>Nome da Conta</label><input id="pc-nome" placeholder="Ex: Serviços de Terceiros" /></div>
        <div class="field">
          <label>Grupo</label>
          <select id="pc-grupo">
            ${['Receitas', 'Custos', 'Impostos', 'Despesas Fixas', 'Despesas Variáveis', 'Financeiro', 'Investimentos'].map(g => `<option value="${g}">${g}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Natureza</label><select id="pc-nat"><option value="Devedora">Devedora</option><option value="Credora">Credora</option></select></div>
        <div class="field"><label>Tipo</label><input id="pc-tipo" value="Despesa Variável" /></div>
        <div class="field"><label>Descrição</label><input id="pc-desc" placeholder="Finalidade da conta" /></div>
        <div class="field"><label>Status</label><select id="pc-st"><option value="Ativo">Ativo</option><option value="Inativo">Inativo</option></select></div>
        <div class="field"><button class="btn btn-primary" id="pc-submit">✔ CADASTRAR</button></div>
      </div>
    </div>

    <div class="panel">
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Código</th><th>Nome da Conta</th><th>Grupo</th><th>Natureza</th><th>Tipo</th><th>Descrição</th><th>Status</th><th>Ação</th></tr>
          </thead>
          <tbody>
            ${list.map((p, idx) => `
              <tr>
                <td><strong>${esc(p.codigo)}</strong></td>
                <td>${esc(p.nome)}</td>
                <td>${esc(p.grupo)}</td>
                <td><span class="badge ${p.natureza === 'Credora' ? 'badge-ok' : 'badge-warn'}">${esc(p.natureza)}</span></td>
                <td>${esc(p.tipo)}</td>
                <td>${esc(p.descricao)}</td>
                <td><span class="badge ${p.status === 'Ativo' ? 'badge-ok' : 'badge-crit'}">${esc(p.status)}</span></td>
                <td><button class="btn btn-danger btn-sm" data-del-pc="${idx}">✕</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;

  root.querySelector('#pc-submit').addEventListener('click', async () => {
    const codigo = root.querySelector('#pc-cod').value.trim();
    const nome = root.querySelector('#pc-nome').value.trim();
    if (!codigo || !nome) return toast('Preencha Código e Nome da Conta!', 'error');
    db.planoContas.push({
      codigo,
      nome,
      grupo: root.querySelector('#pc-grupo').value,
      natureza: root.querySelector('#pc-nat').value,
      tipo: root.querySelector('#pc-tipo').value.trim() || 'Despesa',
      descricao: root.querySelector('#pc-desc').value.trim() || '-',
      status: root.querySelector('#pc-st').value
    });
    await persistDb(`Conta ${codigo} — ${nome} cadastrada!`);
    renderPlanoContas(root);
  });

  root.querySelectorAll('[data-del-pc]').forEach(btn => btn.addEventListener('click', async () => {
    db.planoContas.splice(Number(btn.dataset.delPc), 1);
    await persistDb('Conta removida.');
    renderPlanoContas(root);
  }));
}

// ---------------- Bootstrap ----------------
async function init() {
  db = await platformAPI.loadDb();
  const mrpInit = sincronizarOrdensMRP(db);
  if (mrpInit.novasOPs.length || mrpInit.novasOCs.length) {
    await platformAPI.saveDb(db);
  }

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => navigate(btn.dataset.view));
  });
  document.getElementById('btn-go-home').addEventListener('click', () => navigate('menu'));
  document.getElementById('btn-back-menu').addEventListener('click', () => navigate('menu'));
  document.getElementById('btn-quick-venda').addEventListener('click', () => openQuickVendaModal());
  document.getElementById('btn-recalc').addEventListener('click', () => {
    sincronizarOrdensMRP(db);
    renderCurrentView();
    toast('Sistema recalculado com sucesso!', 'success');
  });
  document.getElementById('btn-export-csv').addEventListener('click', async () => {
    const res = await platformAPI.exportCsv({
      defaultName: currentCsvExport.filename,
      csvContent: currentCsvExport.csvContent
    });
    if (!res.canceled) toast(`CSV salvo em ${res.filePath}`, 'success');
  });
  document.getElementById('btn-export-pdf').addEventListener('click', async () => {
    const res = await platformAPI.printPdf(`sigma_${currentView}.pdf`);
    if (!res.canceled) toast(`PDF gerado: ${res.filePath}`, 'success');
  });
  document.getElementById('btn-backup-save').addEventListener('click', async () => {
    const res = await platformAPI.exportBackup(db);
    if (!res.canceled) toast(`Backup salvo em ${res.filePath}`, 'success');
  });
  document.getElementById('btn-backup-load').addEventListener('click', async () => {
    try {
      const res = await platformAPI.importBackup();
      if (!res.canceled && res.data) {
        db = res.data;
        sincronizarOrdensMRP(db);
        await platformAPI.saveDb(db);
        toast('Backup restaurado com sucesso!', 'success');
        renderCurrentView();
      }
    } catch (e) {
      toast(e.message || 'Erro ao importar backup.', 'error');
    }
  });
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', e => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  setupGlobalUiEnhancers();
  navigate('menu');
}

init();
