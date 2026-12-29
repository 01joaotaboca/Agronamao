// Ordens de Serviço (O.S.) no bot: avisos (nova/finalizada), botões de ação, lembretes, resumo diário, /os /minhas /avisos
const E = process.env;
const { tg, norm, hoje, lerPartes, ia } = require('./_comum');
const banco = () => require('./_banco')('manutencao', 'SA_MANUTENCAO');
const FUSO = 'America/Fortaleza';
const FV = () => require('firebase-admin').firestore.FieldValue;
const acessosDB = () => require('./_banco')('estoque', 'SA_ESTOQUE').collection('telegram_acessos');
const MIN5 = 5 * 60000;

const ST = { aberta: ['🟡', 'Aberta'], execucao: ['🔧', 'Em execução'], pausada: ['⏸️', 'Pausada'], concluida: ['✅', 'Concluída'], cancelada: ['🚫', 'Cancelada'] };
const PR = { 1: ['⚪', 'Baixa'], 2: ['🟡', 'Média'], 3: ['🟠', 'Alta'], 4: ['🔴', 'Urgente'] };
const ATIVA = ['aberta', 'execucao', 'pausada'];
const OS_TIPOS = ['Corretiva', 'Preventiva', 'Lubrificação', 'Revisão', 'Pneus/Rodagem', 'Elétrica', 'Hidráulica', 'Solda/Funilaria', 'Implemento', 'Outro'];
const FILTROS = {
  ativas: ['📂 Em aberto', o => ATIVA.includes(o.status)],
  execucao: ['🔧 Em execução', o => o.status === 'execucao'],
  pausadas: ['⏸️ Pausadas', o => o.status === 'pausada'],
  concluidas: ['✅ Finalizadas', o => o.status === 'concluida'],
  canceladas: ['🚫 Canceladas', o => o.status === 'cancelada'],
  paradas: ['⛔ Com máquina parada', o => !!o.parada && ATIVA.includes(o.status)],
  todas: ['📋 Todas (mais recentes)', () => true]
};

// ---------- formatação ----------
const ms = t => (t && typeof t.toMillis === 'function' ? t.toMillis() : Number(t) || 0);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const numOS = o => 'OS-' + String(o.num || 0).padStart(4, '0');
const fdh = t => ms(t) ? new Date(ms(t)).toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
function dur(x) {
  x = Math.max(0, x); const m = Math.floor(x / 60000), h = Math.floor(m / 60);
  if (h >= 24) return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
  if (h) return h + 'h ' + String(m % 60).padStart(2, '0') + 'min';
  return m + 'min';
}
function ago(t) {
  const m = Math.floor((Date.now() - ms(t)) / 60000);
  if (m < 1) return 'agora'; if (m < 60) return 'há ' + m + ' min';
  const h = Math.floor(m / 60); return h < 24 ? 'há ' + h + ' h' : 'há ' + Math.floor(h / 24) + ' d';
}
const execMs = o => (o.work || []).reduce((a, w) => a + ((w.e || Date.now()) - w.s), 0);
const parMs = o => o.parada ? Math.max(0, (ms(o.fim) || Date.now()) - ms(o.criada)) : 0;
const prio = o => PR[o.prio] || PR[2];
const stat = o => ST[o.status] || ['❔', String(o.status || '?')];
const html = (chat, text, extra) => tg('sendMessage', { chat_id: chat, text: String(text).slice(0, 4000), parse_mode: 'HTML', disable_web_page_preview: true, ...extra });
const midias = (o, k) => (o.midias || []).filter(m => m && m.k === k && m.url);

// ---------- aviso para os membros ----------
// Aviso de O.S. (nova, finalizada e lembrete): vai para TODOS os cadastrados no bot, com qualquer área.
// Quem não tem Manutenção recebe sem os botões. /avisos vale só para o resumo do dia e as revisões vencidas.
const urgente = o => !!o && (!!o.parada || (o.prio || 2) >= 3);
const adminsIds = () => E.TELEGRAM_ADMIN ? E.TELEGRAM_ADMIN.split(',').map(x => x.trim()).filter(Boolean)
  : String(E.TELEGRAM_USERS || '').split(',').map(p => p.split(':').map(x => x.trim())).filter(p => p[0] && p[1]).slice(0, 1).map(p => p[0]);
// mapa id -> { nome, pref, m } de todos os cadastrados no bot (m = tem acesso à Manutenção)
async function pessoas() {
  const env = String(E.TELEGRAM_USERS || '').split(',').map(p => p.split(':').map(x => x.trim())).filter(p => p[0] && p[1]);
  const m = {};
  env.forEach(p => { m[p[0]] = { nome: p[1], m: (p[2] || 'mec').includes('m') }; });
  String(E.TELEGRAM_ADMIN || '').split(',').map(x => x.trim()).filter(Boolean).forEach(a => { m[a] = m[a] || { nome: (env.find(p => p[0] === a) || [])[1] || '', m: true }; });
  try {
    (await acessosDB().get()).docs.forEach(d => {
      const x = d.data();
      if (m[d.id]) { m[d.id].pref = x.osAvisos; if (!m[d.id].nome) m[d.id].nome = x.nome || ''; }
      else if (x.status === 'aprovado') m[d.id] = { nome: x.nome || '', pref: x.osAvisos, m: String(x.areas || 'mec').includes('m') };
    });
  } catch (e) { console.error('membros O.S.', e.message); }
  return m;
}
// se o administrador escolheu os destinatários desta O.S. (campo destinos), vale a escolha dele
async function membros(o) {
  if (o && Array.isArray(o.destinos)) return o.destinos.map(String);
  return Object.keys(await pessoas());
}
// resumo do dia e revisões vencidas: só Manutenção, respeitando /avisos
async function membrosManut(o) {
  const ps = await pessoas();
  return Object.keys(ps).filter(id => { const p = ps[id].pref || 'todos'; return ps[id].m && p !== 'nenhum' && (p !== 'urgentes' || urgente(o)); });
}
// envia para todos ao mesmo tempo (não estoura o tempo da função) e devolve quantos receberam
async function enviarAvisos(ids, o) {
  const ps = await pessoas();
  const res = await Promise.all(ids.map(c => enviarAviso(c, o, !!ps[c]?.m).catch(e => { console.error('aviso O.S.', c, e.message); return false; })));
  return res.filter(Boolean).length;
}

// ---------- administrador escolhe quem recebe o aviso da O.S. que ele abriu ----------
// Quando o administrador abre uma O.S. no app, o bot pergunta a ele (no Telegram): todos · só eu (teste) · escolher pessoas · ninguém.
const mesmoNome = (a, b) => { a = norm(a); b = norm(b); return !!a && !!b && (a === b || a.includes(b) || b.includes(a)); };
async function adminQueAbriu(o) {
  const ps = await pessoas();
  return adminsIds().find(id => ps[id] && mesmoNome(ps[id].nome, o.solic)) || null;
}
const textoPergunta = o => `🧾 <b>${numOS(o)}</b> aberta — 🚜 ${esc(o.equip || '—')}${o.parada ? ' · ⛔ máquina parada' : ''}\n\n<b>Quem recebe o aviso desta O.S.?</b>`;
const tecladoPergunta = o => ({ inline_keyboard: [
  [{ text: '👥 Todos', callback_data: `os:a~${o.id}:o` }],
  [{ text: '🧪 Só eu (teste)', callback_data: `os:e~${o.id}:o` }],
  [{ text: '👤 Escolher pessoas', callback_data: `os:u~${o.id}:o` }],
  [{ text: '🔕 Ninguém', callback_data: `os:n~${o.id}:o` }]] });
