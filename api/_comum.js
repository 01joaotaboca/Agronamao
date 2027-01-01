// Funções compartilhadas pelos módulos do bot: Telegram, Gemini (IA), PDF e formatação
const E = process.env;
const { AsyncLocalStorage } = require('async_hooks');
// guarda, por pedido, o que o bot respondeu e o que entendeu do áudio (para a memória da conversa)
const ctxReq = new AsyncLocalStorage();
const MODELO = E.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const FUSO = 'America/Fortaleza';
const VALIDADE_PEDIDO = 2 * 60 * 60 * 1000; // pedido sem confirmação expira em 2 h

// ---------- Telegram ----------
async function tg(metodo, corpo) {
  const r = await fetch(`https://api.telegram.org/bot${E.TELEGRAM_TOKEN}/${metodo}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) });
  const j = await r.json().catch(() => ({ ok: false, description: 'resposta inválida' }));
  if (!j.ok) console.error('Telegram', metodo, j.description);
  return j;
}
const dizer = (chat_id, text, extra) => {
  const st = ctxReq.getStore();
  if (st && String(chat_id) === String(st.chat)) st.resposta = String(text).slice(0, 600);
  return tg('sendMessage', { chat_id, text: String(text).slice(0, 4000), ...extra });
};

// informação que não bate: avisa o ADM (TELEGRAM_ADMIN ou o primeiro de TELEGRAM_USERS)
async function avisarConferir(quem, texto) {
  const ids = String(E.TELEGRAM_ADMIN || String(E.TELEGRAM_USERS || '').split(',')[0].split(':')[0]).split(',').map(x => x.trim()).filter(Boolean);
  let enviados = 0;
  for (const id of ids) if ((await dizer(id, `⚠️ CONFERIR\n👤 ${quem}\n${texto}`)).ok) enviados++;
  return enviados;
}

// tira os botões da mensagem e responde o clique (para o Telegram parar de "carregar")
async function tirarBotao(cb) {
  await tg('answerCallbackQuery', { callback_query_id: cb.id });
  await tg('editMessageReplyMarkup', { chat_id: cb.message.chat.id, message_id: cb.message.message_id });
}
async function fecharBotao(cb, texto) {
  await tirarBotao(cb);
  return dizer(cb.message.chat.id, texto);
}

async function baixar(file_id, mime) {
  const f = await tg('getFile', { file_id });
  if (!f.ok) throw new Error('Não consegui baixar o arquivo (o Telegram limita a 20 MB).');
  const r = await fetch(`https://api.telegram.org/file/bot${E.TELEGRAM_TOKEN}/${f.result.file_path}`);
  if (!r.ok) throw new Error('Não consegui baixar o arquivo.');
  return { inlineData: { mimeType: mime, data: Buffer.from(await r.arrayBuffer()).toString('base64') } };
}

// áudio, foto, imagem enviada como arquivo, PDF e texto -> partes para o Gemini
async function lerPartes(msg) {
  const partes = [], a = msg.voice || msg.audio, d = msg.document;
  if (a) partes.push(await baixar(a.file_id, a.mime_type || 'audio/ogg'));
  if (msg.photo) partes.push(await baixar(msg.photo[msg.photo.length - 1].file_id, 'image/jpeg'));
  if (d?.mime_type === 'application/pdf') partes.push(await baixar(d.file_id, 'application/pdf'));
  else if (d?.mime_type?.startsWith('image/')) partes.push(await baixar(d.file_id, d.mime_type));
  const texto = msg.text || msg.caption;
  if (texto) partes.push({ text: texto });
  return partes;
}

// ---------- IA (Gemini) ----------
// primeiro objeto {...} completo do texto (a IA às vezes repete o JSON ou escreve depois dele)
function primeiroJson(t) {
  for (let i = t.indexOf('{'); i >= 0; i = t.indexOf('{', i + 1)) {
    for (let f = t.indexOf('}', i); f >= 0; f = t.indexOf('}', f + 1)) {
      try { return JSON.parse(t.slice(i, f + 1)); } catch (_) {}
    }
  }
  return null;
}

// Devolve o JSON da resposta. Tenta de novo se a IA estiver ocupada e ignora as partes de "pensamento".
async function iaBase(regras, partes) {
  let erro = '';
  const inicio = Date.now();
  for (let t = 0; t < 3; t++) {
    let r;
    try {
      // se a internet falhar ou a IA demorar mais de 20 s, tenta de novo (a função inteira tem 60 s)
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODELO}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': E.GEMINI_API_KEY },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({ systemInstruction: { parts: [{ text: regras }] }, contents: [{ role: 'user', parts: partes }],
          generationConfig: { responseMimeType: 'application/json', temperature: t ? 0.4 : 0 } }) });
    } catch (e) {
      erro = e.name === 'TimeoutError' ? 'demorou demais para responder' : 'falha de conexão';
      console.error('Gemini', t + 1, e.name, e.message);
      if (Date.now() - inicio > 35000) break;
      await new Promise(ok => setTimeout(ok, 1000 * (t + 1)));
      continue;
    }
    const j = await r.json().catch(() => ({}));
    if (r.ok) {
      const txt = (j.candidates?.[0]?.content?.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('');
      if (!txt) throw new Error('A IA não respondeu (' + (j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason || 'motivo desconhecido') + '). Tente de novo.');
      const limpo = txt.replace(/```json|```/g, '').trim();
      try { return JSON.parse(limpo); } catch (_) {}
      const achado = primeiroJson(limpo);
      if (achado) return achado;
      // resposta ilegível: anota o que veio e pede de novo (até 3 vezes)
      console.error('Gemini resposta ilegível', t + 1, limpo.slice(0, 500));
      if (t < 2 && Date.now() - inicio < 35000) continue;
      throw new Error('A IA devolveu uma resposta que não consegui ler. Tente de novo.');
    }
    erro = j.error?.message || String(r.status);
    if (![429, 500, 502, 503, 504].includes(r.status)) break;
    await new Promise(ok => setTimeout(ok, 1200 * (t + 1)));
  }
  throw new Error('IA indisponível: ' + erro);
}

