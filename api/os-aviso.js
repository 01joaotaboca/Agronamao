// O app chama aqui logo depois de abrir uma O.S.: o bot avisa todos os membros (uma vez só por O.S.)
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ erro: 'método inválido' });
  try {
    const b = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const usuarioId = String(b.usuarioId || ''), osId = String(b.osId || '');
    if (!usuarioId || !/^[A-Za-z0-9_-]{6,40}$/.test(osId)) return res.status(400).json({ erro: 'pedido incompleto' });
    const db = require('./_banco')('manutencao', 'SA_MANUTENCAO');
    const u = await db.collection('usuarios').doc(usuarioId).get();
    if (!u.exists || (!u.data().pin && b.pin)) return res.status(403).json({ erro: 'usuário ou PIN inválido' });
    const p = await require('./_pin')(db, usuarioId, u.data().pin, b.pin);
    if (!p.ok) return res.status(p.status).json({ erro: p.erro });
    const r = await require('./_os').avisarNova(db, osId);
    if (r.erro) return res.status(404).json({ erro: r.erro });
    return res.json({ ok: true, ...r });
  } catch (e) {
    console.error('os-aviso', e);
    return res.status(500).json({ erro: e.message });
  }
};
module.exports.config = { maxDuration: 30 };
