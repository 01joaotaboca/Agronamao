// Caderno de talhão pelo bot: consulta a ficha e registra plantio, adubo, cobertura e aplicações (1ª a 10ª).
// Dados: coleção cadernoTalhao do banco da Manutenção, a mesma que a aba Caderno do app lê e grava.
const { dizer, ia, entendi, pedirConfirmacao, tratarPedido, tirarBotao } = require('./_comum');

const banco = () => require('./_banco')('manutencao', 'SA_MANUTENCAO');
const COL = 'cadernoTalhao';
const hojeISO = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Fortaleza' });
const ISO = /^\d{4}-\d\d-\d\d$/;
const br = d => ISO.test(d || '') ? d.split('-').reverse().join('/') : (d || '');
const num = v => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 0 });
const dec = v => String(v).replace('.', ',');
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const ROT = { dataPlantio: 'Data do plantio', adubo: 'Adubo na linha', dose: 'Dose na linha (kg/ha)', aduboLanco: 'Adubo a lanço', doseLanco: 'Dose a lanço (kg/ha)', dataLanco: 'Data do lanço', esp: 'Espaçamento (m)', sem: 'Sementes por metro', stand: 'Stand final (plantas/m)', variedades: 'Variedades', cultura: 'Cultura', safra: 'Safra' };
const NUMS = ['dose', 'doseLanco', 'esp', 'sem', 'stand'], DATAS = ['dataPlantio', 'dataLanco'];

// "Talhão 02", "T-02" e "talhão 2" viram a mesma chave
const chave = s => norm(s).replace(/\b(talhao|t)\b/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b0+(\d)/g, '$1').trim();
function achar(lista, texto, fazenda) {
  const q = chave(texto);
  if (!q) return [];
  const toks = q.split(' ');
  let r = lista.filter(t => chave(t.nome) === q);
  if (!r.length) r = lista.filter(t => { const k = chave(t.nome).split(' '); return toks.every(x => k.includes(x)); });
  if (!r.length && q.length >= 4) r = lista.filter(t => chave(t.nome).includes(q));
  if (r.length > 1 && fazenda) { const f = r.filter(t => norm(t.fazenda).includes(norm(fazenda))); if (f.length) r = f; }
  return r;
}

function limpaCampos(c) {
  const o = {};
  for (const k of Object.keys(ROT)) {
    let v = c && c[k];
    if (v == null || v === '') continue;
    if (NUMS.includes(k)) { v = Number(String(v).replace(',', '.')); if (!(v > 0)) continue; v = String(v); }
    else if (DATAS.includes(k)) { if (!ISO.test(v)) continue; }
    else v = String(v).trim().slice(0, 200);
    o[k] = v;
  }
  return o;
}
const vazia = a => !a || !Object.values(a).some(Boolean);
const mostra = (k, v) => DATAS.includes(k) ? br(v) : dec(v);
const cab = t => `${t.nome}${t.fazenda ? ' (' + t.fazenda + ')' : ''}`;

function ficha(t, soN) {
  const L = [`📒 ${t.nome}${t.fazenda ? ' · ' + t.fazenda : ''}${+t.area ? ' · ' + dec((+t.area).toFixed(2)) + ' ha' : ''}`];
  const id = [t.safra && 'Safra ' + t.safra, t.cultura, t.variedades && String(t.variedades).replace(/\n/g, '; ')].filter(Boolean).join(' · ');
  if (id) L.push(id);
  if (!soN) {
    const e = +t.esp, pl = [];
    if (t.dataPlantio) pl.push('Plantio ' + br(t.dataPlantio));
    if (t.adubo || t.dose) pl.push(`linha ${t.adubo || ''}${t.dose ? ' ' + dec(t.dose) + ' kg/ha' : ''}`.trim());
    if (t.sem) pl.push(dec(t.sem) + ' sem/m' + (e > 0 ? ` (${num(t.sem * 10000 / e)}/ha)` : ''));
    if (e > 0) pl.push('espaç. ' + dec(t.esp) + ' m');
    if (t.stand) pl.push('stand ' + dec(t.stand) + ' pl/m' + (e > 0 ? ` (${num(t.stand * 10000 / e)} pl/ha${+t.sem ? ', ' + num(t.stand / t.sem * 100) + '%' : ''})` : ''));
    if (pl.length) L.push('🌱 ' + pl.join(' · '));
    if (t.aduboLanco || t.doseLanco || t.dataLanco) L.push(`🪣 Lanço: ${[t.aduboLanco, t.doseLanco && dec(t.doseLanco) + ' kg/ha', t.dataLanco && br(t.dataLanco)].filter(Boolean).join(' · ')}`);
    ['cob1', 'cob2', 'cob3'].forEach((k, n) => { if (t[k]) L.push(`🧪 ${n + 1}ª cobertura: ${String(t[k]).replace(/\n/g, '; ')}`); });
  }
  for (let n = 1; n <= 10; n++) {
    const a = t.apl && t.apl[n];
    if (vazia(a) || (soN && soN !== n)) continue;
    L.push(`🚜 ${n}ª aplicação${a.data ? ' ' + br(a.data) : ''}${a.estadio ? ' · ' + a.estadio : ''}: ${String(a.produtos || '').replace(/\n/g, '; ')}${a.vazao ? ' · ' + dec(a.vazao) + ' L/ha' : ''}${a.obs ? ' · ' + a.obs : ''}`);
  }
  if (L.length === 1 || (soN && !L.some(x => x.startsWith('🚜')))) L.push(soN ? `${soN}ª aplicação ainda não registrada.` : 'Ainda sem dados.');
  return L.join('\n');
}

