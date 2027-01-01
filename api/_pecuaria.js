// Pecuária no bot: consulta e registra na mesma coleção "pecuaria" que o app usa
const admin = require('firebase-admin');
const { avisarConferir, dizer, tirarBotao, pedirConfirmacao, tratarPedido, norm, hoje, br, num, fmt, brl, dataValida, somaDias, entendi } = require('./_comum');
const banco = () => require('./_banco')('estoque', 'SA_ESTOQUE');
const COL = 'pecuaria';
const ENTRA = ['Nascimento', 'Compra', 'Entrada'];
const TIPOS = {
  mov: ['Nascimento', 'Compra', 'Entrada', 'Venda', 'Saída', 'Morte', 'Transferência'],
  san: ['Vacina', 'Vermífugo', 'Carrapaticida', 'Tratamento', 'Exame'],
  rep: ['Cio', 'IATF', 'Monta', 'Diagnóstico positivo', 'Diagnóstico negativo', 'Parto', 'Desmame'],
  manejo: ['Entrada do gado', 'Saída do gado', 'Adubação', 'Roçagem', 'Vedação'],
  fin: ['Despesa', 'Receita'],
};

const REGRAS = () => `Você é o assistente de pecuária de uma fazenda. Hoje é ${hoje()}. Responda só JSON:
{"acao":"consultar|registrar","consulta":"resumo|pasto|animal|sanidade|reproducao|peso|nutricao|financeiro|lancamentos","pasto":"","brinco":"","pdf":false,"itens":[],"entendi":"transcrição do áudio"}
Frase que informa um fato é registrar, mesmo curta e sem verbo (ex.: "nascimento bezerra fêmea pasto 2"). Consultar é só quando perguntam ou pedem para ver. Em áudio, preencha sempre "entendi".
Pastos se chamam "Pasto 1" a "Pasto 20" (ex.: "pasto um" = "Pasto 1") ou têm nome próprio.
Cada item tem "t" e os campos:
mov {tipo:${TIPOS.mov.join('|')}, pasto, destino (só transferência), qtd, kg, valor, data, gta, especie, categorias, orig, dest, finalidade}
peso {brinco, kg, data}
san {tipo:${TIPOS.san.join('|')}, produto, pasto, brinco, dose, carencia (dias), prox, data}
rep {brinco, evento:${TIPOS.rep.join('|')}, touro, data}
trato {pasto, prod (sal ou ração), kg, sobra, data}
entrada {prod, kg, data, nf}  (chegada de sal ou ração)
manejo {pasto, evento:${TIPOS.manejo.join('|')}, altura (cm), data}
fin {tipo:Despesa|Receita, categoria:Nutrição|Sanidade|Reprodução|Mão de obra|Pasto|Manutenção|Venda de animais|Outros, desc, valor, data}
pasto {nome, area (ha), suporte (UA/ha), cab (contagem de animais), peso (peso médio kg), capim}
animal {brinco, categoria:Bezerro|Bezerra|Garrote|Novilha|Vaca|Boi|Touro, raca, nasc, pasto, mae, pai}
Foto de GTA: um item mov com os dados do documento; finalidade abate = Saída; o pasto só se vier na legenda.
Em mov, sempre que disserem o sexo ou a categoria (macho, fêmea, bezerro, bezerra, vaca, boi...), preencha categorias com quantidade e sexo, ex.: "1 macho", "2 machos, 1 fêmea", "3 vacas". bezerro macho = macho; bezerra = fêmea. Se não disserem, deixe de fora.
Datas AAAA-MM-DD; sem data dita, use hoje. Peso em kg, valor em reais. Nunca invente número: campo não dito fica de fora. Compra ou venda com valor é só mov, não crie fin.`;

