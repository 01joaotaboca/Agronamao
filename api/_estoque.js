// Robô do Telegram do AppAgronaMao: áudio, texto ou foto -> confirmação -> Firestore
const admin = require('firebase-admin');
const E = process.env;
const { gerarRelatorio } = require('./_pdf'); // PDF padrão Grupo Bacabal · Aroeira
const n2 = v => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MODELO = E.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const TIPOS = ['entrada', 'saida', 'emprestimo', 'devolucao'];

const banco = () => require('./_banco')('estoque', 'SA_ESTOQUE');
async function tg(metodo, corpo) {
  const r = await fetch(`https://api.telegram.org/bot${E.TELEGRAM_TOKEN}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  return r.json();
}
const dizer = (chat_id, text, extra) => tg('sendMessage', { chat_id, text: text.slice(0, 4000), reply_to_message_id: require('./_resp').als.getStore(), allow_sending_without_reply: true, ...extra });
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const hoje = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });

function usuarios() {
  const m = {};
  String(E.TELEGRAM_USERS || '').split(',').forEach(p => {
    const [id, nome] = p.split(':');
    if (id && nome) m[id.trim()] = nome.trim();
  });
  return m;
}

// ---- princípio ativo (mesmo cadastro do app: config/principios) ----
const chave = s => norm(s).replace(/[,.\-]/g, '').replace(/[^a-z0-9+]+/g, ' ').replace(/\b24 d\b/g, '24d').trim();
const semAtivo = a => !a || chave(a).startsWith('nao se aplica');
// exatos: produtos com esse ativo (ou com esse nome); misturas: o ativo aparece junto com outro
function porAtivo(est, termo) {
  const q = chave(termo), exatos = [], misturas = [];
  if (q.length < 3) return { exatos, misturas };
  const igual = a => a === q || a.startsWith(q + ' ');
  Object.values(est.prods).forEach(p => {
    const a = semAtivo(p.ativo) ? '' : chave(p.ativo);
    if (chave(p.produto) === q || (a && !a.includes('+') && igual(a))) exatos.push(p);
    else if (a && (a === q || a.split('+').some(x => igual(x.trim())))) (a === q ? exatos : misturas).push(p);
  });
  return { exatos, misturas };
}
const linhaSaldo = p => `• ${p.produto}: ${p.saldo.toFixed(2)} ${p.unidade}`;
function textoSaldo(est, termo) {
  const { exatos, misturas } = porAtivo(est, termo);
  if (!exatos.length && !misturas.length) return '';
  const partes = [`🧪 ${termo}`];
  if (exatos.length) {
    const total = {};
    exatos.forEach(p => total[p.unidade] = (total[p.unidade] || 0) + p.saldo);
    partes.push(exatos.map(linhaSaldo).join('\n'), 'Total: ' + Object.entries(total).map(([u, v]) => `${v.toFixed(2)} ${u}`).join(' + '));
  }
  if (misturas.length) partes.push('Em mistura (não entra no total):\n' + misturas.map(p => `${linhaSaldo(p)} (${p.ativo})`).join('\n'));
  return partes.join('\n');
}
// "óleo mineral" acha quem tem todas as palavras no nome ou no princípio ativo
function porPalavras(est, termo) {
  const palavras = String(termo || '').split(/\s+/).map(norm).filter(Boolean);
  if (!palavras.length) return '';
  return Object.values(est.prods).filter(p => palavras.every(w => norm(`${p.produto} ${p.ativo || ''}`).includes(w))).map(linhaSaldo).join('\n');
}
// acha o produto do item pelo nome ou pelo princípio ativo
function acharProduto(est, i) {
  const nome = est.prods[norm(i.produto)];
  const dito = i.dito || '';
  const ditoEMarca = Object.values(est.prods).some(p => chave(p.produto) === chave(dito));
  let termo = '', lista = [];
  for (const t of [ditoEMarca ? '' : dito, nome ? '' : i.produto]) {
    const r = porAtivo(est, t);
    lista = r.exatos.length ? r.exatos : r.misturas;
    if (lista.length) { termo = t; break; }
  }
  if (!lista.length) return { p: nome };
  if (lista.length === 1) return { p: lista[0], termo };
  // na saída, se só uma marca tem saldo, é ela
  if (i.tipo === 'saida' || i.tipo === 'emprestimo') {
    const comSaldo = lista.filter(p => p.saldo > 0.001);
    if (comSaldo.length === 1) return { p: comSaldo[0], termo };
  }
  return { duvida: `Qual marca de ${termo}?\n${lista.map(linhaSaldo).join('\n')}` };
}

async function estoque(db) {
  const snap = await db.collection('movimentacoes').orderBy('timestamp', 'desc').get();
  const movs = snap.docs.map(d => d.data());
  const prods = {};
  movs.forEach(m => {
    const k = norm(m.produto);
    if (!prods[k]) prods[k] = { produto: m.produto, unidade: m.unidade, categoria: m.categoria || 'insumo', saldo: 0 };
    prods[k].saldo += (m.tipo === 'entrada' || m.tipo === 'devolucao') ? Number(m.qtd) : -Number(m.qtd);
  });
  const cad = await db.collection('config').doc('principios').get();
  const ativos = {};
  Object.values((cad.exists && cad.data()) || {}).forEach(v => { if (v && v.nome) ativos[norm(v.nome)] = v.ativo || ''; });
  // se o produto não está no cadastro, usa o ativo gravado na movimentação mais recente
  Object.entries(prods).forEach(([k, p]) => { p.ativo = k in ativos ? ativos[k] : (movs.find(m => norm(m.produto) === k && m.ativo)?.ativo || ''); });
  const recs = await receituarios(db);
  return { movs, prods, recs };
}

// nomes de lugares já gravados, para o bot não confundir no áudio ("Baixão" x "baixinho")
function lugares(movs, recs) {
  const todos = [
    ...movs.filter(m => m.tipo === 'saida' || m.tipo === 'emprestimo').flatMap(m => [m.talhao, m.fazenda, m.destino, m.responsavel, m.obs]),
    ...recs.flatMap(r => [r.fazenda, r.talhao])];
  const unicos = {};
  todos.map(t => String(t || '').trim()).filter(t => t.length >= 3 && t.length <= 30 && /[a-z]{3}/.test(norm(t))).forEach(t => unicos[norm(t)] ||= t);
  return Object.values(unicos).slice(0, 150);
}
function distancia(a, b) {
  let ant = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const at = [i];
    for (let j = 1; j <= b.length; j++) at[j] = Math.min(ant[j] + 1, at[j - 1] + 1, ant[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    ant = at;
  }
  return ant[b.length];
}
// palavras de lugares parecidas com o que foi entendido
function parecidos(alvo, lista) {
  const achados = new Set();
  lista.flatMap(l => [norm(l), ...norm(l).split(' ')]).forEach(x => {
    if (alvo.length >= 5 && x.length >= 4 && x.slice(0, 3) === alvo.slice(0, 3) && distancia(x, alvo) <= 3) achados.add(x);
  });
  // se o nome inteiro e uma palavra dele servirem, fica só a palavra
  return [...achados].filter(x => ![...achados].some(y => y !== x && x.includes(y)));
}

// ---- fazenda e talhões fixos (iguais aos do app) ----
const FAZENDA_FIXA = 'Fazenda Bacabal';
const TALHOES_FIXOS = ['Aroeira', 'Ipê', 'Sede'];
const fazendaFixa = f => !String(f || '').trim() || norm(f).includes('bacabal') ? FAZENDA_FIXA : String(f).trim();
const talhaoFixo = t => {
  const n = norm(t).replace(/^talhao\s*/, '');
  return TALHOES_FIXOS.find(x => norm(x) === n) || (t || '');
};

async function interpretar(partes, est, nome) {
  const lista = Object.values(est.prods).map(p => `${p.produto} | ativo: ${semAtivo(p.ativo) ? '-' : p.ativo} | ${p.unidade} | saldo ${p.saldo.toFixed(2)}`).join('\n');
  const ultimas = est.movs.slice(0, 40).map(m => `${m.data} ${m.tipo} ${m.qtd} ${m.unidade} ${m.produto} ${m.fazenda || ''} ${m.talhao || ''}`).join('\n');
  const regras = `Você é o assistente de estoque de uma fazenda. Hoje é ${hoje()}. Quem fala: ${nome}.
Responda só JSON: {"acao":"registrar"|"responder"|"relatorio"|"saldo"|"emprestimos"|"consumo","busca":"","filtro":{"produto":"","pessoa":"","fazenda":"","talhao":"","de":"AAAA-MM-DD","ate":"AAAA-MM-DD","pdf":false},"resposta":"","relatorio":{"tipo":"estoque|movimentacoes","produto":"","fazenda":"","de":"AAAA-MM-DD","ate":"AAAA-MM-DD","tipoMov":""},"itens":[{"tipo":"entrada|saida|emprestimo|devolucao","produto":"","dito":"","qtd":0,"unidade":"","data":"AAAA-MM-DD","fazenda":"","talhao":"","entregueP":"","recebidoP":"","lote":"","validade":"","obs":""}]}
Use "registrar" para movimentações, "relatorio" quando pedirem PDF/relatório (tipo "estoque" = saldo atual de todos os produtos; "movimentacoes" = histórico; preencha só os filtros que a pessoa pedir) e "responder" para perguntas (saldo, histórico) ou quando faltar informação.
Use o nome e a unidade exatos da lista, convertendo a quantidade para essa unidade. Se houver dúvida sobre o produto, pergunte.
Perguntas sobre empréstimos em aberto ("quem está devendo", "o que está emprestado"): acao "emprestimos", preenchendo em "filtro" só pessoa ou produto citados.
Perguntas sobre consumo, gastos ou o que foi usado/gasto/aplicado em talhão ou fazenda: acao "consumo", preenchendo em "filtro" só o que foi pedido; "pdf" true só se pedirem PDF. Sem período citado, deixe "de" e "ate" vazios. Se pedirem todo o histórico, use "de":"2000-01-01".
Registrar um empréstimo ou uma saída continua sendo "registrar".
"O que foi gasto/aplicado no <lugar>" é sempre acao "consumo": ponha o nome ou número do lugar em "filtro.talhao" (ex.: "talhão rancho" -> "rancho"; "no baixinho" -> "baixinho"), mesmo que não apareça nas últimas movimentações. NUNCA peça o nome do produto nem período.
PRINCÍPIO ATIVO: a pessoa pode falar o princípio ativo em vez da marca (ex.: "glifosato", "2,4-D"). Em "dito" copie o produto como a pessoa falou, corrigindo só a grafia para a do ativo ou da marca na lista. Se ela falou o ativo, NÃO escolha a marca e NÃO pergunte: repita o ativo em "produto", que o sistema resolve. Se a mensagem trouxer a resposta a \"Qual marca?\", use a marca respondida em \"produto\" e em \"dito\".
Pergunta de saldo ou "quanto tem de" um produto ou ativo: use acao "saldo" e ponha o nome ou ativo em "busca".
entregueP e recebidoP precisam de nome e sobrenome. Se a pessoa disser "eu", use ${nome}. Nunca invente dados.
Cada mensagem é independente: se faltar algo, peça para mandar o pedido completo.
FAZENDA: a única fazenda é "Fazenda Bacabal". Se a pessoa não disser a fazenda, use "Fazenda Bacabal" em "fazenda" e NÃO pergunte.\nTALHÕES FIXOS: Aroeira, Ipê e Sede. Se o lugar falado soar como um destes, use o nome exato em "talhao" (ex.: "ipe" -> "Ipê") e não pergunte. Em perguntas de consumo, ponha o nome exato em "filtro.talhao".\nLUGARES CONHECIDOS (se o nome falado soar como um destes, use o da lista): ${lugares(est.movs, est.recs).join('; ')}\nPRODUTOS:\n${lista}\nÚLTIMAS MOVIMENTAÇÕES:\n${ultimas}`;
  return require('./_comum').ia(regras + '\nSe a mensagem for áudio, inclua no JSON o campo "entendi" com a transcrição curta do que a pessoa disse.', partes);
}

async function baixar(file_id, mime) {
  const f = await tg('getFile', { file_id });
  const r = await fetch(`https://api.telegram.org/file/bot${E.TELEGRAM_TOKEN}/${f.result.file_path}`);
  return { inlineData: { mimeType: mime, data: Buffer.from(await r.arrayBuffer()).toString('base64') } };
}

// Mesma assinatura de antes; o desenho agora vem do _pdf.js (cabeçalho do Grupo, folha única quando couber)
function gerarPDF(titulo, sub, colunas, linhas, por) {
  const dir = /^(saldo|qtd|quantidade|total)/i;
  return gerarRelatorio({
    titulo: titulo.replace(/^AppAgronaMao\s*[-–]\s*/i, ''),
    subtitulo: sub, por,
    colunas: colunas.map(c => ({
      titulo: c.t, peso: c.w,
      alinhar: dir.test(c.t) ? 'right' : /^un\.?$/i.test(c.t) ? 'center' : 'left',
      negrito: /^produto$/i.test(c.t),
    })),
    linhas: linhas.map(l => String(l[0]) === 'TOTAL'
      ? l.map(c => ({ texto: String(c ?? ''), negrito: true, cor: '#1F4D2A' }))
      : l.map(c => String(c ?? ''))),
  });
}

async function enviarPDF(chat_id, buffer, nome, legenda) {
  const f = new FormData();
  f.append('chat_id', String(chat_id));
  f.append('caption', legenda);
  f.append('document', new Blob([buffer], { type: 'application/pdf' }), nome);
  const r = await (await fetch(`https://api.telegram.org/bot${E.TELEGRAM_TOKEN}/sendDocument`, { method: 'POST', body: f })).json();
  if (!r.ok) throw new Error('Telegram: ' + r.description);
}

async function relatorio(chat, est, f, nome) {
    const tem = (a, b) => !b || norm(a).includes(norm(b));
  let pdf, arq;
  if (f.tipo === 'movimentacoes') {
    const { exatos, misturas } = porAtivo(est, f.produto);
    const doAtivo = new Set([...exatos, ...misturas].map(p => norm(p.produto)));
    const movs = est.movs.filter(m => (tem(m.produto, f.produto) || doAtivo.has(norm(m.produto))) && tem(m.fazenda, f.fazenda) && (!f.tipoMov || m.tipo === f.tipoMov)
      && (!f.de || m.data >= f.de) && (!f.ate || m.data <= f.ate)).slice(0, 2000);
    if (!movs.length) return dizer(chat, 'Não achei movimentações com esse filtro.');
    const cols = [{ t: 'Data', w: 55 }, { t: 'Tipo', w: 55 }, { t: 'Produto', w: 150 }, { t: 'Qtd', w: 60 }, { t: 'Fazenda/Talhão', w: 93 }, { t: 'Entregou → Recebeu', w: 110 }];
    const linhas = movs.map(m => [dataBR(m.data), m.tipo, m.produto, `${n2(m.qtd)} ${m.unidade}`, `${m.fazenda || ''} ${m.talhao || ''}`.trim(), `${m.entregueP || ''} → ${m.recebidoP || ''}`]);
    pdf = await gerarPDF('Movimentações', `${movs.length} registros`, cols, linhas, nome);
    arq = `movimentacoes_${hoje()}.pdf`;
  } else {
    const { exatos, misturas } = porAtivo(est, f.produto);
    const prods = Object.values(est.prods).filter(p => tem(p.produto, f.produto) || exatos.includes(p) || misturas.includes(p)).sort((a, b) => a.produto.localeCompare(b.produto, 'pt'));
    if (!prods.length) return dizer(chat, 'Não achei produtos com esse filtro.');
    const cols = [{ t: 'Produto', w: 153 }, { t: 'Princípio ativo', w: 150 }, { t: 'Categoria', w: 70 }, { t: 'Saldo', w: 90 }, { t: 'Un.', w: 60 }];
    const linhas = prods.map(p => [p.produto, semAtivo(p.ativo) ? '-' : p.ativo, p.categoria, n2(p.saldo), p.unidade]);
    pdf = await gerarPDF('Estoque atual', `Saldo por produto · ${prods.length} produtos`, cols, linhas, nome);
    arq = `estoque_${hoje()}.pdf`;
  }
  return enviarPDF(chat, pdf, arq, '📄 Relatório pronto.');
}

// ---- empréstimos pendentes (mesma conta do app) ----
function pendentes(movs) {
  const porProd = {};
  [...movs].reverse().forEach(m => { // do mais antigo para o mais novo
    if ((m.tipo === 'emprestimo' || m.tipo === 'devolucao') && m.produto) (porProd[norm(m.produto)] ||= []).push(m);
  });
  const res = [];
  Object.values(porProd).forEach(lista => {
    const loans = [];
    lista.forEach(m => {
      if (m.tipo === 'emprestimo') return loans.push({ m, resta: Number(m.qtd), pessoa: norm(m.recebidoP || m.responsavel) });
      let q = Number(m.qtd); const pd = norm(m.entregueP || m.responsavel);
      loans.forEach(l => {
        if (q <= 0 || l.resta <= 0 || (pd && !(l.pessoa && (l.pessoa.includes(pd) || pd.includes(l.pessoa))))) return;
        const x = Math.min(q, l.resta); l.resta -= x; q -= x;
      });
    });
    res.push(...loans.filter(l => l.resta > 0.0001));
  });
  return res.sort((a, b) => String(a.m.data).localeCompare(String(b.m.data)));
}
const dataBR = d => String(d || '—').split('-').reverse().join('/');
function filtroProduto(est, termo) {
  if (!termo) return () => true;
  const { exatos, misturas } = porAtivo(est, termo);
  const nomes = new Set([...exatos, ...misturas].map(p => norm(p.produto)));
  return n => nomes.has(norm(n)) || norm(n).includes(norm(termo));
}
function textoEmprestimos(est, f) {
  const doProduto = filtroProduto(est, f.produto);
  const lista = pendentes(est.movs).filter(({ m }) => doProduto(m.produto)
    && (!f.pessoa || norm(`${m.recebidoP || m.responsavel || ''} ${m.destino || ''} ${m.fazenda || ''}`).includes(norm(f.pessoa))));
  if (!lista.length) return '✅ Nenhum empréstimo pendente' + (f.pessoa || f.produto ? ' com esse filtro.' : '.');
  return `🤝 Empréstimos pendentes (${lista.length})\n\n` + lista.map(({ m, resta }) => {
    const dias = Math.max(0, Math.round((Date.parse(hoje()) - Date.parse(m.data)) / 864e5)) || 0;
    return `• ${m.produto}: ${resta.toFixed(2)} ${m.unidade}\n  Com: ${m.recebidoP || m.responsavel || '—'}${m.destino ? ' · Destino: ' + m.destino : ''}\n  Desde ${dataBR(m.data)} (${dias} dias)`;
  }).join('\n\n');
}

// ---- consumo por talhão: só saídas (empréstimos não entram) ----
async function consumo(chat, est, f, nome) {
  const data = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') ? d : '';
    // sempre o histórico inteiro; só filtra data se a pessoa pedir um período
  const de = data(f.de) || '2000-01-01', ate = data(f.ate) || hoje();
  const tudo = de === '2000-01-01';
  const limpa = t => norm(t).replace(/^talhao\s*/, '').replace(/^0+(?=\d)/, '');
  const doProduto = filtroProduto(est, f.produto);
  // o nome do lugar pode estar no talhão, na fazenda, em "Destino / Uso" ou na observação
  const semPalavra = t => limpa(t).replace(/^(do|da|de)\s+/, '');
  const alvo = semPalavra(f.talhao);
  const noLugar = (...campos) => !alvo || (/^\d+[a-z]?$/.test(alvo)
    ? campos.some(c => limpa(c) === alvo || new RegExp(`talhao\\s*0*${alvo}(?![0-9a-z])`).test(norm(c)))
    : campos.some(c => norm(c).includes(alvo)));
  const g = {};
  const saidas = est.movs.filter(m => m.tipo === 'saida' && m.data >= de && m.data <= ate && doProduto(m.produto)
    && (!f.fazenda || norm(m.fazenda).includes(norm(f.fazenda))) && noLugar(m.talhao, m.fazenda, m.responsavel, m.destino, m.obs));
  saidas.forEach(m => {
      const k = [m.fazenda || '—', m.talhao || '—', m.produto, m.unidade].join('||');
      g[k] = (g[k] || 0) + Number(m.qtd);
    });
  const linhas = Object.entries(g).map(([k, v]) => [...k.split('||'), v])
    .sort((a, b) => a[0].localeCompare(b[0], 'pt') || a[1].localeCompare(b[1], 'pt', { numeric: true }) || a[2].localeCompare(b[2], 'pt'));
  const periodo = tudo ? `todo o histórico até ${dataBR(ate)}` : `${dataBR(de)} a ${dataBR(ate)}`;
  const recs = f.talhao || f.fazenda ? est.recs.filter(r => r.iso >= de && r.iso <= ate
    && (!f.fazenda || norm(r.fazenda).includes(norm(f.fazenda))) && noLugar(r.fazenda, r.talhao, r.obs)
    && (!f.produto || (r.produtos || []).some(p => doProduto(p.nome)))) : [];
  if (!linhas.length && !recs.length && alvo && !f.corrigido) {
    const op = parecidos(alvo, lugares(est.movs, est.recs));
    if (op.length === 1) {
      await dizer(chat, `🔎 Não há registro de "${f.talhao}". Mostrando "${op[0]}".`);
      return consumo(chat, est, { ...f, talhao: op[0], corrigido: true }, nome);
    }
    if (op.length) return dizer(chat, `Não há registro de "${f.talhao}". Qual destes? ${op.join(', ')}`);
  }
  if (!linhas.length && !recs.length) return dizer(chat, `Não achei saída nem receituário de "${f.talhao || f.fazenda || f.produto || 'esse filtro'}" (${periodo}).`);
  if (f.talhao || f.fazenda) return detalheTalhao(chat, saidas, linhas, recs, doProduto, periodo, f.pdf, nome);
  let texto = `📊 Consumo por talhão\n${periodo}`, grupo = '';
  linhas.forEach(([faz, tal, prod, un, v]) => {
    if (grupo !== faz + '|' + tal) { grupo = faz + '|' + tal; texto += `\n\n📍 ${faz} · Talhão ${tal}`; }
    texto += `\n• ${prod}: ${v.toFixed(2)} ${un}`;
  });
  if (!f.pdf && texto.length <= 3800) return dizer(chat, texto);
  const cols = [{ t: 'Fazenda', w: 120 }, { t: 'Talhão', w: 80 }, { t: 'Produto', w: 213 }, { t: 'Total usado', w: 110 }];
  const pdf = await gerarPDF('Consumo por talhão', `${periodo} · somente saídas`, cols,
    linhas.map(([faz, tal, prod, un, v]) => [faz, tal, prod, `${n2(v)} ${un}`]), nome);
  return enviarPDF(chat, pdf, `consumo_por_talhao_${hoje()}.pdf`, '📄 Consumo por talhão.');
}

async function receituarios(db) {
  const snap = await db.collection('receituarios').get();
  return snap.docs.map(d => {
    const r = d.data(), m = String(r.data || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
    return { ...r, iso: m ? `${m[3]}-${m[2]}-${m[1]}` : new Date(Number(r.id || d.id) || 0).toISOString().slice(0, 10) };
  }).sort((a, b) => a.iso.localeCompare(b.iso));
}

// um talhão: cada aplicação (saída) por data e depois o total por produto
async function detalheTalhao(chat, saidas, totais, recs, doProduto, periodo, querPdf, nome) {
  const local = m => `${m.fazenda || '—'}||${m.talhao || '—'}`;
  const ordem = [...saidas].sort((a, b) => String(a.data).localeCompare(String(b.data)));
  let texto = `📊 Gastos do talhão\n${periodo}`;
  const linhasPdf = [];
  [...new Set(totais.map(([faz, tal]) => `${faz}||${tal}`))].forEach(k => {
    const [faz, tal] = k.split('||');
    texto += `\n\n📍 ${faz} · Talhão ${tal}`;
    let dia = '';
    ordem.filter(m => local(m) === k).forEach(m => {
      if (dia !== m.data) { dia = m.data; texto += `\n\n🗓️ ${dataBR(dia)}`; }
      texto += `\n• ${m.produto}: ${Number(m.qtd).toFixed(2)} ${m.unidade}`;
      linhasPdf.push([dataBR(m.data), `${faz} / ${tal}`, m.produto, `${n2(m.qtd)} ${m.unidade}`]);
    });
    texto += '\n\n➕ Total por produto';
    totais.filter(x => `${x[0]}||${x[1]}` === k).forEach(([, , prod, un, v]) => {
      texto += `\n• ${prod}: ${v.toFixed(2)} ${un}`;
      linhasPdf.push(['TOTAL', `${faz} / ${tal}`, prod, `${n2(v)} ${un}`]);
    });
  });
  if (!totais.length) texto += '\n\nSem saída de estoque registrada.';
  if (recs.length) {
    texto += '\n\n📋 Receituários (recomendação, não baixa estoque)';
    recs.forEach(r => {
      const area = parseFloat(String(r.area || '').replace(',', '.')) || 0;
      texto += `\n\n🗓️ ${dataBR(r.iso)} · ${r.fazenda || '—'}${area ? ` · ${area} ha` : ''}`;
      (r.produtos || []).filter(p => doProduto(p.nome)).forEach(p => {
        const total = area ? `${(p.dose * area).toFixed(2)} ${String(p.unidade).replace('/ha', '')}` : '';
        texto += `\n• ${p.nome}: ${p.dose} ${p.unidade}${total ? ` = ${total}` : ''}`;
        linhasPdf.push([dataBR(r.iso), `RECEIT. ${r.fazenda || '—'}`, p.nome, total || `${p.dose} ${p.unidade}`]);
      });
    });
  }
  if (!querPdf && texto.length <= 3800) return dizer(chat, texto);
  const cols = [{ t: 'Data', w: 70 }, { t: 'Fazenda/Talhão', w: 140 }, { t: 'Produto', w: 213 }, { t: 'Quantidade', w: 100 }];
  const pdf = await gerarPDF('Gastos do talhão', `${periodo} · somente saídas`, cols, linhasPdf, nome);
  return enviarPDF(chat, pdf, `gastos_talhao_${hoje()}.pdf`, '📄 Gastos do talhão.');
}

async function mensagem(msg, nome) {
  const chat = msg.chat.id, uid = String(msg.from.id);
  if (msg.text === '/start') return dizer(chat, `Olá, ${nome}! Mande áudio, texto ou foto de nota.\nEx: "Saída de 20 litros de glifosato, talhão Ipê, entreguei eu, recebeu José Silva" (a fazenda é sempre a Fazenda Bacabal).`);
  const partes = [];
  const audio = msg.voice || msg.audio;
  if (audio) partes.push(await baixar(audio.file_id, audio.mime_type || 'audio/ogg'));
  if (msg.photo) partes.push(await baixar(msg.photo[msg.photo.length - 1].file_id, 'image/jpeg'));
  if (msg.document?.mime_type === 'application/pdf') partes.push(await baixar(msg.document.file_id, 'application/pdf'));
  const texto = msg.text || msg.caption;
  if (texto) partes.push({ text: texto });
  if (!partes.length) return dizer(chat, 'Mande áudio, texto, foto ou PDF.');

  const db = banco(), est = await estoque(db);
  const r = await interpretar(partes, est, nome);
  { const e = require('./_comum').entendi(r, partes); if (e) await dizer(chat, e); }
  if (r.acao === 'saldo') {
    const marca = est.prods[norm(r.busca)];
    // marca específica: mostra só ela; ativo: soma todas as marcas
    const t = marca && (semAtivo(marca.ativo) || chave(marca.ativo) !== chave(r.busca))
      ? `${linhaSaldo(marca)}${semAtivo(marca.ativo) ? '' : `\n🧪 ${marca.ativo}`}` : textoSaldo(est, r.busca) || porPalavras(est, r.busca);
    return dizer(chat, t || r.resposta || `Não achei "${r.busca}" no estoque, nem como produto nem como princípio ativo.`);
  }
  if (r.acao === 'emprestimos') return dizer(chat, textoEmprestimos(est, r.filtro || {}));
  if (r.acao === 'consumo') return consumo(chat, est, r.filtro || {}, nome);
  if (r.acao === 'relatorio') return relatorio(chat, est, r.relatorio || {}, nome);
  if (r.acao !== 'registrar' || !r.itens?.length) return dizer(chat, r.resposta || 'Não entendi. Pode repetir?');

  const erros = [], avisos = [], saldos = {};
  const duvidas = [];
  const itens = r.itens.map(i => {
    const achado = acharProduto(est, i), p = achado.p;
    if (achado.duvida) { duvidas.push(achado.duvida); return null; }
    if (p && achado.termo) avisos.push(`🧪 "${achado.termo}" → ${p.produto}. Confira a marca.`);
    const qtd = Number(i.qtd);
    if (!TIPOS.includes(i.tipo) || !i.produto || !(qtd > 0)) erros.push('Tipo, produto ou quantidade não entendidos.');
    if (!p && i.tipo !== 'entrada') erros.push(`Produto não cadastrado: ${i.produto}`);
    if (p && i.unidade && norm(i.unidade) !== norm(p.unidade)) erros.push(`${p.produto} é controlado em ${p.unidade}.`);
    if (!/\S+\s+\S+/.test(i.entregueP || '') || !/\S+\s+\S+/.test(i.recebidoP || '')) erros.push('Diga nome e sobrenome de quem ENTREGOU e de quem RECEBEU.');
    if (p) {
      const k = norm(p.produto);
      saldos[k] = (saldos[k] ?? p.saldo) + ((i.tipo === 'entrada' || i.tipo === 'devolucao') ? qtd : -qtd);
      if (saldos[k] < 0) avisos.push(`⚠️ ${p.produto} ficará negativo (${saldos[k].toFixed(2)}).`);
    }
    return { tipo: i.tipo, produto: p ? p.produto : i.produto, qtd, unidade: p ? p.unidade : (i.unidade || 'L'),
      data: i.data || hoje(), fazenda: fazendaFixa(i.fazenda), talhao: talhaoFixo(i.talhao), entregueP: i.entregueP || '', recebidoP: i.recebidoP || '',
      lote: i.lote || '', validade: i.validade || '', obs: i.obs || '', categoria: p ? p.categoria : 'insumo', ativo: p ? p.ativo : '', responsavel: nome };
  });
  if (duvidas.length) return dizer(chat, [...new Set(duvidas)].join('\n\n') + (msg.voice || msg.audio ? '\n\nMande o pedido de novo dizendo a marca.' : '\n\nResponda com o nome da marca.'));
  if (erros.length) return dizer(chat, [...new Set(erros)].join('\n') + '\n\nMande o pedido completo novamente.');

  const ref = await db.collection('telegram_pendentes').add({ uid, itens, criado: Date.now() });
  const resumo = itens.map(i => `${i.tipo.toUpperCase()}: ${i.qtd} ${i.unidade} de ${i.produto}\n${i.data} ${i.fazenda} ${i.talhao}\nEntregou: ${i.entregueP}\nRecebeu: ${i.recebidoP}`).join('\n\n');
  return dizer(chat, [resumo, ...avisos, 'Confirma?'].join('\n\n'), { reply_markup: { inline_keyboard: [[
    { text: '✅ Confirmar', callback_data: 'ok:' + ref.id + ':e' }, { text: '❌ Cancelar', callback_data: 'no:' + ref.id + ':e' }]] } });
}

async function botao(cb, nome) {
  const [op, id] = cb.data.split(':');
  const db = banco(), ref = db.collection('telegram_pendentes').doc(id);
  const feito = await db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists || d.data().uid !== String(cb.from.id)) return false;
    if (op === 'ok') d.data().itens.forEach((i, n) => t.set(db.collection('movimentacoes').doc(`tg_${id}_${n}`), {
      ...i, usuario: nome, usuarioEmail: '', deviceId: 'telegram', deviceModelo: 'Telegram', deviceResolucao: '',
      dataHora: new Date().toLocaleString('pt-BR', { timeZone: 'America/Fortaleza' }),
      timestamp: admin.firestore.FieldValue.serverTimestamp() }));
    t.delete(ref);
    return true;
  });
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  await tg('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id });
  return dizer(cb.message.chat.id, !feito ? 'Esse pedido já foi tratado.' : op === 'ok' ? '✅ Registrado no app.' : 'Cancelado.');
}

module.exports = { mensagem, botao };
