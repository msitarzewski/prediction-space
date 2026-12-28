import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { isIPv6 } from 'node:net';
import { createHash } from 'node:crypto';
import { Feed } from './feed.js';

const HTTP_PORT = Number(process.env.PORT) || 8003;
const HTTP_HOST = process.env.HOST; // undefined = every address of this machine
const ROOT = import.meta.dirname;
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';

// ---- MIME types -------------------------------------------------------------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml',
};

function getMimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

// ---- Rate limiter (per-IP, sliding window) ----------------------------------

const RATE_WINDOW_MS = 60_000; // 1 minute
const RATE_MAX = 30;           // 30 API requests per minute per IP
const MAX_TRACKED_IPS = 10_000;
const rateBuckets = new Map();  // ip -> [timestamps]

// Clean stale entries every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [ip, timestamps] of rateBuckets) {
    const valid = timestamps.filter(t => now - t < RATE_WINDOW_MS);
    if (valid.length === 0) rateBuckets.delete(ip);
    else rateBuckets.set(ip, valid);
  }
}, 300_000).unref();

function isRateLimited(ip) {
  const now = Date.now();
  let timestamps = rateBuckets.get(ip);
  if (!timestamps) {
    // Cap tracked IPs to prevent memory exhaustion from botnets
    if (rateBuckets.size >= MAX_TRACKED_IPS) {
      // Evict oldest entry
      const oldest = rateBuckets.keys().next().value;
      rateBuckets.delete(oldest);
    }
    timestamps = [];
    rateBuckets.set(ip, timestamps);
  }
  // Prune old entries
  while (timestamps.length > 0 && now - timestamps[0] > RATE_WINDOW_MS) {
    timestamps.shift();
  }
  if (timestamps.length >= RATE_MAX) return true;
  timestamps.push(now);
  return false;
}

function getClientIP(req) {
  // Cloudflare sets this itself; a client can put anything in X-Forwarded-For
  const cloudflare = req.headers['cf-connecting-ip'];
  if (cloudflare) return network(cloudflare);
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return network(forwarded.split(',')[0].trim());
  return network(req.socket.remoteAddress || 'unknown');
}

