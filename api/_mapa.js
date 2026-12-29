// KML e mapa em PDF do talhão, lidos do app Gps & Talhão (projeto Firebase mapas-talhao).
// Precisa da variável SA_MAPAS na Vercel com a chave de serviço do projeto mapas-talhao.
const admin = require('firebase-admin');
const zlib = require('zlib');
const { dizer } = require('./_comum');
const { novoDoc, cabecalhoCompleto, rodape, limpar, COR } = require('./_pdf');

const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const palavras = s => norm(s).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').map(p => p.replace(/^0+(?=\d)/, '')).filter(Boolean);
const ha = v => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// É pedido de mapa? Devolve { kml, pdf } ou null
function pedido(texto) {
  const t = norm(texto);
  if (/\b(gast|consum|aplic|usad|relatorio|chuv)/.test(t)) return null;
  const kml = /\bkm[lz]\b/.test(t); // manda os dois: KML e KMZ (iPhone)
  const pdf = /\bmapas?\b/.test(t) && /\b(talhao|talhoes|pdf)\b/.test(t) || /\bpdf do talhao\b/.test(t);
  return kml || pdf ? { kml, pdf } : null;
}

function banco() {
  let app = admin.apps.find(a => a.name === 'mapas');
  if (!app) {
    const chave = process.env.SA_MAPAS;
    if (!chave) throw new Error('falta a variável SA_MAPAS na Vercel (chave do projeto mapas-talhao). Depois de criar, reimplante.');
    const j = JSON.parse(chave);
    if (j.project_id !== 'mapas-talhao') throw new Error(`a chave em SA_MAPAS é do projeto ${j.project_id}; precisa ser do mapas-talhao.`);
    app = admin.initializeApp({ credential: admin.credential.cert(j) }, 'mapas');
  }
  return app.firestore();
}

