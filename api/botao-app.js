// Recebe o botão "Máquina parada" do app de manutenção
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end();
  try {
    const { status, ...r } = await require('./_parada').doApp(req.body || {});
    res.status(status).json(r);
  } catch (e) {
    console.error(e);
    res.status(500).json({ erro: 'Erro no servidor: ' + e.message });
  }
};
module.exports.config = { maxDuration: 60 };
