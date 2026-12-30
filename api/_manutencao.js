// Robô do Telegram da Manutenção Bacabal: áudio, texto ou foto -> confirmação -> Firestore
const admin = require('firebase-admin');
const E = process.env;
const MODELO = E.GEMINI_MODEL || 'gemini-3.5-flash-lite';

const banco = () => require('./_banco')('manutencao', 'SA_MANUTENCAO');
async function tg(metodo, corpo) {
  const r = await fetch(`https://api.telegram.org/bot${E.TELEGRAM_TOKEN}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  return r.json();
}
const dizer = (chat_id, text, extra) => tg('sendMessage', { chat_id, text: String(text).slice(0, 4000), reply_to_message_id: require('./_resp').als.getStore(), allow_sending_without_reply: true, ...extra });
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const hoje = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });
const num = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const fmt = n => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const brl = n => Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

function usuarios() {
  const m = {};
  String(E.TELEGRAM_USERS || '').split(',').forEach(p => {
    const [id, nome] = p.split(':');
    if (id && nome) m[id.trim()] = nome.trim();
  });
  return m;
}

// unidade da máquina, igual ao app: horas (padrão) ou km
const un = m => m && m.unidade === 'km' ? ' km' : 'h';

// mesma regra do app: vence quando faltam 0h; alerta quando faltam <= alerta
const semPrazo = m => m.semPrazo || !(Number(m.intervalo) > 0);
function getStatus(m, horimAtual) {
  if (semPrazo(m)) return 'ok';
  const resta = (m.ultimo || 0) + m.intervalo - horimAtual;
  if (resta <= 0) return 'over';
  if (resta <= (m.alerta || 10)) return 'alert';
  return 'ok';
}

async function carregar(db) {
  const [mq, mt, pc, es, hs] = await Promise.all([
    db.collection('maquinas').get(),
    db.collection('manutencoes').get(),
    db.collection('estoquePecas').get(),
    db.collection('estoqueCombustivel').doc('estoque').get(),
    db.collection('historico').orderBy('data', 'desc').limit(15).get()]);
  const lista = s => s.docs.map(d => ({ id: d.id, ...d.data() }));
  return { maquinas: lista(mq), manuts: lista(mt), pecas: lista(pc),
    litros: es.exists ? Number(es.data().litros) || 0 : 0, hist: hs.docs.map(d => d.data()) };
}

// "frota 1", "frota um", "frota nº 01" -> "1" (número da frota = campo patrim da máquina)
const NUMEROS = ['zero','um','dois','tres','quatro','cinco','seis','sete','oito','nove','dez','onze','doze','treze','quatorze','quinze','dezesseis','dezessete','dezoito','dezenove','vinte'];
const limpaFrota = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/frota|numero|n[º°o]\.?(?=\s*\d)|[^a-z0-9 ]/g, ' ').trim().split(/\s+/)
  .map(p => NUMEROS.includes(p) ? String(NUMEROS.indexOf(p)) : p).join('').replace(/^0+(?=\d)/, '');
function frotaNoTexto(texto) {
  const m = String(texto || '').match(/frota\s*(?:n[uú]mero\s*|n[º°o]\.?\s*)?([\p{L}\d-]+)/iu);
  return m ? limpaFrota(m[1]) : '';
}
const daFrota = (maquinas, n) => n ? maquinas.filter(x => x.patrim && limpaFrota(x.patrim) === n) : [];

// acha por nome exato (ou patrimônio); se não achar, tenta por parte do nome
function achar(lista, texto, chave = 'nome') {
  const t = norm(texto);
  if (!t) return [];
  if (chave === 'nome' && /frota/i.test(texto)) { const f = daFrota(lista, frotaNoTexto(texto)); if (f.length) return f; }
  const ex = lista.filter(x => norm(x[chave]) === t || (x.patrim && norm(x.patrim) === t));
  if (ex.length || t.length < 3) return ex;
  return lista.filter(x => { const n = norm(x[chave]); return n && (n.includes(t) || t.includes(n)); });
}

const compacto = s => norm(s).replace(/[^a-z0-9]/g, '');
function maqPorTexto(maquinas, texto) {
  const t = compacto(texto);
  if (t.length < 2) return [];
  return maquinas.filter(m => [m.nome, m.modelo, m.patrim].some(v => { const c = compacto(v); return c && (c.includes(t) || t.includes(c)); }));
}

function tiposDe(txt) {
  const out = new Set();
  norm(txt).split(/[^a-z0-9]+/).filter(Boolean).forEach(x => {
    if (/^(pa|pas|carregadeiras?)$/.test(x)) out.add('carregadeira');
    else if (/^esteiras?$/.test(x)) out.add('esteira');
    else if (/^retroescavadeiras?$/.test(x)) out.add('retroescavadeira');
    else if (/^escavadeiras?$/.test(x)) out.add('escavadeira');
    else if (/^(colheitadeiras?|colhedoras?)$/.test(x)) out.add('colhedora');
    else if (/^(pulverizador|pulverizadores)$/.test(x)) out.add('pulverizador');
    else if (/^plantadeiras?$/.test(x)) out.add('plantadeira');
    else if (/^(caminhao|caminhoes)$/.test(x)) out.add('caminhao');
    else if (/^(motoniveladoras?|patrol)$/.test(x)) out.add('motoniveladora');
    else if (/^empilhadeiras?$/.test(x)) out.add('empilhadeira');
    else if (/^rolos?$/.test(x)) out.add('rolo');
  });
  return out;
}
function modelosDe(textos) {
  const set = new Set();
  textos.forEach(tx => {
    norm(tx).split(/[^a-z0-9]+/).forEach(w => { if (w.length >= 3 && /\d/.test(w)) set.add(w); });
    const c = compacto(tx);
    if (c.length >= 3 && c.length <= 12 && /\d/.test(c)) set.add(c);
  });
  return Array.from(set);
}
// a peça traz no texto "Máquinas: ..."; vale se aparece o modelo da máquina ou o tipo dela (pá carregadeira, esteira...)
function serveNoTexto(p, m) {
  const mk = String(p.categoria || '').match(/m[aá]quinas?\s*:\s*([\s\S]*)$/i);
  if (!mk) return false;
  const lista = mk[1];
  const cl = compacto(lista);
  if (modelosDe([m.nome, m.modelo]).some(x => cl.includes(x))) return true;
  const tp = tiposDe(lista);
  return Array.from(tiposDe([m.nome, m.tipo, m.modelo].join(' '))).some(k => tp.has(k));
}

// máquinas citadas pelo número do nome/modelo numa pergunta de horímetro (qualquer outro número = não é só consulta)
function consultaHorim(texto, maquinas) {
  if (!/hor[ií]metro/i.test(texto) || /revis|troc|manuten|falta|abastec|pe[cç]a|filtro|relat/i.test(texto)) return [];
  const numeros = t => String(t || '').match(/\d+(?:[.,]\d+)*/g) || [];
  const ditos = numeros(texto);
  const achadas = maquinas.filter(m => numeros(`${m.nome} ${m.modelo || ''}`).some(n => ditos.includes(n)));
  const conhecidos = achadas.flatMap(m => numeros(`${m.nome} ${m.modelo || ''}`));
  return ditos.every(n => conhecidos.includes(n)) ? achadas : [];
}

async function interpretar(partes, ctx, nome) {
  const maqs = ctx.maquinas.map(m => `${m.nome} | pat ${m.patrim || '-'} | ${m.fazenda || ''} | ${m.horim || 0}${un(m)}${[m.marca, m.modelo, m.ano].filter(Boolean).length ? ' | modelo ' + [m.marca, m.modelo, m.ano].filter(Boolean).join(' ') : ''}`).join('\n');
  const r1 = n => Math.round(Number(n) * 10) / 10;
  const cont = {};
  ctx.manuts.forEach(t => { const k = t.maqId + '|' + norm(t.desc); cont[k] = (cont[k] || 0) + 1; });
  const manuts = ctx.manuts.map(t => {
    const m = ctx.maquinas.find(x => x.id === t.maqId);
    if (!m) return '';
    const atual = r1(m.horim || 0);
    const dup = cont[t.maqId + '|' + norm(t.desc)] > 1 ? ' | ⚠️ CADASTRO DUPLICADO' : '';
    if (semPrazo(t)) return `${m.nome} (atual ${atual}${un(m)}): ${t.desc} | conforme necessário (sem próxima) | ${t.ultimo != null ? 'último ' + r1(t.ultimo) + un(m) : 'sem registro de último'}${dup}`;
    const prox = r1((t.ultimo || 0) + t.intervalo), resta = r1(prox - atual);
    const falta = resta <= 0 ? `ATRASADA ${-resta}${un(m)}` : `faltam ${resta}${un(m)}`;
    return `${m.nome} (atual ${atual}${un(m)}): ${t.desc} | a cada ${t.intervalo}${un(m)} | último ${r1(t.ultimo || 0)}${un(m)} | próxima ${prox}${un(m)} | ${falta} | ${{ over: 'vencida', alert: 'atenção', ok: 'em dia' }[getStatus(t, m.horim || 0)]}${dup}`;
  }).filter(Boolean).join('\n');
  const nomeMaq = id => (ctx.maquinas.find(m => m.id === id) || {}).nome;
  const pecas = ctx.pecas.map(p => {
    const serve = (p.maquinas || []).map(nomeMaq).filter(Boolean).join(', ');
    const provavel = ctx.maquinas.filter(m => !(p.maquinas || []).includes(m.id) && serveNoTexto(p, m)).map(m => m.nome).join(', ');
    const tipo = String(p.categoria || '').split(/m[aá]quinas?\s*:/i)[0].replace(p.nome || '', '').trim().slice(0, 40);
    return `${p.nome} | fazenda ${p.fazenda || '-'} | ${p.quantidade} ${p.unidade} | mín ${p.estoqueMinimo || 0}${tipo ? ' | ' + tipo : ''} | serve em (confirmado): ${serve || 'nenhuma vinculada'} | provável pelo texto: ${provavel || '-'}`;
  }).join('\n');
  const hist = ctx.hist.map(h => `${String(h.data).slice(0, 10)} ${h.maqNome} ${h.manutDesc} ${h.horim}${un(ctx.maquinas.find(x => x.nome === h.maqNome))} ${h.resp || ''}`).join('\n');
  const regras = `Você é o assistente de manutenção de máquinas de uma fazenda. Hoje é ${hoje()}. Quem fala: ${nome}.
Responda só JSON: {"acao":"registrar"|"responder"|"relatorio","relatorio":{"tipo":"manutencoes|pecas","maquina":"","fazenda":""},"resposta":"","itens":[{"tipo":"horimetro|abastecimento|peca|manutencao","maquina":"","horim":0,"litros":0,"preco":0,"movimento":"entrada|saida","peca":"","fazenda":"","qtd":0,"motivo":"","manutencao":"","pecas":[{"peca":"","fazenda":"","qtd":0}],"obs":""}]}
Tipos: "horimetro" = atualizar horas da máquina (maquina, horim). "abastecimento" = diesel colocado na máquina (maquina, litros, horim obrigatório, preco opcional por litro, obs). "peca" = entrada ou saída de peça do estoque (movimento, peca, fazenda se houver duas iguais, qtd, motivo). "manutencao" = serviço feito numa máquina (maquina, manutencao exatamente como está na lista daquela máquina, horim, pecas usadas opcionais, obs).
Use "relatorio" quando pedirem PDF ou relatório (tipo "manutencoes" = situação das manutenções de todas as máquinas, ou só da máquina/fazenda citada; "pecas" = estoque de peças). Use "registrar" para lançamentos e "responder" para perguntas (horas, próximas manutenções, estoque de peças, combustível, histórico) ou quando faltar informação.
Cada máquina é controlada por horas (h) ou por km, conforme a lista: use a unidade dela nas respostas. O campo \"horim\" recebe o número nos dois casos (hodômetro nas de km).\nUse os nomes exatos das listas. Se o áudio ou foto mostrar o horímetro, use o valor lido. Nunca invente números: se faltar horímetro ou quantidade, pergunte.
Quando disserem 'frota N', é a máquina com 'pat N' na lista (ex.: frota um = pat 1); use o nome dela. Cada mensagem é independente: se faltar algo, peça para mandar o pedido completo.\nAo responder sobre manutenções de uma máquina: diga o horímetro atual e, para cada item, último, próxima e quanto falta (ou atraso). Itens "conforme necessário" não têm próxima: não escreva próxima nem traços; Cada manutenção com prazo tem UMA próxima; se aparecer CADASTRO DUPLICADO, avise que está repetida e peça para apagar uma no app, sem somar nem misturar os valores. Ao responder sobre peças ou filtros de uma máquina (ex.: filtros do BH 185i ou da pá carregadeira): primeiro liste as peças cuja linha tem essa máquina em "serve em (confirmado)"; depois liste, separadas e marcadas como "pelo texto da peça, ainda não confirmado", as que têm essa máquina em "provável pelo texto" (BH 185i e BH185i são a mesma máquina). Sempre com a quantidade em estoque. Só diga que não há peça se as duas listas estiverem vazias; nesse caso peça para vincular em Peças > Vincular vários filtros a uma máquina, sem listar todos os filtros do estoque. Nunca invente compatibilidade. No fim, diga que o ADM pode confirmar os vínculos no app.
MÁQUINAS:\n${maqs}\nMANUTENÇÕES:\n${manuts}\nPEÇAS:\n${pecas}\nCOMBUSTÍVEL EM ESTOQUE: ${fmt(ctx.litros)} L\nÚLTIMOS REGISTROS:\n${hist}`;
  return require('./_comum').ia(regras + '\nSe a mensagem for áudio, inclua no JSON o campo "entendi" com a transcrição curta do que a pessoa disse.', partes);
}

async function baixar(file_id, mime) {
  const f = await tg('getFile', { file_id });
  const r = await fetch(`https://api.telegram.org/file/bot${E.TELEGRAM_TOKEN}/${f.result.file_path}`);
  return { inlineData: { mimeType: mime, data: Buffer.from(await r.arrayBuffer()).toString('base64') } };
}

// valida o que a IA entendeu e prepara os itens (com ids) para confirmar
function montar(itensIA, ctx) {
  const erros = [], avisos = [], itens = [], linhas = [];
  const maqUnica = nome => {
    const r = achar(ctx.maquinas, nome);
    if (r.length === 1) return r[0];
    erros.push(r.length ? `Mais de uma máquina parecida com "${nome}". Diga o nome completo.` : `Máquina não encontrada: ${nome || '(sem nome)'}`);
    return null;
  };
  const jump = (m, h) => { if (m.unidade !== 'km' && h - (m.horim || 0) > 10) avisos.push(`⚠️ ${m.nome}: o horímetro vai de ${fmt(m.horim || 0)}h para ${fmt(h)}h (salto de ${fmt(h - (m.horim || 0))}h). Confirma que ${fmt(h)}h está certo?`); };
  const peca = (nome, faz) => {
    let r = achar(ctx.pecas, nome);
    if (r.length > 1 && faz) { const f = r.filter(p => norm(p.fazenda) === norm(faz)); if (f.length) r = f; }
    if (r.length === 1) return r[0];
    erros.push(r.length ? `Mais de uma peça "${nome}". Diga também a fazenda.` : `Peça não cadastrada: ${nome || '(sem nome)'}`);
    return null;
  };

  for (const i of itensIA) {
    if (i.tipo === 'horimetro') {
      const m = maqUnica(i.maquina), h = num(i.horim);
      if (!m) continue;
      if (!(h >= 0)) { erros.push(`${m.nome}: horímetro não entendido.`); continue; }
      if (h < (m.horim || 0)) { erros.push(`${m.nome}: ${fmt(h)}${un(m)} é menor que o atual (${fmt(m.horim || 0)}${un(m)}). Retroativo só o ADM faz no app.`); continue; }
      jump(m, h);
      itens.push({ tipo: 'horimetro', maqId: m.id, maqNome: m.nome, horim: h });
      linhas.push(`⏱ ${m.unidade === 'km' ? 'KM' : 'HORÍMETRO'} — ${m.nome}\n${fmt(m.horim || 0)}${un(m)} → ${fmt(h)}${un(m)}`);
    } else if (i.tipo === 'abastecimento') {
      const m = maqUnica(i.maquina), l = num(i.litros), h = num(i.horim), p = num(i.preco);
      if (!m) continue;
      if (!(l > 0)) { erros.push(`${m.nome}: litros não entendidos.`); continue; }
      if (!(h >= 0)) { erros.push(`${m.nome}: informe ${m.unidade === 'km' ? 'o km' : 'o horímetro'} do abastecimento.`); continue; }
      if (l > ctx.litros) avisos.push(`⚠️ Estoque de combustível (${fmt(ctx.litros)} L) é menor que ${fmt(l)} L. Ficará negativo.`);
      if (h < (m.horim || 0)) avisos.push(`⚠️ ${m.nome}: valor menor que o atual (${fmt(m.horim || 0)}${un(m)}). O valor da máquina não será alterado.`);
      else jump(m, h);
      itens.push({ tipo: 'abastecimento', maqId: m.id, maqNome: m.nome, maqPatrim: m.patrim || '', horim: h, litros: l,
        preco: p > 0 ? p : null, obs: i.obs || '' });
      linhas.push(`⛽ ABASTECIMENTO — ${m.nome}\n${fmt(l)} L · ${m.unidade === 'km' ? 'km' : 'horímetro'} ${fmt(h)}${un(m)}${p > 0 ? ` · ${brl(l * p)}` : ''}`);
    } else if (i.tipo === 'peca') {
      const pc = peca(i.peca, i.fazenda), q = num(i.qtd);
      if (!pc) continue;
      if (!['entrada', 'saida'].includes(i.movimento) || !(q > 0)) { erros.push(`${pc.nome}: movimento ou quantidade não entendidos.`); continue; }
      const novo = (pc.quantidade || 0) + (i.movimento === 'entrada' ? q : -q);
      if (novo < 0) avisos.push(`⚠️ ${pc.nome} ficará negativo (${fmt(novo)}).`);
      itens.push({ tipo: 'peca', pecaId: pc.id, pecaNome: pc.nome, fazenda: pc.fazenda || '', unidade: pc.unidade || '',
        movimento: i.movimento, qtd: q, motivo: i.motivo || '' });
      linhas.push(`🔩 ${i.movimento === 'entrada' ? 'ENTRADA' : 'SAÍDA'} DE PEÇA\n${fmt(q)} ${pc.unidade || ''} de ${pc.nome} (${pc.fazenda || '-'})\nEstoque ficará: ${fmt(novo)}`);
    } else if (i.tipo === 'manutencao') {
      const m = maqUnica(i.maquina), h = num(i.horim);
      if (!m) continue;
      const mts = achar(ctx.manuts.filter(t => t.maqId === m.id), i.manutencao, 'desc');
      if (mts.length > 1 && new Set(mts.map(x => norm(x.desc))).size === 1) {
        erros.push(`${m.nome}: "${mts[0].desc}" está cadastrada ${mts.length} vezes. Apague a duplicada no app e mande o pedido de novo.`); continue;
      }
      if (mts.length !== 1) {
        const ops = ctx.manuts.filter(t => t.maqId === m.id).map(t => t.desc).join(', ') || 'nenhuma cadastrada';
        erros.push(`${m.nome}: manutenção "${i.manutencao || ''}" não identificada. Cadastradas: ${ops}.`); continue;
      }
      const t = mts[0];
      if (!(h >= 0)) { erros.push(`${m.nome}: informe ${m.unidade === 'km' ? 'o km' : 'o horímetro'} da manutenção.`); continue; }
      if (h < (m.horim || 0)) { erros.push(`${m.nome}: ${fmt(h)}${un(m)} é menor que o atual (${fmt(m.horim || 0)}${un(m)}). Retroativo só o ADM faz no app.`); continue; }
      jump(m, h);
      const usadas = [];
      let falhou = false;
      for (const u of (i.pecas || []).slice(0, 5)) {
        const pc = peca(u.peca, u.fazenda), q = num(u.qtd);
        if (!pc) { falhou = true; continue; }
        if (!(q > 0)) { erros.push(`${pc.nome}: quantidade não entendida.`); falhou = true; continue; }
        if (q > (pc.quantidade || 0)) { erros.push(`Estoque insuficiente de "${pc.nome}" (${fmt(pc.quantidade || 0)} ${pc.unidade || ''}).`); falhou = true; continue; }
        usadas.push({ pecaId: pc.id, pecaNome: pc.nome, fazenda: pc.fazenda || '', unidade: pc.unidade || '', qtd: q });
      }
      if (falhou) continue;
      const base = getStatus(t, m.horim || 0) === 'over' ? Math.max(h, m.horim || 0) : h;
      const prox = semPrazo(t) ? `registrado com ${fmt(h)}${un(m)}` : `próxima em ${fmt(base + t.intervalo)}${un(m)}`;
      itens.push({ tipo: 'manutencao', maqId: m.id, maqNome: m.nome, manutId: t.id, manutDesc: t.desc, horim: h, obs: i.obs || '', pecas: usadas });
      linhas.push(`🛠 MANUTENÇÃO — ${m.nome}\n${t.desc} com ${fmt(h)}${un(m)} (${prox})` +
        (usadas.length ? '\nPeças: ' + usadas.map(u => `${fmt(u.qtd)} ${u.unidade} ${u.pecaNome}`).join(', ') : ''));
    } else erros.push('Não entendi um dos pedidos.');
  }
  return { itens, erros, avisos, linhas };
}

// ---- relatório em PDF (padrão Grupo Bacabal · Aroeira) ----
async function relatorioPDF(chat, ctx, f, nome) {
  const { gerarRelatorio, nomeArquivo, enviarTelegram, COR } = require('./_pdf');
  const reply = require('./_resp').als.getStore();
  const fazOk = x => !f.fazenda || norm(x).includes(norm(f.fazenda));
  const r1 = n => Math.round(Number(n) * 10) / 10;
  const filtro = [f.fazenda && `Fazenda: ${f.fazenda}`, f.maquina && `Máquina: ${f.maquina}`].filter(Boolean).join(' · ');

  if (f.tipo === 'pecas') {
    let pecas = ctx.pecas.filter(p => fazOk(p.fazenda));
    if (f.maquina) {
      const sel = maqPorTexto(ctx.maquinas, f.maquina);
      const ids = new Set(sel.map(m => m.id));
      pecas = pecas.filter(p => (p.maquinas || []).some(id => ids.has(id)) || sel.some(m => serveNoTexto(p, m)));
      if (!pecas.length) return dizer(chat, `Nenhuma peça está vinculada nem indicada no texto para a máquina "${f.maquina}". No app, em Peças > ✏️ Editar, marque em quais máquinas cada peça serve.`);
    }
    pecas = pecas.sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt'));
    if (!pecas.length) return dizer(chat, 'Não achei peças com esse filtro.');
    const baixo = p => Number(p.estoqueMinimo || 0) > 0 && Number(p.quantidade) <= Number(p.estoqueMinimo);
    const pdf = await gerarRelatorio({
      titulo: 'Estoque de peças', subtitulo: filtro || 'Peças e quantidade em estoque', por: nome,
      resumo: [{ rotulo: 'Peças', valor: pecas.length }, { rotulo: 'Abaixo do mínimo', valor: pecas.filter(baixo).length, cor: pecas.some(baixo) ? COR.vermelho : COR.verde }],
      colunas: [
        { titulo: 'Peça', peso: 4, negrito: true }, { titulo: 'Fazenda', peso: 2 },
        { titulo: 'Quantidade', peso: 1.2, alinhar: 'right', negrito: true }, { titulo: 'Un.', largura: 40, alinhar: 'center' },
        { titulo: 'Mínimo', peso: 1.1, alinhar: 'right' },
        { titulo: 'Situação', largura: 92, alinhar: 'center', negrito: true, cor: t => t === 'Abaixo do mínimo' ? { cor: COR.vermelho, fundo: '#FDECEA' } : { cor: COR.verde, fundo: '#E3F0E5' } },
      ],
      linhas: pecas.map(p => [p.nome, p.fazenda || '—', fmt(p.quantidade), p.unidade || '—', Number(p.estoqueMinimo) > 0 ? fmt(p.estoqueMinimo) : '—', baixo(p) ? 'Abaixo do mínimo' : 'OK']),
    });
    return enviarTelegram(chat, pdf, nomeArquivo('pecas'), '📄 Estoque de peças.', reply);
  }

  let maqs = ctx.maquinas.filter(m => fazOk(m.fazenda));
  if (f.maquina) {
    const ids = new Set(achar(ctx.maquinas, f.maquina).map(m => m.id));
    maqs = maqs.filter(m => ids.has(m.id));
  }
  if (!maqs.length) return dizer(chat, 'Não achei máquinas com esse filtro.');
  const cont = { over: 0, alert: 0, ok: 0 };
  const linhasDe = m => {
    const ts = ctx.manuts.filter(t => t.maqId === m.id);
    const base = [m.nome, `${fmt(r1(m.horim || 0))}${un(m)}`];
    if (!ts.length) return [[...base, 'Sem manutenção cadastrada', '—', '—', '—', '—']];
    return ts.map(t => {
      if (semPrazo(t)) return [...base, t.desc, t.ultimo != null ? `${fmt(r1(t.ultimo))}${un(m)}` : '—', '—', '—', 'Sob demanda'];
      const prox = (t.ultimo || 0) + t.intervalo, resta = r1(prox - (m.horim || 0)), st = getStatus(t, m.horim || 0);
      cont[st]++;
      return { resta, l: [...base, t.desc, `${fmt(r1(t.ultimo || 0))}${un(m)}`, `${fmt(r1(prox))}${un(m)}`,
        resta <= 0 ? (resta > -0.05 ? 'Vence agora' : `${fmt(Math.abs(resta))}${un(m)} de atraso`) : `${fmt(resta)}${un(m)}`, st === 'over' ? 'Atrasada' : st === 'alert' ? 'Atenção' : 'Em dia'] };
    });
  };
  const fazendas = [...new Set(maqs.map(m => m.fazenda || 'Sem fazenda'))].sort((a, b) => a.localeCompare(b, 'pt'));
  const linhas = [];
  fazendas.forEach(fz => {
    if (fazendas.length > 1) linhas.push({ secao: fz });
    maqs.filter(m => (m.fazenda || 'Sem fazenda') === fz).sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt', { numeric: true }))
      .forEach(m => linhasDe(m).sort((a, b) => (a.resta ?? 1e9) - (b.resta ?? 1e9)).forEach(x => linhas.push(x.l || x)));
  });
  const cor = t => ({ 'Atrasada': { cor: COR.vermelho, fundo: '#FDECEA' }, 'Atenção': { cor: COR.ambar, fundo: '#FFF4DC' }, 'Em dia': { cor: COR.verde, fundo: '#E3F0E5' } })[t] || null;
  const pdf = await gerarRelatorio({
    titulo: 'Situação das manutenções', subtitulo: filtro || 'Todas as máquinas', por: nome,
    resumo: [{ rotulo: 'Máquinas', valor: maqs.length }, { rotulo: 'Manut. atrasadas', valor: cont.over, cor: cont.over ? COR.vermelho : COR.verde },
      { rotulo: 'Manut. em atenção', valor: cont.alert, cor: cont.alert ? COR.ambar : COR.verde }, { rotulo: 'Manut. em dia', valor: cont.ok }],
    colunas: [
      { titulo: 'Máquina', peso: 1.5, negrito: true }, { titulo: 'Horímetro', peso: 1, alinhar: 'right' },
      { titulo: 'Manutenção', peso: 2.6 }, { titulo: 'Último', peso: 1, alinhar: 'right' }, { titulo: 'Próxima', peso: 1, alinhar: 'right' },
      { titulo: 'Falta', peso: 1.3, alinhar: 'right' }, { titulo: 'Situação', largura: 96, alinhar: 'center', negrito: true, cor },
    ],
    linhas,
  });
  return enviarTelegram(chat, pdf, nomeArquivo('manutencao'), '📄 Situação das manutenções.', reply);
}

async function mensagem(msg, nome, opcoes = {}) {
  const chat = msg.chat.id, uid = String(msg.from.id);
  if (msg.text === '/start') return dizer(chat, `Olá, ${nome}! Mande áudio, texto ou foto.\nEx: "Trator 5 está com 1250 horas".\nEx: "Abasteci 80 litros no trator 5 com 1250 horas".\nEx: "Troquei o óleo do trator 5 às 1250 horas, usei 2 filtros".\nEx: "Quantas horas faltam pra revisão do trator 5?"`);
  const partes = [];
  const audio = msg.voice || msg.audio;
  if (audio) partes.push(await baixar(audio.file_id, audio.mime_type || 'audio/ogg'));
  if (msg.photo) partes.push(await baixar(msg.photo[msg.photo.length - 1].file_id, 'image/jpeg'));
  if (msg.document?.mime_type === 'application/pdf') partes.push(await baixar(msg.document.file_id, 'application/pdf'));
  const texto = msg.text || msg.caption;
  if (texto) partes.push({ text: texto });
  if (!partes.length) return dizer(chat, 'Mande áudio, texto, foto ou PDF.');

  const db = banco(), ctx = await carregar(db);
  const r = await interpretar(partes, ctx, nome);
  { const e = require('./_comum').entendi(r, partes); if (e) await dizer(chat, e); }
  // produto de calda é do estoque de insumos, mesmo que a pergunta tenha caído aqui
  if (opcoes.estoque && r.acao === 'responder' && /[oó]leo (mineral|vegetal)|adjuvante/i.test(`${texto || ''} ${r.entendi || ''} ${r.resposta || ''}`) &&
    !/\d+\s*[wx]\s*\d{2}|hidr[aá]ulic|transmiss/i.test(`${texto || ''} ${r.entendi || ''}`))
    return require('./_estoque').mensagem(msg, nome);
  // pergunta de horímetro por número de frota: responde direto do cadastro, sem depender da IA
  const dito = `${texto || ''} ${r.entendi || ''}`, n = frotaNoTexto(dito);
  if (r.acao === 'responder' && n && /hor[ií]metro/i.test(dito) && !/revis|troc|manuten|falta|abastec|pe[cç]a|filtro|relat/i.test(dito)) {
    const f = daFrota(ctx.maquinas, n);
    return dizer(chat, f.length
      ? f.map(m => `🚜 Frota ${m.patrim} — ${m.nome}\nHorímetro: ${fmt(m.horim || 0)}${un(m)}`).join('\n\n')
      : `Nenhuma máquina está cadastrada com a frota ${n}. Cadastre o número no app, em Manutenção.`);
  }
  // "Trator 1780 horimetro", sem valor novo, é consulta: responde com o que está no cadastro
  if (r.acao === 'responder' && !msg.photo && !msg.document) {
    const achadas = consultaHorim(dito, ctx.maquinas);
    if (achadas.length) return dizer(chat, achadas.map(m => `🚜 ${m.nome}\nHorímetro: ${fmt(m.horim || 0)}${un(m)}`).join('\n\n'));
  }
  if (r.acao === 'relatorio') return relatorioPDF(chat, ctx, r.relatorio || {}, nome);
  if (r.acao !== 'registrar' || !r.itens?.length) return dizer(chat, r.resposta || 'Não entendi. Pode repetir?');

  const { itens, erros, avisos, linhas } = montar(r.itens, ctx);
  if (erros.length) return dizer(chat, [...new Set(erros)].join('\n') + '\n\nMande o pedido completo novamente.');

  const ref = await db.collection('telegram_pendentes').add({ uid, itens, criado: Date.now() });
  return dizer(chat, [linhas.join('\n\n'), ...avisos, 'Confirma?'].join('\n\n'), { reply_markup: { inline_keyboard: [[
    { text: '✅ Confirmar', callback_data: 'ok:' + ref.id + ':m' }, { text: '❌ Cancelar', callback_data: 'no:' + ref.id + ':m' }]] } });
}

// ---- gravação (mesmo formato que o app usa) ----
async function atualizarHorim(db, maqId, h, origem, nome) {
  const ref = db.collection('maquinas').doc(maqId), d = await ref.get();
  if (!d.exists) throw new Error('Máquina não encontrada.');
  const m = d.data();
  if (h <= Number(m.horim || 0)) return;
  const agora = new Date().toISOString(), log = Array.isArray(m.horimLog) ? m.horimLog : [];
  await ref.update({ horim: h, horimPor: nome, horimPorId: null, lastUpdate: agora,
    horimLog: [...log.slice(-299), { d: agora, h, p: nome, o: origem }] });
}
async function baixaPeca(db, pecaId, nomeP, fazenda, qtd, tipo, motivo, nome, extra) {
  const agora = new Date().toISOString();
  await db.collection('estoquePecas').doc(pecaId).update({
    quantidade: admin.firestore.FieldValue.increment(tipo === 'entrada' ? qtd : -qtd), lastUpdate: agora });
  await db.collection('estoquePecasMov').add({ pecaId, pecaNome: nomeP, fazenda, tipo, quantidade: qtd, motivo,
    ...extra, usuario: nome, data: agora });
}

async function aplicar(db, it, nome) {
  const agora = new Date().toISOString();
  if (it.tipo === 'horimetro') return atualizarHorim(db, it.maqId, it.horim, 'Telegram', nome);

  if (it.tipo === 'abastecimento') {
    const reg = { maqId: it.maqId, maqNome: it.maqNome, maqPatrim: it.maqPatrim, data: agora, horim: it.horim, litros: it.litros, resp: nome, obs: it.obs };
    if (it.preco) { reg.preco = it.preco; reg.valorTotal = it.litros * it.preco; }
    await db.collection('abastecimentos').add(reg);
    await db.collection('estoqueCombustivel').doc('estoque').set({
      litros: admin.firestore.FieldValue.increment(-it.litros), lastUpdate: agora, ...(it.preco ? { precoUnitario: it.preco } : {}) }, { merge: true });
    return atualizarHorim(db, it.maqId, it.horim, 'Abastecimento', nome);
  }

  if (it.tipo === 'peca') return baixaPeca(db, it.pecaId, it.pecaNome, it.fazenda, it.qtd, it.movimento, it.motivo, nome, {});

  if (it.tipo === 'manutencao') {
    const [md, td] = await Promise.all([db.collection('maquinas').doc(it.maqId).get(), db.collection('manutencoes').doc(it.manutId).get()]);
    if (!md.exists || !td.exists) throw new Error('Máquina ou manutenção não encontrada.');
    const maq = md.data(), t = td.data(), atual = Number(maq.horim || 0);
    const vencida = getStatus(t, atual) === 'over';
    await atualizarHorim(db, it.maqId, it.horim, 'Manutenção', nome);
    const base = vencida ? Math.max(it.horim, atual) : it.horim;
    if (semPrazo(t)) { if (t.ultimo == null || it.horim > t.ultimo) await td.ref.update({ ultimo: it.horim }); }
    else if (base > (t.ultimo || 0) || vencida) await td.ref.update({ ultimo: base });
    const usadas = [];
    for (const u of it.pecas) {
      await baixaPeca(db, u.pecaId, u.pecaNome, u.fazenda, u.qtd, 'saida', `Usada em manutenção: ${it.manutDesc} (${it.maqNome})`, nome,
        { manutId: it.manutId, maqId: it.maqId });
      usadas.push(`${u.pecaNome} (${u.qtd} ${u.unidade}, estoque ${u.fazenda})`);
    }
    const hist = { data: agora, maqNome: it.maqNome, maqPatrim: maq.patrim || '', manutDesc: it.manutDesc, horim: it.horim, resp: nome, obs: it.obs, retroativo: false };
    if (usadas.length) hist.pecasUsadas = usadas;
    await db.collection('historico').add(hist);
  }
}

async function botao(cb, nome) {
  const [op, id] = cb.data.split(':');
  const db = banco(), ref = db.collection('telegram_pendentes').doc(id);
  const pend = await db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists || d.data().uid !== String(cb.from.id)) return null;
    t.delete(ref);
    return d.data();
  });
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  await tg('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id });
  const chat = cb.message.chat.id;
  if (!pend) return dizer(chat, 'Esse pedido já foi tratado.');
  if (op !== 'ok') return dizer(chat, 'Cancelado.');
  try {
    for (const it of pend.itens) await aplicar(db, it, nome);
  } catch (e) {
    console.error(e);
    return dizer(chat, '⚠️ Deu erro ao gravar: ' + e.message + '\nConfira no app o que já foi registrado antes de repetir.');
  }
  return dizer(chat, '✅ Registrado no app.');
}

module.exports = { mensagem, botao };
