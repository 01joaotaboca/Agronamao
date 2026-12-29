// Pluviômetro Pro: mesmo formato de gravação do app
const E = process.env;
const banco = () => require('./_banco')('chuva', 'SA_CHUVA');
const col = f => f === 'fazenda1' ? 'chuvas_unidade1' : 'chuvas_unidade2';
const hoje = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });
const br = d => d.split('-').reverse().join('/');

// resposta curta em texto, somada pelo código (não pela IA)
function resumoChuva(dados, nomes, f) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const ate = iso.test(f.ate) ? f.ate : hoje();
  const de = iso.test(f.de) ? f.de : ate.slice(0, 4) + '-01-01';
  const mm = v => v.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
  const dia = d => d.split('-').reverse().join('/');
  const blocos = (dados[f.fazenda] ? [f.fazenda] : Object.keys(dados)).map(k => {
    const l = dados[k].filter(x => x.data >= de && x.data <= ate && Number(x.valor) > 0);
    const total = l.reduce((s, x) => s + Number(x.valor), 0);
    const detalhe = new Date(ate) - new Date(de) <= 31 * 864e5 ? l.map(x => `\n• ${dia(x.data).slice(0, 5)}: ${mm(Number(x.valor))} mm`).join('') : '';
    return `🌧️ ${nomes[k]}: ${mm(total)} mm em ${new Set(l.map(x => x.data)).size} dia(s)${detalhe}`;
  });
  return `Chuva de ${dia(de)} a ${dia(ate)}\n\n${blocos.join('\n\n')}`;
}

// maior ou menor chuva, calculada pelo código: por mês; por dia só se a pessoa pedir
function extremoChuva(dados, nomes, f, menor, porDia) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const de = iso.test(f.de) ? f.de : '0000-00-00', ate = iso.test(f.ate) ? f.ate : hoje();
  const br = d => d.split('-').reverse().join('/');
  const adj = menor ? 'menor' : 'maior';
  return (dados[f.fazenda] ? [f.fazenda] : Object.keys(dados)).map(k => {
    let l = dados[k].filter(x => x.data >= de && x.data <= ate && Number(x.valor) > 0).map(x => ({ d: x.data, v: Number(x.valor) }));
    if (porDia) {
      // mais de 200 mm num lançamento é total de mês, não chuva de um dia
      l = l.filter(x => x.v <= 200);
    } else {
      const meses = {};
      l.forEach(x => { const m = x.d.slice(0, 7); meses[m] = (meses[m] || 0) + x.v; });
      // o mês atual ainda não fechou: não vale como o menor
      l = Object.entries(meses).filter(([m]) => !menor || m !== hoje().slice(0, 7)).map(([d, v]) => ({ d, v: Math.round(v * 10) / 10 }));
    }
    if (!l.length) return `${nomes[k]}: sem chuva registrada no período.`;
    const v = (menor ? Math.min : Math.max)(...l.map(x => x.v));
    const quando = l.filter(x => x.v === v).map(x => br(x.d)).slice(-5).join(', ');
    return `🌧️ ${nomes[k]}: ${porDia ? adj + ' chuva num dia' : 'mês com ' + adj + ' chuva'}: ${v.toLocaleString('pt-BR')} mm em ${quando}`;
  }).join('\n\n');
}

