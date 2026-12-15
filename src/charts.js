import { formatBRL, formatPct } from './engine.js';

function createTooltip() {
  let tip = document.getElementById('chart-tooltip');
  if (!tip) {
    tip = document.createElement('div');
    tip.id = 'chart-tooltip';
    tip.className = 'chart-tooltip';
    tip.style.display = 'none';
    document.body.appendChild(tip);
  }
  return tip;
}

function attachHover(el, html) {
  const tip = createTooltip();
  el.style.cursor = 'pointer';
  el.addEventListener('mouseenter', e => {
    tip.innerHTML = html;
    tip.style.display = 'block';
    moveTip(e);
  });
  el.addEventListener('mousemove', moveTip);
  el.addEventListener('mouseleave', () => {
    tip.style.display = 'none';
  });
  function moveTip(e) {
    tip.style.left = `${Math.min(window.innerWidth - 220, e.clientX + 14)}px`;
    tip.style.top = `${Math.max(10, e.clientY - 38)}px`;
  }
}

export function renderBarChartEntradasSaidas(container, labels, entradas, saidas) {
  if (!container) return;
  const W = 560, H = 250;
  const pad = { top: 24, right: 16, bottom: 34, left: 66 };
  const cw = W - pad.left - pad.right;
  const ch = H - pad.top - pad.bottom;

  const maxVal = Math.max(100, ...entradas, ...saidas);
  const stepCount = 4;
  const niceMax = Math.ceil(maxVal / 1000) * 1000 || maxVal;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'chart-svg');

  // Grid lines
  for (let i = 0; i <= stepCount; i++) {
    const val = (niceMax / stepCount) * i;
    const y = pad.top + ch - (val / niceMax) * ch;
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', pad.left);
    line.setAttribute('x2', W - pad.right);
    line.setAttribute('y1', y);
    line.setAttribute('y2', y);
    line.setAttribute('stroke', '#E5E7EB');
    line.setAttribute('stroke-dasharray', i === 0 ? '' : '3,3');
    svg.appendChild(line);

    const txt = document.createElementNS(svgNS, 'text');
    txt.setAttribute('x', pad.left - 8);
    txt.setAttribute('y', y + 4);
    txt.setAttribute('text-anchor', 'end');
    txt.setAttribute('class', 'chart-axis-text');
    txt.textContent = val >= 1000 ? `R$ ${(val / 1000).toFixed(0)}k` : `R$ ${val}`;
    svg.appendChild(txt);
  }

  const groupW = cw / labels.length;
  const barW = Math.max(6, Math.min(16, groupW * 0.34));

  labels.forEach((lbl, i) => {
    const gx = pad.left + i * groupW + groupW / 2;
    const ent = entradas[i] || 0;
    const sai = saidas[i] || 0;

    const entH = (ent / niceMax) * ch;
    const saiH = (sai / niceMax) * ch;

    const rectE = document.createElementNS(svgNS, 'rect');
    rectE.setAttribute('x', gx - barW - 1.5);
    rectE.setAttribute('y', pad.top + ch - entH);
    rectE.setAttribute('width', barW);
    rectE.setAttribute('height', Math.max(1, entH));
    rectE.setAttribute('rx', 3);
    rectE.setAttribute('fill', '#FFD818');
    rectE.setAttribute('stroke', '#D4A800');
    rectE.setAttribute('stroke-width', '0.6');
    attachHover(rectE, `<strong>${lbl} · Entradas</strong><br>${formatBRL(ent)}`);
    svg.appendChild(rectE);

    const rectS = document.createElementNS(svgNS, 'rect');
    rectS.setAttribute('x', gx + 1.5);
    rectS.setAttribute('y', pad.top + ch - saiH);
    rectS.setAttribute('width', barW);
    rectS.setAttribute('height', Math.max(1, saiH));
    rectS.setAttribute('rx', 3);
    rectS.setAttribute('fill', '#3B4048');
    attachHover(rectS, `<strong>${lbl} · Saídas</strong><br>${formatBRL(sai)}`);
    svg.appendChild(rectS);

    const xl = document.createElementNS(svgNS, 'text');
    xl.setAttribute('x', gx);
    xl.setAttribute('y', H - 10);
    xl.setAttribute('text-anchor', 'middle');
    xl.setAttribute('class', 'chart-axis-text');
    xl.textContent = lbl;
    svg.appendChild(xl);
  });

  container.innerHTML = '';
  container.appendChild(svg);
}

