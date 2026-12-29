// Resumo semanal: sai na segunda-feira (junto com os alertas diários) e pelo comando /semana
const { dizer, hoje, br, fmt, norm, somaDias } = require('./_comum');
const banco = () => require('./_banco')('manutencao', 'SA_MANUTENCAO');
const todos = async c => (await banco().collection(c).get()).docs.map(d => ({ id: d.id, ...d.data() }));
const chaveMin = n => 'p_' + String(n || '').toLowerCase().trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '_');
const lista = (titulo, l, max = 10) => [`${titulo} (${l.length})`, ...l.slice(0, max), ...(l.length > max ? [`… e mais ${l.length - max}`] : [])].join('\n');

// período: os 7 dias que terminam ontem
async function chuva(de, ate) {
  const cfg = await banco().doc('config/nomes_fazendas').get();
  const nomes = { fazenda1: 'Rio da Vida', fazenda2: 'Bacabal', ...(cfg.exists ? cfg.data() : {}) };
  const linhas = [];
  for (const [f, col] of [['fazenda1', 'chuvas_unidade1'], ['fazenda2', 'chuvas_unidade2']]) {
    const l = (await banco().collection(col).where('data', '>=', de).where('data', '<=', ate).get()).docs.map(d => d.data()).filter(x => Number(x.valor) > 0);
    linhas.push(`• ${nomes[f]}: ${fmt(l.reduce((s, x) => s + Number(x.valor), 0))} mm em ${new Set(l.map(x => x.data)).size} dia(s)`);
  }
  return ['🌧️ CHUVA DA SEMANA', ...linhas].join('\n');
}

async function manutencao() {
  const [maqs, mans, os] = await Promise.all([todos('maquinas'), todos('manutencoes'), todos('ordensServico')]);
  const vencidas = [];
  for (const t of mans) {
    const m = maqs.find(x => x.id === t.maqId);
    if (!m || t.semPrazo || !(Number(t.intervalo) > 0)) continue;
    const resta = (t.ultimo || 0) + Number(t.intervalo) - (m.horim || 0);
    if (resta <= 0) vencidas.push({ resta, txt: `• ${m.nome}: ${t.desc} (há ${fmt(-resta)}h)` });
  }
  vencidas.sort((a, b) => a.resta - b.resta);
  const abertas = os.filter(o => ['aberta', 'execucao', 'pausada'].includes(o.status))
    .map(o => `• OS-${String(o.num || 0).padStart(4, '0')} ${o.equip}${o.parada ? ' ⛔ parada' : ''}`);
  return [
    vencidas.length ? lista('🔴 REVISÕES VENCIDAS', vencidas.map(x => x.txt)) : '✅ Nenhuma revisão vencida',
    abertas.length ? lista('🧾 O.S. EM ABERTO', abertas) : '✅ Nenhuma O.S. em aberto',
  ].join('\n\n');
}

async function estoque() {
  const cfg = await banco().doc('config/minimos').get();
  const minimos = Object.entries(cfg.exists ? cfg.data() : {}).filter(([, v]) => Number(v?.valor) > 0);
  if (!minimos.length) return '📦 Nenhum estoque mínimo cadastrado';
  const saldo = {};
  for (const m of await todos('movimentacoes')) {
    const k = chaveMin(m.produto);
    saldo[k] = (saldo[k] || 0) + (m.tipo === 'entrada' || m.tipo === 'devolucao' ? 1 : -1) * Number(m.qtd || 0);
  }
  // mesma regra do app: no mínimo ou abaixo dele
  const baixos = minimos.filter(([k, v]) => (saldo[k] || 0) <= Number(v.valor))
    .map(([k, v]) => `• ${v.nome}: ${fmt(saldo[k] || 0)} ${v.unidade || ''} (mínimo ${fmt(v.valor)})`);
  return baixos.length ? lista('📦 ESTOQUE NO MÍNIMO', baixos, 15) : '✅ Estoque acima do mínimo';
}

// cada pessoa recebe só as áreas que pode acessar
async function pessoas() {
  const p = {};
  try {
    const d = await require('./_banco')('estoque', 'SA_ESTOQUE').collection('telegram_acessos').get();
    d.docs.forEach(x => { const v = x.data(); if (v.status === 'aprovado') p[x.id] = String(v.areas || 'mec'); });
  } catch (e) { console.error('acessos', e); }
  for (const item of String(process.env.TELEGRAM_USERS || '').split(',')) {
    const [id, nome, areas] = item.split(':').map(x => x.trim());
    if (id && nome) p[id] = (areas || 'mec').toLowerCase();
  }
  return p;
}

async function enviar(so) {
  const ate = somaDias(hoje(), -1), de = somaDias(hoje(), -7);
  const blocos = {};
  for (const [area, f] of [['c', () => chuva(de, ate)], ['m', manutencao], ['e', estoque]]) {
    try { blocos[area] = await f(); } catch (e) { console.error('semana', area, e); blocos[area] = `⚠️ Não consegui montar a parte de ${{ c: 'chuva', m: 'manutenção', e: 'estoque' }[area]}.`; }
  }
  const ps = await pessoas();
  let enviados = 0;
  for (const id of so || Object.keys(ps)) {
    const meus = ['c', 'm', 'e'].filter(a => (ps[id] || '').includes(a)).map(a => blocos[a]);
    if (!meus.length) continue;
    try { await dizer(id, `📅 Resumo da semana (${br(de)} a ${br(ate)})\n\n${meus.join('\n\n')}`.slice(0, 4000)); enviados++; }
    catch (e) { console.error('semana', id, e.message); }
  }
  return enviados;
}

// uma vez só por segunda-feira
async function seForSegunda() {
  if (new Date(hoje() + 'T12:00:00Z').getUTCDay() !== 1) return 'hoje não é segunda';
  const marca = banco().collection('telegram_rotina').doc('semana_' + hoje());
  try { await marca.create({ t: Date.now() }); } catch (e) { return 'já enviado'; }
  const n = await enviar().catch(async e => { await marca.delete(); throw e; });
  if (!n) await marca.delete();
  return `semanal para ${n} pessoa(s)`;
}

module.exports = { enviar, seForSegunda };
