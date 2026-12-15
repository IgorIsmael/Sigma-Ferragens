// Motor de Cálculos Financeiros, Estoque (LEC / PP / ES / Curva ABC), Ficha Técnica e DRE
// Replica fielmente todas as fórmulas e automações VBA da planilha Sigma Ferragens.

export const MESES_CURTOS = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
export const MESES_COMPLETOS = [
  'Todos os Meses', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

export function formatBRL(val) {
  const num = Number(val || 0);
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function formatNum(val, decimals = 0) {
  const num = Number(val || 0);
  return num.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function formatPct(val, decimals = 1) {
  const num = Number(val || 0) * 100;
  return `${num.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}%`;
}

export function extractYearMonth(dateStr) {
  if (!dateStr || dateStr === '-') return { ano: 0, mes: 0 };
  const s = String(dateStr).trim();
  const m = s.match(/^(\d{4})-(\d{2})/);
  if (m) return { ano: Number(m[1]), mes: Number(m[2]) };
  return { ano: 0, mes: 0 };
}

export function getAvailableYears(db) {
  const years = new Set([2024, 2025, 2026]);
  for (const l of getBaseLancamentosFC(db)) {
    if (l.ano >= 2000) years.add(l.ano);
  }
  return [...years].sort((a, b) => a - b);
}

export function getBaseLancamentosFC(db) {
  const list = [...(db.lancamentosFC || [])];

  for (const cp of db.contasPagar || []) {
    const dt = (cp.dataPagamento && cp.dataPagamento !== '-') ? cp.dataPagamento : cp.vencimento;
    const { ano, mes } = extractYearMonth(dt);
    list.push({
      codigo: cp.codigo,
      tipo: 'Saida',
      data: dt,
      ano,
      mes,
      categoria: cp.contaContabil,
      descricao: cp.descricao,
      entidade: cp.fornecedor || '-',
      valor: Number(cp.valor || 0),
      status: cp.status,
      formaPagamento: cp.formaPagamento,
      bancoCodigo: cp.bancoCodigo || '',
      bancoNome: cp.bancoNome || '',
      origem: 'Contas a Pagar'
    });
  }

  for (const v of db.vendas || []) {
    const { ano, mes } = extractYearMonth(v.data);
    list.push({
      codigo: v.codigo,
      tipo: 'Entrada',
      data: v.data,
      ano,
      mes,
      categoria: 'Vendas de Produtos',
      descricao: `Venda ${v.codigo}`,
      entidade: v.cliente,
      valor: Number(v.valorTotal || 0),
      status: v.status,
      formaPagamento: v.formaPagamento,
      bancoCodigo: v.bancoCodigo || '',
      bancoNome: v.bancoNome || '',
      origem: 'Vendas'
    });
    list.push({
      codigo: `${v.codigo}-CMV`,
      tipo: 'Saida',
      data: v.data,
      ano,
      mes,
      categoria: 'Custo das Mercadorias Vendidas',
      descricao: `CMV Venda ${v.codigo}`,
      entidade: v.cliente,
      valor: Number(v.custoTotal || 0),
      status: v.status,
      formaPagamento: v.formaPagamento,
      origem: 'Vendas'
    });
  }

  return list;
}

export function getContasReceberConsolidado(db) {
  const manuais = (db.contasReceberManuais || []).map((c, idx) => ({
    ...c,
    origem: 'Manual',
    _idx: idx
  }));
  const refsExistentes = new Set(manuais.map(c => c.refVenda).filter(Boolean));

  const auto = [];
  for (const v of db.vendas || []) {
    if (refsExistentes.has(v.codigo)) continue;
    const isBoleto = v.formaPagamento === 'Boleto 30D' || v.formaPagamento === 'Boleto';
    const status = (v.status === 'Pendente' || isBoleto) ? 'Pendente' : 'Recebido';
    auto.push({
      codigo: `CR-${v.codigo.replace(/^VD-?/i, '')}`,
      cliente: v.cliente,
      descricao: `Faturamento Venda ${v.codigo}`,
      vencimento: v.data,
      valor: Number(v.valorTotal || 0),
      status,
      dataRecebimento: status === 'Recebido' ? v.data : '-',
      formaRecebimento: v.formaPagamento,
      bancoCodigo: v.bancoCodigo || '',
      bancoNome: v.bancoNome || '',
      refVenda: v.codigo,
      origem: 'Vendas (Auto)'
    });
  }

  return [...manuais, ...auto];
}

export function computeFluxoCaixa(db, ano, statusFiltro = 'Todos') {
  const hasAno = ano && String(ano) !== 'Todos';
  const base = getBaseLancamentosFC(db).filter(l => {
    if (hasAno && l.ano !== Number(ano)) return false;
    if (statusFiltro && statusFiltro !== 'Todos') {
      return String(l.status).toLowerCase() === String(statusFiltro).toLowerCase();
    }
    return true;
  });

  const entradaCatsSet = new Set(['Vendas de Produtos', 'Serviços de Instalação']);
  const saidaCatsSet = new Set([
    'Aluguel do Estabelecimento',
    'Aquisição de Equipamentos',
    'Contabilidade',
    'Custo das Mercadorias Vendidas',
    'Embalagens',
    'Energia Elétrica',
    'Folha de Pagamento',
    'Fretes e Transportes',
    'Internet e Telefone',
    'Manutenção e Reparos',
    'Marketing e Publicidade',
    'Material de Escritório',
    'Pró-labore',
    'Simples Nacional'
  ]);

  for (const l of base) {
    if (l.tipo === 'Entrada') entradaCatsSet.add(l.categoria);
    else if (l.tipo === 'Saida') saidaCatsSet.add(l.categoria);
  }

  const buildMatrix = (catsSet, tipo) => {
    const rows = [];
    for (const cat of [...catsSet].sort((a, b) => a.localeCompare(b, 'pt-BR'))) {
      const meses = Array(12).fill(0);
      for (const l of base) {
        if (l.tipo === tipo && l.categoria === cat && l.mes >= 1 && l.mes <= 12) {
          meses[l.mes - 1] += Number(l.valor || 0);
        }
      }
      const total = meses.reduce((a, b) => a + b, 0);
      rows.push({ categoria: cat, meses, total });
    }
    return rows;
  };

  const entradasRows = buildMatrix(entradaCatsSet, 'Entrada');
  const saidasRows = buildMatrix(saidaCatsSet, 'Saida');

  const totalEntradasMes = Array(12).fill(0);
  const totalSaidasMes = Array(12).fill(0);
  for (const r of entradasRows) r.meses.forEach((v, i) => { totalEntradasMes[i] += v; });
  for (const r of saidasRows) r.meses.forEach((v, i) => { totalSaidasMes[i] += v; });

  const saldoMes = totalEntradasMes.map((e, i) => e - totalSaidasMes[i]);
  const saldoAcumulado = [];
  let acc = 0;
  for (let i = 0; i < 12; i++) {
    acc += saldoMes[i];
    saldoAcumulado.push(acc);
  }

  const totalEntradasAno = totalEntradasMes.reduce((a, b) => a + b, 0);
  const totalSaidasAno = totalSaidasMes.reduce((a, b) => a + b, 0);

  return {
    entradasRows,
    saidasRows,
    totalEntradasMes,
    totalSaidasMes,
    saldoMes,
    saldoAcumulado,
    totalEntradasAno,
    totalSaidasAno,
    saldoFinalAno: totalEntradasAno - totalSaidasAno
  };
}

function matchesStatusForSale(saleStatus, filterStatus) {
  if (!filterStatus || filterStatus === 'Todos') return saleStatus !== 'Cancelada';
  const s = String(saleStatus || '').toLowerCase();
  const f = String(filterStatus || '').toLowerCase();
  if (f === 'realizado' || f === 'pago' || f === 'concluida') return s === 'concluida';
  if (f === 'previsto' || f === 'pendente') return s === 'pendente';
  return s === f;
}

function matchesStatusForPayable(cpStatus, filterStatus) {
  if (!filterStatus || filterStatus === 'Todos') return true;
  const s = String(cpStatus || '').toLowerCase();
  const f = String(filterStatus || '').toLowerCase();
  if (f === 'realizado' || f === 'pago' || f === 'concluida') return s === 'pago';
  if (f === 'previsto' || f === 'pendente') return s === 'pendente';
  return s === f;
}

export function computeDashboardRankings(db, anoFiltro = 'Todos', mesFiltro = 0, statusFiltro = 'Todos') {
  const hasAno = anoFiltro && String(anoFiltro) !== 'Todos';
  const hasMes = Number(mesFiltro) > 0;

  const vendasFiltradas = (db.vendas || []).filter(v => {
    const { ano, mes } = extractYearMonth(v.data);
    if (hasAno && ano !== Number(anoFiltro)) return false;
    if (hasMes && mes !== Number(mesFiltro)) return false;
    return matchesStatusForSale(v.status, statusFiltro);
  });

  const bancoNomeMap = new Map((db.bancos || []).map(b => [b.codigo, b.banco]));
  const prodMap = new Map((db.produtos || []).map(p => [p.codigo, p]));

  const cliMap = new Map();
  const bcoMap = new Map();
  const pagtoMap = new Map();
  const vendaSet = new Set();

  let valorTotalVendas = 0;
  let custoTotalVendas = 0;

  for (const v of vendasFiltradas) {
    vendaSet.add(v.codigo);
    const val = Number(v.valorTotal || 0);
    const cst = Number(v.custoTotal || 0);
    valorTotalVendas += val;
    custoTotalVendas += cst;

    const cliKey = String(v.cliente || 'Não identificado').trim() || 'Não identificado';
    if (!cliMap.has(cliKey)) cliMap.set(cliKey, { nome: cliKey, qtd: 0, valor: 0, custo: 0 });
    const c = cliMap.get(cliKey);
    c.qtd += 1;
    c.valor += val;
    c.custo += cst;

    const bCode = String(v.bancoCodigo || '').trim();
    const bKey = bCode || '__SEM__';
    const bLabel = v.bancoNome || (bCode ? (bancoNomeMap.get(bCode) || bCode) : 'Sem banco vinculado');
    if (!bcoMap.has(bKey)) bcoMap.set(bKey, { codigo: bCode || '-', nome: bLabel, qtd: 0, valor: 0 });
    const b = bcoMap.get(bKey);
    b.qtd += 1;
    b.valor += val;

    const pgKey = String(v.formaPagamento || 'Não informado').trim() || 'Não informado';
    if (!pagtoMap.has(pgKey)) pagtoMap.set(pgKey, { nome: pgKey, qtd: 0, valor: 0 });
    const pg = pagtoMap.get(pgKey);
    pg.qtd += 1;
    pg.valor += val;
  }

  // Top Produtos Vendidos cruzando Movimentações de Venda (com fallback por observações)
  const prodRankMap = new Map();
  const vendasComMov = new Set();
  for (const m of db.movimentacoes || []) {
    if (m.tipo !== 'Saida') continue;
    const matchVd = String(m.motivo || '').match(/Venda\s+(VD-\d+)/i);
    if (!matchVd || !vendaSet.has(matchVd[1])) continue;
    vendasComMov.add(matchVd[1]);
    const p = prodMap.get(m.codProduto);
    const q = Number(m.quantidade || 0);
    const precoU = p ? Number(p.precoVenda || 0) : Number(m.valorUnitario || 0);
    const custoU = p ? Number(p.custo || 0) : 0;
    if (!prodRankMap.has(m.codProduto)) {
      prodRankMap.set(m.codProduto, {
        codigo: m.codProduto,
        descricao: p ? p.descricao : (m.nomeProduto || m.codProduto),
        categoria: p ? p.categoria : '-',
        qtdVendida: 0,
        valor: 0,
        custo: 0
      });
    }
    const pr = prodRankMap.get(m.codProduto);
    pr.qtdVendida += q;
    pr.valor += q * precoU;
    pr.custo += q * custoU;
  }

  // Fallback caso haja venda sem registro em movimentações
  for (const v of vendasFiltradas) {
    if (vendasComMov.has(v.codigo)) continue;
    const mObs = String(v.observacoes || '').match(/\((SIG-\d+)\s*x(\d+(?:\.\d+)?)\)/i);
    if (!mObs) continue;
    const cod = mObs[1].toUpperCase();
    const q = Number(mObs[2] || 0);
    const p = prodMap.get(cod);
    if (!prodRankMap.has(cod)) {
      prodRankMap.set(cod, {
        codigo: cod,
        descricao: p ? p.descricao : cod,
        categoria: p ? p.categoria : '-',
        qtdVendida: 0,
        valor: 0,
        custo: 0
      });
    }
    const pr = prodRankMap.get(cod);
    pr.qtdVendida += q;
    pr.valor += Number(v.valorTotal || 0);
    pr.custo += Number(v.custoTotal || 0);
  }

  // Top Fornecedores por títulos em Contas a Pagar no período
  const fornMap = new Map();
  let valorTotalForn = 0;
  for (const cp of db.contasPagar || []) {
    const fNome = String(cp.fornecedor || '').trim();
    if (!fNome || fNome === '-') continue;
    const dt = (cp.dataPagamento && cp.dataPagamento !== '-') ? cp.dataPagamento : cp.vencimento;
    const { ano, mes } = extractYearMonth(dt);
    if (hasAno && ano !== Number(anoFiltro)) continue;
    if (hasMes && mes !== Number(mesFiltro)) continue;
    if (!matchesStatusForPayable(cp.status, statusFiltro)) continue;
    const val = Number(cp.valor || 0);
    valorTotalForn += val;
    if (!fornMap.has(fNome)) fornMap.set(fNome, { nome: fNome, qtd: 0, valor: 0, ultimaData: dt });
    const f = fornMap.get(fNome);
    f.qtd += 1;
    f.valor += val;
    if (String(dt || '') > String(f.ultimaData || '')) f.ultimaData = dt;
  }

  const finalize = (arr, totalRef) => arr
    .sort((a, b) => b.valor - a.valor || b.qtd - a.qtd)
    .map(item => ({
      ...item,
      margem: item.custo != null ? Number((item.valor - item.custo).toFixed(2)) : undefined,
      ticketMedio: item.qtd > 0 ? Number((item.valor / item.qtd).toFixed(2)) : 0,
      pct: totalRef > 0 ? item.valor / totalRef : 0,
      valor: Number(item.valor.toFixed(2))
    }));

  const topClientes = finalize([...cliMap.values()], valorTotalVendas);
  const vendasPorBanco = finalize([...bcoMap.values()], valorTotalVendas);
  const vendasPorPagamento = finalize([...pagtoMap.values()], valorTotalVendas);
  const topFornecedores = finalize([...fornMap.values()], valorTotalForn);

  const valorTotalProds = [...prodRankMap.values()].reduce((s, p) => s + p.valor, 0);
  const qtdTotalProds = [...prodRankMap.values()].reduce((s, p) => s + p.qtdVendida, 0);
  const topProdutos = [...prodRankMap.values()]
    .sort((a, b) => b.valor - a.valor || b.qtdVendida - a.qtdVendida)
    .map(p => ({
      ...p,
      valor: Number(p.valor.toFixed(2)),
      custo: Number(p.custo.toFixed(2)),
      margem: Number((p.valor - p.custo).toFixed(2)),
      pct: valorTotalProds > 0 ? p.valor / valorTotalProds : 0
    }));

  return {
    topClientes,
    topFornecedores,
    topProdutos,
    vendasPorBanco,
    vendasPorPagamento,
    totais: {
      qtdVendas: vendasFiltradas.length,
      valorVendido: Number(valorTotalVendas.toFixed(2)),
      custoTotal: Number(custoTotalVendas.toFixed(2)),
      margemTotal: Number((valorTotalVendas - custoTotalVendas).toFixed(2)),
      ticketMedio: vendasFiltradas.length ? Number((valorTotalVendas / vendasFiltradas.length).toFixed(2)) : 0,
      qtdUnidadesVendidas: qtdTotalProds,
      valorFornecedores: Number(valorTotalForn.toFixed(2))
    }
  };
}

export function computeDREPeriodo(db, ano, mesIndex = 0) {
  const base = getBaseLancamentosFC(db).filter(l => {
    if (l.ano !== Number(ano)) return false;
    if (mesIndex > 0 && l.mes !== Number(mesIndex)) return false;
    return true;
  });

  const receitaBruta = base.filter(l => l.tipo === 'Entrada').reduce((s, l) => s + Number(l.valor || 0), 0);
  const saidasTotais = base.filter(l => l.tipo === 'Saida').reduce((s, l) => s + Number(l.valor || 0), 0);
  const simplesNacional = base
    .filter(l => l.tipo === 'Saida' && l.categoria === 'Simples Nacional')
    .reduce((s, l) => s + Number(l.valor || 0), 0);
  const cmv = base
    .filter(l => l.tipo === 'Saida' && l.categoria === 'Custo das Mercadorias Vendidas')
    .reduce((s, l) => s + Number(l.valor || 0), 0);

  const receitaLiquida = receitaBruta - simplesNacional;
  const lucroBruto = receitaLiquida - cmv;
  const despesasOperacionais = saidasTotais - simplesNacional - cmv;
  const lucroLiquido = lucroBruto - despesasOperacionais;

  const pct = v => (receitaBruta > 0 ? v / receitaBruta : 0);

  return {
    receitaBruta,
    simplesNacional,
    receitaLiquida,
    cmv,
    lucroBruto,
    despesasOperacionais,
    lucroLiquido,
    pctReceitaBruta: pct(receitaBruta),
    pctSimples: pct(simplesNacional),
    pctReceitaLiquida: pct(receitaLiquida),
    pctCmv: pct(cmv),
    pctLucroBruto: pct(lucroBruto),
    pctDespesas: pct(despesasOperacionais),
    pctLucroLiquido: pct(lucroLiquido)
  };
}

export function computeDREComparativaAnual(db, ano) {
  const meses = [];
  for (let m = 1; m <= 12; m++) {
    meses.push(computeDREPeriodo(db, ano, m));
  }
  const total = computeDREPeriodo(db, ano, 0);
  return { meses, total };
}

function parseMovDateMs(dateStr) {
  if (!dateStr) return 0;
  const iso = String(dateStr).trim().slice(0, 10);
  const t = Date.parse(`${iso}T12:00:00Z`);
  return Number.isFinite(t) ? t : 0;
}

function getMovWindowContext(movs, periodoBaseDias) {
  let minMs = Infinity;
  let maxMs = 0;
  for (const m of movs) {
    if (m.tipo !== 'Saida') continue;
    const ms = parseMovDateMs(m.data);
    if (ms > 0) {
      if (ms < minMs) minMs = ms;
      if (ms > maxMs) maxMs = ms;
    }
  }
  if (!maxMs) {
    maxMs = Date.now();
    minMs = maxMs - (Number(periodoBaseDias || 365) * 86400000);
  }
  const dias = Math.max(30, Number(periodoBaseDias || 365));
  const cutoffMs = maxMs - (dias * 86400000);
  const spanDays = Math.max(dias, Math.round((maxMs - minMs) / 86400000) || dias);
  return { maxMs, cutoffMs, diasBase: dias, spanDays };
}

function computeDemandAndReorderStats({
  movs,
  code,
  unitCost,
  custoPedido,
  estoqueInicial,
  estoqueMinimo,
  leadTimeOverride,
  params,
  winCtx
}) {
  let entradas = 0;
  let saidasTotal = 0;
  let saidasJanela = 0;
  const saidasPorMesTotal = new Map();
  const saidasPorMesJanela = new Map();

  for (const m of movs) {
    if (m.codProduto !== code) continue;
    const q = Number(m.quantidade || 0);
    if (m.tipo === 'Entrada' || m.tipo === 'Acabamento') {
      entradas += q;
    } else if (m.tipo === 'Saida') {
      saidasTotal += q;
      const ym = String(m.data || '').slice(0, 7) || 'sem-data';
      saidasPorMesTotal.set(ym, (saidasPorMesTotal.get(ym) || 0) + q);
      const ms = parseMovDateMs(m.data);
      if (ms >= winCtx.cutoffMs && ms <= winCtx.maxMs) {
        saidasJanela += q;
        saidasPorMesJanela.set(ym, (saidasPorMesJanela.get(ym) || 0) + q);
      }
    }
  }

  const estoqueAtual = Number(estoqueInicial || 0) + entradas - saidasTotal;
  const useJanela = saidasJanela > 0;
  const saidasBase = useJanela ? saidasJanela : saidasTotal;
  const diasBase = useJanela ? winCtx.diasBase : winCtx.spanDays;
  const mapaMes = useJanela ? saidasPorMesJanela : saidasPorMesTotal;
  const nMesesBase = Math.max(2, Math.round(diasBase / 30));

  const lt = Number(leadTimeOverride || params.leadTimeDias || 7);
  const cpVal = Number(custoPedido ?? 50);
  const demandaAnual = (saidasBase > 0 && diasBase > 0) ? Math.round(saidasBase * (365 / diasBase)) : 0;
  const consumoDiario = demandaAnual / 365;
  const denom = Number(unitCost || 0) * Number(params.taxaManutencao || 0);
  const lec = (demandaAnual > 0 && denom > 0)
    ? Math.round(Math.sqrt((2 * demandaAnual * cpVal) / denom))
    : 0;

  let desvioMensal = 0;
  if (demandaAnual > 0) {
    const serieMensal = [...mapaMes.values()];
    while (serieMensal.length < nMesesBase) serieMensal.push(0);
    const mediaMensal = serieMensal.reduce((a, b) => a + b, 0) / serieMensal.length;
    const variancia = serieMensal.reduce((s, v) => s + ((v - mediaMensal) ** 2), 0) / (serieMensal.length - 1);
    desvioMensal = Math.sqrt(variancia);
  }

  const estoqueSeguranca = demandaAnual > 0
    ? Math.max(1, Math.ceil(Number(params.fatorServicoZ || 1.65) * desvioMensal * Math.sqrt(lt / 30)))
    : 0;
  const pontoPedido = demandaAnual > 0
    ? Math.ceil((consumoDiario * lt) + estoqueSeguranca)
    : 0;

  let statusReposicao = 'OK';
  let statusNivel = 'ok';
  if (estoqueAtual <= pontoPedido && demandaAnual > 0) {
    statusReposicao = `COMPRAR AGORA (LEC: ${lec})`;
    statusNivel = 'critico';
  } else if (estoqueAtual <= Number(estoqueMinimo || 0)) {
    statusReposicao = 'ATENÇÃO (Abaixo Mín. Cad.)';
    statusNivel = 'alerta';
  }

  return {
    entradas,
    saidas: saidasTotal,
    estoqueAtual,
    custoPedido: cpVal,
    leadTimeProduto: lt,
    demandaAnual,
    consumoDiario,
    desvioMensal,
    lec,
    estoqueSeguranca,
    pontoPedido,
    statusReposicao,
    statusNivel
  };
}

export function computeProdutosMetrics(db) {
  const params = db.parametrosEstoque || {
    taxaManutencao: 0.2,
    leadTimeDias: 7,
    fatorServicoZ: 1.65,
    periodoBaseDias: 365,
    corteClasseA: 0.8,
    corteClasseB: 0.95
  };
  const movs = db.movimentacoes || [];
  const winCtx = getMovWindowContext(movs, params.periodoBaseDias);

  const rows = (db.produtos || []).map((p, index) => {
    const stats = computeDemandAndReorderStats({
      movs,
      code: p.codigo,
      unitCost: p.custo,
      custoPedido: p.custoPedido ?? 50,
      estoqueInicial: p.estoqueInicial,
      estoqueMinimo: p.estoqueMinimo,
      leadTimeOverride: p.leadTimeDias,
      params,
      winCtx
    });

    const valorEstoque = Number(p.precoVenda || 0) * stats.estoqueAtual;
    const consumoAnualRS = stats.demandaAnual * Number(p.custo || 0);

    return {
      ...p,
      _index: index,
      entradas: stats.entradas,
      saidas: stats.saidas,
      estoqueAtual: stats.estoqueAtual,
      valorEstoque,
      demandaAnual: stats.demandaAnual,
      consumoDiario: stats.consumoDiario,
      desvioMensal: stats.desvioMensal,
      leadTimeProduto: stats.leadTimeProduto,
      lec: stats.lec,
      estoqueSeguranca: stats.estoqueSeguranca,
      pontoPedido: stats.pontoPedido,
      statusReposicao: stats.statusReposicao,
      statusNivel: stats.statusNivel,
      consumoAnualRS,
      pctParticipacao: 0,
      pctAcumuladoABC: 0,
      classeABC: 'Classe C'
    };
  });

  const totalConsumoAnualRS = rows.reduce((s, r) => s + r.consumoAnualRS, 0);
  let acum = 0;
  for (const r of rows) {
    r.pctParticipacao = totalConsumoAnualRS > 0 ? r.consumoAnualRS / totalConsumoAnualRS : 0;
    acum += r.pctParticipacao;
    r.pctAcumuladoABC = acum;
    if (r.consumoAnualRS === 0 && acum >= 0.9999) {
      r.classeABC = 'Classe C';
    } else if (acum <= params.corteClasseA) {
      r.classeABC = 'Classe A';
    } else if (acum <= params.corteClasseB) {
      r.classeABC = 'Classe B';
    } else {
      r.classeABC = 'Classe C';
    }
  }

  const totalUnidades = rows.reduce((s, r) => s + r.estoqueAtual, 0);
  const totalValorEstoque = rows.reduce((s, r) => s + r.valorEstoque, 0);
  const totalDemandaAnual = rows.reduce((s, r) => s + r.demandaAnual, 0);
  const mediaCustoPedido = rows.length ? rows.reduce((s, r) => s + Number(r.custoPedido || 0), 0) / rows.length : 0;

  const classes = ['Classe A', 'Classe B', 'Classe C'].map(cls => {
    const items = rows.filter(r => r.classeABC === cls);
    const val = items.reduce((s, r) => s + r.consumoAnualRS, 0);
    return {
      classe: cls,
      qtdItens: items.length,
      pctItens: rows.length ? items.length / rows.length : 0,
      consumoAnual: val,
      pctConsumo: totalConsumoAnualRS > 0 ? val / totalConsumoAnualRS : 0,
      prioridade: cls === 'Classe A' ? 'Alta (80% valor)' : cls === 'Classe B' ? 'Média (15% valor)' : 'Baixa (5% valor)'
    };
  });

  return {
    rows,
    resumoABC: classes,
    totais: {
      totalUnidades,
      totalValorEstoque,
      totalDemandaAnual,
      totalConsumoAnualRS,
      mediaCustoPedido,
      totalItens: rows.length
    }
  };
}

export function computeInsumosMetrics(db) {
  const params = db.parametrosEstoque || {
    taxaManutencao: 0.2,
    leadTimeDias: 7,
    fatorServicoZ: 1.65,
    periodoBaseDias: 365
  };
  const movs = db.movimentacoes || [];
  const winCtx = getMovWindowContext(movs, params.periodoBaseDias);

  const rows = (db.insumos || []).map((ins, index) => {
    const stats = computeDemandAndReorderStats({
      movs,
      code: ins.codigo,
      unitCost: ins.custoUnitario,
      custoPedido: ins.custoPedido ?? 50,
      estoqueInicial: ins.estoqueInicial,
      estoqueMinimo: ins.estoqueMinimo,
      leadTimeOverride: ins.leadTimeDias,
      params,
      winCtx
    });

    const saldoAtual = stats.estoqueAtual;
    const valorEstoque = Number(ins.custoUnitario || 0) * saldoAtual;
    const alerta = stats.statusNivel !== 'ok' ? 'REPOR INSUMO' : 'OK';

    return {
      ...ins,
      _index: index,
      entradas: stats.entradas,
      consumoAcabamento: stats.saidas,
      saldoAtual,
      valorEstoque,
      custoPedido: stats.custoPedido,
      leadTimeInsumo: stats.leadTimeProduto,
      demandaAnual: stats.demandaAnual,
      consumoDiario: stats.consumoDiario,
      desvioMensal: stats.desvioMensal,
      lec: stats.lec,
      estoqueSeguranca: stats.estoqueSeguranca,
      pontoPedido: stats.pontoPedido,
      statusReposicao: stats.statusReposicao,
      statusNivel: stats.statusNivel,
      alerta
    };
  });

  const totalValorEstoque = rows.reduce((s, r) => s + r.valorEstoque, 0);
  const totalAlertas = rows.filter(r => r.statusNivel !== 'ok').length;
  return { rows, totalValorEstoque, totalAlertas };
}

export function computeFichaTecnicaMetrics(db) {
  const insMetrics = computeInsumosMetrics(db);
  const insMap = new Map(insMetrics.rows.map(i => [i.codigo, i]));

  const rows = (db.fichaTecnica || []).map((ft, index) => {
    const ins = insMap.get(ft.codInsumo);
    const custoUnit = ins ? Number(ins.custoUnitario) : Number(ft.custoUnitInsumo || 0);
    const custoPorUnidade = Number(ft.qtdPorUnidade || 0) * custoUnit;
    const estoqueDispInsumo = ins ? ins.saldoAtual : 0;
    return {
      ...ft,
      _index: index,
      custoUnitInsumo: custoUnit,
      custoPorUnidade,
      estoqueDispInsumo
    };
  });

  // Agrupado por produto acabado
  const porProduto = new Map();
  for (const r of rows) {
    if (!porProduto.has(r.codProduto)) {
      porProduto.set(r.codProduto, {
        codProduto: r.codProduto,
        produto: r.produto,
        custoProducaoBOM: 0,
        itens: []
      });
    }
    const grp = porProduto.get(r.codProduto);
    grp.custoProducaoBOM += r.custoPorUnidade;
    grp.itens.push(r);
  }

  return { rows, porProduto: [...porProduto.values()] };
}

export function nextCode(list, prefix, pad = 3) {
  let max = 0;
  const re = new RegExp(`^${prefix}-?(\\d+)$`, 'i');
  for (const item of list || []) {
    const m = String(item.codigo || '').trim().match(re);
    if (m) {
      const n = Number(m[1]);
      if (n > max) max = n;
    }
  }
  return `${prefix}-${String(max + 1).padStart(pad, '0')}`;
}

export function computeBancosSaldo(db) {
  const bancos = db.bancos || [];
  const contasPagar = db.contasPagar || [];
  const contasReceber = getContasReceberConsolidado(db);
  const lancamentosFC = db.lancamentosFC || [];

  const rows = bancos.map((b, index) => {
    const movimentos = [];
    let totalEntradas = 0;
    let totalSaidas = 0;

    // Baixas de Contas a Pagar vinculadas a este banco
    for (const cp of contasPagar) {
      if (cp.status === 'Pago' && cp.bancoCodigo === b.codigo) {
        const val = Number(cp.valor || 0);
        totalSaidas += val;
        movimentos.push({
          data: (cp.dataPagamento && cp.dataPagamento !== '-') ? cp.dataPagamento : cp.vencimento,
          codigo: cp.codigo,
          origem: 'Contas a Pagar',
          descricao: cp.descricao,
          entidade: cp.fornecedor || '-',
          forma: cp.formaPagamento,
          tipo: 'Saida',
          valor: val
        });
      }
    }

    // Recebimentos de Contas a Receber vinculados a este banco
    for (const cr of contasReceber) {
      if (cr.status === 'Recebido' && cr.bancoCodigo === b.codigo) {
        const val = Number(cr.valor || 0);
        totalEntradas += val;
        movimentos.push({
          data: (cr.dataRecebimento && cr.dataRecebimento !== '-') ? cr.dataRecebimento : cr.vencimento,
          codigo: cr.codigo,
          origem: 'Contas a Receber',
          descricao: cr.descricao,
          entidade: cr.cliente || '-',
          forma: cr.formaRecebimento,
          tipo: 'Entrada',
          valor: val
        });
      }
    }

    // Lançamentos diretos no Fluxo de Caixa vinculados a este banco
    for (const l of lancamentosFC) {
      if (l.bancoCodigo === b.codigo && (l.status === 'Realizado' || l.status === 'Pago' || l.status === 'Recebido')) {
        const val = Number(l.valor || 0);
        if (l.tipo === 'Entrada') {
          totalEntradas += val;
          movimentos.push({
            data: l.data,
            codigo: l.codigo,
            origem: 'Fluxo de Caixa',
            descricao: l.descricao,
            entidade: l.entidade || '-',
            forma: l.formaPagamento,
            tipo: 'Entrada',
            valor: val
          });
        } else if (l.tipo === 'Saida') {
          totalSaidas += val;
          movimentos.push({
            data: l.data,
            codigo: l.codigo,
            origem: 'Fluxo de Caixa',
            descricao: l.descricao,
            entidade: l.entidade || '-',
            forma: l.formaPagamento,
            tipo: 'Saida',
            valor: val
          });
        }
      }
    }

    movimentos.forEach(m => {
      m.bancoCodigo = b.codigo;
      m.bancoNome = b.banco;
    });
    movimentos.sort((a, bMov) => String(bMov.data || '').localeCompare(String(a.data || '')));
    const saldoInicial = Number(b.saldoInicial || 0);

    // Fechamento acumulado mês a mês a partir de Jan/2024
    // (Saldo Inicial de cada mês = Saldo Final do mês anterior)
    let saldoPre2024 = 0;
    let maxAno = 2026;
    let maxMes = 12;
    const porYm = new Map();
    for (const m of movimentos) {
      const { ano, mes } = extractYearMonth(m.data);
      if (ano <= 0 || mes <= 0) continue;
      const val = Number(m.valor || 0);
      const signed = m.tipo === 'Entrada' ? val : (m.tipo === 'Saida' ? -val : 0);
      if (ano < 2024) {
        saldoPre2024 += signed;
        continue;
      }
      if (ano > maxAno || (ano === maxAno && mes > maxMes)) {
        maxAno = ano;
        maxMes = mes;
      }
      const ym = `${ano}-${String(mes).padStart(2, '0')}`;
      if (!porYm.has(ym)) porYm.set(ym, { entradas: 0, saidas: 0, qtd: 0 });
      const bucket = porYm.get(ym);
      if (m.tipo === 'Entrada') bucket.entradas += val;
      else if (m.tipo === 'Saida') bucket.saidas += val;
      bucket.qtd += 1;
    }

    const fechamentoMensal = [];
    let saldoCorrente = Number((saldoInicial + saldoPre2024).toFixed(2));
    for (let y = 2024; y <= maxAno; y++) {
      const mEnd = y === maxAno ? maxMes : 12;
      for (let m = 1; m <= mEnd; m++) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        const bucket = porYm.get(ym) || { entradas: 0, saidas: 0, qtd: 0 };
        const saldoInicialMes = saldoCorrente;
        const entradasMes = Number(bucket.entradas.toFixed(2));
        const saidasMes = Number(bucket.saidas.toFixed(2));
        const resultadoMes = Number((entradasMes - saidasMes).toFixed(2));
        const saldoFinalMes = Number((saldoInicialMes + resultadoMes).toFixed(2));
        fechamentoMensal.push({
          ym,
          label: `${MESES_CURTOS[m - 1]}/${String(y).slice(2)}`,
          ano: y,
          mes: m,
          saldoInicial: saldoInicialMes,
          entradas: entradasMes,
          saidas: saidasMes,
          resultado: resultadoMes,
          saldoFinal: saldoFinalMes,
          qtdMovimentos: bucket.qtd
        });
        saldoCorrente = saldoFinalMes;
      }
    }

    const ultimoMes = fechamentoMensal[fechamentoMensal.length - 1] || {
      saldoInicial,
      entradas: 0,
      saidas: 0,
      resultado: 0,
      saldoFinal: saldoInicial
    };
    const saldoAtual = ultimoMes.saldoFinal;

    return {
      ...b,
      _index: index,
      saldoInicial,
      totalEntradas: Number(totalEntradas.toFixed(2)),
      totalSaidas: Number(totalSaidas.toFixed(2)),
      saldoAtual,
      saldoMesAnterior: ultimoMes.saldoInicial,
      resultadoUltimoMes: ultimoMes.resultado,
      ultimoMesLabel: ultimoMes.label || 'DEZ/26',
      fechamentoMensal,
      qtdMovimentos: movimentos.length,
      movimentos
    };
  });

  const ativos = rows.filter(r => r.status === 'Ativo');
  const saldoConsolidado = Number(ativos.reduce((s, r) => s + r.saldoAtual, 0).toFixed(2));
  const totalEntradasBancos = Number(ativos.reduce((s, r) => s + r.totalEntradas, 0).toFixed(2));
  const totalSaidasBancos = Number(ativos.reduce((s, r) => s + r.totalSaidas, 0).toFixed(2));
  const saldoInicialConsolidado = Number(ativos.reduce((s, r) => s + r.saldoInicial, 0).toFixed(2));

  // Fechamento mensal consolidado de todos os bancos ativos (mês a mês desde Jan/2024)
  const consByYm = new Map();
  for (const b of ativos) {
    for (const fm of b.fechamentoMensal || []) {
      if (!consByYm.has(fm.ym)) {
        consByYm.set(fm.ym, {
          ym: fm.ym,
          label: fm.label,
          ano: fm.ano,
          mes: fm.mes,
          entradas: 0,
          saidas: 0,
          qtdMovimentos: 0
        });
      }
      const c = consByYm.get(fm.ym);
      c.entradas += fm.entradas;
      c.saidas += fm.saidas;
      c.qtdMovimentos += fm.qtdMovimentos;
    }
  }
  const ymKeys = [...consByYm.keys()].sort();
  let consCorrente = saldoInicialConsolidado;
  const fechamentoMensalConsolidado = ymKeys.map(ym => {
    const c = consByYm.get(ym);
    const saldoInicialMes = consCorrente;
    const entradasMes = Number(c.entradas.toFixed(2));
    const saidasMes = Number(c.saidas.toFixed(2));
    const resultadoMes = Number((entradasMes - saidasMes).toFixed(2));
    const saldoFinalMes = Number((saldoInicialMes + resultadoMes).toFixed(2));
    consCorrente = saldoFinalMes;
    return {
      ym: c.ym,
      label: c.label,
      ano: c.ano,
      mes: c.mes,
      saldoInicial: saldoInicialMes,
      entradas: entradasMes,
      saidas: saidasMes,
      resultado: resultadoMes,
      saldoFinal: saldoFinalMes,
      qtdMovimentos: c.qtdMovimentos
    };
  });
  const movimentosConsolidados = ativos
    .flatMap(b => b.movimentos || [])
    .sort((a, bMov) => String(bMov.data || '').localeCompare(String(a.data || '')));
  const consUlt = fechamentoMensalConsolidado[fechamentoMensalConsolidado.length - 1] || {
    saldoInicial: saldoInicialConsolidado,
    resultado: 0,
    label: 'DEZ/26',
    saldoFinal: saldoConsolidado
  };

  const consolidado = {
    codigo: '__TODOS__',
    banco: 'Todos os Bancos Ativos',
    saldoInicial: saldoInicialConsolidado,
    totalEntradas: totalEntradasBancos,
    totalSaidas: totalSaidasBancos,
    saldoAtual: consUlt.saldoFinal,
    saldoMesAnterior: consUlt.saldoInicial,
    resultadoUltimoMes: consUlt.resultado,
    ultimoMesLabel: consUlt.label,
    fechamentoMensal: fechamentoMensalConsolidado,
    movimentos: movimentosConsolidados,
    qtdMovimentos: movimentosConsolidados.length
  };

  return {
    rows,
    ativos,
    consolidado,
    saldoConsolidado,
    totalEntradasBancos,
    totalSaidasBancos
  };
}

export function filterMovimentosBanco(movs = [], anoFiltro = 'Todos', mesFiltro = 0) {
  const hasAno = anoFiltro && String(anoFiltro) !== 'Todos';
  const hasMes = Number(mesFiltro) > 0;
  const filtered = (movs || []).filter(m => {
    const { ano, mes } = extractYearMonth(m.data);
    if (hasAno && ano !== Number(anoFiltro)) return false;
    if (hasMes && mes !== Number(mesFiltro)) return false;
    return true;
  });
  let totalEntradas = 0;
  let totalSaidas = 0;
  for (const m of filtered) {
    if (m.tipo === 'Entrada') totalEntradas += Number(m.valor || 0);
    else if (m.tipo === 'Saida') totalSaidas += Number(m.valor || 0);
  }
  return {
    movimentos: filtered,
    totalEntradas,
    totalSaidas,
    saldoPeriodo: totalEntradas - totalSaidas
  };
}

export function computeBancoPeriodo(bankRow, anoFiltro = 'Todos', mesFiltro = 0) {
  const hasAno = anoFiltro && String(anoFiltro) !== 'Todos';
  const hasMes = Number(mesFiltro) > 0;
  const fechamento = bankRow.fechamentoMensal || [];
  const fechamentoFiltrado = fechamento.filter(f => {
    if (hasAno && f.ano !== Number(anoFiltro)) return false;
    if (hasMes && f.mes !== Number(mesFiltro)) return false;
    return true;
  });

  const movRes = filterMovimentosBanco(bankRow.movimentos || [], anoFiltro, mesFiltro);
  const contiguous = (!hasAno && !hasMes) || hasAno;

  let saldoInicialPeriodo = bankRow.saldoInicial;
  let saldoFinalPeriodo = bankRow.saldoAtual;
  if (fechamentoFiltrado.length && contiguous) {
    saldoInicialPeriodo = fechamentoFiltrado[0].saldoInicial;
    const totalRes = fechamentoFiltrado.reduce((s, r) => s + r.resultado, 0);
    saldoFinalPeriodo = Number((saldoInicialPeriodo + totalRes).toFixed(2));
  } else if (!contiguous) {
    saldoInicialPeriodo = null;
    saldoFinalPeriodo = null;
  }

  return {
    fechamentoMensal: fechamentoFiltrado,
    movimentos: movRes.movimentos,
    totalEntradas: Number(movRes.totalEntradas.toFixed(2)),
    totalSaidas: Number(movRes.totalSaidas.toFixed(2)),
    saldoPeriodo: Number(movRes.saldoPeriodo.toFixed(2)),
    saldoInicialPeriodo,
    saldoFinalPeriodo
  };
}

export function computeInsumoConsumoMedioPorProdutos(db) {
  const prodMetrics = computeProdutosMetrics(db);
  const prodMap = new Map(prodMetrics.rows.map(p => [p.codigo, p]));
  const consMap = new Map();

  for (const ft of db.fichaTecnica || []) {
    const p = prodMap.get(ft.codProduto);
    const prodMensal = p ? (p.demandaAnual / 12) : 0;
    const prodDiario = p ? p.consumoDiario : 0;
    const qtdUnit = Number(ft.qtdPorUnidade || 0);

    if (!consMap.has(ft.codInsumo)) {
      consMap.set(ft.codInsumo, {
        mensal: 0,
        diario: 0,
        produtosVinculados: [],
        produtosResumo: '-'
      });
    }
    const entry = consMap.get(ft.codInsumo);
    const incMensal = prodMensal * qtdUnit;
    entry.mensal += incMensal;
    entry.diario += prodDiario * qtdUnit;
    entry.produtosVinculados.push({
      codProduto: ft.codProduto,
      produto: p ? p.descricao : ft.produto,
      qtdPorUnidade: qtdUnit,
      consumoProdutoMensal: Number(prodMensal.toFixed(2)),
      consumoInsumoMensal: Number(incMensal.toFixed(2))
    });
  }

  for (const entry of consMap.values()) {
    entry.mensal = Number(entry.mensal.toFixed(2));
    entry.diario = Number(entry.diario.toFixed(3));
    entry.produtosResumo = entry.produtosVinculados.length
      ? entry.produtosVinculados
          .sort((a, b) => b.consumoInsumoMensal - a.consumoInsumoMensal)
          .slice(0, 3)
          .map(x => `${x.codProduto} (${x.consumoInsumoMensal.toFixed(1)}/mês)`)
          .join(', ')
      : '-';
  }

  return consMap;
}

export function sincronizarOrdensMRP(db, opts = {}) {
  if (!Array.isArray(db.ordensProducao)) db.ordensProducao = [];
  if (!Array.isArray(db.ordensCompraInsumos)) db.ordensCompraInsumos = [];

  const today = opts.data || new Date().toISOString().slice(0, 10);
  const prod = computeProdutosMetrics(db);
  const ins = computeInsumosMetrics(db);
  const consInsMap = computeInsumoConsumoMedioPorProdutos(db);
  const ftByProd = new Map();
  for (const ft of db.fichaTecnica || []) {
    if (!ftByProd.has(ft.codProduto)) ftByProd.set(ft.codProduto, []);
    ftByProd.get(ft.codProduto).push(ft);
  }
  const insByCode = new Map(ins.rows.map(i => [i.codigo, i]));

  const novasOPs = [];
  const novasOCs = [];

  // 1. Se produto acabado chegar no estoque mínimo (<= estoqueMinimo), gera Ordem de Produção
  const openOpProdSet = new Set(
    db.ordensProducao.filter(op => op.status === 'Pendente').map(op => op.codProduto)
  );

  for (const p of prod.rows) {
    const estMin = Number(p.estoqueMinimo || 0);
    if (p.estoqueAtual > estMin) continue;
    if (openOpProdSet.has(p.codigo)) continue;

    const fts = ftByProd.get(p.codigo) || [];
    const consumoMedioMensal = Number((p.demandaAnual / 12).toFixed(2));
    const alvoReposicao = Math.max(estMin + Math.max(2, Math.ceil(consumoMedioMensal)), Number(p.pontoPedido || 0));
    const qtdNecessaria = Math.max(1, alvoReposicao - Math.max(0, p.estoqueAtual));
    const qtdProduzir = Math.max(qtdNecessaria, Number(p.lec || 0), Math.ceil(consumoMedioMensal), 1);

    const insumosNecessarios = fts.map(ft => {
      const insRow = insByCode.get(ft.codInsumo);
      const qtdTotal = Number((Number(ft.qtdPorUnidade || 0) * qtdProduzir).toFixed(2));
      return {
        codInsumo: ft.codInsumo,
        insumo: insRow ? insRow.descricao : ft.insumo,
        unidade: insRow ? insRow.unidade : (ft.unidadeInsumo || 'UN'),
        qtdPorUnidade: Number(ft.qtdPorUnidade || 0),
        qtdTotal,
        saldoDisponivel: insRow ? insRow.saldoAtual : 0,
        estoqueMinimo: insRow ? Number(insRow.estoqueMinimo || 0) : 0
      };
    });

    const codigo = nextCode(db.ordensProducao, 'OP');
    const op = {
      codigo,
      data: today,
      codProduto: p.codigo,
      produto: p.descricao,
      unidade: p.unidade || 'UN',
      estoqueNoGatilho: p.estoqueAtual,
      estoqueMinimo: estMin,
      consumoMedioMensal,
      qtdProduzir,
      custoUnitario: Number(p.custo || 0),
      custoEstimado: Number((qtdProduzir * Number(p.custo || 0)).toFixed(2)),
      possuiFichaTecnica: fts.length > 0,
      insumosNecessarios,
      status: 'Pendente',
      motivo: `Estoque mínimo atingido (${p.estoqueAtual} <= ${estMin})`
    };
    db.ordensProducao.unshift(op);
    openOpProdSet.add(p.codigo);
    novasOPs.push(op);
  }

  // 2. Soma demanda de insumos das OPs pendentes + verifica se insumo atingiu estoque mínimo
  const opsPendentes = db.ordensProducao.filter(op => op.status === 'Pendente');
  const demandaOpPorInsumo = new Map();
  const opsOrigemPorInsumo = new Map();

  for (const op of opsPendentes) {
    for (const item of op.insumosNecessarios || []) {
      demandaOpPorInsumo.set(item.codInsumo, (demandaOpPorInsumo.get(item.codInsumo) || 0) + Number(item.qtdTotal || 0));
      if (!opsOrigemPorInsumo.has(item.codInsumo)) opsOrigemPorInsumo.set(item.codInsumo, []);
      opsOrigemPorInsumo.get(item.codInsumo).push(op.codigo);
    }
  }

  const ocPendenteQtdPorInsumo = new Map();
  for (const oc of db.ordensCompraInsumos) {
    if (oc.status === 'Pendente') {
      ocPendenteQtdPorInsumo.set(oc.codInsumo, (ocPendenteQtdPorInsumo.get(oc.codInsumo) || 0) + Number(oc.qtdComprar || 0));
    }
  }

  for (const i of ins.rows) {
    const estMin = Number(i.estoqueMinimo || 0);
    const necOP = Number((demandaOpPorInsumo.get(i.codigo) || 0).toFixed(2));
    const ocAberta = ocPendenteQtdPorInsumo.get(i.codigo) || 0;
    const saldoProjetadoSemOC = i.saldoAtual - necOP;
    const saldoProjetadoComOC = saldoProjetadoSemOC + ocAberta;

    // Gatilho: insumo no estoque mínimo agora OU projetado <= estoque mínimo após OPs (e ainda sem cobertura de OC pendente)
    const precisaPorMinimoAtual = i.saldoAtual <= estMin && ocAberta === 0;
    const precisaPorOP = necOP > 0 && saldoProjetadoSemOC <= estMin && saldoProjetadoComOC <= estMin;
    if (!precisaPorMinimoAtual && !precisaPorOP) continue;

    const consV = consInsMap.get(i.codigo) || { mensal: 0, diario: 0, produtosResumo: '-' };
    const deficit = Math.max(0, estMin - saldoProjetadoComOC);
    const loteConsumoMedioProd = Math.ceil(consV.mensal * 1.5);
    const qtdComprar = Math.max(
      Math.ceil(deficit + loteConsumoMedioProd),
      Number(i.lec || 0),
      Math.ceil(estMin * 1.5),
      1
    );

    const codigo = nextCode(db.ordensCompraInsumos, 'OC');
    const origens = opsOrigemPorInsumo.get(i.codigo) || [];
    const oc = {
      codigo,
      data: today,
      codInsumo: i.codigo,
      insumo: i.descricao,
      unidade: i.unidade || 'UN',
      fornecedor: i.fornecedor || '-',
      saldoNoGatilho: i.saldoAtual,
      estoqueMinimo: estMin,
      necessidadeOPs: necOP,
      consumoMedioProdutosMensal: consV.mensal,
      consumoMedioProdutosDiario: consV.diario,
      produtosVinculados: consV.produtosResumo,
      origensOP: origens,
      qtdComprar,
      custoUnitario: Number(i.custoUnitario || 0),
      valorTotal: Number((qtdComprar * Number(i.custoUnitario || 0)).toFixed(2)),
      status: 'Pendente',
      motivo: origens.length
        ? `Insumo no mínimo / exigido por ${origens.join(', ')} (cons. médio prod.: ${consV.mensal}/mês)`
        : `Insumo no estoque mínimo (${i.saldoAtual} <= ${estMin} · cons. médio prod.: ${consV.mensal}/mês)`
    };
    db.ordensCompraInsumos.unshift(oc);
    ocPendenteQtdPorInsumo.set(i.codigo, ocAberta + qtdComprar);
    novasOCs.push(oc);
  }

  return {
    novasOPs,
    novasOCs,
    totalOPsPendentes: db.ordensProducao.filter(o => o.status === 'Pendente').length,
    totalOCsPendentes: db.ordensCompraInsumos.filter(o => o.status === 'Pendente').length
  };
}