// ---- relatório em PDF (padrão Grupo Bacabal · Aroeira) ----
async function relatorioChuva(tg, chat, dados, nomes, f, nome) {
  const { gerarRelatorio, nomeArquivo, enviarTelegram, COR } = require('./_pdf');
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  const ate = iso.test(f.ate) ? f.ate : hoje();
  const de = iso.test(f.de) ? f.de : ate.slice(0, 4) + '-01-01';
  const fazs = dados[f.fazenda] ? [f.fazenda] : Object.keys(dados);
  const mm = v => Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const diario = (new Date(ate) - new Date(de)) / 864e5 <= 31;
  const linhas = [], resumo = [];
  let maior = null;
  for (const k of fazs) {
    const regs = dados[k].filter(r => r.data >= de && r.data <= ate && Number(r.valor) >= 0);
    if (!regs.length) continue;
    const total = regs.reduce((s, r) => s + Number(r.valor), 0), dias = regs.filter(r => Number(r.valor) > 0).length;
    regs.forEach(r => { if (!maior || Number(r.valor) > maior.v) maior = { v: Number(r.valor), data: r.data, faz: nomes[k] }; });
    linhas.push({ secao: nomes[k] });
    if (diario) {
      let acum = 0;
      regs.forEach(r => { acum += Number(r.valor); linhas.push([br(r.data), mm(r.valor), mm(acum)]); });
      linhas.push([{ texto: 'Total do período', negrito: true }, { texto: mm(total), negrito: true }, '']);
    } else {
      const por = {};
      regs.forEach(r => { (por[r.data.slice(0, 7)] ||= []).push(r); });
      Object.keys(por).sort().forEach(m => {
        const l = por[m], t = l.reduce((s, r) => s + Number(r.valor), 0), mx = l.reduce((a, r) => Number(r.valor) > Number(a.valor) ? r : a, l[0]);
        linhas.push([`${MES[Number(m.slice(5)) - 1]}/${m.slice(0, 4)}`, String(l.filter(r => Number(r.valor) > 0).length), mm(t), Number(mx.valor) > 0 ? `${mm(mx.valor)} (${br(mx.data).slice(0, 5)})` : '—']);
      });
      linhas.push([{ texto: 'Total do período', negrito: true }, { texto: String(dias), negrito: true }, { texto: mm(total), negrito: true }, '']);
    }
    resumo.push({ rotulo: `Total ${nomes[k]}`, valor: `${mm(total)} mm` }, { rotulo: `Dias ${nomes[k]}`, valor: String(dias) });
  }
  if (!linhas.length) return tg('sendMessage', { chat_id: chat, text: `Não há chuva registrada de ${br(de)} a ${br(ate)}.` });
  if (maior && fazs.length === 1) resumo.push({ rotulo: 'Maior dia', valor: `${mm(maior.v)} mm`, cor: COR.ambar });
  const pdf = await gerarRelatorio({
    titulo: 'Relatório de chuva', subtitulo: `Pluviômetro · ${diario ? 'registro diário' : 'acumulado por mês'}`, por: nome,
    meta: [['Período', `${br(de)} a ${br(ate)}`]], resumo: resumo.slice(0, 5), orientacao: 'retrato',
    colunas: diario
      ? [{ titulo: 'Data', peso: 2, negrito: true }, { titulo: 'Chuva (mm)', peso: 1.5, alinhar: 'right' }, { titulo: 'Acumulado (mm)', peso: 1.5, alinhar: 'right' }]
      : [{ titulo: 'Mês', peso: 2, negrito: true }, { titulo: 'Dias com chuva', peso: 1.3, alinhar: 'center' }, { titulo: 'Total (mm)', peso: 1.3, alinhar: 'right' }, { titulo: 'Maior dia (mm)', peso: 1.6, alinhar: 'right' }],
    linhas,
  });
  return enviarTelegram(chat, pdf, nomeArquivo('chuva'), '📄 Relatório de chuva.', require('./_resp').als.getStore());
}