const PROMPT = (nome, lista) => `Você ajuda a preencher o caderno de talhão de uma fazenda. Hoje é ${hojeISO()}. Quem fala: ${nome}.
Responda só JSON: {"acao":"consultar"|"registrar"|"responder","resposta":"","entendi":"","itens":[{"talhao":"","fazenda":"","n":null,"campos":{},"cobertura":{"n":null,"texto":""},"aplicacao":{"n":null,"data":"","estadio":"","produtos":"","vazao":"","obs":""}}]}
"consultar" = ver a ficha de um talhão (talhao; em "n" o número da aplicação, se a pessoa pedir uma só) ou listar os talhões (deixe talhao vazio).
"registrar" = anotar dados. Preencha só o que a pessoa disse:
- "campos" (chaves permitidas): dataPlantio (AAAA-MM-DD; é a data do adubo da linha e da semente), adubo (adubo na linha, formulação), dose (kg/ha do adubo na linha), aduboLanco (adubo pré-plantio a lanço), doseLanco (kg/ha), dataLanco (AAAA-MM-DD), esp (espaçamento em METROS: 45 cm = 0.45), sem (sementes por metro), stand (stand final, plantas por metro), variedades, cultura, safra.
- "cobertura": adubo de cobertura, "texto" com produto, dose e data (ex.: "Ureia 120 kg/ha, 10/01"); "n" = 1, 2 ou 3 se a pessoa disser a ordem, senão null.
- "aplicacao": aplicação numerada de 1 a 10 ("primeira", "2ª"...): "n" se dito, senão null; data AAAA-MM-DD (se não disser, use hoje); estadio (ex.: V4); produtos com dose, um por linha; vazao em L/ha; obs.
"responder" = quando faltar informação (ex.: qual talhão). Nunca invente talhão nem valor. Cada mensagem é independente. Use o nome exato da lista no campo talhao.
"entendi" = transcrição curta do áudio ou o que leu da foto (vazio se for só texto).
TALHÕES: ${lista.map(t => cab(t)).join('; ') || '(nenhum cadastrado)'}`;