async function escolherDestino(cb, k, v) {
  const chat = cb.message.chat.id, uid = String(cb.from.id), mid = cb.message.message_id;
  const resp = (text, alerta) => tg('answerCallbackQuery', { callback_query_id: cb.id, text: text || '', show_alert: !!alerta });
  if (!adminsIds().includes(uid)) return resp('Só o administrador escolhe quem recebe.', true);
  const [osId, alvo] = v.split('~');
  const ref = banco().collection('ordensServico').doc(osId), d = await ref.get();
  if (!d.exists) return resp('Essa O.S. não existe mais.', true);
  const o = { id: osId, ...d.data() };
  if (o.avisoEstado !== 'escolha') return resp('O aviso dessa O.S. já foi decidido.', true);
  const editar = (text, kb) => tg('editMessageText', { chat_id: chat, message_id: mid, text, parse_mode: 'HTML', reply_markup: kb || { inline_keyboard: [] } });
  const ps = await pessoas();
  const lista = Object.keys(ps).sort((a, b) => (ps[a].nome || a).localeCompare(ps[b].nome || b, 'pt-BR'));
  const nome = id => (ps[id] && ps[id].nome) || 'ID ' + id;
  let sel = (o.destSel || []).map(String);

  if (k === 'b') { await resp(); return editar(textoPergunta(o), tecladoPergunta(o)); }
  if (k === 'u' || k === 't') {
    if (k === 't') { sel = sel.includes(alvo) ? sel.filter(x => x !== alvo) : [...sel, alvo]; await ref.update({ destSel: sel }); }
    await resp();
    const linhas = lista.map(id => [{ text: (sel.includes(id) ? '✅ ' : '⬜ ') + nome(id), callback_data: `os:t~${osId}~${id}:o` }]);
    linhas.push([{ text: `📨 Enviar (${sel.length})`, callback_data: `os:v~${osId}:o` }, { text: '⬅️ Voltar', callback_data: `os:b~${osId}:o` }]);
    return editar(`🧾 <b>${numOS(o)}</b> — marque quem recebe o aviso:`, { inline_keyboard: linhas });
  }

  // a = todos · e = só eu · n = ninguém · v = enviar para os marcados
  let ids = null;
  if (k === 'e') ids = [uid];
  else if (k === 'n') ids = [];
  else if (k === 'v') { ids = sel.filter(id => ps[id]); if (!ids.length) return resp('Marque pelo menos uma pessoa.', true); }
  const claim = await banco().runTransaction(async t => {
    const x = await t.get(ref);
    if (!x.exists || x.data().avisoEstado !== 'escolha') return false;
    t.update(ref, { avisoEstado: 'proc', avisoTg: Date.now() });
    return true;
  });
  if (!claim) return resp('O aviso dessa O.S. já foi decidido.', true);
  await resp('Enviando…');
  const dest = ids === null ? await membros(o) : ids;
  const enviados = await enviarAvisos(dest, o);
  if (dest.length && !enviados) {
    await ref.update({ avisoEstado: 'escolha' });
    return editar(textoPergunta(o) + '\n\n⚠️ Não consegui enviar. Tente de novo.', tecladoPergunta(o));
  }
  const dados = { avisoEstado: 'ok', avisoEnviados: enviados, destSel: FV().delete() };
  const soAdmin = !!ids && (ids.length === 0 || (ids.length === 1 && ids[0] === uid));
  if (ids !== null) { dados.destinos = ids; dados.teste = soAdmin; }
  await ref.update(dados);
  const quem = ids === null ? 'todos' : ids.length ? ids.map(nome).join(', ') : 'ninguém';
  return editar(`✅ <b>${numOS(o)}</b> — aviso enviado para: ${esc(quem)}.${soAdmin ? '\n🧪 Marcada como teste: o resumo do dia não mostra esta O.S. (lembretes chegam só para você).' : ''}`);
}

// botões de ação direto no Telegram (começar, pausar, concluir)
function botoesAcao(o) {
  const b = (t, k) => ({ text: t, callback_data: `os:${k}~${o.id}:o` });
  if (o.status === 'aberta') return [[b('▶️ Iniciar', 'i')]];
  if (o.status === 'execucao') return [[b('⏸ Pausar', 'z'), b('✔ Concluir', 'c')]];
  if (o.status === 'pausada') return [[b('▶️ Retomar', 'i'), b('✔ Concluir', 'c')]];
  return [];
}

function textoAviso(o, comFoto) {
  const p = prio(o);
  const desc = String(o.desc || '').trim();
  const anexos = [midias(o, 'img').length && midias(o, 'img').length + ' foto(s)', midias(o, 'vid').length && midias(o, 'vid').length + ' vídeo(s)', midias(o, 'aud').length && midias(o, 'aud').length + ' áudio(s)'].filter(Boolean).join(', ');
  const L = [o.parada ? '🚨 <b>NOVA O.S. — MÁQUINA PARADA</b>' : '🧾 <b>NOVA ORDEM DE SERVIÇO</b>',
    `<b>${numOS(o)}</b>`,
    `🚜 ${esc(o.equip || '—')}`,
    `🔧 ${esc(o.tipo || '—')} · ${p[0]} ${p[1]}`];
  if (o.parada) L.push('⛔ <b>Máquina parada</b>');
  if (desc) L.push('📝 ' + esc(desc.length > 350 ? desc.slice(0, 350) + '…' : desc));
  L.push(`👤 Aberta por ${esc(o.solic || '—')} · ${fdh(o.criada)}`);
  if (anexos && !comFoto) L.push('📎 ' + anexos + ' (veja no app)');
  else if (anexos) L.push('📎 ' + anexos);
  return L.join('\n');
}

async function enviarAviso(chat, o, comBotoes) {
  const extra = !comBotoes ? {} : { reply_markup: { inline_keyboard: [...botoesAcao(o),
    [{ text: '🔎 Ver esta O.S.', callback_data: `os:d~${o.id}:o` }],
    [{ text: '📂 O.S. em aberto', callback_data: 'os:f~ativas:o' }]] } };
  const fotos = midias(o, 'img');
  let ok = false;
  if (fotos[0]) {
    const j = await tg('sendPhoto', { chat_id: chat, photo: fotos[0].url, caption: textoAviso(o, true).slice(0, 1000), parse_mode: 'HTML', ...extra });
    ok = !!j.ok;
  }
  if (!ok) ok = !!(await html(chat, textoAviso(o, false), extra)).ok;
  if (ok) await enviarMidias(chat, o, fotos.length > 1 ? fotos.slice(1, 4) : []);
  return ok;
}
// restante da mídia da O.S.: outras fotos, o primeiro vídeo e o primeiro áudio (falha aqui nunca derruba o aviso)
async function enviarMidias(chat, o, fotosExtras) {
  try {
    if (fotosExtras.length === 1) await tg('sendPhoto', { chat_id: chat, photo: fotosExtras[0].url });
    else if (fotosExtras.length > 1) await tg('sendMediaGroup', { chat_id: chat, media: fotosExtras.map(f => ({ type: 'photo', media: f.url })) });
    const vid = midias(o, 'vid')[0];
    if (vid) {
      const j = await tg('sendVideo', { chat_id: chat, video: vid.url, caption: '🎥 ' + numOS(o), supports_streaming: true });
      if (!j.ok) await html(chat, `🎥 Vídeo da ${numOS(o)}: <a href="${esc(vid.url)}">abrir</a>`);
    }
    const aud = midias(o, 'aud')[0];
    if (aud) {
      let j = await tg('sendVoice', { chat_id: chat, voice: aud.url, caption: '🎙️ ' + numOS(o) });
      if (!j.ok) j = await tg('sendDocument', { chat_id: chat, document: aud.url, caption: '🎙️ Áudio da ' + numOS(o) });
      if (!j.ok) await html(chat, `🎙️ Áudio da ${numOS(o)}: <a href="${esc(aud.url)}">ouvir</a>`);
    }
  } catch (e) { console.error('mídias O.S.', e.message); }
}