export function renderLineChartSaldoAcumulado(container, labels, values) {
  if (!container) return;
  const W = 560, H = 250;
  const pad = { top: 24, right: 18, bottom: 34, left: 70 };
  const cw = W - pad.left - pad.right;
  const ch = H - pad.top - pad.bottom;

  const minRaw = Math.min(0, ...values);
  const maxRaw = Math.max(0, ...values);
  const span = Math.max(1000, maxRaw - minRaw);
  const minV = minRaw - span * 0.08;
  const maxV = maxRaw + span * 0.08;
  const range = maxV - minV || 1;

  const toY = v => pad.top + ch - ((v - minV) / range) * ch;
  const toX = i => pad.left + (i / (labels.length - 1)) * cw;

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'chart-svg');

  // Horizontal grid lines
  for (let i = 0; i <= 4; i++) {
    const val = minV + (range / 4) * i;
    const y = toY(val);
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', pad.left);
    line.setAttribute('x2', W - pad.right);
    line.setAttribute('y1', y);
    line.setAttribute('y2', y);
    line.setAttribute('stroke', '#E5E7EB');
    line.setAttribute('stroke-dasharray', '3,3');
    svg.appendChild(line);

    const txt = document.createElementNS(svgNS, 'text');
    txt.setAttribute('x', pad.left - 8);
    txt.setAttribute('y', y + 4);
    txt.setAttribute('text-anchor', 'end');
    txt.setAttribute('class', 'chart-axis-text');
    txt.textContent = Math.abs(val) >= 1000 ? `R$ ${(val / 1000).toFixed(0)}k` : `R$ ${val.toFixed(0)}`;
    svg.appendChild(txt);
  }

  // Zero line
  const zeroY = toY(0);
  const zLine = document.createElementNS(svgNS, 'line');
  zLine.setAttribute('x1', pad.left);
  zLine.setAttribute('x2', W - pad.right);
  zLine.setAttribute('y1', zeroY);
  zLine.setAttribute('y2', zeroY);
  zLine.setAttribute('stroke', '#9CA3AF');
  zLine.setAttribute('stroke-width', '1');
  svg.appendChild(zLine);

  const pts = values.map((v, i) => `${toX(i).toFixed(1)},${toY(v).toFixed(1)}`);
  const areaPath = `M ${toX(0).toFixed(1)},${zeroY.toFixed(1)} L ${pts.join(' L ')} L ${toX(labels.length - 1).toFixed(1)},${zeroY.toFixed(1)} Z`;

  const defs = document.createElementNS(svgNS, 'defs');
  const grad = document.createElementNS(svgNS, 'linearGradient');
  grad.setAttribute('id', 'sigmaAreaGrad');
  grad.setAttribute('x1', '0');
  grad.setAttribute('x2', '0');
  grad.setAttribute('y1', '0');
  grad.setAttribute('y2', '1');
  const s1 = document.createElementNS(svgNS, 'stop');
  s1.setAttribute('offset', '0%');
  s1.setAttribute('stop-color', '#F8A818');
  s1.setAttribute('stop-opacity', '0.32');
  const s2 = document.createElementNS(svgNS, 'stop');
  s2.setAttribute('offset', '100%');
  s2.setAttribute('stop-color', '#FFD818');
  s2.setAttribute('stop-opacity', '0.03');
  grad.appendChild(s1);
  grad.appendChild(s2);
  defs.appendChild(grad);
  svg.appendChild(defs);

  const area = document.createElementNS(svgNS, 'path');
  area.setAttribute('d', areaPath);
  area.setAttribute('fill', 'url(#sigmaAreaGrad)');
  svg.appendChild(area);

  const poly = document.createElementNS(svgNS, 'polyline');
  poly.setAttribute('points', pts.join(' '));
  poly.setAttribute('fill', 'none');
  poly.setAttribute('stroke', '#F8A818');
  poly.setAttribute('stroke-width', '2.8');
  poly.setAttribute('stroke-linejoin', 'round');
  poly.setAttribute('stroke-linecap', 'round');
  svg.appendChild(poly);

  labels.forEach((lbl, i) => {
    const x = toX(i);
    const y = toY(values[i]);
    const dot = document.createElementNS(svgNS, 'circle');
    dot.setAttribute('cx', x);
    dot.setAttribute('cy', y);
    dot.setAttribute('r', 4.2);
    dot.setAttribute('fill', values[i] >= 0 ? '#FFD818' : '#EF4444');
    dot.setAttribute('stroke', '#1E2126');
    dot.setAttribute('stroke-width', '1.5');
    attachHover(dot, `<strong>${lbl} · Saldo Acumulado</strong><br>${formatBRL(values[i])}`);
    svg.appendChild(dot);

    const xl = document.createElementNS(svgNS, 'text');
    xl.setAttribute('x', x);
    xl.setAttribute('y', H - 10);
    xl.setAttribute('text-anchor', 'middle');
    xl.setAttribute('class', 'chart-axis-text');
    xl.textContent = lbl;
    svg.appendChild(xl);
  });

  container.innerHTML = '';
  container.appendChild(svg);
}

