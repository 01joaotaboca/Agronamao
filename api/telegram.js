// Bot único: descobre o assunto e entrega para o módulo certo
const E = process.env;
const MODELO = E.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const { als } = require('./_resp');
const AREAS = { m: () => require('./_manutencao'), e: () => require('./_estoque'), c: () => require('./_chuva'), p: () => require('./_parada'), o: () => require('./_os'), k: () => require('./_caderno'), h: () => require('./_colheita'), g: () => require('./_pecuaria') };
// parada de máquina (p) e ordens de serviço (o) usam a permissão da manutenção (m); o caderno de talhão (k), a colheita (h) e a pecuária (g) usam a do estoque (e)
const permissao = a => a === 'p' || a === 'o' ? 'm' : a === 'k' || a === 'h' || a === 'g' ? 'e' : a;

const { tg, lerPartes } = require('./_comum');
const ia = (regras, partes) => require('./_comum').ia(regras, partes);
// TELEGRAM_USERS = id:Nome  ou  id:Nome:mec (m=manutenção, e=estoque, c=chuva). O primeiro da lista é o administrador
// (ou use TELEGRAM_ADMIN = id1,id2). As demais pessoas são aprovadas pelo próprio bot.
const acessos = () => require('./_banco')('estoque', 'SA_ESTOQUE').collection('telegram_acessos');
const listaEnv = () => String(E.TELEGRAM_USERS || '').split(',').map(p => p.split(':').map(x => x.trim())).filter(p => p[0] && p[1]);
const admins = () => E.TELEGRAM_ADMIN ? E.TELEGRAM_ADMIN.split(',').map(x => x.trim()) : listaEnv().slice(0, 1).map(p => p[0]);
const nomeAreas = a => [...a].map(x => ({ m: 'Manutenção', e: 'Estoque', c: 'Chuva' })[x]).filter(Boolean).join(', ');
async function usuario(id) {
  const p = listaEnv().find(x => x[0] === String(id));
  if (p) return { nome: p[1], areas: p[2] || 'mec' };
  const d = await acessos().doc(String(id)).get();
  if (d.exists && d.data().status === 'aprovado') return { nome: d.data().nome, areas: d.data().areas || 'mec' };
}
async function pedirAcesso(de, chat) {
  const ref = acessos().doc(String(de.id)), d = await ref.get();
  const st = d.exists ? d.data().status : '';
  const dizer = text => tg('sendMessage', { chat_id: chat, text });
  if (st === 'negado') return dizer('Seu acesso não foi liberado. Fale com o administrador.');
  if (st === 'pendente') return dizer('Seu pedido já foi enviado. Aguarde o administrador aprovar.');
  const nome = [de.first_name, de.last_name].filter(Boolean).join(' ') || 'Sem nome';
  await ref.set({ nome, usuario: de.username || '', status: 'pendente', criado: Date.now() });
  await dizer('Pedido de acesso enviado ao administrador. Você será avisado aqui quando for aprovado.');
  for (const a of admins()) await tg('sendMessage', { chat_id: a, text: `🔔 Pedido de acesso: ${nome}${de.username ? ' (@' + de.username + ')' : ''}\nQuais áreas liberar?`, reply_markup: { inline_keyboard: [
    [{ text: '✅ Tudo', callback_data: `ap:${de.id}:mec` }],
    [{ text: '🔧 Manutenção', callback_data: `ap:${de.id}:m` }, { text: '📦 Estoque', callback_data: `ap:${de.id}:e` }, { text: '🌧️ Chuva', callback_data: `ap:${de.id}:c` }],
    [{ text: '❌ Negar', callback_data: `ng:${de.id}` }]] } });
}
async function decidir(cb) {
  const [op, id, areas] = cb.data.split(':'), chat = cb.message.chat.id;
  const ref = acessos().doc(id), d = await ref.get();
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cb.message.message_id });
  if (!d.exists) return tg('sendMessage', { chat_id: chat, text: 'Pedido não encontrado.' });
  const alvo = d.data(), ok = op === 'ap' && /^[mec]+$/.test(areas || '');
  await ref.update(ok ? { status: 'aprovado', areas, aprovadoPor: String(cb.from.id), em: Date.now() } : { status: 'negado', em: Date.now() });
  const remover = op === 'rv';
  await tg('sendMessage', { chat_id: chat, text: ok ? `✅ ${alvo.nome} liberado(a): ${nomeAreas(areas)}.` : remover ? `🗑️ ${alvo.nome} removido(a).` : `❌ ${alvo.nome} sem acesso.` });
  await tg('sendMessage', { chat_id: id, text: ok ? `✅ Seu acesso foi liberado (${nomeAreas(areas)}). Mande /start para ver como usar.` : remover ? 'Seu acesso foi removido pelo administrador.' : 'Seu acesso não foi liberado.' });
}
// administrador troca as áreas de quem já está cadastrado (botão "Áreas de ..." em /usuarios)
async function editarAreas(cb) {
  const id = cb.data.split(':')[1], chat = cb.message.chat.id;
  const d = await acessos().doc(id).get();
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  if (!d.exists) return tg('sendMessage', { chat_id: chat, text: 'Pessoa não encontrada.' });
  const x = d.data(), b = (t, a) => ({ text: t, callback_data: `ap:${id}:${a}` });
  await tg('sendMessage', { chat_id: chat, text: `Áreas de ${x.nome}: hoje ${nomeAreas(x.areas || 'mec') || 'nenhuma'}.\nQuais áreas liberar agora?`, reply_markup: { inline_keyboard: [
    [b('✅ Tudo', 'mec')],
    [b('🔧 Manutenção', 'm'), b('📦 Estoque', 'e'), b('🌧️ Chuva', 'c')],
    [b('🔧📦 Manut.+Estoque', 'me'), b('🔧🌧️ Manut.+Chuva', 'mc')],
    [b('📦🌧️ Estoque+Chuva', 'ec')]] } });
}
async function avisarAdmins(quem, texto) {
  const resumo = String(texto || '').split('\n').filter(l => l.trim() && !/^Confirma\?/.test(l) && !/^🎙️ Entendi/.test(l)).join('\n');
  for (const a of admins()) await tg('sendMessage', { chat_id: a, text: `👤 ${quem} registrou:\n${resumo}` });
}
async function listar(chat) {
  const todos = (await acessos().get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const linhas = [`👑 Administradores: ${listaEnv().filter(p => admins().includes(p[0])).map(p => p[1]).join(', ') || '-'}`];
  const botoes = [];
  for (const x of todos.filter(x => x.status === 'aprovado')) { linhas.push(`✅ ${x.nome} (${nomeAreas(x.areas)})`); botoes.push([{ text: `✏️ Áreas de ${x.nome}`, callback_data: `ed:${x.id}` }, { text: '❌ Remover', callback_data: `rv:${x.id}` }]); }
  for (const x of todos.filter(x => x.status === 'negado')) { linhas.push(`🚫 ${x.nome}`); botoes.push([{ text: `✅ Liberar ${x.nome}`, callback_data: `ap:${x.id}:mec` }]); }
  if (linhas.length === 1) linhas.push('Ninguém mais cadastrado ainda.');
  return tg('sendMessage', { chat_id: chat, text: linhas.join('\n'), reply_markup: botoes.length ? { inline_keyboard: botoes } : undefined });
}
// impede que o Telegram reenvie o mesmo áudio e ele seja processado de novo.
// Se a função foi interrompida no meio (estado "proc" há mais de 90 s), o reenvio é processado.
// Na coleção telegram_updates, crie no Firebase uma política de TTL no campo "expira" para apagar os antigos.
const bancoTg = () => require('./_banco')('estoque', 'SA_ESTOQUE');
async function repetido(id) {
  const ref = bancoTg().collection('telegram_updates').doc(String(id)), agora = Date.now();
  const novo = { criado: agora, estado: 'proc', expira: require('firebase-admin').firestore.Timestamp.fromMillis(agora + 7 * 864e5) };
  try { await ref.create(novo); return false; }
  catch (e) {
    if (e.code !== 6) throw e;
    const x = (await ref.get()).data() || {};
    if (x.estado === 'proc' && agora - (x.criado || 0) > 90000) { await ref.update({ criado: agora }); return false; }
    // ainda em andamento: o Telegram precisa tentar de novo mais tarde, senão a mensagem se perde
    return x.estado === 'proc' ? 'andamento' : true;
  }
}
// grava no banco do app o endereço deste servidor, para o botão "Máquina parada" saber para onde enviar
let anunciado = false;
async function anunciar(host) {
  if (anunciado || !host) return;
  try { await require('./_banco')('manutencao', 'SA_MANUTENCAO').collection('configApp').doc('botParada').set({ url: `https://${host}/api/botao-app` }); anunciado = true; }
  catch (e) { console.error(e); }
}
// menu de comandos que aparece ao digitar "/" no Telegram (uma vez por inicialização do servidor; admins veem 2 a mais)
let comandosOk = false;
async function comandos() {
  if (comandosOk) return; comandosOk = true;
  const base = [['os', 'Ordens de serviço'], ['minhas', 'Minhas O.S. em aberto'], ['paradas', 'Máquinas paradas'], ['resumo', 'Resumo do dia'], ['colheita', 'Resumo da colheita'], ['gado', 'Resumo do rebanho'], ['avisos', 'Resumo do dia e revisões'], ['start', 'Como usar o bot']].map(([command, description]) => ({ command, description }));
  try {
    await tg('setMyCommands', { commands: base });
    for (const a of admins()) await tg('setMyCommands', { commands: [...base, { command: 'alertas', description: 'Manutenções vencidas (admin)' }, { command: 'atividades', description: 'O que os membros fizeram (admin)' }, { command: 'usuarios', description: 'Quem tem acesso (admin)' }], scope: { type: 'chat', chat_id: Number(a) } });
  } catch (e) { console.error('comandos', e.message); }
}
const concluido = id => bancoTg().collection('telegram_updates').doc(String(id)).update({ estado: 'ok' });

const LUBRIFICANTE = /\b(0|5|10|15|20|25)\s*[wx]\s*-?\s*\d{2}\b|hidr[aá]ulic|tran?s?miss|\bgraxa|[oó]leo (de )?(motor|68|90|140)\b/i;
const CLASSIFICA = 'Classifique o assunto. Responda só JSON {"area":"m|p|o|e|c|k|h|g|?"}. o = ordens de serviço (O.S., OS): ver, listar ou consultar O.S. em aberto, finalizadas, pausadas, de uma máquina ou pelo número; ou pedir para abrir uma O.S. Se a pessoa citar O.S. ou ordem de serviço, é sempre o (tem prioridade sobre p e m). p = máquina, trator, colheitadeira, caminhão ou implemento parado, quebrado ou com qualquer problema ou defeito; máquina que voltou a funcionar; pergunta sobre quais máquinas estão paradas. Tem prioridade sobre m. m = máquinas, tratores, horímetro, abastecimento e diesel das máquinas, manutenção, revisão, peças, filtros, óleo. e = insumos agrícolas (defensivos, herbicida, fungicida, adubo, MAP, ureia, cloreto, calcário, semente, produtos químicos), entrada, saída, empréstimo, devolução, nota fiscal, saldo, "quanto tem de" um produto, empréstimos pendentes ("quem está devendo"), consumo, gastos ou aplicação de insumos por talhão, área ou fazenda ("o que foi gasto no talhão tal", ou só o nome de um talhão) e relatório de estoque. c = chuva, pluviômetro, milímetros, acumulado de chuva. k = caderno de talhão: ver a ficha ou os dados de plantio de um talhão (data de plantio, variedade, sementes por metro, stand final, espaçamento, adubo na linha ou a lanço) e anotar adubo de cobertura ou aplicações numeradas (1ª, 2ª... até 10ª aplicação) feitas no talhão. Se a pessoa disser "caderno", é sempre k (tem prioridade sobre e). h = colheita: cargas colhidas, sacas, sacas por hectare, produtividade, tickets de balança, fretes, viagens e motoristas da colheita. Tem prioridade sobre e e k quando falar em colheita, sacas ou frete. g = pecuária: gado, boi, vaca, bezerro, rebanho, cabeças, pasto, brinco, pesagem de animal, vacina, vermífugo, IATF, parto, prenhez, sal mineral ou ração do gado, GTA, compra e venda de animais. Tem prioridade sobre e e m. Foto de GTA = g. ? = não dá para saber. Pergunta de quantidade ou saldo de um produto agrícola é sempre e. Foto de horímetro = m. Foto de nota de insumos = e. Foto de ticket de balança (pesagem de caminhão carregado de grãos, com bruto e tara) = h. Foto de pluviômetro = c. Óleo mineral, óleo vegetal, adjuvante e outros produtos de calda são sempre estoque (e), não manutenção.';

// ---- memória curta da conversa: ajuda o bot a entender respostas curtas ("Rio da vida") ----
// Guarda, por pessoa, o último pedido em texto e a última resposta do bot (coleção telegram_conversa, 1 documento por pessoa).
// Só junta as mensagens se o bot tiver feito uma pergunta/pedido de informação há menos de 10 minutos.
const { AsyncLocalStorage } = require('async_hooks');
const captura = new AsyncLocalStorage();
if (!globalThis.fetch.__captura) {
  const original = globalThis.fetch;
  const f = (url, op) => {
    try {
      const st = captura.getStore();
      if (st && String(url).includes('/sendMessage') && typeof op?.body === 'string') { const b = JSON.parse(op.body); if (b.text && String(b.chat_id) === String(st.chat)) { st.resposta = b.text; (st.todas = st.todas || []).push(b.text); } }
    } catch (_) {}
    return original(url, op);
  };
  f.__captura = true;
  globalThis.fetch = f;
}
// o administrador acompanha a conversa dos membros (para desligar: variável ESPELHAR_ADMINS = 0 na Vercel)
async function espelhar(u, de, texto) {
  if (E.ESPELHAR_ADMINS === '0') return;
  for (const a of admins()) if (String(a) !== String(de.id)) await tg('sendMessage', { chat_id: a, text: `👤 ${u.nome}\n${texto}`.slice(0, 3900) }).catch(() => {});
}
// ---- registro de atividades dos membros (coleção telegram_atividades) ---- consulta: /atividades
const atividades = () => bancoTg().collection('telegram_atividades');
const FUSO = 'America/Fortaleza';
const diaDe = t => new Date(t).toLocaleDateString('en-CA', { timeZone: FUSO });
const semAcento = t => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function descrever(msg, cb) {
  if (cb) {
    const botao = (cb.message?.reply_markup?.inline_keyboard || []).flat().find(b => b.callback_data === cb.data);
    return `👆 Tocou em "${botao?.text || cb.data}": ${String(cb.message?.text || '').slice(0, 200)}`;
  }
  return [msg.voice || msg.audio ? '🎙️ (áudio)' : '', msg.photo ? '📷 (foto)' : '', msg.document ? '📎 (arquivo)' : '', msg.text || msg.caption || ''].filter(Boolean).join(' ');
}
// /atividades [nome] [hoje|ontem|semana|mes]
async function relatorioAtividades(chat, args) {
  const palavras = semAcento(args).split(/\s+/).filter(Boolean);
  const periodo = palavras.find(p => ['hoje', 'ontem', 'semana', 'mes'].includes(p)) || 'hoje';
  const nome = palavras.filter(p => p !== periodo).join(' ');
  const agora = Date.now(), hoje = diaDe(agora);
  const desde = { hoje: hoje, ontem: diaDe(agora - 864e5), semana: diaDe(agora - 6 * 864e5), mes: diaDe(agora - 29 * 864e5) }[periodo];
  const inicio = Date.parse(desde + 'T00:00:00-03:00');
  const docs = (await atividades().where('t', '>=', inicio).orderBy('t', 'desc').limit(500).get()).docs.map(d => d.data());
  const lista = docs.filter(x => (periodo !== 'ontem' || diaDe(x.t) === desde) && (!nome || semAcento(x.nome).includes(nome))).slice(0, 60).reverse();
  const enviar = text => tg('sendMessage', { chat_id: chat, text });
  const rotulo = { hoje: 'hoje', ontem: 'ontem', semana: 'nos últimos 7 dias', mes: 'nos últimos 30 dias' }[periodo];
  if (!lista.length) return enviar(`Nenhuma atividade ${rotulo}${nome ? ' de "' + nome + '"' : ''}.`);
  const corta = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  let bloco = `📋 Atividades ${rotulo} (${lista.length})`;
  for (const x of lista) {
    const quando = new Date(x.t).toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const item = `\n\n${quando} · ${x.nome}\n${corta(x.entrada, 200)}${x.resposta ? '\n↳ ' + corta(x.resposta, 200) : ''}${x.erro ? '\n⚠️ Erro: ' + corta(x.erro, 100) : ''}`;
    if (bloco.length + item.length > 3900) { await enviar(bloco); bloco = item.trim(); }
    else bloco += item;
  }
  return enviar(bloco);
}
const conversa = id => bancoTg().collection('telegram_conversa').doc(String(id));
const pediuInfo = r => /\?|informe|diga|mande o pedido|especifique|faltou|preciso/i.test(r) && !/Confirma\?/.test(r);

// agradecimento ou cumprimento sozinho: responde com educação, sem chamar a IA
function cortesia(texto, nome) {
  const t = semAcento(texto).replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const primeiro = String(nome || '').split(' ')[0];
  if (/^((ok|certo|blz|beleza|show|top|perfeito) )?((muito )?obrigad[oa]|obg|vlw|valeu|agradecid[oa])( (mesmo|viu|amigo|demais|pela informacao))?$/.test(t)) return `De nada, ${primeiro}! 👍`;
  const oi = t.match(/^(?:(?:oi|ola) )?(bom dia|boa tarde|boa noite)$|^(oi|ola)$/);
  if (oi) return `${oi[1] ? oi[1][0].toUpperCase() + oi[1].slice(1) : 'Olá'}, ${primeiro}! Como posso ajudar?`;
  return '';
}

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    if (!E.WEBHOOK_SECRET || req.query.setup !== E.WEBHOOK_SECRET) return res.status(403).send('negado');
    return res.json(await tg('setWebhook', { url: `https://${req.headers.host}/api/telegram`, secret_token: E.WEBHOOK_SECRET }));
  }
  if (!E.WEBHOOK_SECRET || req.headers['x-telegram-bot-api-secret-token'] !== E.WEBHOOK_SECRET) return res.status(403).end();
  const msg = req.body.message, cb = req.body.callback_query;
  const de = (msg || cb)?.from, chat = msg?.chat.id || cb?.message.chat.id;
  const cmd = msg?.text ? msg.text.trim().split(/[\s@]/)[0].toLowerCase() : '';
  let marcar = false, pendOS = null, reg = null, vigia = null, visto = false;
  const st = { resposta: '', chat, todas: [] };
  const dizer = text => tg('sendMessage', { chat_id: chat, text, reply_to_message_id: msg?.message_id, allow_sending_without_reply: true });
  await anunciar(req.headers.host);
  await comandos();
  try {
    // privacidade: o bot só conversa no privado, para que ninguém veja a conversa de ninguém
    const tipo = (msg?.chat || cb?.message?.chat)?.type;
    if (de && tipo && tipo !== 'private') { if (msg?.text?.startsWith('/')) await dizer('Fale comigo no privado: aqui as mensagens apareceriam para todos.'); }
    else if (de && (visto = await repetido(req.body.update_id)) === 'andamento') return res.status(503).end();
    else if (de && !visto) {
      marcar = true;
      // a Vercel encerra a função aos 60 s sem avisar: aos 50 s o bot avisa a pessoa
      vigia = setTimeout(() => {
        dizer('⏳ Está demorando mais que o normal. Se a resposta não chegar em 1 minuto, mande de novo.').catch(console.error);
        concluido(req.body.update_id).catch(console.error);
      }, 50000);
      const u = await usuario(de.id);
      // responde o toque no botão quando não há o que fazer, para ele não ficar "carregando"
      const negar = () => tg('answerCallbackQuery', { callback_query_id: cb.id, text: 'Você não tem acesso a essa função.', show_alert: true });
      if (!u) { if (msg) await pedirAcesso(de, chat); else if (cb) await negar(); }
      else {
      captura.enterWith(st);
      // anota o que cada membro fez (os administradores não entram)
      if (!admins().includes(String(de.id)) && (msg || cb)) reg = await atividades().add({ t: Date.now(), id: String(de.id), nome: u.nome, entrada: descrever(msg, cb).slice(0, 600) }).catch(() => null);
      if (cb) {
        if (/^(ap|ng|rv):/.test(cb.data)) { if (admins().includes(String(de.id))) await decidir(cb); else await negar(); }
        else if (/^ed:/.test(cb.data)) { if (admins().includes(String(de.id))) await editarAreas(cb); else await negar(); }
        else {
          const area = cb.data.split(':')[2];
          if (AREAS[area] && u.areas.includes(permissao(area))) {
            const r = await AREAS[area]().botao(cb, u.nome, { tg });
            // quando outra pessoa confirma um registro, os administradores recebem uma linha com o resumo
            if (/^(ok|no):/.test(cb.data)) await espelhar(u, de, `${cb.data.startsWith('ok:') ? '✅ Confirmou' : '❌ Cancelou'}: ${String(r?.result?.text || '').slice(0, 300)}`);
          } else await negar();
        }
      } else if (cmd === '/atividades' && admins().includes(String(de.id))) {
        await relatorioAtividades(chat, msg.text.trim().replace(/^\/atividades(@\S+)?/i, ''));
      } else if (cmd === '/usuarios' && admins().includes(String(de.id))) {
        await listar(chat);
      } else if (cmd === '/alertas' && admins().includes(String(de.id))) {
        await dizer('Conferindo as manutenções…');
        const r = await require('./alertas').enviar([String(de.id)]);
        if (r === 'sem alertas hoje') await dizer('✅ Nenhuma manutenção vencida ou perto de vencer.');
      } else if (cmd === '/os') {
        if (!u.areas.includes('m')) await dizer('Você não tem acesso a essa área.');
        else await AREAS.o().comando(chat, msg.text.trim().replace(/^\/os(@\S+)?/i, '').trim());
      } else if (cmd === '/minhas') {
        if (!u.areas.includes('m')) await dizer('Você não tem acesso a essa área.');
        else await AREAS.o().minhas(chat, u.nome);
      } else if (cmd === '/resumo') {
        if (!u.areas.includes('m')) await dizer('Você não tem acesso a essa área.');
        else await AREAS.o().resumo(chat);
      } else if (cmd === '/avisos') {
        if (!u.areas.includes('m')) await dizer('Você não tem acesso a essa área.');
        else await AREAS.o().avisos(chat, de.id);
      } else if (cmd === '/semana') {
        await require('./_semana').enviar([String(de.id)]);
      } else if (cmd === '/id') {
        await dizer(`Seu ID: ${de.id}\nID desta conversa: ${chat}`);
      } else if (cmd === '/cancelar') {
        await AREAS.o().cancelarPendente(de.id);
        await dizer('Ok, cancelado.');
      } else if (cmd === '/colheita') {
        if (!u.areas.includes('e')) await dizer('Você não tem acesso a essa área.');
        else await AREAS.h().mensagem(msg, u.nome, { tg, admin: admins().includes(String(de.id)) });
      } else if (cmd === '/gado') {
        if (!u.areas.includes('e')) await dizer('Você não tem acesso a essa área.');
        else await AREAS.g().mensagem(msg, u.nome, { tg });
      } else if (cmd === '/paradas') {
        if (!u.areas.includes('m')) await dizer('Você não tem acesso a essa área.');
        else await AREAS.p().listar(chat);
      } else if (cmd === '/start') {
        await dizer(`Olá, ${u.nome}! Mande áudio, texto ou foto.\n🔧 "Trator 5 está com 1250 horas"\n🔴 "Trator de esteira parado, problema na transmissão" (ver todas: /paradas)\n🧾 "O.S. em aberto" ou /os (ordens de serviço) · /minhas (as suas) · /resumo (resumo do dia)\n🔔 /avisos liga ou desliga o resumo do dia e as revisões\n📦 "Saída de 20 litros de glifosato..."\n🌧️ "Choveu 32 mm hoje na Bacabal"\n📒 "Caderno do talhão 2" ou "2ª aplicação no talhão 2: glifosato 2 L/ha"\n🐂 "Quantas cabeças no pasto 1?" ou "Nasceram 3 bezerros no pasto 2" (/gado)\n📄 "Relatório de estoque", "relatório de chuva do mês" ou "relatório das máquinas" (PDF)\nUm assunto por mensagem.\nℹ️ O administrador acompanha as mensagens deste bot.`);
      } else if (msg?.text && cortesia(msg.text, u.nome)) {
        await dizer(cortesia(msg.text, u.nome));
      } else if (msg && !msg.photo && !msg.document && u.areas.includes('m') && (pendOS = await AREAS.o().pendente(de.id))) {
        // a pessoa tocou em "✔ Concluir" numa O.S. e esta mensagem (texto ou áudio) é o serviço feito
        await AREAS.o().concluirPendente(pendOS, msg, u.nome, de.id);
      } else if (msg?.text && require('./_mapa').pedido(msg.text)) {
        // KML / mapa em PDF do talhão (mesma permissão do caderno de talhão)
        if (!u.areas.includes('e')) await dizer('Você não tem acesso a essa área.');
        else await require('./_mapa').mensagem(chat, msg.text, u.nome);
        await espelhar(u, de, `💬 ${msg.text}`);
      } else {
        let partes = await lerPartes(msg), msgIA = msg;
        const soTexto = !!msg.text && !msg.voice && !msg.audio && !msg.photo && !msg.document;
        let ctx = null, areaFixa = '';
        if (soTexto) { const d = await conversa(de.id).get().catch(() => null); ctx = d?.exists ? d.data() : null; }
        if (ctx && AREAS[ctx.area] && Date.now() - (ctx.t || 0) < 10 * 60000 && pediuInfo(ctx.resposta || '') && msg.text.trim().split(/\s+/).length <= 12) {
          // a mensagem sozinha é de outro assunto? então é um pedido novo e não se junta com o anterior
          const sozinha = (await ia(CLASSIFICA, partes)).area;
          if (!AREAS[sozinha] || sozinha === ctx.area) {
            const junto = `Pedido anterior: ${ctx.texto}\nResposta dada agora à pergunta do assistente: ${msg.text}\n(Se a resposta de agora já for um pedido completo por si só, ignore o pedido anterior.)`.slice(0, 900);
            msgIA = { ...msg, text: junto }; partes = [{ text: junto }]; areaFixa = ctx.area;
          } else areaFixa = sozinha; // já classificado: não chama a IA de novo
        }
        if (!partes.length) await dizer('Mande áudio, texto, foto ou PDF.');
        else {
          const c = areaFixa ? { area: areaFixa } : await ia(CLASSIFICA + ' Se a mensagem for áudio, inclua também "texto" com a transcrição exata.', partes);
          // lubrificante de máquina é peça da manutenção, nunca insumo de calda
          const dito = `${msg.text || msg.caption || ''} ${c.texto || ''}`;
          const area = (c.area === 'e' || c.area === '?') && LUBRIFICANTE.test(dito) ? 'm' : c.area;
          if ((msg.voice || msg.audio) && require('./_mapa').pedido(dito)) {
            if (!u.areas.includes('e')) await dizer('Você não tem acesso a essa área.');
            else await require('./_mapa').mensagem(chat, dito, u.nome);
          }
          else if (!AREAS[area]) await dizer('É sobre manutenção, estoque, chuva, colheita, gado ou caderno de talhão? Mande o pedido completo.');
          else if (!u.areas.includes(permissao(area))) await dizer('Você não tem acesso a essa área.');
          else await als.run(msg.message_id, () => AREAS[area]().mensagem(msgIA, u.nome, { tg: (m, b) => tg(m, m === 'sendMessage' ? { ...b, reply_to_message_id: msg.message_id, allow_sending_without_reply: true } : b), ia, partes, admin: admins().includes(String(de.id)), estoque: u.areas.includes(permissao('e')) }));
          if (soTexto && AREAS[area]) await conversa(de.id).set({ texto: (msgIA === msg ? msg.text : ctx.texto + ' ' + msg.text).slice(0, 600), area, resposta: String(st.resposta || '').slice(0, 600), t: Date.now() }).catch(() => {});
          else await conversa(de.id).delete().catch(() => {});
          { const entrada = [msg.voice || msg.audio ? '🎙️ (áudio)' : '', msg.photo ? '📷 (foto)' : '', msg.document ? '📎 (arquivo)' : '', msg.text || msg.caption || ''].filter(Boolean).join(' ');
            await espelhar(u, de, `💬 ${entrada}\n🤖 ${st.todas.join('\n') || '(sem resposta)'}`); }
        }
      }
      if (reg) await reg.update({ resposta: st.todas.join(' ').slice(0, 600) }).catch(() => {});
      }
    }
  } catch (e) {
    console.error(e);
    if (reg) await reg.update({ erro: String(e.message).slice(0, 200) }).catch(() => {});
    await dizer('⚠️ Deu erro: ' + e.message).catch(console.error);
  }
  clearTimeout(vigia);
  if (marcar) await concluido(req.body.update_id).catch(() => {});
  res.status(200).end();
};
module.exports.config = { maxDuration: 60 };