// Chamado pelo app (api/os-aviso.js) logo depois de abrir a O.S. Só avisa uma vez por O.S.
async function avisarNova(db, id) {
  const ref = db.collection('ordensServico').doc(id);
  const r = await db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists) return { erro: 'O.S. não encontrada' };
    const o = d.data(), agora = Date.now();
    if (o.avisoTg && o.avisoEstado !== 'proc') return { ja: true };
    if (o.avisoTg && o.avisoEstado === 'proc' && agora - o.avisoTg < 90000) return { ja: true };
    if (agora - (ms(o.criadaReg) || ms(o.criada)) > 24 * 3600e3) return { erro: 'O.S. antiga demais para avisar' };
    t.update(ref, { avisoTg: agora, avisoEstado: 'proc' });
    return { o: { id, ...o } };
  });
  if (!r.o) return r;
  // se quem abriu foi um administrador, o bot pergunta a ele quem deve receber (se não der para perguntar, avisa todos como antes)
  try {
    const adm = await adminQueAbriu(r.o);
    if (adm) {
      await ref.update({ avisoEstado: 'escolha' });
      const j = await html(adm, textoPergunta(r.o), { reply_markup: tecladoPergunta(r.o) });
      if (j && j.ok) return { aguardandoEscolha: true };
      await ref.update({ avisoEstado: 'proc', avisoTg: Date.now() });
    }
  } catch (e) { console.error('escolha de destinatários', e.message); await ref.update({ avisoEstado: 'proc', avisoTg: Date.now() }).catch(() => {}); }
  const enviados = await enviarAvisos(await membros(r.o), r.o);
  if (enviados) await ref.update({ avisoEstado: 'ok', avisoEnviados: enviados });
  else await ref.update({ avisoTg: require('firebase-admin').firestore.FieldValue.delete(), avisoEstado: require('firebase-admin').firestore.FieldValue.delete() }); // ninguém recebeu: permite tentar de novo
  return { enviados };
}

// ---------- aviso de O.S. finalizada ----------
// momento da última finalização (cobre O.S. reaberta e finalizada de novo)
// (concluidaReg = momento real em que o app registrou a conclusão; a data/hora da O.S. pode ser retroativa)
const concEm = o => ms(o.concluidaReg) || Math.max(ms(o.fim), ...(o.events || []).map(e => ms(e.t)), 0) || ms(o.criada);
function textoConcluida(o) {
  const L = ['✅ <b>O.S. FINALIZADA</b>', `<b>${numOS(o)}</b>`, `🚜 ${esc(o.equip || '—')} · ${esc(o.tipo || '—')}`];
  if (o.parada && parMs(o) >= MIN5) L.push(`⛔ Máquina ficou parada por ${dur(parMs(o))}`);
  const feito = String(o.parecer || '').trim();
  if (feito) L.push('🛠 <b>Serviço feito:</b> ' + esc(feito.length > 350 ? feito.slice(0, 350) + '…' : feito));
  if (o.resp) L.push(`🔧 Responsável: ${esc(o.resp)}`);
  if (execMs(o) >= 60000) L.push(`⏱ Tempo de execução: ${dur(execMs(o))}`);
  if ((o.pecas || []).length) L.push('🔩 Peças: ' + o.pecas.map(x => `${esc(x.q)} × ${esc(x.n)}`).join(', '));
  L.push(`🏁 Finalizada em ${fdh(o.fim)} · aberta por ${esc(o.solic || '—')} em ${fdh(o.criada)}`);
  return L.join('\n');
}
// avisa uma vez só quando a O.S. está concluída (campos avisoConcTg / avisoConcEstado)
async function avisarConcluida(db, id) {
  const ref = db.collection('ordensServico').doc(id);
  const r = await db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists) return { erro: 'O.S. não encontrada' };
    const o = d.data(), agora = Date.now();
    if (o.status !== 'concluida') return { erro: 'O.S. ainda não está finalizada' };
    if (o.avisoConcTg && o.avisoConcEstado === 'ok' && o.avisoConcTg >= concEm(o)) return { ja: true };
    if (o.avisoConcTg && o.avisoConcEstado === 'proc' && agora - o.avisoConcTg < 90000) return { ja: true };
    if (agora - concEm(o) > 24 * 3600e3) return { erro: 'O.S. antiga demais para avisar' };
    t.update(ref, { avisoConcTg: agora, avisoConcEstado: 'proc' });
    return { o: { id, ...d.data() } };
  });
  if (!r.o) return r;
  let enviados = 0;
  const extra = { reply_markup: { inline_keyboard: [[{ text: '🔎 Ver esta O.S.', callback_data: `os:d~${id}:o` }, { text: '✅ Finalizadas', callback_data: 'os:f~concluidas:o' }]] } };
  const ps = await pessoas();
  for (const chat of await membros(r.o)) {
    try { if ((await html(chat, textoConcluida(r.o), ps[chat]?.m ? extra : {})).ok) enviados++; } catch (e) { console.error('aviso O.S. finalizada', chat, e.message); }
  }
  const FV = require('firebase-admin').firestore.FieldValue;
  if (enviados) await ref.update({ avisoConcEstado: 'ok', avisoConcEnviados: enviados });
  else await ref.update({ avisoConcTg: FV.delete(), avisoConcEstado: FV.delete() }); // ninguém recebeu: permite tentar de novo
  return { enviados };
}
// varre as O.S. recentes e avisa as finalizadas nas últimas 24 h que ainda não foram avisadas
async function avisarConcluidas(db) {
  const s = await db.collection('ordensServico').orderBy('criada', 'desc').limit(300).get();
  const lim = Date.now() - 24 * 3600e3, res = [];
  for (const d of s.docs) {
    const o = d.data();
    if (o.status !== 'concluida' || (o.avisoConcEstado === 'ok' && o.avisoConcTg >= concEm(o)) || concEm(o) < lim) continue;
    res.push({ id: d.id, ...(await avisarConcluida(db, d.id)) });
  }
  return { verificadas: res.length, res };
}

// ---------- consulta individual ----------
async function carregar() {
  const s = await banco().collection('ordensServico').orderBy('criada', 'desc').limit(300).get();
  return s.docs.map(d => ({ id: d.id, ...d.data() }));
}

async function menu(chat) {
  const todas = await carregar();
  const n = k => todas.filter(FILTROS[k][1]).length;
  const linhas = ['🧾 <b>Ordens de Serviço</b>', '',
    `📂 Em aberto: <b>${n('ativas')}</b>${n('paradas') ? ` (⛔ ${n('paradas')} com máquina parada)` : ''}`,
    `✅ Finalizadas: <b>${n('concluidas')}</b>`, '',
    'Toque numa opção ou escreva:', '• /os 12 — detalhes da O.S. 12', '• /os trator 5 — O.S. dessa máquina', '• /os finalizadas'];
  const teclas = [
    [{ text: `📂 Em aberto (${n('ativas')})`, callback_data: 'os:f~ativas:o' }, { text: `✅ Finalizadas (${n('concluidas')})`, callback_data: 'os:f~concluidas:o' }],
    [{ text: `⛔ Máquina parada (${n('paradas')})`, callback_data: 'os:f~paradas:o' }, { text: '📋 Mais recentes', callback_data: 'os:f~todas:o' }]];
  const nt = todas.filter(o => o.teste).length;
  if (nt && adminsIds().includes(String(chat))) teclas.push([{ text: `🧹 Apagar O.S. de teste (${nt})`, callback_data: 'os:x~0:o' }]);
  return html(chat, linhas.join('\n'), { reply_markup: { inline_keyboard: teclas } });
}

async function listar(chat, filtro, opc = {}) {
  const [rotulo, fn] = FILTROS[filtro] || FILTROS.ativas;
  const q = norm(opc.maquina || ''), lim = opc.dias ? Date.now() - Number(opc.dias) * 864e5 : 0;
  let l = (await carregar()).filter(fn).filter(o => !q || norm(o.equip).includes(q)).filter(o => !lim || ms(o.criada) >= lim).filter(o => !opc.pessoa || envolvido(o, opc.pessoa));
  // em aberto: as mais urgentes primeiro (e as mais antigas); demais: as mais recentes
  if (filtro === 'ativas' || filtro === 'paradas') l.sort((a, b) => (b.prio || 2) - (a.prio || 2) || ms(a.criada) - ms(b.criada));
  const total = l.length; l = l.slice(0, 10);
  const titulo = `<b>${rotulo}</b>${opc.pessoa ? ' · suas' : ''}${q ? ' · ' + esc(opc.maquina) : ''}${opc.dias ? ` · últimos ${opc.dias} dias` : ''} — ${total}`;
  if (!total) return html(chat, `${titulo}\n\nNenhuma O.S. encontrada.`, { reply_markup: { inline_keyboard: [[{ text: '⬅️ Menu', callback_data: 'os:m~0:o' }]] } });
  const linhas = l.map(o => `${stat(o)[0]} <b>${numOS(o)}</b> · ${esc(o.equip)}\n   ${prio(o)[0]} ${prio(o)[1]} · ${stat(o)[1]}${o.parada && ATIVA.includes(o.status) ? ' · ⛔ parada' : ''} · ${ago(o.criada)}`);
  const botoes = [];
  for (let i = 0; i < l.length; i += 3) botoes.push(l.slice(i, i + 3).map(o => ({ text: numOS(o), callback_data: `os:d~${o.id}:o` })));
  botoes.push([{ text: '⬅️ Menu', callback_data: 'os:m~0:o' }]);
  return html(chat, `${titulo}\n\n${linhas.join('\n')}${total > 10 ? `\n\nMostrando 10 de ${total}. Para filtrar: /os nome da máquina` : ''}\n\nToque num número para ver os detalhes.`, { reply_markup: { inline_keyboard: botoes } });
}