// letras trocadas/erradas (ex.: "aroiera" = "aroeira"); números têm de ser iguais
function parecida(a, b) {
  if (a === b) return true;
  if (/\d/.test(a + b) || a.length < 5 || Math.abs(a.length - b.length) > 2) return false;
  let ant = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const atu = [i];
    for (let j = 1; j <= b.length; j++) atu[j] = Math.min(ant[j] + 1, atu[j - 1] + 1, ant[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    ant = atu;
  }
  return ant[b.length] <= (a.length >= 6 ? 2 : 1);
}

// talhões cujo nome inteiro aparece na mensagem; ganha o nome mais completo
function achar(lista, texto) {
  const ditas = palavras(texto);
  let melhor = 0, r = [];
  for (const t of lista) {
    const nome = palavras(t.nome).filter(p => p !== 'talhao' && p !== 't');
    if (!nome.length || !nome.every(n => ditas.some(d => parecida(n, d)))) continue;
    const pontos = nome.reduce((s, n) => s + (ditas.includes(n) ? 10 : 9), 0);
    if (pontos > melhor) { melhor = pontos; r = [t]; } else if (pontos === melhor) r.push(t);
  }
  return r;
}

const coords = t => (t.pontos || []).map(p => Array.isArray(p) ? [+p[0], +p[1]] : [+p.lat, +p.lng]).filter(p => isFinite(p[0]) && isFinite(p[1]));
const xml = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const arquivo = t => palavras(t.nome).join('_') || 'talhao';

function gerarKML(t) {
  const p = coords(t), anel = [...p, p[0]].map(([la, lo]) => `${lo},${la},0`).join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(t.nome)}</name>
<Placemark><name>${xml(t.nome)}</name><description>${xml([t.fazenda, ha(t.area) + ' ha', t.cultura].filter(Boolean).join(' · '))}</description>
<Style><LineStyle><color>ff00ff76</color><width>3</width></LineStyle><PolyStyle><color>4000ff76</color></PolyStyle></Style>
<Polygon><outerBoundaryIs><LinearRing><coordinates>${anel}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
</Document></kml>`;
}

// KMZ = ZIP com um doc.kml dentro
const TAB_CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = TAB_CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function gerarKMZ(t) {
  const dados = Buffer.from(gerarKML(t), 'utf8'), comp = zlib.deflateRawSync(dados), nome = Buffer.from('doc.kml');
  const comum = Buffer.alloc(26); // versão, flags, método, hora, data, crc, tamanhos, nome, extra
  comum.writeUInt16LE(20, 0); comum.writeUInt16LE(8, 4); comum.writeUInt16LE(0x21, 8);
  comum.writeUInt32LE(crc32(dados), 10); comum.writeUInt32LE(comp.length, 14); comum.writeUInt32LE(dados.length, 18); comum.writeUInt16LE(nome.length, 22);
  const local = Buffer.concat([Buffer.from('PK\x03\x04'), comum, nome, comp]);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); comum.copy(central, 6);
  const dir = Buffer.concat([central, nome]);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(1, 8); fim.writeUInt16LE(1, 10); fim.writeUInt32LE(dir.length, 12); fim.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, dir, fim]);
}

// foto de satélite (Esri World Imagery) da área do quadro; se falhar, o PDF sai só com o desenho
async function satelite(minX, minY, maxX, maxY) {
  try {
    const url = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export'
      + `?bbox=${minX},${minY},${maxX},${maxY}&bboxSR=3857&imageSR=3857&size=1054,1336&format=jpg&f=image`;
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok || !String(r.headers.get('content-type')).startsWith('image/')) throw new Error('resposta ' + r.status);
    return Buffer.from(await r.arrayBuffer());
  } catch (e) { console.error('satélite', e.message); return null; }
}

async function gerarPDF(t, por) {
  // projeção Web Mercator, a mesma da foto
  const p = coords(t), R = 6378137, rad = Math.PI / 180;
  const xy = p.map(([la, lo]) => [R * lo * rad, R * Math.log(Math.tan(Math.PI / 4 + la * rad / 2))]);
  const xs = xy.map(c => c[0]), ys = xy.map(c => c[1]);
  const lx = Math.max(...xs) - Math.min(...xs) || 1, ly = Math.max(...ys) - Math.min(...ys) || 1;
  const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
  // quadro do mapa: entre o cabeçalho padrão e o rodapé
  const QX = 34, QY = 105, QL = 527, QA = 668;
  const esc = Math.min((QL - 40) / lx, (QA - 40) / ly), meiaL = QL / 2 / esc, meiaA = QA / 2 / esc;
  const foto = await satelite(cx - meiaL, cy - meiaA, cx + meiaL, cy + meiaA);
  const o = novoDoc('retrato', 'Talhão ' + t.nome), doc = o.doc;
  return new Promise((ok, falha) => {
    const bufs = [];
    doc.on('data', b => bufs.push(b)); doc.on('end', () => ok(Buffer.concat(bufs))); doc.on('error', falha);
    try {
      const nome = String(t.nome);
      cabecalhoCompleto(o, {
        titulo: /^talh[aã]o\b/i.test(nome) ? nome : 'Talhão ' + nome,
        subtitulo: [t.fazenda, t.cultura, t.safra && 'Safra ' + t.safra].filter(Boolean).join('  ·  '),
        por, meta: [['Área', ha(t.area) + ' ha']],
      });

      const tela = xy.map(([x, y]) => [QX + QL / 2 + (x - cx) * esc, QY + QA / 2 - (y - cy) * esc]);
      let temFoto = false;
      if (foto) try { doc.image(foto, QX, QY, { width: QL, height: QA }); temFoto = true; } catch (e) { console.error('foto', e.message); }
      doc.rect(QX, QY, QL, QA).lineWidth(1).stroke(COR.verde);
      if (temFoto) doc.polygon(...tela).lineWidth(2.5).stroke('#76ff03');
      else doc.polygon(...tela).lineWidth(2).fillAndStroke(COR.verdeClaro, COR.verde);

      const xN = QX + QL - 26, yN = QY + 6;
      doc.rect(xN - 20, yN, 40, 46).fill('#ffffff');
      doc.polygon([xN, yN + 6], [xN - 6, yN + 26], [xN + 6, yN + 26]).fill('#000');
      doc.font('Helvetica-Bold').fontSize(10).text('N', xN - 4, yN + 31, { lineBreak: false });

      const c = p.reduce((s, q) => [s[0] + q[0] / p.length, s[1] + q[1] / p.length], [0, 0]);
      const escSolo = esc / Math.cos(c[0] * rad); // pontos do PDF por metro no terreno
      const passo = [2000, 1000, 500, 200, 100, 50, 20, 10, 5].find(m => m * escSolo <= 160) || 5;
      const yE = QY + QA - 36;
      doc.rect(QX + 6, yE, passo * escSolo + 20, 30).fill('#ffffff');
      doc.fillColor('#000').font('Helvetica').fontSize(9).text(passo >= 1000 ? passo / 1000 + ' km' : passo + ' m', QX + 16, yE + 6, { lineBreak: false });
      doc.moveTo(QX + 16, yE + 20).lineTo(QX + 16 + passo * escSolo, yE + 20).lineWidth(3).stroke('#000');

      doc.fillColor(COR.mudo).font('Helvetica').fontSize(8)
        .text(limpar(`Centro aproximado: ${c[0].toFixed(6)}, ${c[1].toFixed(6)}  ·  ${p.length} vértices${temFoto ? '  ·  Imagem: Esri World Imagery' : ''}`), QX, QY + QA + 7, { lineBreak: false });
      rodape(o);
      doc.end();
    } catch (e) { falha(e); }
  });
}

async function enviar(chat, dados, tipo, nome, legenda) {
  const f = new FormData();
  f.append('chat_id', String(chat));
  f.append('caption', legenda);
  f.append('document', new Blob([dados], { type: tipo }), nome);
  const r = await (await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/sendDocument`, { method: 'POST', body: f })).json();
  if (!r.ok) throw new Error('Telegram: ' + r.description);
}