async function carregar(db) {
  const D = (await db.collection(COL).get()).docs.map(d => ({ ...d.data(), id: d.id }));
  // Pasto 1 a 20 existem sempre, como no app; só vão para o banco quando usados
  const tem = new Set(D.filter(x => x.t === 'pasto').map(x => norm(x.nome)));
  for (let i = 1; i <= 20; i++) if (!tem.has('pasto ' + i)) D.push({ id: 'pasto_' + i, t: 'pasto', nome: 'Pasto ' + i, cab: 0, virtual: 1 });
  return D;
}
const de = (D, t) => D.filter(x => x.t === t);
const ord = l => [...l].sort((a, b) => String(a.data).localeCompare(String(b.data)));
const acha = (D, t, campo, v) => v ? de(D, t).find(x => norm(x[campo]) === norm(v)) : undefined;
const achaPasto = (D, v) => acha(D, 'pasto', 'nome', /^\d+$/.test(String(v || '').trim()) ? 'Pasto ' + String(v).trim() : v);
const nomeDe = (D, id) => D.find(x => x.id === id)?.nome || '';
const capacidade = p => p.area > 0 ? Math.floor(p.area * (p.suporte || 1) * 450 / (p.peso || 450)) : 0;

// valida os itens e monta o que será gravado. Não grava nada.
function montar(D, itens) {
  D = D.map(x => ({ ...x }));
  const ops = [], linhas = [], avisos = [], difs = [];
  const erro = t => ({ erro: t });
  const lotacao = p => { const c = capacidade(p); if (c && p.cab > c) { const t = `${p.nome} suporta cerca de ${c} animais e ficará com ${p.cab}.`; avisos.push('⚠️ ' + t); difs.push(t); } };
  for (const i of itens) {
    const o = { t: i.t };
    const txt = c => { if (i[c] !== undefined && i[c] !== null && String(i[c]).trim()) o[c] = String(i[c]).trim().slice(0, 300); };
    const nums = (...cs) => { for (const c of cs) { const v = num(i[c]); if (i[c] !== '' && i[c] != null && v >= 0) o[c] = v; } };
    const data = () => { o.data = dataValida(i.data) ? i.data : hoje(); };
    const tipo = (campo, lista) => { const v = lista.find(x => norm(x) === norm(i[campo])); if (v) o[campo] = v; return v; };
    let pasto;
    if (i.pasto && i.t !== 'pasto') {
      pasto = achaPasto(D, i.pasto);
      if (!pasto) return erro(`Não achei o pasto "${i.pasto}". Cadastre antes: "pasto ${i.pasto} com 30 hectares".`);
      o.pasto = pasto.id;
    }
    const em = pasto ? ' · ' + pasto.nome : '';
    if (i.t === 'mov') {
      if (!tipo('tipo', TIPOS.mov)) return erro('Informe se é nascimento, compra, entrada, venda, saída, morte ou transferência.');
      nums('qtd', 'kg', 'valor'); data();
      for (const c of ['gta', 'especie', 'categorias', 'orig', 'dest', 'finalidade']) txt(c);
      if (!(o.qtd > 0 && Number.isInteger(o.qtd))) return erro('Faltou a quantidade de animais. Mande o pedido completo.');
      if (!pasto && !o.gta) return erro('Faltou dizer o pasto. Mande o pedido completo.');
      const entra = ENTRA.includes(o.tipo);
      if (o.gta && de(D, 'mov').some(x => norm(x.gta) === norm(o.gta) && ENTRA.includes(x.tipo) === entra)) return erro(`A GTA ${o.gta} já foi lançada.`);
      let destino;
      if (o.tipo === 'Transferência') {
        destino = achaPasto(D, i.destino);
        if (!pasto || !destino || destino.id === pasto.id) return erro('Informe o pasto de origem e um destino diferente.');
        o.destino = destino.id;
      }
      if (pasto) {
        if (!entra && o.qtd > (pasto.cab || 0)) { const t = `${o.tipo} de ${o.qtd} no ${pasto.nome}, mas o pasto tinha só ${pasto.cab || 0} registrados.`; avisos.push('⚠️ ' + t); difs.push(t); }
        if (!entra) o.baixa = Math.min(o.qtd, pasto.cab || 0);
        const delta = entra ? o.qtd : -o.baixa;
        pasto.cab = (pasto.cab || 0) + delta;
        ops.push({ id: pasto.id, dados: { t: 'pasto', nome: pasto.nome }, soma: delta });
        if (entra) lotacao(pasto);
      } else avisos.push('Sem pasto: o saldo dos pastos não muda.');
      if (destino) { destino.cab = (destino.cab || 0) + o.qtd; ops.push({ id: destino.id, dados: { t: 'pasto', nome: destino.nome }, soma: o.qtd }); lotacao(destino); }
      linhas.push(`🐂 ${o.tipo}: ${o.qtd} animal(is)${o.categorias ? ' · ' + o.categorias : ''}${em}${destino ? ' → ' + destino.nome : ''}${o.gta ? ' · GTA ' + o.gta : ''}${o.valor ? ' · ' + brl(o.valor) : ''}`);
    } else if (i.t === 'peso') {
      txt('brinco'); nums('kg'); data();
      if (!o.brinco || !(o.kg > 0)) return erro('Informe o brinco e o peso.');
      linhas.push(`⚖️ Brinco ${o.brinco}: ${fmt(o.kg)} kg`);
    } else if (i.t === 'san') {
      if (!tipo('tipo', TIPOS.san)) o.tipo = 'Tratamento';
      for (const c of ['produto', 'brinco', 'dose']) txt(c);
      nums('carencia'); data(); if (dataValida(i.prox)) o.prox = i.prox;
      if (!o.produto) return erro('Informe o nome do produto ou vacina.');
      linhas.push(`💉 ${o.tipo}: ${o.produto}${em}${o.brinco ? ' · brinco ' + o.brinco : ''}${o.prox ? ' · próxima ' + br(o.prox) : ''}`);
    } else if (i.t === 'rep') {
      txt('brinco'); txt('touro'); data();
      if (!o.brinco || !tipo('evento', TIPOS.rep)) return erro('Informe o brinco da fêmea e o evento (cio, IATF, monta, diagnóstico, parto ou desmame).');
      linhas.push(`🐄 Brinco ${o.brinco}: ${o.evento}`);
    } else if (i.t === 'trato' || i.t === 'entrada') {
      nums('kg', 'sobra'); data(); if (i.t === 'entrada') txt('nf');
      const nome = String(i.prod || '').trim();
      if (!nome || !(o.kg > 0)) return erro('Informe o sal ou ração e os quilos.');
      let p = acha(D, 'prod', 'nome', nome);
      if (!p) {
        if (i.t === 'trato') return erro(`"${nome}" não está cadastrado. Lance primeiro a entrada dele.`);
        p = { id: banco().collection(COL).doc().id, t: 'prod', nome };
        D.push(p); ops.push({ id: p.id, dados: { t: 'prod', nome } });
      }
      o.prod = p.id;
      if (i.t === 'trato') {
        if (!pasto) return erro('Informe em qual pasto foi o trato.');
        const soma = t => de(D, t).filter(x => x.prod === p.id).reduce((s, x) => s + x.kg, 0), saldo = soma('entrada') - soma('trato');
        if (o.kg > saldo) { const t = `Trato de ${fmt(o.kg)} kg de ${p.nome} no ${pasto.nome}, mas o estoque tinha ${fmt(saldo)} kg.`; avisos.push('⚠️ ' + t); difs.push(t); }
        o.cab = pasto.cab || 0; o.sobra = o.sobra || 0;
      }
      linhas.push(`🧂 ${i.t === 'trato' ? 'Trato' : 'Entrada'}: ${fmt(o.kg)} kg de ${p.nome}${em}`);
    } else if (i.t === 'manejo') {
      nums('altura'); data();
      if (!pasto || !tipo('evento', TIPOS.manejo)) return erro('Informe o pasto e o que foi feito (entrada ou saída do gado, adubação, roçagem ou vedação).');
      linhas.push(`🌱 ${o.evento}${em}`);
    } else if (i.t === 'fin') {
      if (!tipo('tipo', TIPOS.fin)) o.tipo = 'Despesa';
      txt('categoria'); txt('desc'); nums('valor'); data(); o.categoria = o.categoria || 'Outros';
      if (!(o.valor > 0)) return erro('Informe o valor.');
      linhas.push(`💰 ${o.tipo}: ${o.categoria} ${o.desc || ''} ${brl(o.valor)}`);
    } else if (i.t === 'pasto') {
      txt('nome'); txt('capim'); nums('area', 'suporte', 'cab', 'peso');
      if (!o.nome) return erro('Informe o nome do pasto.');
      if (/^\d+$/.test(o.nome)) o.nome = 'Pasto ' + o.nome;
      const ja = achaPasto(D, o.nome);
      if (!(o.area > 0 || ja?.area > 0)) return erro(`Informe o tamanho do ${o.nome} em hectares (junto com o pedido).`);
      const p = ja || { id: banco().collection(COL).doc().id, cab: 0 };
      if (ja) o.nome = ja.nome; else D.push(p);
      Object.assign(p, o);
      ops.push({ id: p.id, dados: o }); lotacao(p);
      linhas.push(`📍 ${o.nome}${o.area ? ': ' + fmt(o.area) + ' ha' : ''}${o.cab != null ? ' · ' + o.cab + ' animais' : ''}${o.capim ? ' · ' + o.capim : ''}`);
      continue;
    } else if (i.t === 'animal') {
      for (const c of ['brinco', 'categoria', 'raca', 'mae', 'pai']) txt(c);
      if (dataValida(i.nasc)) o.nasc = i.nasc;
      if (!o.brinco) return erro('Informe o brinco do animal.');
      const ja = acha(D, 'animal', 'brinco', o.brinco);
      if (!ja && !o.categoria) return erro('Informe a categoria do animal (bezerro, novilha, vaca, boi…).');
      ops.push({ id: ja?.id, dados: o });
      linhas.push(`🏷️ Ficha ${o.brinco}: ${o.categoria || ja.categoria} ${o.raca || ''}${em}`);
      continue;
    } else return erro('Não entendi o que registrar. Ex.: "nasceram 3 bezerros no pasto 1".');
    D.push({ ...o });
    if (o.t !== 'mov') { ops.push({ dados: o }); continue; }
    // movimentação registra também a rotação de pasto
    const id = banco().collection(COL).doc().id;
    ops.push({ id, dados: o });
    const roda = (em, evento) => ops.push({ dados: { t: 'manejo', pasto: em, evento, data: o.data, mov: id } });
    if (o.destino) { roda(o.pasto, 'Saída do gado'); roda(o.destino, 'Entrada do gado'); }
    else if (o.pasto && ['Compra', 'Entrada'].includes(o.tipo)) roda(o.pasto, 'Entrada do gado');
    else if (o.pasto && ['Venda', 'Saída'].includes(o.tipo)) roda(o.pasto, 'Saída do gado');
  }
  if (!linhas.length) return erro('Não entendi o que registrar. Mande o pedido completo.');
  return { ops, linhas, avisos, difs };
}

