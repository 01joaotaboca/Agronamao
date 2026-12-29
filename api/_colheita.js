// Colheita no bot: só consulta. Lê a coleção colheitaCargas que o app grava.
const COL = 'colheitaCargas';
const banco = () => require('./_banco')('manutencao', 'SA_MANUTENCAO');
const num = (v, d = 0) => Number(v || 0).toLocaleString('pt-BR', { maximumFractionDigits: d });
const rs = v => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const br = d => String(d).split('-').reverse().join('/');
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
// valor do frete e limites de alerta: os mesmos que o app grava em config/colheita
const PADRAO = { valorT: 0, umidMax: 14, ardMax: 8 };
const lerCfg = async () => ({ ...PADRAO, ...((await banco().collection('config').doc('colheita').get()).data() || {}) });
const admins = () => process.env.TELEGRAM_ADMIN ? process.env.TELEGRAM_ADMIN.split(',').map(x => x.trim()) : String(process.env.TELEGRAM_USERS || '').split(',').slice(0, 1).map(p => p.split(':')[0].trim()).filter(Boolean);
const alertas = (c, k) => [k.umidMax && c.umidade > k.umidMax && `⚠️ Umidade alta: ${num(c.umidade, 1)}% (limite ${num(k.umidMax, 1)}%)`, k.ardMax && c.ardidos > k.ardMax && `⚠️ Ardidos altos: ${num(c.ardidos, 1)}% (limite ${num(k.ardMax, 1)}%)`].filter(Boolean).join('\n');
const mesmoPeso = (L, c) => c.bruto && c.tara && L.find(x => x.data === c.data && x.bruto === c.bruto && x.tara === c.tara);
const diaDe = t => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });

function resumoDia(cargas, k, dia = diaDe(Date.now())) {
  const L = cargas.filter(c => c.criado && diaDe(c.criado) === dia);
  if (!L.length) return '';
  const avisos = L.map(c => alertas(c, k) && `\n\n${c.placa} · ${c.talhao}\n${alertas(c, k)}`).filter(Boolean).join('');
  return `📊 Lançado em ${br(dia)}\n\n` + relatorio(L.map(c => ({ ...c, area: 0 }))).replace(/\nPara ver carga por carga.*$/, '') + avisos;
}

// um PDF por motorista e placa, só com as viagens ainda não pagas
async function acerto(chat, cargas, f, valor, dizer) {
  const { enviarPDF } = require('./_comum');
  if (!valor) return dizer('Defina o valor do frete: /colheita valor 70');
  const G = {};
  for (const c of filtrar(cargas, f).filter(c => !c.pago && c.tara && c.bruto > c.tara).reverse()) (G[norm(c.motorista) + '|' + norm(c.placa)] ||= []).push(c);
  const grupos = Object.values(G);
  if (!grupos.length) return dizer('Nenhuma viagem pendente com bruto e tara para esse pedido.');
  for (const L of grupos.slice(0, 5)) {
    const kg = L.reduce((s, c) => s + c.bruto - c.tara, 0), { motorista: m, placa: p } = L[0];
    const frete = rs(valor * kg / 1000), dir = 'right';
    const pdf = await require('./_pdf').gerarRelatorio({
      titulo: 'Acerto de Frete', subtitulo: `${m} · ${p}`, orientacao: 'retrato',
      meta: [['Período', `${br(L[0].data)} a ${br(L[L.length - 1].data)}`]],
      resumo: [{ rotulo: 'Viagens', valor: L.length }, { rotulo: 'Toneladas', valor: num(kg / 1000, 3) }, { rotulo: 'Valor por tonelada', valor: rs(valor) }, { rotulo: 'Frete', valor: frete }],
      colunas: [['Data', 1.2], ['Ticket', 1.5], ['Talhão', 1.3], ['Bruto', 1, dir], ['Tara', 1, dir], ['Peso (kg)', 1.1, dir], ['Valor', 1.3, dir]].map(([titulo, peso, alinhar]) => ({ titulo, peso, alinhar })),
      linhas: L.map(c => [br(c.data), c.ticket || '-', c.talhao, num(c.bruto), num(c.tara), num(c.bruto - c.tara), rs(valor * (c.bruto - c.tara) / 1000)]),
      total: ['TOTAL', '', `${L.length} viagem(ns)`, '', '', num(kg), frete],
      observacao: 'Valor antes de adiantamento e diesel.',
      assinatura: `Assinatura do motorista: ${m}`,
    });
    await enviarPDF(chat, pdf, `frete-${norm(m)}-${norm(p)}.pdf`, `${m} · ${p} · ${rs(valor * kg / 1000)}`);
  }
  if (grupos.length > 5) await dizer(`São ${grupos.length} motoristas; enviei 5. Peça pelo nome: /colheita acerto nome`);
}