async function detalhe(chat, o) {
  const p = prio(o), s = stat(o);
  const L = [`🧾 <b>${numOS(o)}</b> — ${s[0]} ${s[1]}`, `🚜 ${esc(o.equip || '—')} · ${esc(o.tipo || '—')}`, `${p[0]} Prioridade: ${p[1]}`];
  if (o.parada) L.push(parMs(o) >= MIN5 ? `⛔ <b>Máquina parada</b> — ${ms(o.fim) ? 'ficou parada ' : 'parada há '}${dur(parMs(o))}` : '⛔ <b>Máquina parada</b>');
  if (o.horim) L.push(`⏱ Horímetro/km: ${esc(o.horim)}`);
  if (o.desc) L.push('', '📝 <b>Problema:</b> ' + esc(String(o.desc).slice(0, 600)));
  if (o.parecer) L.push('', '🛠 <b>Serviço feito:</b> ' + esc(String(o.parecer).slice(0, 600)));
  L.push('', `👤 Aberta por ${esc(o.solic || '—')} em ${fdh(o.criada)}`);
  if (o.resp) L.push(`🔧 Responsável: ${esc(o.resp)}`);
  if (ms(o.inicio)) L.push(`▶️ Início: ${fdh(o.inicio)}`);
  if (ms(o.fim)) L.push(`🏁 Fim: ${fdh(o.fim)}`);
  if (execMs(o) >= 60000) L.push(`⏱ Tempo de execução: ${dur(execMs(o))}`);
  if ((o.pecas || []).length) L.push('🔩 Peças: ' + o.pecas.map(x => `${esc(x.q)} × ${esc(x.n)}`).join(', '));
  const ev = (o.events || []).slice(-5);
  if (ev.length) L.push('', '📜 <b>Andamento:</b>', ...ev.map(e => `• ${fdh(e.t)} — ${esc(e.text || e.type)}${e.by && !String(e.text || '').includes(e.by) ? ' (' + esc(e.by) + ')' : ''}`));
  const fotos = midias(o, 'img'), outros = midias(o, 'vid').length + midias(o, 'aud').length;
  if (fotos.length || outros) L.push('', '📎 ' + [fotos.length && fotos.length + ' foto(s)', outros && outros + ' vídeo(s)/áudio(s) (veja no app)'].filter(Boolean).join(', '));
  const r = await html(chat, L.join('\n'), { reply_markup: { inline_keyboard: [...botoesAcao(o), [{ text: '📂 Em aberto', callback_data: 'os:f~ativas:o' }, { text: '✅ Finalizadas', callback_data: 'os:f~concluidas:o' }]] } });
  try {
    if (fotos.length === 1) await tg('sendPhoto', { chat_id: chat, photo: fotos[0].url });
    else if (fotos.length > 1) await tg('sendMediaGroup', { chat_id: chat, media: fotos.slice(0, 4).map(f => ({ type: 'photo', media: f.url })) });
  } catch (e) { console.error('fotos O.S.', e.message); }
  return r;
}

async function porNumero(chat, n) {
  const o = (await carregar()).find(x => Number(x.num) === Number(n));
  return o ? detalhe(chat, o) : html(chat, `Não achei a O.S. ${n}.`);
}

// "/os", "/os 12", "/os finalizadas", "/os trator 5"
async function comando(chat, arg) {
  const t = norm(arg);
  if (!t) return menu(chat);
  const m = t.match(/^(?:os\s*-?\s*)?(\d{1,6})$/);
  if (m) return porNumero(chat, m[1]);
  if (/^(abert|ativ|pendent|em andamento)/.test(t)) return listar(chat, 'ativas');
  if (/^(finaliz|conclu|fechad|prontas?)/.test(t)) return listar(chat, 'concluidas');
  if (/^(execu)/.test(t)) return listar(chat, 'execucao');
  if (/^(pausad)/.test(t)) return listar(chat, 'pausadas');
  if (/^(cancelad)/.test(t)) return listar(chat, 'canceladas');
  if (/^(parad)/.test(t)) return listar(chat, 'paradas');
  if (/^(tod|recent|ultim)/.test(t)) return listar(chat, 'todas');
  return listar(chat, 'todas', { maquina: arg.trim() });
}

// texto ou áudio: "quais O.S. estão em aberto?", "O.S. finalizadas do trator 5", "mostra a O.S. 12"
async function mensagem(msg, nome, ctx) {
  const chat = msg.chat.id;
  const regras = `Você entende pedidos sobre ordens de serviço (O.S.) de manutenção de máquinas de uma fazenda. Hoje é ${hoje()}. Quem fala: ${nome}.
Responda só JSON: {"acao":"consultar"|"abrir","filtro":"ativas|execucao|pausadas|concluidas|canceladas|paradas|todas","numero":null,"maquina":"","dias":null,"entendi":"","os":{"maquina":"","tipo":"","prio":2,"parada":false,"desc":""}}
acao "abrir" = a pessoa quer criar/abrir uma O.S. nova; "consultar" = quer ver, listar ou saber de O.S.
filtro: ativas = em aberto (abertas, em execução ou pausadas; use quando disser "em aberto", "pendentes", "quais O.S. temos"); concluidas = finalizadas, fechadas, prontas; paradas = O.S. com máquina parada; todas = sem filtro ou "últimas".
numero = número da O.S. se pediu uma específica (ex.: "OS 12" -> 12). maquina = nome da máquina, se falou de uma. dias = período em dias, se pediu (ex.: "da última semana" -> 7; "do mês" -> 30). entendi = resumo do pedido em poucas palavras.
Se acao for "abrir", preencha "os": maquina = máquina ou equipamento citado, do jeito que a pessoa falou; tipo = um destes: ${OS_TIPOS.join(', ')} (se não souber, Corretiva); prio = 1 baixa, 2 média, 3 alta, 4 urgente (se não falou, 2; se a máquina está parada, use 3 ou mais); parada = true se a máquina está parada ou quebrada e não pode trabalhar; desc = o problema, em uma ou duas frases.`;
  const r = await ctx.ia(regras, ctx.partes);
  const e = require('./_comum').entendi(r, ctx.partes);
  if (e) await ctx.tg('sendMessage', { chat_id: chat, text: e });
  if (r.acao === 'abrir') return prepararNova(chat, msg.from.id, nome, r.os || {});
  if (r.numero) return porNumero(chat, r.numero);
  return listar(chat, FILTROS[r.filtro] ? r.filtro : 'ativas', { maquina: r.maquina, dias: r.dias });
}

