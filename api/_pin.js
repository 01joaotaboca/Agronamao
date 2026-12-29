// Confere o PIN e bloqueia depois de 5 erros seguidos (espera cada vez maior).
// Usuário sem PIN cadastrado continua passando (mesma regra de antes do botão "Máquina parada").
// 5 erros bloqueiam; cada novo bloqueio demora mais: 5 min, 15 min, 1 h e depois 2 h
const MAX = 5, ESPERAS = [5, 15, 60, 120];

module.exports = async (db, usuarioId, pinDoUsuario, pinDigitado) => {
  if (!pinDoUsuario) return { ok: true };
  const cont = db.collection('bot_tentativas').doc('u_' + usuarioId);
  return db.runTransaction(async t => {
    const c = await t.get(cont), x = c.exists ? c.data() : {}, agora = Date.now();
    if (x.ate > agora) return { ok: false, status: 429, erro: `Muitas tentativas erradas. Aguarde ${Math.ceil((x.ate - agora) / 60000)} min.` };
    if (String(pinDoUsuario) === String(pinDigitado || '')) {
      if (c.exists) t.delete(cont);
      return { ok: true };
    }
    const n = (x.n || 0) + 1;
    const b = x.b || 0;
    t.set(cont, n >= MAX ? { n: 0, b: b + 1, ate: agora + ESPERAS[Math.min(b, 3)] * 60000 } : { n, b, ate: 0 });
    return { ok: false, status: 403, erro: 'Usuário não autorizado. Saia e entre de novo no app.' };
  });
};