const REGRAS = 'Extraia o filtro de uma consulta sobre a colheita. Responda só JSON {"de":"AAAA-MM-DD","ate":"AAAA-MM-DD","talhao":"","motorista":"","placa":"","ticket":"","frete":false,"valor":0,"detalhe":false,"foto":false,"lancar":false,"pdf":false}. frete = true se perguntarem de frete, viagens, motorista ou acerto. valor = valor por tonelada em reais, só se a pessoa disser. detalhe = true se pedirem as cargas uma a uma, todas as informações, tickets, pesos ou a qualidade de cada carga. foto = true se pedirem a foto ou imagem do ticket. pdf = true se pedirem o PDF ou o acerto de frete para enviar. lancar = true se quiserem lançar ou registrar uma carga nova. Deixe "" no que não for citado. Hoje é ';

function filtrar(cargas, f) {
  const tem = (x, q) => !q || norm(x).includes(norm(q));
  return cargas.filter(c => (!f.de || c.data >= f.de) && (!f.ate || c.data <= f.ate) && tem(c.talhao, f.talhao) && tem(c.motorista, f.motorista) && tem(c.placa, f.placa) && tem(c.ticket, f.ticket))
    .sort((a, b) => String(b.data).localeCompare(String(a.data)));
}
// média ponderada pelo peso líquido
function qualidade(L) {
  return [['Umid.', 'umidade'], ['Imp.', 'impureza'], ['Ard.', 'ardidos']].map(([r, k]) => {
    const x = L.filter(c => c[k] != null && c.liquido), p = x.reduce((s, c) => s + c.liquido, 0);
    return p ? `${r} ${num(x.reduce((s, c) => s + c[k] * c.liquido, 0) / p, 1)}%` : '';
  }).filter(Boolean).join(' · ');
}
function detalhar(c, admin) {
  const g = c.pago;
  return `\n\n📄 ${br(c.data)}${c.ticket ? ' · ticket ' + c.ticket : ''}\n${c.talhao}${c.fazenda ? ' · ' + c.fazenda : ''}${c.safra ? ' · safra ' + c.safra : ''}\n${c.motorista} · ${c.placa}\nBruto ${num(c.bruto)} · Tara ${num(c.tara)} · Líquido ${num(c.liquido)} kg (${num(c.liquido / 60, 1)} sc)\nUmid. ${num(c.umidade, 1)}% · Imp. ${num(c.impureza, 1)}% · Ard. ${num(c.ardidos, 1)}%` +
    (admin ? (g ? `\n✅ Frete pago em ${br(g.data)} a ${rs(g.valorT)}/t` : '\n⏳ Frete pendente') : '');
}
// pagamentos já feitos: os descontos vêm repetidos em cada viagem, então conta uma vez por pagamento e motorista
function pagos(L) {
  const P = {}, dec = v => Number(String(v || 0).replace(',', '.')) || 0;
  for (const c of L.filter(c => c.pago)) {
    const g = c.pago, r = P[g.id + '|' + norm(c.motorista) + '|' + norm(c.placa)] ||= { g, m: c.motorista, p: c.placa, n: 0, kg: 0 };
    r.n++; r.kg += c.bruto > c.tara && c.tara ? c.bruto - c.tara : 0;
  }
  return Object.values(P).map(r => { const total = r.g.valorT * r.kg / 1000, a = dec(r.g.adiant), d = dec(r.g.diesel);
    return `\n\n✅ ${br(r.g.data)} · ${r.m} · ${r.p}\n${r.n} viagem(ns) · ${num(r.kg / 1000, 3)} t · frete ${rs(total)}\nAdiantamento ${rs(a)} · Diesel ${rs(d)}\nPago: ${rs(total - a - d)}`; }).join('');
}