// ---------- abrir O.S. pelo bot (texto ou áudio) ----------
// 1) entende o pedido e mostra o resumo com [Abrir] [Cancelar]  2) ao confirmar, grava a O.S. igual ao app e avisa (o administrador escolhe quem recebe)
const novas = () => banco().collection('telegram_os_novas');
async function prepararNova(chat, uid, nome, x) {
  const maquina = String(x.maquina || '').trim(), desc = String(x.desc || '').trim();
  const falta = !maquina ? 'Qual é a máquina?' : !desc ? 'Qual é o problema?' : '';
  if (falta) {
    // guarda o pedido incompleto: a próxima mensagem (texto ou áudio) da pessoa completa os dados
    await banco().collection('telegram_os_pend').doc(String(uid)).set({ tipo: 'abrir', dados: { maquina, tipo: String(x.tipo || ''), prio: Number(x.prio) || 2, parada: !!x.parada, desc }, t: Date.now(), chat });
    return html(chat, `🧾 Para abrir a O.S. falta uma informação.\n<b>${falta}</b>\nResponda por texto ou áudio. Para desistir: /cancelar`);
  }
  const maqs = (await banco().collection('maquinas').get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const q = norm(maquina);
  let achadas = maqs.filter(m => norm(m.nome) === q || (m.patrim && norm(m.patrim) === q));
  if (!achadas.length) achadas = maqs.filter(m => { const n = norm(m.nome); return n && (n.includes(q) || q.includes(n)); });
  if (achadas.length > 1) return html(chat, `Achei mais de uma máquina parecida com "${esc(maquina)}":\n${achadas.slice(0, 8).map(m => '• ' + esc(m.nome)).join('\n')}\n\nMande de novo com o nome completo.`);
  const maq = achadas[0] || null;
  const prio = [1, 2, 3, 4].includes(Number(x.prio)) ? Number(x.prio) : 2;
  const tipo = OS_TIPOS.find(t => norm(t) === norm(x.tipo)) || 'Corretiva';
  const parada = !!x.parada;
  if (maq) {
    // achou a máquina no cadastro: abre direto, sem pedir confirmação
    const db = banco(), o = await criarOS(db, { nome, maqId: maq.id, equip: maq.nome, tipo, prio, parada, desc: desc.slice(0, 600) });
    const R = [`✅ <b>${numOS(o)}</b> aberta — 🚜 ${esc(maq.nome)}`, `🔧 ${esc(tipo)} · ${PR[prio][0]} ${PR[prio][1]}`];
    if (parada) R.push('⛔ <b>Máquina parada</b>');
    R.push('📝 ' + esc(desc.slice(0, 600)));
    await html(chat, R.join('\n'), { reply_markup: { inline_keyboard: [[{ text: '🔎 Ver esta O.S.', callback_data: `os:d~${o.id}:o` }]] } });
    try { await avisarNova(db, o.id); } catch (e) { console.error('aviso O.S. nova', e.message); }
    return;
  }
  const ref = novas().doc();
  await ref.set({ uid: String(uid), nome, chat, maqId: maq ? maq.id : null, equip: maq ? maq.nome : maquina, tipo, prio, parada, desc: desc.slice(0, 600), t: Date.now(), estado: 'pend' });
  const p = PR[prio];
  const L = ['🧾 <b>Abrir esta O.S.?</b>', `🚜 ${esc(maq ? maq.nome : maquina)}${maq ? '' : ' <i>(não achei no cadastro, vai como digitado)</i>'}`, `🔧 ${esc(tipo)} · ${p[0]} ${p[1]}`];
  if (parada) L.push('⛔ <b>Máquina parada</b>');
  L.push('📝 ' + esc(desc), `👤 Pedido por ${esc(nome)}`);
  return html(chat, L.join('\n'), { reply_markup: { inline_keyboard: [[{ text: '✅ Abrir O.S.', callback_data: `os:y~${ref.id}:o` }, { text: '❌ Cancelar', callback_data: `os:q~${ref.id}:o` }]] } });
}
// grava a O.S. igual ao app (número = maior existente + 1)
async function criarOS(db, x) {
  const ref = db.collection('ordensServico').doc(), agora = Date.now();
  return db.runTransaction(async t => {
    const top = await t.get(db.collection('ordensServico').orderBy('num', 'desc').limit(1));
    const num = (top.empty ? 0 : Number(top.docs[0].data().num) || 0) + 1;
    const dados = { num, maqId: x.maqId, equip: x.equip, tipo: x.tipo, prio: x.prio, parada: x.parada, horim: '', solic: x.nome, solicId: null, desc: x.desc, midias: [], status: 'aberta', criada: agora, criadaReg: agora, inicio: null, fim: null, work: [], events: [{ t: agora, type: 'status', text: 'OS aberta por ' + x.nome, by: x.nome, midias: [] }], pecas: [], origem: 'telegram' };
    t.set(ref, dados);
    return { id: ref.id, ...dados };
  });
}
async function confirmarNova(cb, k, id, nome) {
  const chat = cb.message.chat.id, mid = cb.message.message_id, uid = String(cb.from.id);
  const resp = (text, alerta) => tg('answerCallbackQuery', { callback_query_id: cb.id, text: text || '', show_alert: !!alerta });
  const editar = text => tg('editMessageText', { chat_id: chat, message_id: mid, text, parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } });
  const dref = novas().doc(id), db = banco();
  const d = await dref.get();
  if (!d.exists || d.data().estado !== 'pend') return resp('Esse pedido já foi respondido.', true);
  const x = d.data();
  if (x.uid !== uid) return resp('Só quem pediu pode confirmar.', true);
  if (Date.now() - (x.t || 0) > 30 * 60000) { await dref.delete().catch(() => {}); await editar('⌛ Esse pedido expirou. Mande de novo.'); return resp('Expirou.', true); }
  const claim = await db.runTransaction(async t => { const y = await t.get(dref); if (!y.exists || y.data().estado !== 'pend') return false; t.update(dref, { estado: 'feito' }); return true; });
  if (!claim) return resp('Esse pedido já foi respondido.', true);
  if (k === 'q') { await dref.delete().catch(() => {}); await resp('Cancelado.'); return editar('❌ Pedido cancelado. Nenhuma O.S. foi aberta.'); }
  await resp('Abrindo…');
  const o = await criarOS(db, x);
  await dref.delete().catch(() => {});
  let aviso = '';
  try {
    const r = await avisarNova(db, o.id);
    if (r.aguardandoEscolha) aviso = '\n👇 Escolha abaixo quem recebe o aviso.';
    else if (r.enviados) aviso = `\n🔔 Aviso enviado para ${r.enviados} pessoa(s).`;
  } catch (e) { console.error('aviso O.S. nova', e.message); }
  return editar(`✅ <b>${numOS(o)}</b> aberta — ${esc(o.equip)}.${aviso}`);
}

// ---------- apagar as O.S. de teste (só administrador, com confirmação) ----------
// Só apaga O.S. marcadas como teste ("Só eu" / "Ninguém" na hora de abrir). Não tem como desfazer.
async function apagarTestes(cb, k) {
  const chat = cb.message.chat.id;
  const resp = (text, alerta) => tg('answerCallbackQuery', { callback_query_id: cb.id, text: text || '', show_alert: !!alerta });
  if (!adminsIds().includes(String(cb.from.id))) return resp('Só o administrador apaga O.S. de teste.', true);
  const testes = (await carregar()).filter(o => o.teste);
  if (!testes.length) { await resp(); return html(chat, 'Não há nenhuma O.S. de teste para apagar.'); }
  const lista = testes.map(o => `• ${numOS(o)} · ${esc(o.equip || '—')}`).join('\n');
  if (k === 'x') {
    await resp();
    return html(chat, `🧹 <b>Apagar ${testes.length} O.S. de teste?</b>\n\n${lista}\n\n⚠️ Não dá para desfazer. Só as marcadas como teste são apagadas.`, { reply_markup: { inline_keyboard: [[{ text: '🗑 Sim, apagar', callback_data: 'os:w~0:o' }, { text: '❌ Cancelar', callback_data: 'os:m~0:o' }]] } });
  }
  await resp('Apagando…');
  const db = banco();
  for (let i = 0; i < testes.length; i += 400) {
    const lote = db.batch();
    testes.slice(i, i + 400).forEach(o => lote.delete(db.collection('ordensServico').doc(o.id)));
    await lote.commit();
  }
  return html(chat, `🗑 <b>${testes.length} O.S. de teste apagadas:</b>\n${lista}`);
}

// botões: os:f~filtro:o (lista) · os:d~idDaOS:o (detalhe) · os:m~0:o (menu) · os:i/z/c~idDaOS:o (iniciar-retomar / pausar / concluir) · os:p~nivel:o (avisos)
async function botao(cb, nome) {
  const chat = cb.message.chat.id, [, id] = cb.data.split(':');
  const k = id[0], v = id.slice(2);
  if (k === 'i' || k === 'z' || k === 'c') return acaoBotao(cb, k, v, nome);
  if ('aeutvnb'.includes(k)) return escolherDestino(cb, k, v);
  if (k === 'y' || k === 'q') return confirmarNova(cb, k, v, nome);
  if (k === 'x' || k === 'w') return apagarTestes(cb, k);
  if (k === 'r') return revisaoFeita(cb, v, nome);
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  if (k === 'f') return listar(chat, v);
  if (k === 'm') return menu(chat);
  if (k === 'p') return definirAvisos(chat, cb.from.id, v);
  if (k === 'd') {
    const d = await banco().collection('ordensServico').doc(v).get();
    return d.exists ? detalhe(chat, { id: d.id, ...d.data() }) : html(chat, 'Essa O.S. não existe mais.');
  }
}

