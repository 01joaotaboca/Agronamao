// Rotina das O.S. — um único cron resolve tudo. Chame a cada 10 minutos (ex.: cron-job.org, método GET):
//   https://SEU-BOT.vercel.app/api/os-rotina
// Faz: (1) avisa O.S. finalizadas que ficaram sem aviso, (2) lembra máquina parada sem ninguém atendendo
// (só entre 5h30 e 20h), (3) avisa revisão que acabou de vencer (só entre 5h30 e 20h), (4) manda o resumo do dia uma vez, entre 6h30 e 10h.
const os = require('./_os');
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const db = require('./_banco')('manutencao', 'SA_MANUTENCAO'), out = {};
  for (const [nome, f] of [['concluidas', os.avisarConcluidas], ['lembretes', os.lembretes], ['revisoes', os.revisoesVencidas], ['escolhas', os.escolhasPendentes], ['resumo', os.resumoDiario]]) {
    try { out[nome] = await f(db); } catch (e) { console.error('rotina', nome, e); out[nome] = { erro: e.message }; }
  }
  res.status(200).json(out);
};
module.exports.config = { maxDuration: 60 };