async function mensagem(msg, nome, { partes }) {
  const chat = msg.chat.id, db = banco();
  const tal = (await db.collection(COL).get()).docs.map(d => ({ id: d.id, ...d.data() })).filter(t => t.nome)
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt', { numeric: true }));
  const r = await ia(PROMPT(nome, tal), partes);

  if (r.acao === 'consultar') {
    const pedidos = (r.itens || []).filter(i => i.talhao);
    if (!pedidos.length) return dizer(chat, tal.length ? `📒 Talhões do caderno (${tal.length}):\n` + tal.map(t => `• ${cab(t)}${+t.area ? ' · ' + dec((+t.area).toFixed(2)) + ' ha' : ''}`).join('\n') : 'O caderno ainda não tem talhões. Cadastre no app (aba Caderno).');
    const saida = [];
    for (const i of pedidos.slice(0, 3)) {
      const m = achar(tal, i.talhao, i.fazenda);
      saida.push(m.length === 1 ? ficha(m[0], Math.round(i.n) >= 1 && Math.round(i.n) <= 10 ? Math.round(i.n) : 0)
        : m.length ? `Mais de um talhão parecido com "${i.talhao}": ${m.map(cab).join(', ')}. Diga o nome completo.` : `Talhão não encontrado: ${i.talhao}.`);
    }
    return dizer(chat, saida.join('\n\n'));
  }
  if (r.acao !== 'registrar' || !r.itens?.length) return dizer(chat, r.resposta || 'Não entendi. Ex.: "Talhão 2, plantio dia 5, 04-30-10 300 kg/ha, 14 sementes por metro" ou "2ª aplicação no talhão 2: glifosato 2 L/ha".');

  const itens = [], blocos = [], erros = [];
  for (const i of r.itens.slice(0, 5)) {
    const m = achar(tal, i.talhao, i.fazenda);
    if (m.length !== 1) { erros.push(m.length ? `Mais de um talhão parecido com "${i.talhao}": ${m.map(cab).join(', ')}. Diga o nome completo.` : `Talhão não encontrado: ${i.talhao || '(sem nome)'}. Cadastre no app (aba Caderno).`); continue; }
    const t = m[0], it = { id: t.id, nomeT: cab(t), campos: limpaCampos(i.campos) }, L = [];
    Object.entries(it.campos).forEach(([k, v]) => L.push(`• ${ROT[k]}: ${mostra(k, v)}`));

    const c = i.cobertura;
    if (c && String(c.texto || '').trim()) {
      let n = Math.round(c.n);
      if (!(n >= 1 && n <= 3)) n = [1, 2, 3].find(x => !t['cob' + x]);
      if (!n) { erros.push(`${t.nome}: as 3 coberturas já estão preenchidas. Diga qual substituir (1ª, 2ª ou 3ª).`); continue; }
      it.cob = { n, texto: String(c.texto).trim().slice(0, 300) };
      L.push(`• ${n}ª cobertura: ${it.cob.texto}${t['cob' + n] ? `\n  ⚠️ Já tinha "${String(t['cob' + n]).replace(/\n/g, '; ')}": será substituída.` : ''}`);
    }
    const a = i.aplicacao;
    if (a && String(a.produtos || '').trim()) {
      let n = Math.round(a.n);
      if (!(n >= 1 && n <= 10)) n = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find(x => vazia(t.apl && t.apl[x]));
      if (!n) { erros.push(`${t.nome}: as 10 aplicações já estão preenchidas. Diga qual atualizar.`); continue; }
      const d = { data: ISO.test(a.data || '') ? a.data : hojeISO(), estadio: String(a.estadio || '').trim().slice(0, 40), produtos: String(a.produtos).trim().slice(0, 400), vazao: Number(String(a.vazao || '').replace(',', '.')) > 0 ? String(Number(String(a.vazao).replace(',', '.'))) : '', obs: String(a.obs || '').trim().slice(0, 200) };
      Object.keys(d).forEach(k => { if (!d[k]) delete d[k]; });
      it.apl = { n, dados: d };
      L.push(`• ${n}ª aplicação (${br(d.data)}${d.estadio ? ' · ' + d.estadio : ''}): ${d.produtos.replace(/\n/g, '; ')}${d.vazao ? ' · ' + dec(d.vazao) + ' L/ha' : ''}${d.obs ? ' · ' + d.obs : ''}${!vazia(t.apl && t.apl[n]) ? '\n  ⚠️ Essa aplicação já tinha dados: os campos acima serão atualizados.' : ''}`);
    }
    if (!L.length) { erros.push(`${t.nome}: o que devo anotar?`); continue; }
    it.resumo = [...Object.keys(it.campos).map(k => ROT[k]), it.cob && `${it.cob.n}ª cobertura`, it.apl && `${it.apl.n}ª aplicação`].filter(Boolean).join(', ');
    itens.push(it); blocos.push(`📒 ${it.nomeT}\n${L.join('\n')}`);
  }
  if (erros.length) return dizer(chat, [...new Set(erros)].join('\n') + '\n\nMande de novo com os dados completos.');
  if (!itens.length) return dizer(chat, 'Nada para anotar.');
  return pedirConfirmacao(db, chat, String(msg.from.id), itens, [entendi(r, partes), blocos.join('\n\n'), 'Confirma?'].filter(Boolean).join('\n\n'), 'k');
}

async function gravar(db, itens, nome) {
  const agora = new Date().toISOString(), resumo = [];
  for (const it of itens) {
    const d = { ...it.campos, atualizado: agora, por: nome };
    if (it.cob) d['cob' + it.cob.n] = it.cob.texto;
    if (it.apl) d.apl = { [it.apl.n]: it.apl.dados };
    await db.collection(COL).doc(it.id).set(d, { merge: true });
    resumo.push(`${it.nomeT}: ${it.resumo}`);
  }
  return resumo;
}

async function botao(cb, nome) {
  const db = banco();
  const { op, r } = await tratarPedido(db, cb, null);
  await tirarBotao(cb);
  const chat = cb.message.chat.id;
  if (!r) return dizer(chat, 'Esse pedido já foi tratado.');
  if (r === 'expirou') return dizer(chat, '⌛ Esse pedido expirou. Mande de novo.');
  if (op !== 'ok') return dizer(chat, 'Cancelado.');
  let resumo;
  try { resumo = await gravar(db, r.itens, nome); }
  catch (e) { console.error(e); return dizer(chat, '⚠️ Deu erro ao gravar: ' + e.message + '\nMande de novo.'); }
  return dizer(chat, '✅ Caderno atualizado: ' + resumo.join('; ') + '.');
}

module.exports = { mensagem, botao };
