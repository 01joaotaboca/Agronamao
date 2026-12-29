// Backup diário: o cron da Vercel chama às 23h de Fortaleza e o arquivo vai para o ADM no Telegram.
// O arquivo é o mesmo formato do "Backup geral" do app, então o "Restaurar backup" aceita.
// Não leva PINs, senha antiga nem token do bot.
const zlib = require('zlib');
const { tg } = require('./_comum');
const E = process.env;

const COLECOES = ['pecuaria', 'config', 'configApp', 'membros', 'usuarios', 'dispositivos', 'dispositivos_bloqueados', 'movimentacoes',
  'receituarios', 'chat_membros', 'maquinas', 'manutencoes', 'historico', 'ordensServico', 'chatManutencao', 'abastecimentos',
  'estoqueCombustivel', 'estoquePecas', 'estoquePecasMov', 'equipamentos', 'equipamentosMov', 'terceirizados', 'terceirizadosLanc',
  'terceirizadosServicos', 'chuvas_unidade1', 'chuvas_unidade2', 'telegram_acessos', 'telegram_atividades', 'colheitaCargas',
  'colheitaFotos', 'cadernoTalhao', 'caderno_entradas', 'caderno_fotos', 'paradas'];
const SEGREDO = /^(pin|pinHash|senha|senhaUniv|token)$/i;

const limpar = v => Array.isArray(v) ? v.map(limpar)
  : v && typeof v.toMillis === 'function' ? { __data: v.toMillis() }
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !SEGREDO.test(k)).map(([k, x]) => [k, limpar(x)])) : v;

const admins = () => E.TELEGRAM_ADMIN ? E.TELEGRAM_ADMIN.split(',').map(x => x.trim()).filter(Boolean)
  : String(E.TELEGRAM_USERS || '').split(',').map(p => p.split(':').map(x => x.trim())).filter(p => p[0] && p[1]).slice(0, 1).map(p => p[0]);

async function enviar(id, nome, buffer, legenda) {
  const f = new FormData();
  f.append('chat_id', id);
  f.append('caption', legenda);
  f.append('document', new Blob([buffer]), nome);
  const r = await (await fetch(`https://api.telegram.org/bot${E.TELEGRAM_TOKEN}/sendDocument`, { method: 'POST', body: f })).json();
  if (!r.ok) throw new Error('Telegram: ' + r.description);
}

async function gerar(db) {
  const principal = {}, falhas = [];
  let total = 0;
  await Promise.all(COLECOES.map(async c => {
    try {
      const s = await db.collection(c).get();
      principal[c] = s.docs.filter(d => !(c === 'config' && d.id === 'senha')).map(d => ({ id: d.id, d: limpar(d.data()) }));
      total += principal[c].length;
    } catch (e) { console.error('backup', c, e.message); falhas.push('principal/' + c); }
  }));
  return { bk: { tipo: 'agrobacabal-geral', geradoEm: new Date().toISOString(), bancos: { principal }, falhas }, total, falhas };
}

module.exports = async (req, res) => {
  if (!E.CRON_SECRET || req.headers.authorization !== `Bearer ${E.CRON_SECRET}`) return res.status(403).send('negado');
  const para = admins();
  try {
    if (!para.length) throw new Error('nenhum administrador em TELEGRAM_ADMIN ou TELEGRAM_USERS');
    const { bk, total, falhas } = await gerar(require('./_banco')('estoque', 'SA_ESTOQUE'));
    if (!total) throw new Error('nada foi lido do banco');
    const dia = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });
    let arquivo = Buffer.from(JSON.stringify(bk)), nome = `backup-agrobacabal-${dia}.json`;
    // o Telegram aceita até 50 MB por arquivo enviado pelo bot
    if (arquivo.length > 45e6) { arquivo = zlib.gzipSync(arquivo); nome += '.gz'; }
    if (arquivo.length > 49e6) throw new Error('o backup passou do limite do Telegram (50 MB)');
    const legenda = `💾 Backup automático: ${total} registros` + (falhas.length ? `\n⚠️ Incompleto. Não li: ${falhas.join(', ')}` : '')
      + (nome.endsWith('.gz') ? '\nDescompacte antes de restaurar.' : '');
    for (const id of para) await enviar(id, nome, arquivo, legenda);
    return res.status(200).send(`enviado: ${total} registros`);
  } catch (e) {
    console.error('backup', e);
    for (const id of para) await tg('sendMessage', { chat_id: id, text: '⚠️ O backup automático falhou: ' + e.message }).catch(() => {});
    return res.status(500).send('erro');
  }
};
module.exports.config = { maxDuration: 60 };