// ---------- consultas: somadas pelo código, não pela IA ----------
function blocos(D, f) {
  const P = de(D, 'pasto').filter(p => p.cab || p.area);
  const linhaPasto = p => { const c = capacidade(p); return `${p.nome}: ${p.cab || 0} animais${c ? ' de ' + c : ''}${p.area ? ' · ' + fmt(p.area) + ' ha' : ''}${p.capim ? ' · ' + p.capim : ''}${c && p.cab > c ? ' ⚠️' : ''}`; };
  const desde = somaDias(hoje(), -365);
  const resumo = () => {
    const m = de(D, 'mov').filter(x => x.data >= desde);
    const tot = TIPOS.mov.slice(0, 6).map(t => [t, m.filter(x => x.tipo === t).reduce((s, x) => s + x.qtd, 0)]).filter(x => x[1]);
    return ['REBANHO', [`Animais nos pastos: ${fmt(de(D, 'pasto').reduce((s, p) => s + (p.cab || 0), 0))}`, ...P.map(linhaPasto), ...tot.map(([t, q]) => `${t} (12 meses): ${q}`)]];
  };
  const sanidade = () => {
    const u = {};
    ord(de(D, 'san')).forEach(x => { u[[norm(x.produto), x.pasto || '', norm(x.brinco)].join('|')] = x; });
    const l = Object.values(u).filter(x => x.prox && x.prox <= somaDias(hoje(), 30)).map(x => `${x.produto} ${nomeDe(D, x.pasto) || x.brinco || ''}: ${br(x.prox)}${x.prox < hoje() ? ' ⚠️ atrasada' : ''}`);
    const c = de(D, 'san').filter(x => x.carencia > 0 && somaDias(x.data, x.carencia) >= hoje()).map(x => `Carência ${x.produto} ${nomeDe(D, x.pasto) || x.brinco || ''}: até ${br(somaDias(x.data, x.carencia))}`);
    return ['SANIDADE (30 dias e carências)', [...l, ...c]];
  };
  const reproducao = () => {
    const g = {}; let pos = 0, total = 0; const l = [];
    ord(de(D, 'rep')).forEach(x => (g[norm(x.brinco)] ||= []).push(x));
    for (const h of Object.values(g)) {
      let cob, diag;
      for (const x of h) {
        if (x.evento === 'IATF' || x.evento === 'Monta') { cob = x; diag = false; }
        else if (x.evento.startsWith('Diag')) { diag = x.evento.endsWith('positivo'); if (!diag) cob = null; }
        else if (x.evento === 'Parto') cob = null;
      }
      const d = [...h].reverse().find(x => x.evento.startsWith('Diag'));
      if (d) { total++; if (d.evento.endsWith('positivo')) pos++; }
      if (cob) l.push(`Brinco ${cob.brinco}: ${diag ? 'prenhe' : 'aguardando diagnóstico'}, parto ${br(somaDias(cob.data, 290))}`);
    }
    return ['REPRODUÇÃO', [...(total ? [`Taxa de prenhez: ${fmt(pos * 100 / total)}%`] : []), ...l]];
  };
  const peso = () => {
    const g = {};
    ord(de(D, 'peso')).filter(x => !f.brinco || norm(x.brinco) === norm(f.brinco)).forEach(x => (g[norm(x.brinco)] ||= []).push(x));
    return ['PESO E GANHO DIÁRIO', Object.values(g).map(l => {
      const a = l[0], b = l[l.length - 1], d = (Date.parse(b.data) - Date.parse(a.data)) / 864e5;
      return `Brinco ${b.brinco}: ${fmt(b.kg)} kg em ${br(b.data)}${d > 0 ? ' · ' + ((b.kg - a.kg) / d).toFixed(3).replace('.', ',') + ' kg/dia' : ''}`;
    })];
  };
  const nutricao = () => ['SAL E RAÇÃO (saldo)', de(D, 'prod').map(r => {
    const s = t => de(D, t).filter(x => x.prod === r.id).reduce((a, x) => a + x.kg, 0);
    return `${r.nome}: ${fmt(s('entrada') - s('trato'))} kg`;
  })];
  const financeiro = () => {
    let r = 0, d = 0;
    for (const x of D) {
      if (!(x.data >= desde) || !x.valor) continue;
      if ((x.t === 'fin' && x.tipo === 'Receita') || (x.t === 'mov' && x.tipo === 'Venda')) r += x.valor;
      else if (x.t === 'fin' || (x.t === 'mov' && x.tipo === 'Compra')) d += x.valor;
    }
    return ['FINANCEIRO (12 meses)', [`Receitas: ${brl(r)}`, `Despesas: ${brl(d)}`, `Resultado: ${brl(r - d)}`]];
  };
  const lancamentos = () => ['ÚLTIMOS LANÇAMENTOS', ord(D.filter(x => x.data)).reverse().slice(0, 15).map(x => {
    const r = x.tipo || x.evento || ({ peso: 'Pesagem', trato: 'Trato', entrada: 'Entrada de sal/ração' })[x.t] || x.t;
    return `${br(x.data)} ${r} ${x.produto || ''} ${x.qtd ? x.qtd + ' animal(is)' : ''} ${x.kg ? fmt(x.kg) + ' kg' : ''} ${nomeDe(D, x.pasto)} ${x.brinco || ''}`.replace(/ +/g, ' ').trim();
  })];
  const todos = { resumo, sanidade, reproducao, peso, nutricao, financeiro, lancamentos };
  if (f.consulta === 'pasto') {
    const p = achaPasto(D, f.pasto);
    return [p ? [p.nome.toUpperCase(), [linhaPasto(p)]] : ['PASTOS', P.map(linhaPasto)]];
  }
  if (f.consulta === 'animal') {
    const a = acha(D, 'animal', 'brinco', f.brinco);
    const hist = ord(D.filter(x => x.t !== 'animal' && f.brinco && norm(x.brinco) === norm(f.brinco))).map(x => `${br(x.data)} ${x.evento || x.produto || (x.kg ? fmt(x.kg) + ' kg' : x.t)}`);
    return [[`ANIMAL ${f.brinco || ''}`, [...(a ? [[a.categoria, a.raca, nomeDe(D, a.pasto), a.nasc && 'nasc. ' + br(a.nasc), a.mae && 'mãe ' + a.mae, a.pai && 'pai ' + a.pai].filter(Boolean).join(' · ')] : []), ...hist]]];
  }
  if (todos[f.consulta] && !(f.pdf && f.consulta === 'resumo')) return [todos[f.consulta]()];
  return Object.values(todos).map(g => g());
}

