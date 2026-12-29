// Resumo diário da colheita (agendado no vercel.json, 19h de Fortaleza)
module.exports = async (req, res) => {
  if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(403).send('negado');
  try { return res.status(200).send(await require('./_colheita').enviarResumo()); }
  catch (e) { console.error('colheita-resumo', e); return res.status(500).send('erro'); }
};
module.exports.config = { maxDuration: 60 };