async function mensagem(msg, nome, { tg, ia, partes }) {
  const chat = msg.chat.id, db = banco();
  const cfg = await db.doc('config/nomes_fazendas').get();
  const nomes = { fazenda1: 'Rio da Vida', fazenda2: 'Bacabal', ...(cfg.exists ? cfg.data() : {}) };
  const dados = {};
  for (const f of ['fazenda1', 'fazenda2'])
    dados[f] = (await db.collection(col(f)).orderBy('data', 'asc').get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const lista = Object.keys(dados).map(f => `${f} = ${nomes[f]}:\n` + dados[f].slice(-800).map(r => `${r.data} ${r.valor}`).join('; ')).join('\n');
  const r = await require('./_comum').ia(`Você cuida do pluviômetro. Hoje é ${hoje()}. Responda só JSON: {"acao":"registrar"|"responder"|"relatorio"|"extremo","extremo":"maior|menor","relatorio":{"fazenda":"fazenda1|fazenda2|","de":"AAAA-MM-DD","ate":"AAAA-MM-DD"},"resposta":"","itens":[{"fazenda":"fazenda1|fazenda2","data":"AAAA-MM-DD","valor":0}]}. valor em mm. Perguntas de maior ou menor chuva: acao "extremo" (fazenda e período em "relatorio", vazios se não citados; nunca pergunte o período). Use "relatorio" quando pedirem PDF ou relatório de chuva (preencha só o que a pessoa pediu; sem período = do início do ano até hoje). Nunca invente número nem fazenda: se faltar, use "responder" e peça o pedido completo.\nREGISTROS:\n${lista}` + '\nSe a mensagem for áudio, inclua no JSON o campo "entendi" com a transcrição curta do que a pessoa disse.', partes);
  { const e = require('./_comum').entendi(r, partes); if (e) await tg('sendMessage', { chat_id: chat, text: e }); }
  if (r.acao === 'extremo') return tg('sendMessage', { chat_id: chat, text: extremoChuva(dados, nomes, r.relatorio || {}, r.extremo === 'menor', /\bdias?\b|di[aá]ri/i.test(`${msg.text || msg.caption || ''} ${r.entendi || ''}`)) });
  if (r.acao === 'relatorio') {
    const f = r.relatorio || {};
    // PDF só quando a pessoa pede; senão responde em texto
    if (/pdf|relat[oó]rio/i.test(`${msg.text || msg.caption || ''} ${r.entendi || ''}`)) return relatorioChuva(tg, chat, dados, nomes, f, nome);
    return tg('sendMessage', { chat_id: chat, text: resumoChuva(dados, nomes, f) });
  }
  if (r.acao !== 'registrar' || !r.itens?.length) return tg('sendMessage', { chat_id: chat, text: r.resposta || 'Não entendi. Pode repetir?' });
  const itens = [], linhas = [];
  for (const i of r.itens) {
    const valor = Number(i.valor);
    if (!dados[i.fazenda] || !/^\d{4}-\d{2}-\d{2}$/.test(i.data) || !(valor >= 0))
      return tg('sendMessage', { chat_id: chat, text: 'Diga a fazenda, a data e os milímetros.' });
    const antigo = dados[i.fazenda].find(x => x.data === i.data);
    itens.push({ col: col(i.fazenda), id: antigo?.id || '', data: i.data, valor, fazenda: nomes[i.fazenda] });
    linhas.push(`🌧️ ${nomes[i.fazenda]} ${br(i.data)}: ${valor} mm` + (antigo ? `\n⚠️ Já existe ${antigo.valor} mm, será SUBSTITUÍDO.` : ''));
  }
  const ref = await db.collection('telegram_pendentes').add({ uid: String(msg.from.id), itens, criado: Date.now() });
  return tg('sendMessage', { chat_id: chat, text: linhas.join('\n') + '\n\nConfirma?', reply_markup: { inline_keyboard: [[
    { text: '✅ Confirmar', callback_data: `ok:${ref.id}:c` }, { text: '❌ Cancelar', callback_data: `no:${ref.id}:c` }]] } });
}

async function botao(cb, nome, { tg }) {
  const [op, id] = cb.data.split(':'), db = banco(), ref = db.collection('telegram_pendentes').doc(id);
  const feito = await db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists || d.data().uid !== String(cb.from.id)) return false;
    if (op === 'ok') d.data().itens.forEach((i, n) => t.set(db.collection(i.col).doc(i.id || `tg_${id}_${n}`),
      { data: i.data, valor: i.valor, fazenda: i.fazenda, criadoEm: new Date().toISOString() }));
    t.delete(ref);
    return true;
  });
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  await tg('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id });
  return tg('sendMessage', { chat_id: cb.message.chat.id, text: !feito ? 'Esse pedido já foi tratado.' : op === 'ok' ? '✅ Registrado no app.' : 'Cancelado.' });
}
module.exports = { mensagem, botao };