/** One IPv6 connection comes with 2^64 addresses, so limits count its /64 as one visitor. */
export function network(ip) {
  if (!isIPv6(ip) || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::').map((part) => (part ? part.split(':') : []));
  const groups = tail ? [...head, ...new Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

// ---- Public files -----------------------------------------------------------

// Only what the page needs. Everything else in the folder stays private.
const PUBLIC_FILE = /^\/(?:src\/(?:[\w-]+\/)*[\w-]+\.js|images\/[\w-]+\.(?:png|jpg|svg|webp))$/;

// Market pictures, passed on by the feed
const PICTURE = /^\/pictures\/([0-9a-f]{16})$/;

// Scripts are served under /v/<version>/, where the version changes with their
// content. The CDN and browsers cache them for hours, and after a deploy an old
// scene.js must never be paired with a new main.js.
const VERSIONED = /^\/v\/([0-9a-f]+)(\/.*)$/;

export function sourceVersion(root = ROOT) {
  const hash = createHash('sha256');
  const dir = path.join(root, 'src');
  for (const name of fs.readdirSync(dir, { recursive: true }).sort()) {
    const { mtimeMs, size } = fs.statSync(path.join(dir, name));
    hash.update(`${name}:${mtimeMs}:${size}\n`);
  }
  return hash.digest('hex').slice(0, 12);
}

// ---- Safe response helper ---------------------------------------------------

function safeEnd(res, statusCode, body) {
  try {
    if (!res.headersSent) {
      res.writeHead(statusCode, { 'Content-Type': 'text/plain' });
    }
    res.end(body);
  } catch { /* client already gone */ }
}

// ---- API --------------------------------------------------------------------

const MAX_VIEWERS = 1_000;
const MAX_VIEWERS_PER_IP = 20;
const viewersByIP = new Map();

function sendJSON(res, body, maxAge) {
  res.writeHead(200, {
    'Content-Type': MIME_TYPES['.json'],
    'Cache-Control': `public, max-age=${maxAge}`,
  });
  res.end(JSON.stringify(body));
}

function openStream(req, res, feed, ip) {
  const mine = viewersByIP.get(ip) ?? 0;
  if (feed.viewers.size >= MAX_VIEWERS || mine >= MAX_VIEWERS_PER_IP) {
    safeEnd(res, 503, 'Too Many Viewers');
    return;
  }
  viewersByIP.set(ip, mine + 1);
  res.on('close', () => {
    const left = viewersByIP.get(ip) - 1;
    if (left > 0) viewersByIP.set(ip, left);
    else viewersByIP.delete(ip);
  });
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  feed.addViewer(res);
}

async function handleAPI(req, res, feed) {
  const ip = getClientIP(req);
  if (isRateLimited(ip)) {
    safeEnd(res, 429, 'Too Many Requests');
    return;
  }

  const route = req.url.split('?')[0];
  if (route === '/api/stream' && req.method === 'GET') {
    openStream(req, res, feed, ip);
    return;
  }
  if (route !== '/api/snapshot' && route !== '/api/history') {
    safeEnd(res, 404, 'Not Found');
    return;
  }

  try {
    if (!feed.fresh) await feed.refresh();
  } catch (err) {
    console.error('Snapshot failed:', err.message);
    if (feed.events.length === 0) {
      safeEnd(res, 502, 'Market data unavailable');
      return;
    }
    // Otherwise serve what we have; updatedAt says how old it is.
  }
  if (route === '/api/snapshot') {
    sendJSON(res, feed.snapshot(), 10);
    return;
  }
  const history = await feed.history();
  if (Object.keys(history.series).length === 0) safeEnd(res, 502, 'Price history unavailable');
  else sendJSON(res, history, 60);
}

async function handlePicture(res, feed, key) {
  const picture = await feed.picture(key);
  if (!picture) {
    safeEnd(res, 404, 'Not Found');
    return;
  }
  // The key changes with the picture's address
  res.writeHead(200, { 'Content-Type': picture.type, 'Cache-Control': 'public, max-age=86400' });
  res.end(picture.body);
}

// ---- Request handler --------------------------------------------------------

function handleRequest(req, res, feed) {
  try {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      safeEnd(res, 405, 'Method Not Allowed');
      return;
    }

    // CORS — restrict to our domain (browsers on same origin don't send Origin header, so allow that too)
    const origin = req.headers['origin'];
    if (ALLOWED_ORIGIN === '*' || origin === ALLOWED_ORIGIN) {
      res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.url.startsWith('/api/')) {
      handleAPI(req, res, feed).catch((err) => {
        console.error('API error:', err.message);
        safeEnd(res, 500, 'Internal Server Error');
      });
      return;
    }

    const picture = req.url.match(PICTURE);
    if (picture) {
      handlePicture(res, feed, picture[1]).catch((err) => {
        console.error('Picture error:', err.message);
        safeEnd(res, 500, 'Internal Server Error');
      });
      return;
    }

    // ---- Static file serving ----
    let urlPath;
    try {
      urlPath = decodeURIComponent(req.url.split('?')[0]);
    } catch {
      safeEnd(res, 400, 'Bad Request');
      return;
    }

    if (urlPath === '/' || urlPath === '/index.html') {
      servePage(res);
      return;
    }

    const versioned = urlPath.match(VERSIONED);
    if (versioned) urlPath = versioned[2];
    if (!PUBLIC_FILE.test(urlPath)) {
      safeEnd(res, 404, 'Not Found');
      return;
    }
    const immutable = versioned?.[1] === sourceVersion();
    serveFile(path.join(ROOT, urlPath), res, immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
  } catch (err) {
    console.error('Request handler error:', err.message);
    safeEnd(res, 500, 'Internal Server Error');
  }
}

function servePage(res) {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
    .replace('src="src/main.js"', `src="/v/${sourceVersion()}/src/main.js"`);
  res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'], 'Cache-Control': 'no-cache' });
  res.end(html);
}

function serveFile(filePath, res, cacheControl) {
  const stream = fs.createReadStream(filePath);
  stream.on('open', () => {
    res.writeHead(200, { 'Content-Type': getMimeType(filePath), 'Cache-Control': cacheControl });
    stream.pipe(res);
  });
  stream.on('error', (err) => safeEnd(res, err.code === 'ENOENT' ? 404 : 500, 'Not Found'));
  res.on('close', () => stream.destroy());
}

// ---- Server -----------------------------------------------------------------

export function createServer(feed) {
  const server = http.createServer((req, res) => handleRequest(req, res, feed));

  // Kill idle connections after 30 seconds, headers must arrive within 10.
  // Live streams stay open: the feed writes to them every 10 seconds.
  server.timeout = 30_000;
  server.headersTimeout = 10_000;
  return server;
}

if (import.meta.main) {
  // Never let an unhandled error kill the process.
  process.on('uncaughtException', (err) => {
    console.error('Uncaught exception (server still running):', err.message);
  });
  process.on('unhandledRejection', (err) => {
    console.error('Unhandled rejection (server still running):', err);
  });

  // Prices from Polymarket US may not be passed on without its written permission
  const compare = process.env.POLYMARKET_US === '1';
  if (compare) console.warn('Comparing with Polymarket US: for private use only');

  const server = createServer(new Feed({ compare }));
  // Except this one: without a port there is nothing to keep running for.
  server.once('error', (err) => {
    console.error('Cannot start:', err.message);
    process.exit(1);
  });
  server.listen(HTTP_PORT, HTTP_HOST, () => {
    console.log(`prediction-space running on http://${HTTP_HOST ?? '0.0.0.0'}:${HTTP_PORT}`);
  });
}
