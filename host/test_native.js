const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const hostBat = path.join(__dirname, 'host.bat');
const img = fs.readFileSync(path.join(__dirname, '..', '_probe', 'corpus', 'p1.jpg')).toString('base64');

const child = spawn('cmd.exe', ['/c', hostBat], { cwd: __dirname, stdio: ['pipe','pipe','pipe'] });
let buf = Buffer.alloc(0);
const pending = new Map();
child.stdout.on('data', d => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4) {
    const n = buf.readUInt32LE(0);
    if (buf.length < 4 + n) break;
    const msg = JSON.parse(buf.slice(4, 4 + n).toString('utf8'));
    buf = buf.slice(4 + n);
    console.log('RECV', JSON.stringify(msg));
    if (msg.id !== undefined) pending.delete(msg.id);
  }
});
child.stderr.on('data', d => process.stderr.write('[host stderr] ' + d));
function send(obj) {
  const b = Buffer.from(JSON.stringify(obj), 'utf8');
  const h = Buffer.alloc(4); h.writeUInt32LE(b.length, 0);
  child.stdin.write(Buffer.concat([h, b]));
}
const t0 = Date.now();
send({ id: 1, cmd: 'ping' });
setTimeout(() => { console.log('after ping', Date.now()-t0, 'ms'); send({ id: 2, cmd: 'ocr', image: img, vote: true }); }, 400);
setTimeout(() => { send({ id: 3, cmd: 'bye' }); }, 6000);
child.on('exit', c => { console.log('host exited code', c, 'total', Date.now()-t0, 'ms'); });