export function renderDonutChartCurvaABC(container, resumoABC) {
  if (!container) return;
  const colors = {
    'Classe A': '#FFD818',
    'Classe B': '#F8A818',
    'Classe C': '#3B4048'
  };
  const total = resumoABC.reduce((s, r) => s + r.consumoAnual, 0) || 1;
  const cx = 110, cy = 110, R = 82, rInner = 50;
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 220 220');
  svg.setAttribute('class', 'chart-donut-svg');

  let startAngle = -Math.PI / 2;
  for (const item of resumoABC) {
    const frac = item.consumoAnual / total;
    const angle = frac * Math.PI * 2;
    if (angle <= 0.001) continue;
    const endAngle = startAngle + angle;
    const largeArc = angle > Math.PI ? 1 : 0;

    const x1 = cx + R * Math.cos(startAngle), y1 = cy + R * Math.sin(startAngle);
    const x2 = cx + R * Math.cos(endAngle), y2 = cy + R * Math.sin(endAngle);
    const ix1 = cx + rInner * Math.cos(endAngle), iy1 = cy + rInner * Math.sin(endAngle);
    const ix2 = cx + rInner * Math.cos(startAngle), iy2 = cy + rInner * Math.sin(startAngle);

    const d = [
      `M ${x1} ${y1}`,
      `A ${R} ${R} 0 ${largeArc} 1 ${x2} ${y2}`,
      `L ${ix1} ${iy1}`,
      `A ${rInner} ${rInner} 0 ${largeArc} 0 ${ix2} ${iy2}`,
      'Z'
    ].join(' ');

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', colors[item.classe] || '#9CA3AF');
    path.setAttribute('stroke', '#FFFFFF');
    path.setAttribute('stroke-width', '2');
    attachHover(path, `<strong>${item.classe}</strong><br>${item.qtdItens} itens (${formatPct(item.pctItens)})<br>Consumo: ${formatBRL(item.consumoAnual)} (${formatPct(item.pctConsumo)})`);
    svg.appendChild(path);
    startAngle = endAngle;
  }

  const centerTxt = document.createElementNS(svgNS, 'text');
  centerTxt.setAttribute('x', cx);
  centerTxt.setAttribute('y', cy - 4);
  centerTxt.setAttribute('text-anchor', 'middle');
  centerTxt.setAttribute('class', 'donut-center-label');
  centerTxt.textContent = 'CURVA ABC';
  svg.appendChild(centerTxt);

  const centerSub = document.createElementNS(svgNS, 'text');
  centerSub.setAttribute('x', cx);
  centerSub.setAttribute('y', cy + 16);
  centerSub.setAttribute('text-anchor', 'middle');
  centerSub.setAttribute('class', 'donut-center-sub');
  centerSub.textContent = formatBRL(total);
  svg.appendChild(centerSub);

  const legend = document.createElement('div');
  legend.className = 'donut-legend';
  legend.innerHTML = resumoABC.map(item => `
    <div class="donut-legend-row">
      <span class="legend-dot" style="background:${colors[item.classe]}"></span>
      <span class="legend-name">${item.classe}</span>
      <span class="legend-val">${item.qtdItens} un. · ${formatPct(item.pctConsumo)}</span>
    </div>
  `).join('');

  container.innerHTML = '';
  container.appendChild(svg);
  container.appendChild(legend);
}
