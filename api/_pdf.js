'use strict';
/**
 * _pdf.js — motor ÚNICO de relatórios em PDF do bot (estoque, chuva, manutenção...)
 *
 * Padrão visual: cabeçalho "Grupo Bacabal · Aroeira" com logo, título, data/operador,
 * tabela zebrada, rodapé com "Página X de Y".
 * Regra de ouro: tenta caber em UMA folha (testa retrato e paisagem, reduzindo a fonte
 * até o mínimo legível). Só se não couber, quebra em páginas com cabeçalho repetido.
 *
 * Uso:
 *   const { gerarRelatorio, nomeArquivo } = require('./_pdf');
 *   const buffer = await gerarRelatorio({
 *     titulo: 'Estoque atual',
 *     por: 'João Divino',
 *     resumo: [{ rotulo: 'Produtos', valor: 30 }],            // opcional (cartões)
 *     colunas: [
 *       { titulo: 'Produto', peso: 3, negrito: true },
 *       { titulo: 'Saldo', peso: 1, alinhar: 'right' },
 *     ],
 *     linhas: [['2,4-D', '380,00'], ...],                     // pode ter { secao: 'Texto' } no meio
 *   });
 *   // buffer -> enviar ao Telegram (sendDocument) com nome nomeArquivo('estoque')
 */
const PDFDocument = require('pdfkit');

const LOGO = Buffer.from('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', 'base64');

const COR = {
  verde: '#2E6B3A', verdeEsc: '#1F4D2A', verdeClaro: '#E3F0E5', zebra: '#F5F9F5',
  linha: '#DCE5DD', texto: '#1B2A1F', mudo: '#5B665E', vermelho: '#B3261E', ambar: '#8A5A00',
  branco: '#FFFFFF',
};
const MARCA = 'GRUPO BACABAL · AROEIRA';
const RODAPE = 'Grupo Bacabal · Aroeira — Desenvolvido por João Divino Barbosa ® 2026';
const TZ = 'America/Sao_Paulo';
const LG = 0.6; // lineGap usado na medição E no desenho (têm que ser iguais)

// ───────────────────────── utilidades ─────────────────────────
function limpar(v) {
  if (v === null || v === undefined) return '';
  return String(v)
    .replace(/[\u2192\u2794\u27A1]/g, '->').replace(/\u2265/g, '>=').replace(/\u2264/g, '<=')
    .replace(/[\u2713\u2714\u2705]/g, 'OK').replace(/[\u2716\u274C]/g, 'X')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    // Helvetica padrão do PDF só tem Latin-1 + alguns símbolos do Windows-1252
    .replace(/[^\u0020-\u007E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC\u2122\n]/gu, '')
    .replace(/[ \t]+\n/g, '\n').trim();
}