// ---------- ações pelo Telegram ----------
const envolvido = (o, nome) => { const n = norm(nome); return norm(o.solic) === n || norm(o.resp) === n || (o.events || []).some(e => norm(e.by) === n); };
const evento = (nome, text) => ({ t: Date.now(), type: 'status', text, by: nome, midias: [] });

// iniciar/retomar (i) e pausar (z), com conferência do status atual (a O.S. pode ter mudado no app)
async function mudar(id, k, nome) {
  const db = banco(), ref = db.collection('ordensServico').doc(id), now = Date.now();
  return db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists) return { erro: 'Essa O.S. não existe mais.' };
    const o = { id, ...d.data() }, w = o.work || [];
    const parado = txt => ({ erro: `Essa O.S. já está ${txt}.`, o });
    if (k === 'i') {
      if (!['aberta', 'pausada'].includes(o.status)) return parado(stat(o)[1].toLowerCase());
      const retomou = o.status === 'pausada';
      t.update(ref, { work: [...w, { s: now }], status: 'execucao', inicio: o.inicio || now, events: FV().arrayUnion(evento(nome, retomou ? 'Execução retomada' : 'Execução iniciada')) });
      return { ok: true, o: { ...o, status: 'execucao' }, verbo: retomou ? 'retomou' : 'iniciou', aviso: retomou ? '▶️ Retomada' : '▶️ Iniciada. Bom trabalho!' };
    }
    if (o.status !== 'execucao') return parado(stat(o)[1].toLowerCase());
    t.update(ref, { work: w.map((x, i) => i === w.length - 1 && !x.e ? { ...x, e: now } : x), status: 'pausada', events: FV().arrayUnion(evento(nome, 'Pausada')) });
    return { ok: true, o: { ...o, status: 'pausada' }, verbo: 'pausou', aviso: '⏸ Pausada' };
  });
}
async function acaoBotao(cb, k, osId, nome) {
  const chat = cb.message.chat.id, resp = (text, alerta) => tg('answerCallbackQuery', { callback_query_id: cb.id, text, show_alert: !!alerta });
  if (k === 'c') {
    const d = await banco().collection('ordensServico').doc(osId).get();
    if (!d.exists) return resp('Essa O.S. não existe mais.', true);
    const o = { id: d.id, ...d.data() };
    if (!ATIVA.includes(o.status)) return resp(`Essa O.S. já está ${stat(o)[1].toLowerCase()}.`, true);
    await banco().collection('telegram_os_pend').doc(String(cb.from.id)).set({ osId, t: Date.now(), chat });
    await resp('');
    return html(chat, `✔ Concluir <b>${numOS(o)}</b> — ${esc(o.equip)}\n\nResponda esta mensagem com o <b>serviço feito</b> (texto ou áudio).\nPara desistir: /cancelar`, { reply_markup: { force_reply: true, input_field_placeholder: 'Ex.: troquei a mangueira' } });
  }
  const r = await mudar(osId, k, nome);
  await resp(r.erro || r.aviso, !!r.erro);
  if (r.o) { // atualiza os botões da mensagem conforme o status atual
    const resto = (cb.message.reply_markup?.inline_keyboard || []).filter(row => !row.some(b => /^os:[izc]~/.test(b.callback_data || '')));
    await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [...botoesAcao(r.o), ...resto] } }).catch(() => {});
  }
  if (r.ok) for (const a of adminsIds()) if (String(a) !== String(cb.from.id)) await html(a, `👤 ${esc(nome)} ${r.verbo} a <b>${numOS(r.o)}</b> — ${esc(r.o.equip)}`).catch(() => {});
}

// ---------- concluir pelo Telegram: a resposta (texto ou áudio) vira o "serviço feito" ----------
async function pendente(uid) {
  const ref = banco().collection('telegram_os_pend').doc(String(uid)), d = await ref.get();
  if (!d.exists) return null;
  const x = d.data();
  if (Date.now() - (x.t || 0) > 15 * 60000) { await ref.delete().catch(() => {}); return null; }
  return x;
}
const cancelarPendente = uid => banco().collection('telegram_os_pend').doc(String(uid)).delete().catch(() => {});
// grava no histórico da manutenção, como o app faz (o aviso no Telegram é o da própria O.S., por isso origem "os")
async function historicoDaOS(db, o, feito, resp, fim) {
  let maq = null;
  if (o.maqId) { const m = await db.collection('maquinas').doc(o.maqId).get().catch(() => null); if (m && m.exists) maq = m.data(); }
  const resumo = String(o.desc || feito).replace(/\s+/g, ' ').trim(), curto = resumo.length > 70 ? resumo.slice(0, 67) + '…' : resumo;
  const corr = o.tipo === 'Corretiva', foto = midias(o, 'img')[0];
  const reg = { data: new Date(fim).toISOString(), maqNome: maq ? maq.nome : (o.equip || ''), maqPatrim: maq ? (maq.patrim || '') : '',
    manutDesc: corr ? 'Corretiva: ' + curto : (o.tipo || 'OS') + ': ' + curto, tipo: corr ? 'corretiva' : (['Preventiva', 'Lubrificação', 'Revisão'].includes(o.tipo) ? 'preventiva' : 'outro'),
    horim: maq ? Number(maq.horim) || 0 : 0, resp: resp || 'Não informado', obs: feito + ' · ' + numOS(o), retroativo: false, origem: 'os', osId: o.id, osNum: o.num || 0 };
  const pecas = (o.pecas || []).map(x => `${x.q} × ${x.n}`); if (pecas.length) reg.pecasUsadas = pecas;
  if (foto) reg.fotoUrl = foto.url;
  await db.collection('historico').doc('os_' + o.id).set(reg);
}
async function finalizarPeloBot(id, feito, nome) {
  const db = banco(), ref = db.collection('ordensServico').doc(id), now = Date.now();
  const r = await db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists) return { erro: 'Essa O.S. não existe mais.' };
    const o = { id, ...d.data() }, w = o.work || [];
    if (!ATIVA.includes(o.status)) return { erro: `Essa O.S. já está ${stat(o)[1].toLowerCase()}.` };
    t.update(ref, { work: w.map((x, i) => i === w.length - 1 && !x.e ? { ...x, e: now } : x), status: 'concluida', fim: now, concluidaReg: now, parecer: feito, resp: nome, assin: null, events: FV().arrayUnion(evento(nome, 'Concluída. ' + feito)) });
    return { o: { ...o, status: 'concluida', fim: now, parecer: feito, resp: nome } };
  });
  if (r.o) await historicoDaOS(db, r.o, feito, nome, now).catch(e => console.error('histórico O.S.', e.message));
  return r;
}
async function continuarNova(pd, msg, nome, uid) {
  const chat = msg.chat.id;
  const r = await ia(`Há um pedido para abrir uma O.S. de manutenção ainda incompleto. Dados até agora: ${JSON.stringify(pd.dados || {})}. A pessoa acabou de responder (texto ou áudio). Complete os dados com a resposta e mantenha o que já estava se a resposta não mudar. Responda só JSON {"desistiu":false,"maquina":"","tipo":"","prio":2,"parada":false,"desc":""}. maquina = máquina ou equipamento, do jeito que a pessoa falou; tipo = um destes: ${OS_TIPOS.join(', ')} (se não souber, Corretiva); prio = 1 baixa, 2 média, 3 alta, 4 urgente; parada = true se a máquina está parada ou quebrada e não pode trabalhar; desc = o problema, em uma ou duas frases. Se a resposta não tem nada a ver com abrir a O.S. (outro assunto) ou a pessoa desistiu, responda {"desistiu":true}.`, await lerPartes(msg));
  await cancelarPendente(uid);
  if (!r || r.desistiu) return html(chat, 'Ok, deixei de lado o pedido de O.S. Mande de novo o que você precisa.');
  return prepararNova(chat, uid, nome, r);
}
async function concluirPendente(pd, msg, nome, uid) {
  const chat = msg.chat.id;
  if (pd.tipo === 'abrir') return continuarNova(pd, msg, nome, uid);
  let texto = String(msg.text || msg.caption || '').trim();
  if (!texto && (msg.voice || msg.audio)) {
    const r = await ia('Transcreva o que a pessoa disse sobre o serviço de manutenção que foi feito. Responda só JSON {"texto":""}', await lerPartes(msg));
    texto = String(r?.texto || '').trim();
  }
  if (!texto) return html(chat, 'Não entendi. Responda com o <b>serviço feito</b> (texto ou áudio) ou /cancelar.');
  await cancelarPendente(uid);
  const r = await finalizarPeloBot(pd.osId, texto.slice(0, 600), nome);
  if (r.erro) return html(chat, '⚠️ ' + esc(r.erro));
  await html(chat, `✅ <b>${numOS(r.o)}</b> concluída e salva no histórico da manutenção.\n<i>Para zerar uma revisão programada ou dar baixa em peça do estoque, use o app.</i>`);
  await avisarConcluida(banco(), pd.osId);
}