async function consultar(tg, chat, D, f, nome) {
  const b = blocos(D, f);
  if (f.pdf) {
    const { gerarRelatorio, nomeArquivo, enviarTelegram } = require('./_pdf');
    const linhas = b.filter(([, l]) => l.length).flatMap(([t, l]) => [{ secao: t }, ...l.map(x => [x.replace(/⚠️/g, '(atenção)').replace(/→/g, '>')])]);
    if (!linhas.length) return tg('sendMessage', { chat_id: chat, text: 'Ainda não há dados de pecuária para o relatório.' });
    const pdf = await gerarRelatorio({ titulo: 'Relatório de pecuária', subtitulo: 'Gestão do rebanho', por: nome, orientacao: 'retrato', colunas: [{ titulo: 'Informação', peso: 1 }], linhas });
    return enviarTelegram(chat, pdf, nomeArquivo('pecuaria'), '📄 Relatório de pecuária.', require('./_resp').als.getStore());
  }
  const texto = b.map(([t, l]) => `🐂 ${t}\n${l.length ? l.join('\n') : 'Sem dados ainda.'}`).join('\n\n');
  return tg('sendMessage', { chat_id: chat, text: texto.length > 3900 ? texto.slice(0, 3850) + '\n… peça o PDF para ver tudo.' : texto });
}