function agoraBR(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('pt-BR', {
    timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

function nomeArquivo(prefixo, d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${prefixo}_${p.year}-${p.month}-${p.day}.pdf`;
}

const soma = (a) => a.reduce((s, x) => s + x, 0);

// ───────────────────────── página / cabeçalho / rodapé ─────────────────────────
function dimensoes(orient) {
  return orient === 'paisagem' ? { W: 841.89, H: 595.28, layout: 'landscape' } : { W: 595.28, H: 841.89, layout: 'portrait' };
}

function novoDoc(orient, titulo) {
  const d = dimensoes(orient);
  const doc = new PDFDocument({
    size: 'A4', layout: d.layout, margins: { top: 0, bottom: 0, left: 0, right: 0 }, bufferPages: true,
    info: { Title: limpar(titulo), Author: 'Grupo Bacabal · Aroeira', Creator: 'AppAgronaMao' },
  });
  return { doc, ...d, M: 34 };
}

function cabecalhoCompleto(o, cfg) {
  const { doc, W, M } = o;
  const L = 58, top = 26;
  doc.save();
  try { doc.image(LOGO, M, top, { width: L, height: L }); } catch (e) { /* sem logo, segue */ }
  const x0 = M + L + 12;
  const wMeta = 190;
  const wTit = W - M - wMeta - x0 - 10;
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COR.verde).text(MARCA, x0, top + 3, { characterSpacing: 1.3, lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(18).fillColor(COR.texto)
    .text(limpar(cfg.titulo), x0, top + 15, { width: wTit, lineBreak: false, ellipsis: true });
  if (cfg.subtitulo) {
    doc.font('Helvetica').fontSize(9).fillColor(COR.mudo)
      .text(limpar(cfg.subtitulo), x0, top + 38, { width: wTit, lineBreak: false, ellipsis: true });
  }
  // bloco de metadados à direita
  const meta = [['Gerado em', agoraBR()]];
  if (cfg.por) meta.push(['Por', cfg.por]);
  (cfg.meta || []).forEach((m) => meta.push(m));
  let my = top + 3;
  meta.slice(0, 5).forEach(([k, v]) => {
    const rot = limpar(k) + ': ';
    doc.font('Helvetica').fontSize(8).fillColor(COR.mudo);
    const wr = doc.widthOfString(rot);
    doc.font('Helvetica-Bold').fontSize(8);
    const wv = doc.widthOfString(limpar(v));
    const xr = W - M - Math.min(wMeta, wr + wv);
    doc.font('Helvetica').fontSize(8).fillColor(COR.mudo).text(rot, xr, my, { lineBreak: false });
    doc.font('Helvetica-Bold').fontSize(8).fillColor(COR.texto)
      .text(limpar(v), xr + wr, my, { width: wMeta - wr, lineBreak: false, ellipsis: true });
    my += 11.5;
  });
  const yRegua = top + L + 8;
  doc.rect(M, yRegua, W - 2 * M, 2.4).fill(COR.verde);
  doc.restore();
  return yRegua + 2.4 + 10;
}

function cabecalhoCompacto(o, cfg) {
  const { doc, W, M } = o;
  const L = 26, top = 20;
  doc.save();
  try { doc.image(LOGO, M, top, { width: L, height: L }); } catch (e) { /* ignora */ }
  const x0 = M + L + 9;
  doc.font('Helvetica-Bold').fontSize(7).fillColor(COR.verde).text(MARCA, x0, top + 1, { characterSpacing: 1.1, lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(11).fillColor(COR.texto)
    .text(`${limpar(cfg.titulo)} (continuação)`, x0, top + 11, { width: W - 2 * M - L - 9, lineBreak: false, ellipsis: true });
  doc.rect(M, top + L + 5, W - 2 * M, 1.6).fill(COR.verde);
  doc.restore();
  return top + L + 5 + 1.6 + 8;
}

function rodape(o) {
  const { doc, W, H, M } = o;
  const r = doc.bufferedPageRange();
  for (let i = 0; i < r.count; i++) {
    doc.switchToPage(r.start + i);
    doc.save();
    doc.moveTo(M, H - 30).lineTo(W - M, H - 30).lineWidth(0.5).strokeColor(COR.linha).stroke();
    doc.font('Helvetica').fontSize(7).fillColor(COR.mudo)
      .text(limpar(RODAPE), M, H - 24, { width: W - 2 * M - 90, lineBreak: false, ellipsis: true });
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COR.mudo)
      .text(`Página ${i + 1} de ${r.count}`, W - M - 90, H - 24, { width: 90, align: 'right', lineBreak: false });
    doc.restore();
  }
}

// ───────────────────────── medição da tabela ─────────────────────────
function textoCelula(c) {
  if (c && typeof c === 'object' && !Array.isArray(c)) return limpar(c.texto);
  return limpar(c);
}

function altTexto(doc, txt, fs, negrito, w) {
  doc.font(negrito ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs);
  return doc.heightOfString(txt || ' ', { width: Math.max(8, w), lineGap: LG });
}

function larguras(doc, cfg, usable, fs, padX) {
  const cols = cfg.colunas;
  const w = new Array(cols.length).fill(0);
  let usado = 0;
  const auto = [];
  cols.forEach((c, i) => {
    if (c.largura) { w[i] = c.largura; usado += c.largura; } else if (!c.peso) { auto.push(i); }
  });
  // colunas sem peso/largura: largura natural (limitada)
  auto.forEach((i) => {
    const c = cols[i];
    doc.font('Helvetica-Bold').fontSize(fs);
    let nat = doc.widthOfString(limpar(c.titulo)) ;
    doc.font(c.negrito ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs);
    cfg.linhas.forEach((l) => { if (!l.secao) nat = Math.max(nat, doc.widthOfString(textoCelula(l[i]))); });
    w[i] = Math.min(nat + 2 * padX + 2, usable * 0.34); usado += w[i];
  });
  const pesados = cols.map((c, i) => (!c.largura && c.peso ? i : -1)).filter((i) => i >= 0);
  const livre = usable - usado;
  if (pesados.length) {
    const sp = soma(pesados.map((i) => cols[i].peso));
    pesados.forEach((i) => { w[i] = Math.max(30, livre * cols[i].peso / sp); });
  } else if (livre > 0 && w.length) {
    // ninguém com peso: reparte a folga proporcionalmente
    const s = soma(w); w.forEach((x, i) => { w[i] = x + livre * x / s; });
  }
  // normaliza para fechar exatamente na largura útil
  const tot = soma(w); const k = usable / tot;
  const wn = w.map((x) => x * k);
  // largura mínima: a maior palavra do título/células não pode ser quebrada no meio
  const maiorPalavra = (txt, negrito) => {
    doc.font(negrito ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs);
    return Math.max(0, ...String(txt).split(/\s+/).map((p) => doc.widthOfString(p)));
  };
  const minimo = cols.map((c, i) => {
    let m = maiorPalavra(limpar(c.titulo), true);
    cfg.linhas.forEach((l) => { if (!l.secao) m = Math.max(m, Math.min(maiorPalavra(textoCelula(l[i]), c.negrito), usable * 0.22)); });
    return m + 2 * padX + 1.5;
  });
  const falta = soma(wn.map((x, i) => Math.max(0, minimo[i] - x)));
  if (falta > 0) {
    const folga = soma(wn.map((x, i) => Math.max(0, x - minimo[i])));
    const f = folga > 0 ? Math.min(1, falta / folga) : 0;
    const res = wn.map((x, i) => (x < minimo[i] ? minimo[i] : x - (x - minimo[i]) * f));
    const kk = usable / soma(res);
    return res.map((x) => x * kk);
  }
  return wn;
}

function medirTabela(doc, cfg, usable, fs) {
  const padX = 5, padY = Math.max(2, fs * 0.42);
  const w = larguras(doc, cfg, usable, fs, padX);
  const hHead = Math.max(...cfg.colunas.map((c, i) => altTexto(doc, limpar(c.titulo), fs, true, w[i] - 2 * padX))) + 2 * padY;
  const linhas = cfg.linhas.map((l) => {
    if (l.secao) return { secao: limpar(l.secao), h: fs + 2 * padY + 2 };
    let hmax = 0;
    const hs = l.map((c, i) => {
      const col = cfg.colunas[i] || {};
      const neg = col.negrito || (c && c.negrito);
      const h = altTexto(doc, textoCelula(c), fs, neg, w[i] - 2 * padX);
      hmax = Math.max(hmax, h); return h;
    });
    return { cells: l, hs, h: hmax + 2 * padY };
  });
  let hTot = 0;
  if (cfg.total) {
    const hs = cfg.total.map((c, i) => altTexto(doc, textoCelula(c), fs, true, w[i] - 2 * padX));
    hTot = Math.max(...hs) + 2 * padY + 1;
  }
  return { w, padX, padY, hHead, linhas, hTot, hTabela: hHead + soma(linhas.map((r) => r.h)) + hTot };
}

// altura dos blocos acima/abaixo da tabela (para decidir se cabe numa folha)
function hResumo(cfg) { return (cfg.resumo && cfg.resumo.length) ? 46 + 10 : 0; }
function hFiltro(cfg) { return cfg.filtro ? 16 : 0; }
function hObs(doc, cfg, usable) {
  if (!cfg.observacao) return 0;
  doc.font('Helvetica').fontSize(8.5);
  return doc.heightOfString(limpar(cfg.observacao), { width: usable - 20, lineGap: LG }) + 22 + 8;
}

// ───────────────────────── desenho ─────────────────────────
function desenharResumo(o, cfg, y) {
  const { doc, W, M } = o;
  const itens = cfg.resumo.slice(0, 5);
  const gap = 8, n = itens.length, w = (W - 2 * M - gap * (n - 1)) / n, h = 46;
  itens.forEach((it, i) => {
    const x = M + i * (w + gap);
    doc.save();
    doc.roundedRect(x, y, w, h, 5).fill(COR.verdeClaro);
    doc.rect(x, y + 6, 3, h - 12).fill(it.cor || COR.verde);
    doc.font('Helvetica-Bold').fontSize(17).fillColor(it.cor || COR.verdeEsc)
      .text(limpar(it.valor), x + 12, y + 9, { width: w - 18, lineBreak: false, ellipsis: true });
    doc.font('Helvetica').fontSize(7.5).fillColor(COR.mudo)
      .text(limpar(it.rotulo).toUpperCase(), x + 12, y + 32, { width: w - 18, lineBreak: false, ellipsis: true, characterSpacing: 0.5 });
    doc.restore();
  });
  return y + h + 10;
}

function desenharCabecalhoTabela(o, cfg, g, y, fs) {
  const { doc, W, M } = o;
  doc.save();
  doc.rect(M, y, W - 2 * M, g.hHead).fill(COR.verde);
  let x = M;
  cfg.colunas.forEach((c, i) => {
    const hT = altTexto(doc, limpar(c.titulo), fs, true, g.w[i] - 2 * g.padX);
    doc.font('Helvetica-Bold').fontSize(fs).fillColor(COR.branco)
      .text(limpar(c.titulo), x + g.padX, y + (g.hHead - hT) / 2, { width: g.w[i] - 2 * g.padX, align: c.alinhar || 'left', lineGap: LG });
    x += g.w[i];
  });
  doc.restore();
  return y + g.hHead;
}

function desenharLinha(o, cfg, g, r, y, fs, zebra) {
  const { doc, W, M } = o;
  doc.save();
  if (r.secao) {
    doc.rect(M, y, W - 2 * M, r.h).fill(COR.verdeClaro);
    doc.font('Helvetica-Bold').fontSize(fs).fillColor(COR.verdeEsc)
      .text(r.secao.toUpperCase(), M + g.padX, y + g.padY + 1, { width: W - 2 * M - 2 * g.padX, lineBreak: false, characterSpacing: 0.4 });
    doc.restore();
    return;
  }
  if (zebra) doc.rect(M, y, W - 2 * M, r.h).fill(COR.zebra);
  let x = M;
  cfg.colunas.forEach((c, i) => {
    const cel = r.cells[i];
    const obj = (cel && typeof cel === 'object') ? cel : {};
    const txt = textoCelula(cel);
    const regra = typeof c.cor === 'function' ? (c.cor(txt, r.cells) || {}) : {};
    const cor = obj.cor || regra.cor || COR.texto;
    const fundo = obj.fundo || regra.fundo;
    const neg = !!(c.negrito || obj.negrito || regra.negrito);
    const larg = g.w[i] - 2 * g.padX;
    doc.font(neg ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs);
    const hTxt = r.hs[i];
    const yy = y + (r.h - hTxt) / 2; // centraliza na vertical
    const alin = c.alinhar || 'left';
    if (fundo && txt) {
      const tw = Math.min(larg, doc.widthOfString(txt) + 8);
      const px = alin === 'right' ? x + g.padX + larg - tw : alin === 'center' ? x + g.padX + (larg - tw) / 2 : x + g.padX;
      doc.roundedRect(px, y + (r.h - (fs + 4)) / 2 + 0.9, tw, fs + 4, 3).fill(fundo);
      doc.font(neg ? 'Helvetica-Bold' : 'Helvetica').fontSize(fs).fillColor(cor)
        .text(txt, px + 4, y + (r.h - (fs + 4)) / 2 + 2.0, { width: tw - 8, align: 'center', lineBreak: false, ellipsis: true });
    } else {
      doc.fillColor(cor).text(txt, x + g.padX, yy, { width: larg, align: alin, lineGap: LG, height: r.h - 1, ellipsis: true });
    }
    x += g.w[i];
  });
  doc.moveTo(M, y + r.h).lineTo(W - M, y + r.h).lineWidth(0.4).strokeColor(COR.linha).stroke();
  doc.restore();
}

function desenharTotal(o, cfg, g, y, fs) {
  const { doc, W, M } = o;
  const h = g.hTot;
  doc.save();
  doc.rect(M, y, W - 2 * M, h).fill(COR.verdeClaro);
  doc.moveTo(M, y).lineTo(W - M, y).lineWidth(1).strokeColor(COR.verde).stroke();
  let x = M;
  cfg.colunas.forEach((c, i) => {
    doc.font('Helvetica-Bold').fontSize(fs).fillColor(COR.verdeEsc)
      .text(textoCelula(cfg.total[i]), x + g.padX, y + g.padY + 0.5, { width: g.w[i] - 2 * g.padX, align: c.alinhar || 'left', lineGap: LG });
    x += g.w[i];
  });
  doc.restore();
  return y + h;
}

function desenharObs(o, cfg, y) {
  const { doc, W, M } = o;
  const usable = W - 2 * M;
  doc.font('Helvetica').fontSize(8.5);
  const h = doc.heightOfString(limpar(cfg.observacao), { width: usable - 20, lineGap: LG }) + 22;
  doc.save();
  doc.roundedRect(M, y, usable, h, 4).fill('#FFF8E1');
  doc.rect(M, y + 5, 3, h - 10).fill(COR.ambar);
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor(COR.ambar).text('OBSERVAÇÕES', M + 12, y + 7, { lineBreak: false, characterSpacing: 0.5 });
  doc.font('Helvetica').fontSize(8.5).fillColor(COR.texto).text(limpar(cfg.observacao), M + 12, y + 18, { width: usable - 20, lineGap: LG });
  doc.restore();
  return y + h + 8;
}

// ───────────────────────── planejamento: caber em 1 folha ─────────────────────────
function planejar(cfg) {
  const pref = cfg.orientacao === 'paisagem' ? ['paisagem', 'retrato']
    : cfg.orientacao === 'retrato' ? ['retrato', 'paisagem']
      : (cfg.colunas.length > 6 ? ['paisagem', 'retrato'] : ['retrato', 'paisagem']);
  const orientacoes = cfg.orientacao === 'retrato' || cfg.orientacao === 'paisagem' ? [pref[0]] : pref;
  const fsMax = cfg.fonteMax || 9.5, fsMin = cfg.fonteMin || 6.5;
  const sonda = novoDoc('retrato', 'medida').doc;
  let melhor = null;
  for (const orient of orientacoes) {
    const d = dimensoes(orient);
    const usable = d.W - 2 * 34;
    for (let fs = fsMax; fs >= fsMin - 1e-6; fs -= 0.25) {
      const g = medirTabela(sonda, cfg, usable, fs);
      const yIni = 26 + 58 + 8 + 2.4 + 10 + hFiltro(cfg) + hResumo(cfg);
      const fim = yIni + g.hTabela + 8 + hObs(sonda, cfg, usable);
      if (fim <= d.H - 40) {
        if (!melhor || fs > melhor.fs + 1e-6) melhor = { orient, fs, umaFolha: true };
        break; // maior fonte que cabe nessa orientação
      }
    }
    // a orientação preferida já serve com fonte confortável? então fica com ela
    if (melhor && melhor.orient === orient && melhor.fs >= 8 - 1e-6) break;
  }
  if (melhor) return melhor;
  // não cabe em uma folha: várias páginas, fonte confortável
  return { orient: pref[0], fs: pref[0] === 'paisagem' ? 8.25 : 8.5, umaFolha: false };
}

// ───────────────────────── API principal ─────────────────────────
/**
 * @param {object} cfg
 * @param {string} cfg.titulo        título do relatório (obrigatório)
 * @param {string} [cfg.subtitulo]
 * @param {string} [cfg.por]         quem gerou
 * @param {Array<[string,string]>} [cfg.meta]  pares extras no canto direito (ex.: ['Período','01/12 a 20/12'])
 * @param {string} [cfg.filtro]      linha de filtro aplicado, abaixo do cabeçalho
 * @param {Array<{rotulo,valor,cor?}>} [cfg.resumo]  até 5 cartões
 * @param {Array<{titulo,peso?,largura?,alinhar?,negrito?,cor?:(txt,linha)=>({cor,fundo,negrito}|null)}>} cfg.colunas
 * @param {Array<Array|{secao:string}>} cfg.linhas   célula pode ser texto ou {texto,cor,fundo,negrito}
 * @param {Array} [cfg.total]        linha de total (mesma qtde de colunas)
 * @param {string} [cfg.observacao]
 * @param {'auto'|'retrato'|'paisagem'} [cfg.orientacao='auto']
 * @returns {Promise<Buffer>}
 */
function gerarRelatorio(cfgIn) {
  const cfg = { orientacao: 'auto', ...cfgIn, linhas: cfgIn.linhas || [] };
  if (!cfg.colunas || !cfg.colunas.length) throw new Error('gerarRelatorio: informe "colunas".');
  const plano = planejar(cfg);
  const o = novoDoc(plano.orient, cfg.titulo);
  const { doc, W, H, M } = o;
  const usable = W - 2 * M;
  const fs = plano.fs;
  const g = medirTabela(doc, cfg, usable, fs);
  const yMax = H - 40;

  return new Promise((resolve, reject) => {
    const parts = [];
    doc.on('data', (c) => parts.push(c));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);
    try {
      let y = cabecalhoCompleto(o, cfg);
      if (cfg.filtro) {
        doc.font('Helvetica').fontSize(8.5).fillColor(COR.mudo)
          .text(limpar(cfg.filtro), M, y, { width: usable, lineBreak: false, ellipsis: true });
        y += 16;
      }
      if (cfg.resumo && cfg.resumo.length) y = desenharResumo(o, cfg, y);

      if (!g.linhas.length) {
        doc.font('Helvetica-Oblique').fontSize(11).fillColor(COR.mudo)
          .text('Nenhum registro encontrado para este relatório.', M, y + 20, { width: usable, align: 'center' });
      } else {
        y = desenharCabecalhoTabela(o, cfg, g, y, fs);
        let zebra = false;
        g.linhas.forEach((r, idx) => {
          if (y + r.h > yMax - (idx === g.linhas.length - 1 ? g.hTot : 0)) {
            doc.addPage();
            y = cabecalhoCompacto(o, cfg);
            y = desenharCabecalhoTabela(o, cfg, g, y, fs);
            zebra = false;
          }
          if (r.secao) zebra = false;
          desenharLinha(o, cfg, g, r, y, fs, zebra);
          if (!r.secao) zebra = !zebra;
          y += r.h;
        });
        if (cfg.total) y = desenharTotal(o, cfg, g, y, fs);
        if (cfg.observacao) {
          y += 10;
          const hh = hObs(doc, cfg, usable);
          if (y + hh > yMax) { doc.addPage(); y = cabecalhoCompacto(o, cfg); }
          y = desenharObs(o, cfg, y);
        }
      }
      // linha de assinatura, centralizada (ex.: acerto de frete)
      if (cfg.assinatura) {
        if (y + 60 > yMax) { doc.addPage(); y = cabecalhoCompacto(o, cfg); }
        y += 46;
        doc.moveTo(W / 2 - 130, y).lineTo(W / 2 + 130, y).lineWidth(0.8).strokeColor(COR.texto).stroke();
        doc.font('Helvetica').fontSize(9).fillColor(COR.texto).text(limpar(cfg.assinatura), M, y + 5, { width: usable, align: 'center', lineBreak: false });
      }
      rodape(o);
      doc.end();
    } catch (e) { reject(e); }
  });
}

// envia o PDF pronto ao chat do Telegram (usa TELEGRAM_TOKEN; responde à mensagem original se houver)
async function enviarTelegram(chat_id, buffer, nome, legenda, responderA) {
  const f = new FormData();
  f.append('chat_id', String(chat_id));
  if (legenda) f.append('caption', legenda);
  if (responderA) { f.append('reply_to_message_id', String(responderA)); f.append('allow_sending_without_reply', 'true'); }
  f.append('document', new Blob([buffer], { type: 'application/pdf' }), nome);
  const r = await (await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/sendDocument`, { method: 'POST', body: f })).json();
  if (!r.ok) throw new Error('Telegram: ' + r.description);
}

module.exports = { gerarRelatorio, nomeArquivo, agoraBR, enviarTelegram, COR, novoDoc, cabecalhoCompleto, rodape, limpar };
