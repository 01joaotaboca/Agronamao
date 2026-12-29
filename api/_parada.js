// Máquina parada: registra quando parou, o motivo e o que precisa para consertar; "voltou" fecha o registro.
// Estado atual fica em maquinas/{id}.parada (o Painel lê dali). O histórico fica na coleção "paradas".
const admin = require('firebase-admin');
const { dizer, ia, norm, hoje, fmt, entendi, pedirConfirmacao, tratarPedido, tirarBotao } = require('./_comum');

const banco = () => require('./_banco')('manutencao', 'SA_MANUTENCAO');
const CAT = { pneu: 'pneu', eletrico: 'elétrico', mecanico: 'mecânico', hidraulico: 'hidráulico', combustivel: 'combustível', outro: 'outro' };

function achar(lista, texto) {
  const t = norm(texto);
  if (!t) return [];
  const ex = lista.filter(x => norm(x.nome) === t || (x.patrim && norm(x.patrim) === t));
  if (ex.length || t.length < 3) return ex;
  return lista.filter(x => { const n = norm(x.nome); return n && (n.includes(t) || t.includes(n)); });
}
function tempo(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!(ms > 0)) return 'agora';
  const h = Math.floor(ms / 36e5), d = Math.floor(h / 24);
  return d ? `${d} d ${h % 24} h` : h ? `${h} h ${Math.floor(ms % 36e5 / 6e4)} min` : `${Math.floor(ms / 6e4)} min`;
}
const TITULO = '🔴🔴 ATENÇÃO 🔴🔴';
const linha = m => `🔴 ${m.nome}: ${m.parada.motivo}${m.parada.categoria && m.parada.categoria !== 'outro' ? ' (' + (CAT[m.parada.categoria] || m.parada.categoria) + ')' : ''}\n   parada há ${tempo(m.parada.desde)}${m.parada.precisa ? '\n   precisa: ' + m.parada.precisa : ''}`;

// emergência: avisa todos os cadastrados no bot (TELEGRAM_USERS, TELEGRAM_ADMIN e aprovados), menos quem registrou
async function avisarTodos(itens, nome, quem) {
  const { tg } = require('./_comum');
  const ids = new Set();
  for (const p of String(process.env.TELEGRAM_USERS || '').split(',')) ids.add(p.split(':')[0].trim());
  for (const a of String(process.env.TELEGRAM_ADMIN || '').split(',')) ids.add(a.trim());
  try {
    const d = await require('./_banco')('estoque', 'SA_ESTOQUE').collection('telegram_acessos').where('status', '==', 'aprovado').get();
    d.docs.forEach(x => ids.add(x.id));
  } catch (e) { console.error(e); }
  ids.delete(''); ids.delete(String(quem));
  const corpo = itens.map(it => `🛑 MÁQUINA PARADA — ${it.maqNome}\nMotivo: ${it.motivo}${it.precisa ? '\nPrecisa: ' + it.precisa : ''}`).join('\n\n');
  const text = `${TITULO}\n${corpo}\n\nAvisado por: ${nome}`;
  const envios = await Promise.allSettled([...ids].map(id => tg('sendMessage', { chat_id: id, text })));
  return envios.filter(x => x.status === 'fulfilled' && x.value?.ok !== false).length;
}