function relatorio(cargas, f = {}, admin = false) {
  const L = filtrar(cargas, f);
  if (!L.length) return '🌾 Nenhuma carga de colheita encontrada.';
  const periodo = f.de || f.ate ? `\n📅 ${f.de ? br(f.de) : 'início'} a ${f.ate ? br(f.ate) : 'hoje'}` : '';
  if (f.frete) {
    if (!admin) return 'Só o administrador pode consultar os fretes.';
    const M = {}, valor = Number(f.valor) || 0;
    for (const c of L) {
      const r = M[norm(c.motorista) + '|' + norm(c.placa)] ||= { m: c.motorista, p: c.placa, n: 0, kg: 0, sem: 0, pagas: 0 };
      if (c.pago) { r.pagas++; continue; }
      const kg = c.bruto && c.tara && c.bruto > c.tara ? c.bruto - c.tara : 0;
      r.n++; r.kg += kg; if (!kg) r.sem++;
    }
    return '🚚 Fretes pendentes' + periodo + Object.values(M).map(r =>
      `\n\n${r.m} · ${r.p}\n${r.n} viagem(ns) · ${num(r.kg / 1000, 3)} t${valor && r.n ? ' · ' + rs(valor * r.kg / 1000) : ''}${r.pagas ? `\n✅ ${r.pagas} já paga(s)` : ''}${r.sem ? `\n⚠️ ${r.sem} sem bruto ou tara` : ''}`).join('') +
      (pagos(L) ? '\n\n— Já pagos —' + pagos(L) : '') +
      (valor ? '\n\nValores antes de adiantamento e diesel.' : '\n\nPara ver em reais, diga o valor: "fretes a 70 a tonelada".');
  }
  if (f.detalhe || f.ticket) return `🌾 Cargas${periodo} (${L.length})` + L.map(c => detalhar(c, admin)).join('');
  const T = {};
  for (const c of L) {
    const t = T[c.talhaoId + '|' + (c.safra || '')] ||= { nome: c.talhao, safra: c.safra, ha: c.area, l: [], q: 0, kg: 0 };
    t.l.push(c);
    t.q++; t.kg += c.liquido || 0;
  }
  const kg = L.reduce((s, c) => s + (c.liquido || 0), 0);
  const parcial = f.de || f.ate || f.motorista || f.placa;
  return `🌾 Colheita${periodo}\n${L.length} carga(s) · ${num(kg)} kg · ${num(kg / 60, 1)} sc` + Object.values(T).map(t =>
    `\n\n${t.nome}${t.safra ? ' (safra ' + t.safra + ')' : ''}\n${t.q} carga(s) · ${num(t.kg / 60, 1)} sc${!parcial && t.ha ? ' · ' + num(t.kg / 60 / t.ha, 1) + ' sc/ha' : ''}${t.ha ? ' · ' + num(t.ha, 2) + ' ha' : ''}\n${qualidade(t.l)}`).join('') +
    `\n\nMédia geral: ${qualidade(L)}\nPara ver carga por carga: /colheita cargas`;
}

