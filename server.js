const http = require('http');
const { WebSocketServer } = require('ws');
const fs = require('fs');
const path = require('path');

const FILE_OEE      = path.join(__dirname, 'data_oee.json');
const FILE_DOWNTIME = path.join(__dirname, 'data_downtime.json');
const FILE_LIVE     = path.join(__dirname, 'data_live.json');

function readJSON(filePath) {
    try {
        if (!fs.existsSync(filePath)) return [];
        const raw = fs.readFileSync(filePath, 'utf8');
        return JSON.parse(raw) || [];
    } catch (e) {
        console.error('[FILE] Error:', e.message);
        return [];
    }
}

function writeJSON(filePath, data) {
    try {
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
        console.error('[FILE] Error:', e.message);
    }
}

if (!fs.existsSync(FILE_OEE))      writeJSON(FILE_OEE, []);
if (!fs.existsSync(FILE_DOWNTIME)) writeJSON(FILE_DOWNTIME, []);
if (!fs.existsSync(FILE_LIVE))     writeJSON(FILE_LIVE, []);

const stoppedLines = new Map();
const STOPPED_TTL = 60000;
function isLineStopped(line) {
    if (!stoppedLines.has(line)) return false;
    const t = stoppedLines.get(line);
    if (Date.now() - t > STOPPED_TTL) { stoppedLines.delete(line); return false; }
    return true;
}

