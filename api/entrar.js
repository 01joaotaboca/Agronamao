// Login da equipe: confere o PIN no servidor e devolve um token do Firebase identificado.
// GET  /api/entrar                   -> só testa se o servidor consegue gerar token
// GET  /api/entrar?lista=1           -> nomes para a tela "Quem é você?" (nunca devolve PIN)
// POST /api/entrar {id, pin}         -> { token }
// POST /api/entrar {id, pin, senha}  -> primeiro acesso do ADM: cria o PIN e devolve { token }
// POST /api/entrar {acao:'definirPin', idToken, id, pin, nome} -> o ADM cria/troca o PIN de alguém
// O hash do PIN fica na coleção "pins", que as regras do Firestore não deixam nenhum aparelho ler.
const crypto = require('crypto');
const admin = require('firebase-admin');
// 5 erros bloqueiam; cada novo bloqueio demora mais: 5 min, 15 min, 1 h e depois 2 h
const MAX = 5, ESPERAS = [5, 15, 60, 120];

const banco = () => require('./_banco')('estoque', 'FIREBASE_SERVICE_ACCOUNT_ESTOQUE');
// mesmo cálculo do app (hashPin)
const hashPin = (id, pin) => crypto.createHash('sha256').update(`agrobacabal|${id}|${pin}`).digest('hex');

// mesma lista e mesmo ADM principal do app
const ADM = 'joao.divino@agropro.app';
const NOMES0 = {
  [ADM]: 'João Divino', 'wider.carlos@agropro.app': 'Wider Carlos', 'marcos.leal@agropro.app': 'Marcos Leal',
  'thiago.meneses@agropro.app': 'Thiago Meneses', 'leo.dutra@agropro.app': 'Leo Dutra',
  'simao.pai@agropro.app': 'Simão Pai', 'luciano@agropro.app': 'Luciano',
};

async function lista(db) {
  const R = {};
  Object.entries(NOMES0).forEach(([e, nome]) => { R[e] = { id: e, nome }; });
  (await db.collection('membros').get()).docs.forEach(doc => {
    const m = doc.data(), e = String(m.email || doc.id).toLowerCase();
    if (m.ativo === false && e !== ADM) { delete R[e]; return; }
    R[e] = { id: doc.id, nome: m.nome || (R[e] || {}).nome || e, temPin: !!(m.temPin || m.pinHash), admin: !!m.admin || doc.id === ADM };
  });
  return Object.values(R)
    .map(m => ({ id: m.id, nome: m.nome, temPin: !!m.temPin, admin: !!m.admin || m.id === ADM }))
    .sort((a, b) => String(a.nome).localeCompare(String(b.nome), 'pt'));
}

// tira de "membros" (que a equipe lê) os hashes antigos e guarda em "pins"
async function migrar(db) {
  const fora = admin.firestore.FieldValue.delete();
  for (const doc of (await db.collection('membros').get()).docs) {
    if (doc.data().pinHash === undefined) continue;
    await db.runTransaction(async t => {
      const m = await t.get(doc.ref), h = m.exists ? m.data().pinHash : undefined;
      if (h === undefined) return;
      if (h) t.set(db.collection('pins').doc(doc.id), { pinHash: h });
      t.set(doc.ref, { temPin: !!h, pinHash: fora, pinTentativas: fora, pinBloqueadoAte: fora }, { merge: true });
    });
  }
}