async function mensagem(msg, nome, { partes }) {
  const chat = msg.chat.id, db = banco();
  const maq = (await db.collection('maquinas').get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const r = await ia(`Você registra máquinas paradas de uma fazenda. Hoje é ${hoje()}. Quem fala: ${nome}.
Responda só JSON: {"acao":"parou"|"voltou"|"consultar"|"responder","resposta":"","entendi":"","itens":[{"maquina":"","categoria":"pneu|eletrico|mecanico|hidraulico|combustivel|outro","motivo":"","precisa":"","obs":""}]}
"parou" = a máquina parou ou quebrou: maquina, motivo curto (ex.: "pneu furado"), categoria, e "precisa" = o que é preciso para consertar (peça, ferramenta ou pessoa; ex.: "trazer chave 22").
"voltou" = a máquina voltou a funcionar: maquina e, se a pessoa disser, "obs" com o que foi feito.
"consultar" = pergunta sobre quais máquinas estão paradas (deixe "maquina" vazio para todas) ou sobre uma máquina.
"responder" = quando faltar informação (por exemplo, qual máquina).
Use o nome exato da lista. Nunca invente máquina nem motivo. Cada mensagem é independente.
"entendi" = transcrição curta do áudio ou o que leu da foto (vazio se for só texto).
MÁQUINAS: ${maq.map(m => m.nome + (m.parada ? ' (parada: ' + m.parada.motivo + ')' : '')).join('; ') || '(nenhuma)'}`, partes);

  if (r.acao === 'consultar') {
    const alvo = (r.itens || []).map(i => achar(maq, i.maquina)).flat().filter(Boolean);
    const lista = (alvo.length ? alvo : maq).filter(m => m.parada).sort((a, b) => String(a.parada.desde).localeCompare(String(b.parada.desde)));
    return dizer(chat, lista.length ? `${TITULO}\nMáquinas paradas (${lista.length}):\n\n` + lista.map(linha).join('\n\n') : '✅ Nenhuma máquina parada.');
  }
  if (!['parou', 'voltou'].includes(r.acao) || !r.itens?.length) return dizer(chat, r.resposta || 'Não entendi. Diga a máquina e o motivo. Ex.: "BH185I parada, pneu furado, trazer chave 22".');

  const itens = [], linhas = [], erros = [], avisos = [];
  for (const i of r.itens.slice(0, 5)) {
    const m = achar(maq, i.maquina);
    if (m.length !== 1) { erros.push(m.length ? `Mais de uma máquina parecida com "${i.maquina}". Diga o nome completo.` : `Máquina não encontrada: ${i.maquina || '(sem nome)'}`); continue; }
    const x = m[0];
    if (r.acao === 'voltou') {
      if (!x.parada) { avisos.push(`ℹ️ ${x.nome} não estava registrada como parada.`); continue; }
      itens.push({ op: 'voltou', maqId: x.id, maqNome: x.nome, obs: i.obs || '' });
      linhas.push(`✅ VOLTOU A OPERAR — ${x.nome}\nFicou parada por ${tempo(x.parada.desde)} (${x.parada.motivo})${i.obs ? '\nO que foi feito: ' + i.obs : ''}`);
    } else {
      const motivo = String(i.motivo || '').trim();
      if (!motivo) { erros.push(`${x.nome}: diga o motivo da parada.`); continue; }
      const cat = CAT[i.categoria] ? i.categoria : 'outro';
      itens.push({ op: 'parou', maqId: x.id, maqNome: x.nome, categoria: cat, motivo, precisa: String(i.precisa || '').trim(), obs: i.obs || '' });
      linhas.push(`${TITULO}\n🛑 MÁQUINA PARADA — ${x.nome}\nMotivo: ${motivo}${cat !== 'outro' ? ' (' + CAT[cat] + ')' : ''}${i.precisa ? '\nPrecisa: ' + i.precisa : ''}${x.parada ? '\n⚠️ Já estava parada há ' + tempo(x.parada.desde) + ' (' + x.parada.motivo + '). Será ATUALIZADA.' : ''}`);
    }
  }
  if (erros.length) return dizer(chat, [...new Set(erros)].join('\n') + '\n\nMande de novo com a máquina e o motivo.');
  if (!itens.length) return dizer(chat, avisos.join('\n') || 'Nada para registrar.');
  const texto = [entendi(r, partes), linhas.join('\n\n'), ...avisos, 'Confirma?'].filter(Boolean).join('\n\n');
  return pedirConfirmacao(db, chat, String(msg.from.id), itens, texto, 'p');
}

async function gravar(db, itens, nome) {
  const agora = new Date().toISOString(), resumo = [];
    for (const it of itens) {
      const mref = db.collection('maquinas').doc(it.maqId), atual = (await mref.get()).data() || {}, p = atual.parada;
      if (it.op === 'parou') {
        let regId = p && p.registroId;
        const dados = { maqId: it.maqId, maqNome: it.maqNome, categoria: it.categoria, motivo: it.motivo, precisa: it.precisa, obs: it.obs, por: nome };
        if (regId) await db.collection('paradas').doc(regId).set({ ...dados, atualizadoEm: agora }, { merge: true });
        else regId = (await db.collection('paradas').add({ ...dados, inicio: agora, fim: null })).id;
        await mref.set({ parada: { motivo: it.motivo, categoria: it.categoria, precisa: it.precisa, obs: it.obs, desde: (p && p.desde) || agora, por: nome, atualizadoEm: agora, registroId: regId } }, { merge: true });
        resumo.push(`${it.maqNome} parada: ${it.motivo}`);
      } else {
        if (p && p.registroId) await db.collection('paradas').doc(p.registroId).set({ fim: agora, horasParada: Math.round((Date.now() - Date.parse(p.desde)) / 36e5 * 10) / 10, solucao: it.obs, voltouPor: nome }, { merge: true });
        await mref.update({ parada: admin.firestore.FieldValue.delete() });
        resumo.push(`${it.maqNome} voltou a operar${p ? ' (parada por ' + tempo(p.desde) + ')' : ''}`);
      }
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
  try { resumo = await gravar(db, r.itens, nome);
  } catch (e) { console.error(e); return dizer(chat, '⚠️ Deu erro ao gravar: ' + e.message + '\nConfira com /paradas ou mande de novo.'); }
  const paradas = r.itens.filter(it => it.op === 'parou');
  let aviso = '';
  if (paradas.length) aviso = `\n📣 Aviso enviado para ${await avisarTodos(paradas, nome, cb.from.id)} pessoa(s).`;
  return dizer(chat, (paradas.length ? TITULO + '\n' : '') + '✅ Registrado: ' + resumo.join('; ') + '.' + aviso);
}
async function listar(chat) {
  const maq = (await banco().collection('maquinas').get()).docs.map(d => ({ id: d.id, ...d.data() })).filter(m => m.parada)
    .sort((a, b) => String(a.parada.desde).localeCompare(String(b.parada.desde)));
  return dizer(chat, maq.length ? `${TITULO}\nMáquinas paradas (${maq.length}):\n\n` + maq.map(linha).join('\n\n') : '✅ Nenhuma máquina parada.');
}
// parada enviada pelo botão do app de manutenção (chamada por parada.js)
async function doApp({ usuarioId, pin, maqId, categoria, motivo, precisa }) {
  const db = banco(), txt = (v, n) => String(v || '').trim().slice(0, n);
  if (!usuarioId || !maqId || !txt(motivo, 200)) return { status: 400, erro: 'Escolha a máquina e diga o problema.' };
  const u = (await db.collection('usuarios').doc(String(usuarioId)).get()).data();
  if (!u) return { status: 403, erro: 'Usuário não autorizado. Saia e entre de novo no app.' };
  const p = await require('./_pin')(db, String(usuarioId), u.pin, pin);
  if (!p.ok) return { status: p.status, erro: p.erro };
  const m = (await db.collection('maquinas').doc(String(maqId)).get()).data();
  if (!m) return { status: 404, erro: 'Máquina não encontrada.' };
  const itens = [{ op: 'parou', maqId: String(maqId), maqNome: m.nome, categoria: CAT[categoria] ? categoria : 'outro', motivo: txt(motivo, 200), precisa: txt(precisa, 200), obs: '' }];
  await gravar(db, itens, u.nome);
  return { status: 200, enviados: await avisarTodos(itens, u.nome) };
}
module.exports = { mensagem, botao, listar, doApp };
