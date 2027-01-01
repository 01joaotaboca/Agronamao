// Alertas diários no Telegram (chamado pelo Cron da Vercel, todo dia de manhã)
// Manda para quem tem a área "m" (manutenção) no TELEGRAM_USERS.
const { dizer, fmt, hoje, br } = require('./_comum');
const E = process.env;
const banco = () => require('./_banco')('manutencao', 'SA_MANUTENCAO');

// mesma regra do app e do bot: vence quando faltam 0h; alerta quando faltam <= alerta
const semPrazo = m => m.semPrazo || !(Number(m.intervalo) > 0);
function situacao(m, horim) {
  if (semPrazo(m)) return { status: 'ok', resta: null };
  const resta = (m.ultimo || 0) + m.intervalo - horim;
  return { status: resta <= 0 ? 'over' : resta <= (m.alerta || 10) ? 'alert' : 'ok', resta };
}

async function destinatarios() {
  const ids = new Set();
  for (const p of String(E.TELEGRAM_USERS || '').split(',')) {
    const [id, nome, areas] = p.split(':').map(x => x.trim());
    if (id && nome && (areas || 'mec').toLowerCase().includes('m')) ids.add(id);
  }
  try { // pessoas aprovadas pelo próprio bot
    const d = await require('./_banco')('estoque', 'SA_ESTOQUE').collection('telegram_acessos').get();
    d.docs.forEach(x => { const v = x.data(); if (v.status === 'aprovado' && String(v.areas || '').includes('m')) ids.add(x.id); });
  } catch (e) { console.error('acessos', e); }
  return [...ids];
}

async function montar() {
    const db = banco();
    const [mq, mt] = await Promise.all([
      db.collection('maquinas').get(),
      db.collection('manutencoes').get()]);
    const maquinas = mq.docs.map(d => ({ id: d.id, ...d.data() }));

    const vencidas = [], perto = [];
    mt.docs.map(d => ({ id: d.id, ...d.data() })).forEach(t => {
      const m = maquinas.find(x => x.id === t.maqId);
      if (!m) return;
      const { status, resta } = situacao(t, m.horim || 0);
      if (status === 'over') vencidas.push({ resta, txt: `• ${m.nome}: ${t.desc} (vencida há ${fmt(-resta)}h)` });
      else if (status === 'alert') perto.push({ resta, txt: `• ${m.nome}: ${t.desc} (faltam ${fmt(resta)}h)` });
    });
    vencidas.sort((a, b) => a.resta - b.resta);
    perto.sort((a, b) => a.resta - b.resta);

    const blocos = [];
    if (vencidas.length) blocos.push([`🔴 VENCIDAS (${vencidas.length})`, ...vencidas.map(x => x.txt)].join('\n'));
    if (perto.length) blocos.push([`🟡 PERTO DE VENCER (${perto.length})`, ...perto.map(x => x.txt)].join('\n'));
    if (!blocos.length) return null; // não incomoda quando está tudo em dia

    // quebra em mensagens de até ~3500 caracteres (limite do Telegram é 4096)
    const texto = `☀️ Alertas de ${br(hoje())}\n\n` + blocos.join('\n\n');
    const partes = [];
    let atual = '';
    for (const l of texto.split('\n')) {
      if (atual.length + l.length + 1 > 3500) { partes.push(atual); atual = ''; }
      atual += (atual ? '\n' : '') + l;
    }
    partes.push(atual);
    return partes;

}

// manda os alertas; "so" = lista de ids (para o comando /alertas), sem ela vai para todos
async function enviar(so) {
  const partes = await montar();
  if (!partes) return 'sem alertas hoje';
  const ids = so || await destinatarios();
  for (const id of ids) for (const t of partes) await dizer(id, t);
  return `enviado para ${ids.length} pessoa(s)`;
}

module.exports = async (req, res) => {
  // a Vercel envia "Authorization: Bearer <CRON_SECRET>" sozinha quando a variável existe
  if (!E.CRON_SECRET || req.headers.authorization !== `Bearer ${E.CRON_SECRET}`) return res.status(403).send('negado');
  try {
    // falha no semanal não pode derrubar os alertas diários, e vice-versa
    const semana = await require('./_semana').seForSegunda().catch(e => { console.error('semana', e); return 'erro no semanal'; });
    await require('./_pecuaria').faltasVencidas().catch(e => console.error('faltas', e));
    return res.status(200).send(`${await enviar()} · ${semana}`);
  } catch (e) {
    console.error('alertas', e);
    return res.status(500).send('erro');
  }
};
module.exports.enviar = enviar;
module.exports.config = { maxDuration: 60 };