async function definirPin(db, auth, b, id, pin) {
  let quem;
  try { quem = await auth.verifyIdToken(String(b.idToken || '')); }
  catch (_) { return { status: 401, erro: 'Entre de novo no app.' }; }
  const eu = String(quem.membro || '');
  const meu = eu ? (await db.collection('membros').doc(eu).get()).data() || {} : {};
  if (!quem.equipe || !(eu === ADM || (quem.admin && meu.admin && meu.ativo !== false))) return { status: 403, erro: 'Só o administrador pode definir PIN.' };
  if (id === ADM && eu !== ADM) return { status: 403, erro: 'Só o ADM principal troca o próprio PIN.' };
  const lote = db.batch(), fora = admin.firestore.FieldValue.delete();
  lote.set(db.collection('pins').doc(id), { pinHash: hashPin(id, pin) });
  lote.set(db.collection('membros').doc(id), {
    nome: String(b.nome || id).slice(0, 80), email: id, ativo: true, temPin: true, pinDefinidoEm: new Date().toISOString(),
    pinHash: fora, pinTentativas: fora, pinBloqueadoAte: fora,
  }, { merge: true });
  lote.delete(db.collection('bot_tentativas').doc('m_' + id));
  await lote.commit();
  return { ok: true };
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const db = banco();
    const auth = admin.app('unico').auth();
    if (req.method === 'GET') {
      if (req.query && req.query.lista) return res.status(200).json({ membros: await lista(db) });
      await auth.createCustomToken('teste');
      return res.status(200).json({ ok: true });
    }
    if (req.method !== 'POST') return res.status(405).json({ erro: 'método não permitido' });

    const b = req.body || {}, id = String(b.id || ''), pin = String(b.pin || '');
    if (!id || id.length > 120 || id.includes('/') || !/^\d{4,6}$/.test(pin)) return res.status(400).json({ erro: 'Dados inválidos.' });

    if (b.acao === 'definirPin') {
      const d = await definirPin(db, auth, b, id, pin);
      return res.status(d.erro ? d.status : 200).json(d.erro ? { erro: d.erro } : d);
    }

    const senha = String(b.senha || '');
    const membro = db.collection('membros').doc(id), cont = db.collection('bot_tentativas').doc('m_' + id);
    const conf = db.collection('config').doc('senha'), cofre = db.collection('pins').doc(id);
    const r = await db.runTransaction(async t => {
      const [m, c, s, p] = await Promise.all([t.get(membro), t.get(cont), t.get(conf), t.get(cofre)]);
      const d = m.exists ? m.data() : {}, x = c.exists ? c.data() : {}, agora = Date.now();
      const adm = id === ADM || !!d.admin;
      // um hash ainda em "membros" (app antigo) é o mais novo
      const guardado = d.pinHash || (p.exists ? p.data().pinHash : '');
      if ((!m.exists && !NOMES0[id]) || (d.ativo === false && id !== ADM)) return { status: 403, erro: 'Usuário sem acesso.' };
      if (!guardado && !adm) return { status: 403, erro: 'Seu PIN ainda não foi criado. Fale com o administrador.' };
      if (x.ate > agora) return { status: 429, erro: `Muitas tentativas erradas. Aguarde ${Math.ceil((x.ate - agora) / 60000)} min.` };
      const certa = s.exists ? String(s.data().valor || '') : '';
      const ok = guardado ? hashPin(id, pin) === guardado : !!certa && senha === certa;
      if (!ok) {
        const n = (x.n || 0) + 1;
        const b = x.b || 0;
        t.set(cont, n >= MAX ? { n: 0, b: b + 1, ate: agora + ESPERAS[Math.min(b, 3)] * 60000 } : { n, b, ate: 0 });
        return { status: 403, erro: guardado ? 'PIN incorreto.' : 'Senha antiga incorreta.' };
      }
      if (c.exists) t.delete(cont);
      const novos = { ultimoAcesso: new Date().toISOString() };
      if (!guardado) t.set(cofre, { pinHash: hashPin(id, pin) });
      if (!guardado) Object.assign(novos, { temPin: true, nome: d.nome || NOMES0[id] || id, email: id, ativo: true });
      t.set(membro, novos, { merge: true });
      return { admin: adm };
    });
    if (r.erro) return res.status(r.status).json({ erro: r.erro });
    await migrar(db).catch(e => console.error('migrar pins', e));
    const uid = 'm_' + crypto.createHash('sha256').update(id).digest('hex').slice(0, 32);
    res.status(200).json({ token: await auth.createCustomToken(uid, { equipe: true, admin: r.admin, membro: id }) });
  } catch (e) {
    console.error('entrar', e);
    res.status(500).json({ erro: 'Falha no login do servidor.' });
  }
};