// ---------- formatação ----------
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const hoje = () => new Date().toLocaleDateString('en-CA', { timeZone: FUSO });
const agoraBR = () => new Date().toLocaleString('pt-BR', { timeZone: FUSO });
const br = d => String(d).split('-').reverse().join('/');
const num = v => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const fmt = n => Number(n).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const brl = n => Number(n).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const dataValida = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s));
const somaDias = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// no áudio/foto, mostra o que a IA entendeu (para a pessoa conferir antes de confirmar)
const entendi = (r, partes) => r?.entendi && partes.some(p => p.inlineData) ? `🎙️ Entendi: "${String(r.entendi).slice(0, 300)}"` : '';

// ---------- confirmação por botões ----------
async function pedirConfirmacao(db, chat, uid, itens, texto, area) {
  const ref = await db.collection('telegram_pendentes').add({ uid, itens, criado: Date.now() });
  return dizer(chat, texto, { reply_markup: { inline_keyboard: [[
    { text: '✅ Confirmar', callback_data: `ok:${ref.id}:${area}` },
    { text: '❌ Cancelar', callback_data: `no:${ref.id}:${area}` }]] } });
}
// Pega o pedido pendente e o apaga (uma única vez). Só quem pediu consegue confirmar.
// r = null (já tratado / de outra pessoa), 'expirou' ou os dados. gravar(t, dados, id) roda dentro da
// transação, só se confirmou.
async function tratarPedido(db, cb, gravar) {
  const [op, id] = cb.data.split(':');
  const ref = db.collection('telegram_pendentes').doc(id);
  const r = await db.runTransaction(async t => {
    const d = await t.get(ref);
    if (!d.exists || d.data().uid !== String(cb.from.id)) return null;
    const dados = d.data();
    t.delete(ref);
    if (Date.now() - (dados.criado || 0) > VALIDADE_PEDIDO) return 'expirou';
    if (op === 'ok' && gravar) gravar(t, dados, id);
    return dados;
  });
  return { op, id, r };
}

// ---------- PDF ----------
function gerarPDF(titulo, sub, colunas, linhas) {
  const PDFDocument = require('pdfkit');
  return new Promise((ok, falha) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36, bufferPages: true });
    const bufs = [];
    doc.on('data', b => bufs.push(b)); doc.on('end', () => ok(Buffer.concat(bufs))); doc.on('error', falha);
    const cabecalho = () => {
      let x = 36; const y = doc.y;
      doc.rect(36, y - 2, 523, 16).fill('#2e7d32').fillColor('#fff').font('Helvetica-Bold').fontSize(9);
      colunas.forEach(c => { doc.text(c.t, x + 3, y + 1, { width: c.w - 6, lineBreak: false }); x += c.w; });
      doc.fillColor('#000').font('Helvetica'); doc.y = y + 18;
    };
    doc.font('Helvetica-Bold').fontSize(16).text(titulo);
    doc.font('Helvetica').fontSize(9).fillColor('#555').text(sub).fillColor('#000').moveDown(0.8);
    cabecalho();
    linhas.forEach((l, n) => {
      if (doc.y > 780) { doc.addPage(); cabecalho(); }
      const y = doc.y; let x = 36;
      if (n % 2) doc.rect(36, y - 2, 523, 14).fill('#f1f5f1').fillColor('#000');
      doc.fontSize(8.5);
      colunas.forEach((c, i) => { doc.text(String(l[i] ?? ''), x + 3, y, { width: c.w - 6, lineBreak: false, ellipsis: true }); x += c.w; });
      doc.y = y + 14;
    });
    const pgs = doc.bufferedPageRange();
    for (let i = 0; i < pgs.count; i++) {
      doc.switchToPage(i);
      doc.fontSize(8).fillColor('#888').text(`Página ${i + 1} de ${pgs.count}`, 36, 810, { width: 523, align: 'center', lineBreak: false });
    }
    doc.end();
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

async function ia(regras, partes) {
  const r = await iaBase(regras, partes);
  const st = ctxReq.getStore();
  if (st && r && r.entendi) st.entendi = String(r.entendi).slice(0, 300);
  return r;
}

module.exports = { ctxReq, tg, avisarConferir, dizer, tirarBotao, fecharBotao, baixar, lerPartes, ia, norm, hoje, agoraBR, br, num, fmt, brl, dataValida,
  somaDias, entendi, pedirConfirmacao, tratarPedido, gerarPDF, enviarPDF, VALIDADE_PEDIDO };