async function mensagem(chat, texto, por) {
  const q = pedido(texto);
  const lista = (await banco().collection('talhoes').get()).docs.map(d => d.data()).filter(t => t.nome);
  // o mesmo talhão salvo mais de uma vez no app (outro usuário ou cópia) sai uma vez só
  const vistos = new Set();
  const achados = achar(lista, texto).filter(t => {
    const chave = [norm(t.nome).trim(), norm(t.fazenda).trim(), Math.round(Number(t.area || 0))].join('|');
    return !vistos.has(chave) && vistos.add(chave);
  });
  if (!achados.length) {
    const nomes = [...new Set(lista.map(t => t.nome))].sort((a, b) => String(a).localeCompare(String(b), 'pt', { numeric: true }));
    return dizer(chat, nomes.length ? `Qual talhão? Mande, por exemplo, "KML do talhão ${nomes[0]}".\n\n${nomes.slice(0, 60).map(n => '• ' + n).join('\n')}` : 'Não há talhões salvos no Gps & Talhão.');
  }
  for (const t of achados.slice(0, 3)) {
    if (coords(t).length < 3) { await dizer(chat, `O talhão ${t.nome} não tem contorno salvo.`); continue; }
    const legenda = [t.nome, t.fazenda, ha(t.area) + ' ha'].filter(Boolean).join(' · ');
    if (q.kml) {
      await enviar(chat, gerarKML(t), 'application/vnd.google-earth.kml+xml', arquivo(t) + '.kml', '🌍 KML · ' + legenda);
      await enviar(chat, gerarKMZ(t), 'application/vnd.google-earth.kmz', arquivo(t) + '.kmz', '🍎 KMZ (iPhone) · ' + legenda);
    }
    if (q.pdf) await enviar(chat, await gerarPDF(t, por), 'application/pdf', arquivo(t) + '.pdf', '🗺️ ' + legenda);
  }
}

module.exports = { pedido, mensagem, achar, gerarKML, gerarKMZ, gerarPDF };
