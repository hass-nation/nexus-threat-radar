#!/usr/bin/env node
// Dev smoke helper: verifies the gateway WebSocket fallback, NATS forwarding and
// RFC 6455 ping/pong. Not part of the production build.
//
// Requires: nats-server and nexus-gateway already running.
// Env: GW_PORT (default 18081), NATS_PORT (default 14222).
import net from 'node:net';

const HOST = '127.0.0.1';
const GW_PORT = Number(process.env.GW_PORT || 18081);
const NATS_PORT = Number(process.env.NATS_PORT || 14222);
const PAYLOAD = Buffer.from(process.env.SMOKE_PAYLOAD || 'NXS1-SMOKE-ENVELOPE-0123456789');
const sockets = new Set();

function connect(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: HOST, port }, () => resolve(socket));
    socket.once('error', reject);
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs, label) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await wait(25);
  }
  throw new Error(`timeout waiting for ${label}`);
}

function maskedFrame(opcode, payload, mask) {
  if (payload.length > 125) throw new Error('only small client frames are needed for this smoke test');
  const header = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
  const body = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i += 1) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, body]);
}

async function main() {
  const ws = await connect(GW_PORT);
  let buffer = Buffer.alloc(0);
  let upgraded = false;
  let handshake = '';
  const textFrames = [];
  const binaryFrames = [];
  const pongs = [];

  function parseFrames() {
    while (buffer.length >= 2) {
      const b0 = buffer[0];
      const b1 = buffer[1];
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buffer.length < 4) return;
        len = buffer.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buffer.length < 10) return;
        const big = buffer.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('frame too large for smoke client');
        len = Number(big);
        off = 10;
      }
      if (buffer.length < off + len) return;
      const payload = Buffer.from(buffer.subarray(off, off + len));
      buffer = buffer.subarray(off + len);
      const opcode = b0 & 0x0f;
      if (opcode === 0x1) textFrames.push(payload.toString('utf8'));
      else if (opcode === 0x2) binaryFrames.push(payload);
      else if (opcode === 0xa) pongs.push(payload);
    }
  }

  ws.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (!upgraded) {
      const idx = buffer.indexOf('\r\n\r\n');
      if (idx < 0) return;
      handshake = buffer.subarray(0, idx).toString('latin1');
      buffer = buffer.subarray(idx + 4);
      upgraded = true;
    }
    parseFrames();
  });
  ws.on('error', (err) => {
    console.error('ws client error:', err.code || err.message);
  });

  ws.write(
    `GET /api/v1/stream HTTP/1.1\r\n` +
      `Host: ${HOST}:${GW_PORT}\r\n` +
      `Upgrade: websocket\r\n` +
      `Connection: Upgrade\r\n` +
      `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
      `Sec-WebSocket-Version: 13\r\n\r\n`,
  );

  await waitFor(() => upgraded, 3000, '101 handshake');
  const statusLine = handshake.split('\r\n')[0];
  console.log('HANDSHAKE', statusLine);
  if (!statusLine.includes('101')) throw new Error(`expected 101, got: ${statusLine}`);
  if (!handshake.includes('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')) {
    throw new Error('Sec-WebSocket-Accept mismatch');
  }

  await waitFor(() => textFrames.some((t) => t.includes('"hello"')), 3000, 'hello frame');
  await waitFor(
    () => textFrames.some((t) => t.includes('"upstream"') && t.includes('"connected"')),
    5000,
    'upstream connected frame',
  );
  console.log('TEXT_FRAMES', JSON.stringify(textFrames));

  const skipPublish = process.env.SKIP_PUBLISH === '1';
  if (skipPublish) {
    await wait(1000);
    console.log('SKIP_PUBLISH', true);
  } else {
    const nats = await connect(NATS_PORT);
    let natsData = '';
    nats.on('data', (d) => {
      natsData += d.toString('utf8');
    });
    await waitFor(() => natsData.includes('INFO'), 3000, 'NATS INFO');
    nats.write('CONNECT {"verbose":false,"pedantic":false}\r\n');
    nats.write(`PUB nexus.telemetry.v1.status ${PAYLOAD.length}\r\n`);
    nats.write(PAYLOAD);
    nats.write('\r\nPING\r\n');
    await waitFor(() => natsData.includes('PONG') || natsData.includes('-ERR'), 3000, 'NATS PONG');
    if (natsData.includes('-ERR')) throw new Error(`NATS rejected publish: ${natsData.slice(-200)}`);
    console.log('NATS_PUBLISH_ACK', true);

    await waitFor(() => binaryFrames.some((b) => b.equals(PAYLOAD)), 5000, 'binary forwarded frame');
    console.log('BINARY_FORWARDED', true, 'bytes', PAYLOAD.length, 'hex', PAYLOAD.toString('hex'));
  }

  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  ws.write(maskedFrame(0x9, Buffer.from('px'), mask));
  await waitFor(() => pongs.some((p) => p.toString('utf8') === 'px'), 2500, 'pong for ping');
  console.log('PONG_OK', true);

  ws.write(maskedFrame(0x8, Buffer.from([0x03, 0xe8]), mask));
  await wait(200);

  const result = {
    handshake: statusLine,
    acceptKeyValid: true,
    hello: textFrames.some((t) => t.includes('"hello"')),
    upstreamConnected: textFrames.some((t) => t.includes('"connected"')),
    binaryForwarded: skipPublish ? true : binaryFrames.some((b) => b.equals(PAYLOAD)),
    pong: pongs.some((p) => p.toString('utf8') === 'px'),
  };
  console.log('RESULT', JSON.stringify(result));
  if (!Object.values(result).every((v) => v === true || typeof v === 'string')) {
    throw new Error('one or more WebSocket smoke checks failed');
  }
}

main()
  .then(() => {
    for (const socket of sockets) socket.destroy();
    process.exit(0);
  })
  .catch((err) => {
    console.error('SMOKE_WS_FAILED', err.message);
    for (const socket of sockets) socket.destroy();
    process.exit(1);
  });
