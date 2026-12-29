// Avisa no Telegram quando uma O.S. é finalizada. Só envia se a O.S. já estiver "concluida" no banco, e uma vez só.
// POST { id }  -> avisa essa O.S. (chamar do app logo depois de finalizar)
// GET/POST sem id -> varre as finalizadas nas últimas 24 h (use em cron)
const { avisarConcluida, avisarConcluidas } = require('./_os');
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  try {
    const db = require('./_banco')('manutencao', 'SA_MANUTENCAO');
    const id = String((req.body && req.body.id) || (req.query && req.query.id) || '').trim();
    res.status(200).json(id ? await avisarConcluida(db, id) : await avisarConcluidas(db));
  } catch (e) { console.error(e); res.status(500).json({ erro: e.message }); }
};
module.exports.config = { maxDuration: 60 };
