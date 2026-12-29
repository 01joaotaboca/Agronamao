// Entrega ao app a configuração do banco de teste (variável CLIENTE da Vercel)
module.exports = (req, res) => {
  let f = null;
  try { f = JSON.parse(process.env.CLIENTE || '{}').firebase || null; } catch (_) {}
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.send('window.CLIENTE=' + JSON.stringify({ firebase: f }).replace(/</g, '\\u003c') + ';');
};