// "nascimento bezerra fêmea pasto 2" é sempre registro, mesmo se a IA entender como consulta
const NUM = ['um', 'dois', 'tres', 'quatro', 'cinco', 'seis', 'sete', 'oito', 'nove', 'dez', 'onze', 'doze', 'treze', 'quatorze', 'quinze', 'dezesseis', 'dezessete', 'dezoito', 'dezenove', 'vinte'];
const paraNum = v => /^\d+$/.test(v) ? Number(v) : NUM.indexOf({ uma: 'um', duas: 'dois' }[v] || v) + 1;
const UM = `\\d+|uma|duas|${NUM.join('|')}`;
function nascimento(frase) {
  const t = norm(frase);
  if (!/\b(nascimento|nasceu|nasceram)\b/.test(t) || /\?|quant|relatorio|resumo|ultim|houve|\bver\b|mostr/.test(t)) return null;
  const rePasto = new RegExp(`pasto (?:numero )?(${UM})\\b`);
  const p = t.match(rePasto), resto = t.replace(rePasto, '');
  const femea = /femea|bezerra/.test(resto), macho = /macho|bezerros?\b/.test(resto);
  if (femea && macho) return null; // lote misto: fica por conta da IA
  const q = resto.match(new RegExp(`\\b(${UM}) (?:bezerr|nasc|anima|mach|feme)`));
  const qtd = q ? paraNum(q[1]) : /nasceram|bezerr[oa]s|machos|femeas/.test(resto) ? undefined : 1;
  const sexo = femea ? 'fêmea' : macho ? 'macho' : '';
  return { t: 'mov', tipo: 'Nascimento', qtd, pasto: p ? 'Pasto ' + paraNum(p[1]) : '', categorias: sexo && qtd ? `${qtd} ${sexo}${qtd > 1 ? 's' : ''}` : '' };
}

