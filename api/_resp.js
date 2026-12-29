// Guarda qual mensagem está sendo respondida, para a resposta ficar ligada ao áudio certo
const { AsyncLocalStorage } = require('async_hooks');
module.exports = { als: new AsyncLocalStorage() };