// ---------- preferências de aviso (/avisos) ----------
const NIVEIS = { todos: '🔔 Resumo do dia e revisões vencidas', urgentes: '⚠️ Só o resumo do dia', nenhum: '🔕 Sem resumo e sem revisões' };
async function avisos(chat, uid) {
  const d = await acessosDB().doc(String(uid)).get(), p = (d.exists && d.data().osAvisos) || 'todos';
  const b = k => [{ text: (p === k ? '✅ ' : '') + NIVEIS[k], callback_data: `os:p~${k}:o` }];
  return html(chat, `🔔 <b>Avisos de O.S.</b>\nHoje você recebe: <b>${NIVEIS[p]}</b>\n\nOs avisos de O.S. e de máquina parada chegam sempre para todos. Consultas (/os, /minhas, /resumo) continuam funcionando.`, { reply_markup: { inline_keyboard: [b('todos'), b('urgentes'), b('nenhum')] } });
}
async function definirAvisos(chat, uid, nivel) {
  if (!NIVEIS[nivel]) return;
  await acessosDB().doc(String(uid)).set({ osAvisos: nivel }, { merge: true });
  return html(chat, `✅ Pronto. Agora você recebe: <b>${NIVEIS[nivel]}</b>`);
}
const minhas = (chat, nome) => listar(chat, 'ativas', { pessoa: nome });

// ---------- lembrete de máquina parada (rodar a cada ~10 min pelo cron: api/os-rotina) ----------
const horaLocal = () => { const [h, m] = new Date().toLocaleTimeString('en-GB', { timeZone: FUSO, hour12: false, hour: '2-digit', minute: '2-digit' }).split(':'); return Number(h) + Number(m) / 60; };
const diaLocal = () => new Date().toLocaleDateString('en-CA', { timeZone: FUSO });
async function lembretes(db) {
  const h = horaLocal();
  if (h < 5.5 || h >= 20) return { adiado: 'fora do horário (5h30–20h)' };
  const agora = Date.now(), grupos = {};
  for (const o of await carregar()) {
    if (!ATIVA.includes(o.status) || (o.lembreteN || 0) >= 6 || agora - (o.lembreteTg || 0) < 4 * 3600e3) continue;
    if (Array.isArray(o.destinos) && !o.destinos.length) continue; // O.S. sem destinatários (teste): sem lembrete
    const w = o.work || [], ultFim = w.length ? ms(w[w.length - 1].e) : 0;
    const desde = o.status === 'pausada' ? (ultFim || ms(o.criadaReg) || ms(o.criada)) : (ms(o.criadaReg) || ms(o.criada)), espera = agora - desde;
    let txt = '';
    if (o.status === 'aberta' && urgente(o) && espera > 2 * 3600e3) txt = `aberta ${ago(desde)}, ninguém iniciou`;
    else if (o.status === 'aberta' && !urgente(o) && espera > 24 * 3600e3) txt = `aberta ${ago(desde)}, ninguém iniciou`;
    else if (o.status === 'pausada' && o.parada && espera > 4 * 3600e3) txt = `pausada ${ago(desde)} com a máquina parada`;
    if (!txt) continue;
    // O.S. com destinatários escolhidos pelo administrador só lembram quem foi escolhido
    const chave = Array.isArray(o.destinos) ? o.destinos.join(',') : '*';
    const g = grupos[chave] = grupos[chave] || { dest: Array.isArray(o.destinos) ? o.destinos : null, linhas: [], botoes: [], marcar: [] };
    g.linhas.push(`${o.parada ? '⛔' : stat(o)[0]} <b>${numOS(o)}</b> · ${esc(o.equip)} — ${txt}`);
    g.botoes.push({ text: numOS(o), callback_data: `os:d~${o.id}:o` }); g.marcar.push(o.id);
  }
  let lembrados = 0, enviados = 0;
  for (const g of Object.values(grupos)) {
    const rows = []; for (let i = 0; i < g.botoes.length; i += 3) rows.push(g.botoes.slice(i, i + 3));
    let env = 0;
    const ps = await pessoas();
    for (const chat of await membros(g.dest ? { destinos: g.dest, parada: true } : { parada: true })) { try { if ((await html(chat, `⏰ <b>Lembrete de O.S.</b>\n\n${g.linhas.join('\n')}`, ps[chat]?.m ? { reply_markup: { inline_keyboard: rows } } : {})).ok) env++; } catch (e) { console.error('lembrete O.S.', e.message); } }
    if (env) for (const id of g.marcar) await db.collection('ordensServico').doc(id).update({ lembreteTg: agora, lembreteN: FV().increment(1) }).catch(() => {});
    lembrados += g.marcar.length; enviados += env;
  }
  return { lembrados, enviados };
}

// ---------- aviso automático de revisão vencida ----------
// A cada rodada do cron: revisão que passou do prazo (horímetro/km >= último + intervalo) e ainda não foi avisada vira um aviso para a equipe.
// Vale para horímetro lançado no app ou pelo bot. A chave "tgVenc" guarda qual vencimento já foi avisado; ao zerar a revisão (novo "último") ela volta a avisar no próximo vencimento.
async function revisoesVencidas(db) {
  const h = horaLocal();
  if (h < 5.5 || h >= 20) return { adiado: 'fora do horário (5h30–20h)' };
  const maqs = {}; (await db.collection('maquinas').get()).docs.forEach(d => maqs[d.id] = d.data());
  const novas = [];
  (await db.collection('manutencoes').get()).docs.forEach(d => {
    const m = d.data(), q = maqs[m.maqId]; if (!q) return;
    const hor = Number(q.horim) || 0;
    if (stRev(m, hor) !== 'over') return;
    const chave = (m.ultimo || 0) + '|' + m.intervalo;
    if (m.tgVenc === chave) return;
    const resta = (m.ultimo || 0) + m.intervalo - hor, un = q.unidade === 'km' ? ' km' : ' h';
    novas.push({ id: d.id, chave, resta, nome: q.nome, t: `🔴 <b>${esc(q.nome)}</b> — ${esc(m.desc)} (${Math.abs(Math.round(resta)) ? 'vencida há ' + Math.abs(Math.round(resta)) + un : 'venceu agora'})` });
  });
  if (!novas.length) return { novas: 0 };
  novas.sort((a, b) => a.resta - b.resta);
  const texto = `🛠 <b>REVISÃO VENCIDA</b>\n\n${novas.slice(0, 10).map(n => n.t).join('\n')}${novas.length > 10 ? `\n… e mais ${novas.length - 10}` : ''}\n\n<i>Fez o serviço? Toque em “Feita” para zerar a revisão.</i>`;
  let enviados = 0;
  const teclas = novas.slice(0, 10).map(n => [{ text: ('✅ Feita: ' + n.nome).slice(0, 40), callback_data: `os:r~${n.id}:o` }]);
  for (const chat of await membrosManut({})) { try { if ((await html(chat, texto, { reply_markup: { inline_keyboard: teclas } })).ok) enviados++; } catch (e) { console.error('aviso revisão', e.message); } }
  if (enviados) for (const n of novas) await db.collection('manutencoes').doc(n.id).update({ tgVenc: n.chave }).catch(() => {});
  return { novas: novas.length, enviados };
}

