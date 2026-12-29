// Conexão com o Firebase.
// MODO ÚNICO (padrão): todos os módulos (estoque, chuva, manutenção) usam o MESMO banco: banco-de-dados-c70e2.
// Os módulos continuam chamando require('./_banco')(nome, variavel); agora todos recebem o mesmo banco.
// A chave certa é achada sozinha: o código procura, entre as variáveis da Vercel, a chave de serviço
// cujo project_id é banco-de-dados-c70e2.
// Para voltar ao modo antigo (um banco por app) crie na Vercel BANCO_UNICO = 0 e reimplante.
const admin = require('firebase-admin');
let PROJETO = '';
try { PROJETO = JSON.parse(process.env.CLIENTE || '{}').firebase.projectId || ''; } catch (_) {}

function chaveDoProjeto() {
  const vistos = [];
  for (const [nome, v] of Object.entries(process.env)) {
    if (typeof v !== 'string' || !v.trim().startsWith('{') || !v.includes('private_key')) continue;
    try {
      const j = JSON.parse(v);
      if (j.project_id === PROJETO) return v;
      vistos.push(`${nome} -> ${j.project_id}`);
    } catch (_) {}
  }
  throw new Error(`Não achei, nas variáveis da Vercel, a chave de serviço do projeto ${PROJETO}.` +
    (vistos.length ? ` Chaves encontradas: ${vistos.join('; ')}.` : ' Nenhuma chave de serviço encontrada.') +
    ' Cole a chave desse projeto em uma variável (ex.: SA_UNICO) e reimplante.');
}

function antigo(nome, variavel) {
  let app = admin.apps.find(a => a.name === nome);
  if (!app) {
    // o estoque continua usando a variável que já existe
    const chave = process.env[variavel] || (nome === 'estoque' ? process.env.FIREBASE_SERVICE_ACCOUNT : '');
    if (!chave) throw new Error(`Falta a variável ${variavel} na Vercel (depois reimplante)`);
    app = admin.initializeApp({ credential: admin.credential.cert(JSON.parse(chave)) }, nome);
  }
  return app.firestore();
}

function unico() {
  let app = admin.apps.find(a => a.name === 'unico');
  if (!app) app = admin.initializeApp({ credential: admin.credential.cert(JSON.parse(chaveDoProjeto())) }, 'unico');
  return app.firestore();
}

// cópia de teste: sempre o banco da variável CLIENTE, nunca o de produção
module.exports = () => {
  if (!PROJETO || PROJETO === 'banco-de-dados-c70e2') throw new Error('Configure a variável CLIENTE com o banco de teste.');
  return unico();
};