// divide respostas longas, sem cortar uma carga no meio
function partir(texto) {
  const out = [''];
  for (const bloco of texto.split('\n\n')) {
    if (out[out.length - 1].length + bloco.length > 3800) out.push('');
    out[out.length - 1] += (out[out.length - 1] ? '\n\n' : '') + bloco;
  }
  return out;
}
async function foto(chat, c) {
  const d = await banco().collection('colheitaFotos').doc(c.id).get();
  const dados = d.exists && String(d.data().foto || '').split(',')[1];
  if (!dados) return false;
  const corpo = new FormData();
  corpo.append('chat_id', String(chat));
  corpo.append('caption', `${br(c.data)} · ticket ${c.ticket || '-'} · ${c.placa}`);
  corpo.append('photo', new Blob([Buffer.from(dados, 'base64')], { type: 'image/jpeg' }), 'ticket.jpg');
  const r = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/sendPhoto`, { method: 'POST', body: corpo });
  return r.ok;
}

// ---------- lançar carga pela foto do ticket ----------
const LER = 'Leia este ticket de balança de grãos do Brasil. Responda só JSON {"ticket":"","data":"AAAA-MM-DD","placa":"","motorista":"","bruto":0,"tara":0,"liquido":0,"umidade":0,"impureza":0,"ardidos":0,"talhao":""}. Pesos em kg, número sem separador de milhar. liquido = peso líquido final já com descontos, quando houver. Se houver duas pesagens, a maior é o bruto e a menor a tara. UMID é umidade, IMP impurezas, ARD ardidos (percentual, não kg). Placa = a do cavalo. talhao = só o que a pessoa escrever na legenda. O que a legenda disser vale mais que o ticket. Deixe "" ou 0 no que não estiver legível. Não invente.';
const n2 = v => Number(String(v ?? '').replace(',', '.')) || 0;
const talhoes = async () => (await banco().collection('cadernoTalhao').get()).docs.map(d => ({ id: d.id, ...d.data() })).filter(t => t.nome);
const nomeT = t => t.nome + (t.fazenda ? ' · ' + t.fazenda : '');
const comTalhao = (c, t) => ({ ...c, talhaoId: t.id, talhao: t.nome, fazenda: t.fazenda || '', safra: t.safra || '', area: n2(t.area) });
const duplicada = (L, c) => c.ticket && L.find(x => x.ticket === c.ticket && x.placa === c.placa);
const todas = async () => (await banco().collection(COL).get()).docs.map(d => d.data());

function confirmar(tg, chat, c, ref, outras, k) {
  const peso = mesmoPeso(outras, c), alta = alertas(c, k);
  const igual = c.ticket && outras.find(x => x.ticket === c.ticket);
  return tg('sendMessage', { chat_id: chat, text: 'Confira com o papel:' + detalhar(c, false) + (alta ? '\n\n' + alta : '') + (peso ? `\n\n⚠️ Possível carga repetida: mesma data, bruto e tara da placa ${peso.placa}${peso.ticket ? ', ticket ' + peso.ticket : ''}.` : '') + (igual ? `\n\n⚠️ O ticket ${c.ticket} já foi lançado na placa ${igual.placa}.` : '') + '\n\nConfirma?', reply_markup: { inline_keyboard: [[
    { text: '✅ Confirmar', callback_data: `ok:${ref}:h` }, { text: '❌ Cancelar', callback_data: `no:${ref}:h` }]] } });
}

async function lancar(msg, nome, { tg, ia, partes }) {
  const chat = msg.chat.id, dizer = text => tg('sendMessage', { chat_id: chat, text });
  if (!msg.photo) return dizer('Envie o ticket como foto (não como arquivo). Toque no clipe 📎 e escolha Câmera ou Galeria.');
  const j = await ia(LER, partes) || {};
  const c = { data: /^\d{4}-\d{2}-\d{2}$/.test(j.data) ? j.data : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' }),
    ticket: String(j.ticket || '').trim(), placa: String(j.placa || '').trim().toUpperCase(), motorista: String(j.motorista || '').trim() };
  for (const k of ['bruto', 'tara', 'liquido', 'umidade', 'impureza', 'ardidos']) c[k] = n2(j[k]);
  if (!c.liquido && c.tara && c.bruto > c.tara) c.liquido = c.bruto - c.tara;
  const falta = [!c.placa && 'placa', !c.motorista && 'motorista', !(c.liquido > 0) && 'peso líquido'].filter(Boolean);
  if (falta.length) return dizer(`Não consegui ler: ${falta.join(', ')}. Envie a foto de novo com a legenda, por exemplo: "motorista João, placa ABC1D23, líquido 40000, talhão 5".`);
  if (c.bruto && c.liquido > c.bruto) return dizer('O líquido ficou maior que o bruto. Envie uma foto mais nítida ou corrija pela legenda.');
  const [tal, outras] = await Promise.all([talhoes(), todas()]);
  if (duplicada(outras, c)) return dizer(`O ticket ${c.ticket} da placa ${c.placa} já foi lançado.`);
  if (!tal.length) return dizer('Nenhum talhão cadastrado no Caderno.');
  const achados = j.talhao ? tal.filter(t => norm(t.nome) === norm(j.talhao)) : [];
  const um = achados.length === 1 ? comTalhao(c, achados[0]) : null;
  const ref = await banco().collection('telegram_pendentes').add({ uid: String(msg.from.id), criado: Date.now(),
    itens: { c: um || c, file_id: msg.photo[msg.photo.length - 1].file_id, talhoes: um ? [] : tal.slice(0, 60).map(t => t.id) } });
  if (um) return confirmar(tg, chat, um, ref.id, outras, await lerCfg());
  const botoes = tal.slice(0, 60).map((t, i) => [{ text: nomeT(t), callback_data: `tl:${ref.id}.${i}:h` }]);
  return tg('sendMessage', { chat_id: chat, text: 'De qual talhão é essa carga?', reply_markup: { inline_keyboard: botoes } });
}

async function mensagem(msg, nome, { tg, ia, partes, admin }) {
  if (msg.photo || msg.document?.mime_type?.startsWith('image/')) return lancar(msg, nome, { tg, ia, partes });
  let f = {};
  const t = msg.text || '';
  const chat = msg.chat.id, dizer = text => tg('sendMessage', { chat_id: chat, text });
  const k = await lerCfg();
  if (/^\/colheita/i.test(t)) {
    const arg = t.replace(/^\/colheita(@\S+)?/i, '').trim();
    const aj = arg.match(/^(valor|umidade|ardidos)\s+([\d.,]+)$/i);
    if (aj) {
      if (!admin) return dizer('Só o administrador altera o valor e os limites.');
      const campo = { valor: 'valorT', umidade: 'umidMax', ardidos: 'ardMax' }[aj[1].toLowerCase()], v = Number(aj[2].replace(',', '.'));
      if (!Number.isFinite(v)) return dizer('Número inválido.');
      await banco().collection('config').doc('colheita').set({ [campo]: v }, { merge: true });
      return dizer(`✅ Salvo: ${aj[1].toLowerCase()} = ${num(v, 2)}. Vale para o bot e o app.`);
    }
    if (/^hoje$/i.test(arg)) return dizer(resumoDia(await todas(), k) || 'Nenhuma carga lançada hoje.');
    const ac = arg.match(/^acerto\s*(.*)$/i);
    f = ac ? { pdf: true, motorista: ac[1] } : { detalhe: /cargas|tudo|detalhe/i.test(arg) };
  } else f = await ia(REGRAS + new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' }) + '.', partes) || {};
  const cargas = (await banco().collection(COL).get()).docs.map(d => d.data());
  if (f.pdf) return admin ? acerto(chat, cargas, f, Number(f.valor) || k.valorT, dizer) : dizer('Só o administrador pode gerar o acerto de frete.');
  if (f.lancar) return dizer('Para lançar, envie a foto do ticket (clipe 📎, Câmera ou Galeria). Na legenda, escreva o talhão.');
  if (f.foto) {
    const L = filtrar(cargas, f).filter(c => c.temFoto);
    if (!L.length) return dizer('Não achei foto de ticket para esse pedido.');
    for (const c of L.slice(0, 5)) if (!(await foto(chat, c))) await dizer(`Não consegui enviar a foto do ticket ${c.ticket || br(c.data)}.`);
    if (L.length > 5) await dizer(`Há ${L.length} fotos; enviei as 5 mais recentes. Peça pelo número do ticket.`);
    return;
  }
  const P = partir(relatorio(cargas, { ...f, valor: f.valor || k.valorT }, admin));
  for (const p of P.slice(0, 8)) await dizer(p);
  if (P.length > 8) await dizer('A lista é grande. Peça por data, talhão ou motorista.');
}
async function botao(cb, nome) {
  const { tg, dizer, tirarBotao, tratarPedido, baixar } = require('./_comum');
  const db = banco(), chat = cb.message.chat.id;
  const [op, id] = cb.data.split(':'), [pid, i] = id.split('.');
  const ref = db.collection('telegram_pendentes').doc(pid), d = await ref.get();
  const p = d.exists && d.data();
  if (p && p.uid !== String(cb.from.id)) return;
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  if (op === 'tl') {
    await tirarBotao(cb);
    const t = p && (await talhoes()).find(x => x.id === p.itens.talhoes[Number(i)]);
    if (!t) return dizer(chat, 'Esse pedido não vale mais. Envie a foto de novo.');
    const c = comTalhao(p.itens.c, t);
    await ref.update({ 'itens.c': c });
    return confirmar(tg, chat, c, pid, await todas(), await lerCfg());
  }
  let foto = '';
  // baixa a foto antes de apagar o pedido: se falhar, o botão continua valendo
  if (op === 'ok' && p) foto = 'data:image/jpeg;base64,' + (await baixar(p.itens.file_id, 'image/jpeg')).inlineData.data;
  const outras = p ? await todas() : [];
  await tirarBotao(cb);
  let repetida = false;
  const { r } = await tratarPedido(db, cb, (t, dados) => {
    const c = dados.itens.c;
    if (duplicada(outras, c)) { repetida = true; return; }
    const cid = 'tg' + pid;
    t.set(db.collection(COL).doc(cid), { ...c, id: cid, criado: new Date().toISOString(), por: 'tg:' + cb.from.id, porNome: nome, temFoto: true, pago: null });
    t.set(db.collection('colheitaFotos').doc(cid), { foto });
  });
  if (!r) return dizer(chat, 'Esse pedido já foi tratado.');
  if (r === 'expirou') return dizer(chat, '⌛ Esse pedido expirou. Envie a foto de novo.');
  if (op !== 'ok') return dizer(chat, 'Cancelado.');
  const c = r.itens.c;
  if (repetida) return dizer(chat, `O ticket ${c.ticket} da placa ${c.placa} já foi lançado.`);
  const alta = alertas(c, await lerCfg());
  if (alta) for (const a of admins()) if (a !== String(cb.from.id)) await tg('sendMessage', { chat_id: a, text: `${alta}\n${c.placa} · ${c.talhao} · lançado por ${nome}` }).catch(() => {});
  return dizer(chat, `✅ Carga lançada: ${c.talhao} · ${c.placa} · ${num(c.liquido)} kg.`);
}
async function enviarResumo() {
  const { tg } = require('./_comum');
  const texto = resumoDia(await todas(), await lerCfg());
  if (!texto) return 'sem cargas hoje';
  for (const a of admins()) await tg('sendMessage', { chat_id: a, text: texto.slice(0, 3900) });
  return 'enviado';
}
module.exports = { mensagem, botao, relatorio, resumoDia, enviarResumo };