// ---------- "Revisão feita": zera a revisão pelo bot, igual ao app ----------
// A próxima contagem começa do horímetro atual da máquina e o serviço entra no histórico. Baixa de peça do estoque continua no app.
async function revisaoFeita(cb, manutId, nome) {
  const chat = cb.message.chat.id, mid = cb.message.message_id;
  const resp = (text, alerta) => tg('answerCallbackQuery', { callback_query_id: cb.id, text: text || '', show_alert: !!alerta });
  const tirar = () => tg('editMessageReplyMarkup', { chat_id: chat, message_id: mid, reply_markup: { inline_keyboard: ((cb.message.reply_markup || {}).inline_keyboard || []).filter(r => !r.some(b => b.callback_data === cb.data)) } });
  const db = banco(), mref = db.collection('manutencoes').doc(manutId);
  const md = await mref.get();
  if (!md.exists) { await tirar(); return resp('Essa revisão não existe mais.', true); }
  const m = md.data(), qd = await db.collection('maquinas').doc(m.maqId).get();
  if (!qd.exists) return resp('Não achei a máquina dessa revisão.', true);
  const q = qd.data(), hor = Number(q.horim) || 0, un = q.unidade === 'km' ? ' km' : ' h';
  const feito = await db.runTransaction(async t => {
    const x = await t.get(mref);
    if (!x.exists || stRev(x.data(), hor) !== 'over') return false;
    t.update(mref, { ultimo: hor });
    return true;
  });
  await tirar().catch(() => {});
  if (!feito) return resp('Essa revisão já foi zerada.', true);
  await db.collection('historico').add({ data: new Date().toISOString(), maqNome: q.nome, maqPatrim: q.patrim || '', manutDesc: m.desc, horim: hor, resp: nome, obs: 'Registrado pelo Telegram', retroativo: false });
  await resp('Revisão registrada ✅');
  return html(chat, `✅ <b>${esc(q.nome)}</b> — ${esc(m.desc)}\nRevisão registrada por ${esc(nome)} com ${hor}${un}. Próxima: ${hor + (Number(m.intervalo) || 0)}${un}.`);
}

// ---------- lembrete: O.S. aberta pelo administrador que ficou sem escolher quem recebe ----------
// Depois de 30 min sem resposta, o bot pergunta de novo ao administrador (no máximo 3 vezes, de hora em hora).
async function escolhasPendentes(db) {
  const h = horaLocal();
  if (h < 5.5 || h >= 20) return { adiado: 'fora do horário (5h30–20h)' };
  const agora = Date.now();
  let lembrados = 0;
  for (const o of await carregar()) {
    if (o.avisoEstado !== 'escolha') continue;
    const desde = ms(o.criadaReg) || ms(o.criada);
    if (agora - desde < 30 * 60000 || (o.escolhaN || 0) >= 3 || agora - (o.escolhaTg || 0) < 60 * 60000) continue;
    const adm = await adminQueAbriu(o);
    if (!adm) continue;
    try {
      const j = await html(adm, textoPergunta(o) + '\n\n⏳ <i>Ninguém foi avisado ainda.</i>', { reply_markup: tecladoPergunta(o) });
      if (j && j.ok) { await db.collection('ordensServico').doc(o.id).update({ escolhaTg: agora, escolhaN: FV().increment(1) }); lembrados++; }
    } catch (e) { console.error('lembrete escolha', e.message); }
  }
  return { lembrados };
}

// ---------- resumo do dia ----------
const stRev = (m, h) => { if (m.semPrazo || !(Number(m.intervalo) > 0)) return 'ok'; const r = (m.ultimo || 0) + m.intervalo - h; return r <= 0 ? 'over' : r <= (m.alerta || 10) ? 'alert' : 'ok'; };
async function montarResumo(db) {
  const todas = (await carregar()).filter(o => !o.teste), ativas = todas.filter(o => ATIVA.includes(o.status)), agora = Date.now();
  const dia = new Date().toLocaleDateString('pt-BR', { timeZone: FUSO, weekday: 'long', day: '2-digit', month: '2-digit' });
  const L = [`☀️ <b>Resumo do dia</b> · ${dia}`, ''];
  const paradas = ativas.filter(o => o.parada), semIniciar = ativas.filter(o => o.status === 'aberta' && agora - (ms(o.criadaReg) || ms(o.criada)) > 2 * 3600e3);
  L.push(`🧾 <b>O.S. em aberto: ${ativas.length}</b>${paradas.length ? ` · ⛔ ${paradas.length} com máquina parada` : ''}${semIniciar.length ? ` · ⏰ ${semIniciar.length} sem iniciar há mais de 2 h` : ''}`);
  ativas.sort((a, b) => (b.parada ? 1 : 0) - (a.parada ? 1 : 0) || (b.prio || 2) - (a.prio || 2) || ms(a.criada) - ms(b.criada));
  ativas.slice(0, 6).forEach(o => L.push(`${o.parada ? '⛔' : stat(o)[0]} ${numOS(o)} · ${esc(o.equip)} — ${stat(o)[1]}, ${ago(o.criada)}`));
  if (ativas.length > 6) L.push(`… e mais ${ativas.length - 6}`);
  const ontem = todas.filter(o => o.status === 'concluida' && agora - concEm(o) < 24 * 3600e3);
  L.push('', `✅ Finalizadas nas últimas 24 h: <b>${ontem.length}</b>`);
  try {
    const maqs = {}; (await db.collection('maquinas').get()).docs.forEach(d => maqs[d.id] = d.data());
    const rev = [];
    (await db.collection('manutencoes').get()).docs.forEach(d => { const m = d.data(), q = maqs[m.maqId]; if (!q) return; const s = stRev(m, Number(q.horim) || 0); if (s === 'ok') return; const resta = (m.ultimo || 0) + m.intervalo - (Number(q.horim) || 0), un = q.unidade === 'km' ? ' km' : ' h'; rev.push({ s, resta, t: `${s === 'over' ? '🔴' : '🟡'} ${esc(q.nome)} — ${esc(m.desc)} (${s === 'over' ? 'vencida há ' + Math.abs(Math.round(resta)) : 'faltam ' + Math.round(resta)}${un})` }); });
    rev.sort((a, b) => (a.s === b.s ? a.resta - b.resta : a.s === 'over' ? -1 : 1));
    L.push('', rev.length ? `🛠 <b>Revisões vencidas ou perto de vencer: ${rev.length}</b>` : '🛠 Revisões: tudo em dia ✅');
    rev.slice(0, 8).forEach(r => L.push(r.t)); if (rev.length > 8) L.push(`… e mais ${rev.length - 8}`);
  } catch (e) { console.error('resumo revisões', e.message); }
  if (!ativas.length && L.length < 8) L.push('', 'Tudo em dia. Bom trabalho! 👏');
  return { texto: L.join('\n'), extra: { reply_markup: { inline_keyboard: [[{ text: '📂 O.S. em aberto', callback_data: 'os:f~ativas:o' }, { text: '⛔ Paradas', callback_data: 'os:f~paradas:o' }]] } } };
}
const resumo = async chat => { const r = await montarResumo(banco()); return html(chat, r.texto, r.extra); };
// manda uma vez por dia (entre 6h30 e 10h), para quem não desligou em /avisos
async function resumoDiario(db) {
  const h = horaLocal();
  if (h < 6.5 || h >= 10) return { adiado: 'fora da janela (6h30–10h)' };
  try { await db.collection('telegram_rotina').doc('resumo_' + diaLocal()).create({ t: Date.now() }); } catch (e) { return { ja: true }; }
  const r = await montarResumo(db); let enviados = 0;
  for (const chat of await membrosManut({ parada: true })) { try { if ((await html(chat, r.texto, r.extra)).ok) enviados++; } catch (e) { console.error('resumo O.S.', chat, e.message); } }
  if (!enviados) await db.collection('telegram_rotina').doc('resumo_' + diaLocal()).delete().catch(() => {}); // ninguém recebeu: tenta de novo na próxima rodada
  return { enviados };
}

module.exports = { mensagem, botao, comando, avisarNova, avisarConcluida, avisarConcluidas, menu, listar, detalhe, minhas, avisos, resumo, resumoDiario, lembretes, pendente, concluirPendente, cancelarPendente, revisoesVencidas, escolhasPendentes };