async function mensagem(msg, nome, { tg, ia, partes }) {
  const chat = msg.chat.id, db = banco(), D = await carregar(db);
  if (/^\/gado\b/i.test(msg.text || '')) return consultar(tg, chat, D, { consulta: 'resumo' }, nome);
  const pastos = de(D, 'pasto').filter(p => !p.virtual).map(p => p.nome).join(', ');
  const prods = de(D, 'prod').map(p => p.nome).join(', ');
  const r = await ia(`${REGRAS()}\nPastos já cadastrados: ${pastos || '-'}. Sal e ração cadastrados: ${prods || '-'}.`, partes);
  let itens = (Array.isArray(r.itens) ? r.itens : []).filter(i => i && i.t).slice(0, 40);
  const n = nascimento(r.entendi || msg.text || msg.caption || '');
  if (n && !itens.length) itens = [n];
  // um nascimento no singular, sem quantidade dita, é 1
  else if (n) itens = itens.map(i => i.t === 'mov' && i.tipo === 'Nascimento' && !i.qtd ? { ...i, qtd: n.qtd, categorias: i.categorias || n.categorias } : i);
  if (!itens.length) {
    const ouvido = entendi(r, partes);
    if (ouvido) await tg('sendMessage', { chat_id: chat, text: ouvido });
    return consultar(tg, chat, D, { ...r, consulta: r.consulta || 'resumo' }, nome);
  }
  const m = montar(D, itens);
  if (m.erro) return tg('sendMessage', { chat_id: chat, text: m.erro });
  const texto = [entendi(r, partes), ...m.linhas, ...m.avisos, 'Confirma?'].filter(Boolean).join('\n');
  return pedirConfirmacao(db, chat, String(msg.from.id), itens, texto, 'g');
}

