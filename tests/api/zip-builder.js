// Minimal ZIP writer for tests (store method, no compression). Lets the tests
// build hostile archives (../ paths, .php files) that real zip tools refuse to make.
import zlib from 'node:zlib';

export function buildZip(files) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // utf-8 names
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

/** A Vite-style build: everything under one top folder, relative asset paths. */
export function viteDistZip({ topFolder = 'dist' } = {}) {
  const p = (f) => (topFolder ? `${topFolder}/${f}` : f);
  return buildZip({
    [p('index.html')]:
      '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="./assets/app.css"></head>' +
      '<body><form method="post" action="https://crm.example.com/lead">' +
      '<input type="hidden" name="subid" value="{subid}"><button>Send</button></form>' +
      '<script>window.KT={subid:"{subid}",campaign:"{campaign_id}",offer:"{offer_id}"}</script>' +
      '<script type="module" src="./assets/app.js"></script></body></html>',
    [p('assets/app.css')]: 'body{margin:0}',
    [p('assets/app.js')]: 'console.log("page loaded")',
  });
}