const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS, PATCH');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');

    if (req.method === 'OPTIONS') { 
        res.writeHead(204); 
        res.end(); 
        return; 
    }

    console.log(`[REQUEST] ${req.method} ${req.url} from IP: ${req.socket.remoteAddress}`);

    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/stop' && req.method === 'GET') {
        const line = (url.searchParams.get('line') || '').trim();
        console.log(`[STOP] Received /stop signal for line=${line}`);

        if (!line) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'line required' }));
            return;
        }

        const liveDataAll = readJSON(FILE_LIVE);
        const liveEntry = liveDataAll.find(l => String(l.line || '').trim() === line);

        if (!liveEntry || !liveEntry.started) {
            console.log(`[STOP] No active live entry for line=${line}`);
        }

        const filteredLive = liveDataAll.filter(l => String(l.line || '').trim() !== line);
        writeJSON(FILE_LIVE, filteredLive);
        stoppedLines.set(line, Date.now());
        console.log(`[STOP] Live entry removed for line=${line}, push blocked for 60 seconds`);

        const msgClear = JSON.stringify({ type: 'live_clear', line, timestamp: Date.now() });
        const msgStop  = JSON.stringify({ type: 'remote_stop', line, timestamp: Date.now() });

        let browserCount = 0;
        wss.clients.forEach(client => {
            if (client.readyState === 1) {
                client.send(msgClear);
                client.send(msgStop);
                browserCount++;
            }
        });
        console.log(`[STOP] Broadcast live_clear + remote_stop line=${line} to ${browserCount} browsers`);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, line }));
        return;
    }

    if (url.pathname === '/good' && req.method === 'GET') {
        const line = url.searchParams.get('line') || '';
        console.log(`[ESP32] Received /good signal for line=${line}`);

        if (line) {
            try {
                const record = {
                    id: Date.now(),
                    machine: 'Line ' + line,
                    model: 'ESP32-Button-' + line,
                    good_count: 1,
                    timestamp: new Date().toISOString()
                };

                let data = readJSON(FILE_OEE);
                data.unshift(record);
                writeJSON(FILE_OEE, data);
                console.log(`[DATA] Saved to data_oee.json | Total: ${data.length} records`);
            } catch (e) {
                console.error('[DATA] ❌ Error:', e.message);
            }
        }

        const message = line ? JSON.stringify({ type: 'good', line, timestamp: Date.now() }) : 'z';
        let browserCount = 0;
        wss.clients.forEach(client => {
            if (client.readyState === 1) {
                client.send(message);
                browserCount++;
            }
        });
        console.log(`[BROADCAST] Sent to ${browserCount} browser clients`);

        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end("OK");
        return;
    }

    if (url.pathname === '/api/read-oee' && req.method === 'GET') {
        try {
            const data = readJSON(FILE_OEE);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([]));
        }
        return;
    }

    if (url.pathname === '/api/read-downtime' && req.method === 'GET') {
        try {
            const data = readJSON(FILE_DOWNTIME);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([]));
        }
        return;
    }

    if (url.pathname === '/api/live-status' && req.method === 'GET') {
        try {
            const data = readJSON(FILE_LIVE);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(data));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify([]));
        }
        return;
    }

    if (url.pathname === '/api/live-update' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                const payload = JSON.parse(body);
                const payloadLine = String(payload.line || '').trim();
                if (payloadLine && isLineStopped(payloadLine)) {
                    console.log(`[API] live-update rejected for stopped line=${payloadLine}`);
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, reason: 'line_stopped' }));
                    return;
                }
                const liveData = readJSON(FILE_LIVE);
                
                const existingIdx = liveData.findIndex(l => l.line === payload.line);
                const newEntry = {
                    line: payload.line,
                    ...payload,
                    timestamp: new Date().toISOString()
                };

                if (existingIdx !== -1) {
                    liveData[existingIdx] = newEntry;
                } else {
                    liveData.push(newEntry);
                }

                writeJSON(FILE_LIVE, liveData);
                console.log(`[API] Live update for line=${payload.line}`);

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));

                const wsMessage = JSON.stringify({ type: 'live_update', payload });
                wss.clients.forEach(client => {
                    if (client.readyState === 1) client.send(wsMessage);
                });
            } catch (e) {
                console.error('[API] Error:', e.message);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/live-clear' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                const payload = JSON.parse(body);
                const line = payload.line;
                
                if (line) {
                    const liveData = readJSON(FILE_LIVE);
                    const filtered = liveData.filter(l => l.line !== line);
                    writeJSON(FILE_LIVE, filtered);
                    stoppedLines.set(line, Date.now());
                    console.log(`[API] Live cleared for line=${line}`);
                }

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));

                const wsMessage = JSON.stringify({ type: 'live_clear', line: payload.line });
                wss.clients.forEach(client => {
                    if (client.readyState === 1) client.send(wsMessage);
                });
            } catch (e) {
                console.error('[API] Error:', e.message);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/add-oee' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                const record = JSON.parse(body);
                record.id = Date.now();
                record.timestamp = new Date().toISOString();

                let data = readJSON(FILE_OEE);
                data.unshift(record);
                writeJSON(FILE_OEE, data);

                console.log(`[API] OEE added: ${record.machine}`);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, id: record.id }));
            } catch (e) {
                console.error('[API] Error:', e.message);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/save-oee' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                const record = JSON.parse(body);
                record.id = Date.now();
                record.timestamp = new Date().toISOString();

                let data = readJSON(FILE_OEE);
                data.unshift(record);
                writeJSON(FILE_OEE, data);

                console.log(`[API] OEE saved: ${record.machine}`);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, id: record.id }));
            } catch (e) {
                console.error('[API] Error:', e.message);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/add-downtime' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                const record = JSON.parse(body);
                record.id = Date.now();
                record.timestamp = new Date().toISOString();

                let data = readJSON(FILE_DOWNTIME);
                data.unshift(record);
                writeJSON(FILE_DOWNTIME, data);

                console.log(`[API] Downtime added: ${record.reason}`);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, id: record.id }));
            } catch (e) {
                console.error('[API] Error:', e.message);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/save-downtime' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                const record = JSON.parse(body);
                record.id = Date.now();
                record.timestamp = new Date().toISOString();

                let data = readJSON(FILE_DOWNTIME);
                data.unshift(record);
                writeJSON(FILE_DOWNTIME, data);

                console.log(`[API] Downtime saved: ${record.reason}`);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, id: record.id }));
            } catch (e) {
                console.error('[API] Error:', e.message);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    if (url.pathname === '/api/oee' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'id required' }));
            return;
        }

        let data = readJSON(FILE_OEE);
        data = data.filter(d => String(d.id) !== String(id));
        writeJSON(FILE_OEE, data);

        console.log(`[API] OEE deleted: ${id}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    if (url.pathname === '/api/delete-oee' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'id required' }));
            return;
        }

        let data = readJSON(FILE_OEE);
        data = data.filter(d => String(d.id) !== String(id));
        writeJSON(FILE_OEE, data);

        console.log(`[API] OEE deleted (delete-oee): ${id}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    if (url.pathname === '/api/downtime' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'id required' }));
            return;
        }

        let data = readJSON(FILE_DOWNTIME);
        data = data.filter(d => String(d.id) !== String(id));
        writeJSON(FILE_DOWNTIME, data);

        console.log(`[API] Downtime deleted: ${id}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    if (url.pathname === '/api/delete-downtime' && req.method === 'DELETE') {
        const id = url.searchParams.get('id');
        if (!id) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'id required' }));
            return;
        }

        let data = readJSON(FILE_DOWNTIME);
        data = data.filter(d => String(d.id) !== String(id));
        writeJSON(FILE_DOWNTIME, data);

        console.log(`[API] Downtime deleted (delete-downtime): ${id}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    if (url.pathname === '/api/oee' && req.method === 'PUT') {
        const id = url.searchParams.get('id');
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            try {
                const updates = JSON.parse(body);
                let data = readJSON(FILE_OEE);
                const idx = data.findIndex(d => String(d.id) === String(id));

                if (idx === -1) {
                    res.writeHead(404, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: 'not found' }));
                    return;
                }

                data[idx] = { ...data[idx], ...updates, id: data[idx].id };
                writeJSON(FILE_OEE, data);

                console.log(`[API] OEE updated: ${id}`);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true }));
            } catch (e) {
                console.error('[API] Error:', e.message);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: e.message }));
            }
        });
        return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'endpoint not found' }));
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
    console.log('[BROWSER] Connected');
    ws.on('close', () => console.log('[BROWSER] Disconnected'));
});

server.listen(3000, '0.0.0.0', () => {
    console.log('===========================================');
    console.log('   OEE WebSocket & API Server');
    console.log('   Port: 3000');
    console.log('   ESP32: http://YOUR_IP:3000/good?line=<LINE>');
    console.log('   WebSocket: ws://YOUR_IP:3000');
    console.log('   Data files: data_oee.json, data_downtime.json, data_live.json');
    console.log('===========================================');
    console.log('[API] GET  /api/read-oee');
    console.log('[API] GET  /api/read-downtime');
    console.log('[API] GET  /api/live-status');
    console.log('[API] POST /api/live-update');
    console.log('[API] POST /api/live-clear');
    console.log('[API] POST /api/add-oee');
    console.log('[API] POST /api/add-downtime');
    console.log('[API] PUT  /api/oee?id=xxx');
    console.log('[API] DELETE /api/oee?id=xxx');
    console.log('[API] DELETE /api/downtime?id=xxx');
    console.log('[READY] Waiting for ESP32 or browser signal...\n');
});