// ============================================================
//  Nox Relay — бесплатный универсальный посредник (обход блокировок)
//  Ставится бесплатно на Render (адрес *.onrender.com цензор пропускает,
//  а сервер Render живёт на Google Cloud, который в Туркменистане открыт).
//
//  Умеет две вещи:
//   1) /fetch  — скачать ЛЮБОЙ заблокированный сайт/файл и отдать назад.
//   2) /tunnel — «труба» WebSocket → TCP для ЛЮБОГО протокола
//                (нативный Telegram, почта, что угодно).
//
//  Безопасность: работает ТОЛЬКО по секретному токену (RELAY_TOKEN),
//  иначе это был бы открытый прокси — его быстро забанят и им злоупотребят.
// ============================================================

const http = require('http');
const https = require('https');
const net = require('net');
const { URL } = require('url');
const { WebSocketServer } = require('ws');

const TOKEN = process.env.RELAY_TOKEN || '';
const PORT = process.env.PORT || 10000;

// Проверка секретного токена: в адресе ?t=... или в заголовке X-Relay-Token
function tokenOk(req, u) {
  if (!TOKEN) return false; // без токена работать запрещаем (защита от открытого прокси)
  const t = (u && u.searchParams.get('t')) || req.headers['x-relay-token'];
  return t && t === TOKEN;
}

const server = http.createServer((req, res) => {
  let u;
  try { u = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end('bad request'); }

  // Проверка «живости» — Render и браузер видят, что сервер работает
  if (u.pathname === '/' || u.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('Nox relay жив. Токен ' + (TOKEN ? 'задан' : 'НЕ задан — задайте RELAY_TOKEN!'));
  }

  // ---- 1) Скачать любой URL -----------------------------------------
  //  Пример: GET /fetch?t=ТОКЕН&url=https://telegram.org/
  if (u.pathname === '/fetch') {
    if (!tokenOk(req, u)) { res.writeHead(403); return res.end('forbidden'); }
    const target = u.searchParams.get('url');
    if (!target) { res.writeHead(400); return res.end('no url'); }
    let tu;
    try { tu = new URL(target); } catch { res.writeHead(400); return res.end('bad url'); }
    if (tu.protocol !== 'http:' && tu.protocol !== 'https:') { res.writeHead(400); return res.end('only http/https'); }

    const mod = tu.protocol === 'https:' ? https : http;
    const headers = { 'user-agent': req.headers['user-agent'] || 'Mozilla/5.0', 'accept': '*/*' };
    if (req.headers['range']) headers['range'] = req.headers['range'];          // докачка видео/файлов
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];

    const preq = mod.request(tu, { method: req.method, headers, timeout: 60000 }, (pres) => {
      // пробрасываем код и заголовки ответа как есть
      res.writeHead(pres.statusCode, pres.headers);
      pres.pipe(res);
    });
    preq.on('timeout', () => preq.destroy(new Error('timeout')));
    preq.on('error', (e) => { if (!res.headersSent) res.writeHead(502); res.end('upstream error: ' + e.message); });
    req.pipe(preq);
    return;
  }

  res.writeHead(404); res.end('not found');
});

// ---- 2) Труба WebSocket -> TCP (любой протокол) ----------------------
//  Клиент открывает WebSocket на /tunnel?t=ТОКЕН&host=ХОСТ&port=ПОРТ
//  и получает прозрачный двусторонний TCP-канал до host:port.
const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  let u;
  try { u = new URL(req.url, 'http://x'); } catch { return socket.destroy(); }
  if (u.pathname !== '/tunnel' || !tokenOk(req, u)) return socket.destroy();
  const host = u.searchParams.get('host');
  const port = parseInt(u.searchParams.get('port') || '0', 10);
  if (!host || !port || port < 1 || port > 65535) return socket.destroy();

  wss.handleUpgrade(req, socket, head, (ws) => {
    const tcp = net.connect(port, host);
    let open = false;
    tcp.on('connect', () => { open = true; });
    tcp.on('data', (d) => { if (ws.readyState === 1) ws.send(d); });
    tcp.on('close', () => { try { ws.close(); } catch (e) {} });
    tcp.on('error', () => { try { ws.close(); } catch (e) {} });
    ws.on('message', (d) => { if (open) tcp.write(d); });
    ws.on('close', () => tcp.destroy());
    ws.on('error', () => tcp.destroy());
  });
});

server.listen(PORT, () => console.log('Nox relay слушает порт ' + PORT));