async function botao(cb) {
  const db = banco(), { op, r } = await tratarPedido(db, cb, null);
  await tirarBotao(cb);
  const chat = cb.message.chat.id;
  if (!r) return dizer(chat, 'Esse pedido já foi tratado.');
  if (r === 'expirou') return dizer(chat, '⌛ Esse pedido expirou. Mande de novo.');
  if (op !== 'ok') return dizer(chat, 'Cancelado.');
  // confere de novo com o saldo de agora antes de gravar
  const m = montar(await carregar(db), r.itens);
  if (m.erro) return dizer(chat, '⚠️ Não gravei. ' + m.erro);
  const lote = db.batch();
  for (const x of m.ops) {
    const ref = x.id ? db.collection(COL).doc(x.id) : db.collection(COL).doc();
    const dados = x.soma ? { ...x.dados, cab: admin.firestore.FieldValue.increment(x.soma) } : x.dados;
    lote.set(ref, dados, { merge: true });
  }
  await lote.commit();
  if (m.difs.length) await avisarConferir(cb.from.first_name || 'equipe', m.difs.join('\n') + '\nLançado pelo Telegram.');
  return dizer(chat, '✅ Gravado na Pecuária:\n' + m.linhas.join('\n'));
}

// contagem com falta há mais de 3 dias e sem justificativa: avisa o ADM uma vez
async function faltasVencidas() {
  const db = banco(), D = await carregar(db);
  for (const c of de(D, 'contagem')) {
    if (!(c.falta > 0) || c.resolvido || c.avisado || Date.now() - c.ts < 3 * 864e5) continue;
    const ok = await avisarConferir(c.quem || 'equipe', `Passaram 3 dias e ${c.falta} animal(is) do ${nomeDe(D, c.pasto)} não foram achados. Falta a justificativa.`);
    if (ok) await db.collection(COL).doc(c.id).set({ avisado: true }, { merge: true });
  }
}

module.exports = { faltasVencidas, mensagem, botao, montar, blocos };
