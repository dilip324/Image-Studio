import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolve project asset directories reliably in local dev, compiled dist/, and Vercel serverless bundles.
function resolveProjectDir(folderName: string): string {
  const candidates = [
    path.resolve(process.cwd(), folderName),
    path.resolve(__dirname, folderName),
    path.resolve(__dirname, '..', folderName),
  ];
  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

const VIEWS_DIR = resolveProjectDir('views');
const STATIC_DIR = resolveProjectDir('static');
const STATIC_IMAGES_DIR = path.join(STATIC_DIR, 'images');

const app = express();
const PORT =
  process.env.NGINX_PORT && process.env.PORT === process.env.NGINX_PORT
    ? Number(process.env.DEFAULT_APP_PORT) || 3000
    : Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const SESSION_SECRET =
  process.env.SESSION_SECRET?.trim() || crypto.randomBytes(32).toString('hex');

if (process.env.VERCEL === '1' && !process.env.SESSION_SECRET?.trim()) {
  console.warn(
    '[Image Studio] SESSION_SECRET is not set. Configure SESSION_SECRET in Vercel Environment Variables so sessions remain valid across serverless instances.',
  );
}

app.set('trust proxy', 1);
// Explicitly bind the statically imported ejs module so ESM bundlers (Vercel nft) always include it.
app.engine('ejs', (filePath, options, callback) => {
  ejs.renderFile(filePath, options as ejs.Data, {}, callback);
});
app.set('view engine', 'ejs');
app.set('views', VIEWS_DIR);
app.disable('x-powered-by');

app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
app.use('/static', express.static(STATIC_DIR, { maxAge: '1h' }));

// ---------- Image format magic-byte verification ----------
export interface DetectedImageFormat {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
  ext: 'jpg' | 'png' | 'webp' | 'gif';
}

export function detectImageFormat(buffer: Buffer): DetectedImageFormat | null {
  if (!buffer || buffer.length < 12) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }

  // GIF: GIF87a or GIF89a
  const gifSig = buffer.subarray(0, 6).toString('ascii');
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    return { mimeType: 'image/gif', ext: 'gif' };
  }

  return null;
}

function withExtension(filename: string, ext: string): string {
  const base = filename
    .replace(/\.(jpg|jpeg|png|webp|gif)$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'image-studio'}.${ext}`;
}

function sendVerifiedImage(
  res: Response,
  buffer: Buffer,
  options: { filename: string; attachment: boolean; cacheControl: string },
): boolean {
  const format = detectImageFormat(buffer);
  if (!format) {
    res.status(502).json({
      error: 'The image data is empty or invalid and could not be downloaded safely.',
    });
    return false;
  }

  const finalName = withExtension(options.filename, format.ext);
  res.setHeader('Content-Type', format.mimeType);
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', options.cacheControl);
  if (options.attachment) {
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${finalName}"; filename*=UTF-8''${encodeURIComponent(finalName)}`,
    );
  }
  res.status(200).end(buffer);
  return true;
}

// ---------- Pollinations.ai live image generation config ----------
const POLLINATIONS_BASE_URL = 'https://gen.pollinations.ai/image/';
const MAX_GENERATED_IMAGE_BYTES = 15 * 1024 * 1024;
const POLLINATIONS_TIMEOUT_MS = 45_000;

function getPollinationsApiKey(): string | null {
  const apiKey = process.env.POLLINATIONS_API_KEY?.trim();
  return apiKey || null;
}

const ASPECT_DIMENSIONS: Record<string, { width: number; height: number }> = {
  '1:1': { width: 1024, height: 1024 },
  '4:3': { width: 1024, height: 768 },
  '3:4': { width: 768, height: 1024 },
  '16:9': { width: 1280, height: 720 },
};

const STYLE_HINTS: Record<string, string> = {
  natural: '',
  photorealistic: 'photorealistic, natural lighting, crisp lens detail',
  editorial: 'editorial magazine photography, Leica 35mm film aesthetic, rich shadows',
  cinematic: 'cinematic wide framing, atmospheric depth, dramatic golden hour lighting',
  illustration: 'refined digital illustration, clean composition, rich balanced palette',
  minimal: 'minimalist fine-art composition, calm negative space, subtle neutral tones',
};

interface PollinationsFetchResult {
  buffer: Buffer;
  format: DetectedImageFormat;
}

async function fetchVerifiedPollinationsImage(params: {
  prompt: string;
  style: string;
  aspectRatio: string;
  seed: number;
  apiKey: string;
}): Promise<{ ok: true; data: PollinationsFetchResult } | { ok: false; status: number; error: string }> {
  const styleHint = STYLE_HINTS[params.style] ?? '';
  const fullPrompt = styleHint ? `${params.prompt}, ${styleHint}` : params.prompt;
  const dims = ASPECT_DIMENSIONS[params.aspectRatio] ?? ASPECT_DIMENSIONS['1:1'];

  const url = new URL(`${POLLINATIONS_BASE_URL}${encodeURIComponent(fullPrompt)}`);
  url.searchParams.set('width', String(dims.width));
  url.searchParams.set('height', String(dims.height));
  url.searchParams.set('model', 'flux');
  url.searchParams.set('seed', String(params.seed));
  url.searchParams.set('nologo', 'true');
  url.searchParams.set('safe', 'true');

  try {
    const upstream = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        Accept: 'image/png, image/jpeg, image/webp, image/*',
      },
      signal: AbortSignal.timeout(POLLINATIONS_TIMEOUT_MS),
    });

    if (!upstream.ok) {
      if (upstream.status === 401 || upstream.status === 403) {
        return {
          ok: false,
          status: 403,
          error: 'Your POLLINATIONS_API_KEY was rejected. Please verify it in Settings > Secrets (or Vercel Environment Variables).',
        };
      }
      if (upstream.status === 429) {
        return {
          ok: false,
          status: 429,
          error: 'Pollinations.ai rate limit reached. Please wait a moment and try again.',
        };
      }
      return {
        ok: false,
        status: 502,
        error: `Pollinations.ai returned HTTP ${upstream.status}. Please try again in a moment.`,
      };
    }

    const contentTypeHeader = (upstream.headers.get('content-type') ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    if (contentTypeHeader && !contentTypeHeader.startsWith('image/')) {
      return {
        ok: false,
        status: 502,
        error: 'Pollinations.ai returned an unexpected non-image response. Try rephrasing your prompt.',
      };
    }

    const contentLength = Number(upstream.headers.get('content-length') ?? '0');
    if (contentLength > MAX_GENERATED_IMAGE_BYTES) {
      return {
        ok: false,
        status: 502,
        error: 'The generated image exceeded the maximum supported size.',
      };
    }

    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (!buffer.length || buffer.length > MAX_GENERATED_IMAGE_BYTES) {
      return {
        ok: false,
        status: 502,
        error: 'Received an empty or oversized image from Pollinations.ai.',
      };
    }

    // Verify actual magic bytes so spoofed Content-Type or JSON/HTML error bodies are rejected.
    const detected = detectImageFormat(buffer);
    if (!detected) {
      return {
        ok: false,
        status: 502,
        error: 'Pollinations.ai returned invalid or corrupted image data. Please try again.',
      };
    }

    return { ok: true, data: { buffer, format: detected } };
  } catch (err: unknown) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    if (isTimeout) {
      return {
        ok: false,
        status: 504,
        error: 'Image generation timed out. Please try again with a simpler prompt.',
      };
    }
    return {
      ok: false,
      status: 502,
      error: 'Could not reach Pollinations.ai right now. Please try again in a moment.',
    };
  }
}

// ---------- Password hashing (scrypt + random salt + timing-safe compare) ----------
interface UserRecord {
  username: string;
  displayName: string;
  salt: string;
  hash: string;
}

function hashPassword(password: string, salt?: string): { salt: string; hash: string } {
  const finalSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, finalSalt, 64).toString('hex');
  return { salt: finalSalt, hash: derived };
}

function verifyPassword(password: string, record: UserRecord): boolean {
  const candidate = crypto.scryptSync(password, record.salt, 64);
  const expected = Buffer.from(record.hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

const USERS = new Map<string, UserRecord>();

function seedUser(username: string, password: string): void {
  const key = username.toLowerCase();
  const { salt, hash } = hashPassword(password);
  USERS.set(key, { username: key, displayName: username, salt, hash });
}

seedUser('admin', 'password123');
seedUser('user', 'user123');
seedUser('demo', 'demo123');

// ---------- Stateless HMAC-signed session cookies (Vercel & iframe compatible) ----------
const SESSION_COOKIE_NAME = 'sid';
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 7; // 7 days

interface SessionRecord {
  username: string;
  displayName: string;
  exp: number;
}

function signSessionPayload(payloadB64: string): string {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
}

function encodeSessionToken(user: { username: string; displayName: string }): string {
  const payload: SessionRecord = {
    username: user.username,
    displayName: user.displayName,
    exp: Date.now() + SESSION_MAX_AGE_SEC * 1000,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signSessionPayload(payloadB64);
  return `${payloadB64}.${sig}`;
}

function decodeSessionToken(token: string | undefined): SessionRecord | null {
  if (!token) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const payloadB64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!sig) return null;

  const expectedSig = signSessionPayload(payloadB64);
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SessionRecord;
    if (
      typeof parsed?.username !== 'string' ||
      typeof parsed?.displayName !== 'string' ||
      typeof parsed?.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    const first = forwardedProto.split(',')[0].trim().toLowerCase();
    if (first === 'https') return true;
  }
  if (process.env.VERCEL === '1') return true;
  return req.secure;
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${SESSION_MAX_AGE_SEC}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function createSession(req: Request, res: Response, user: UserRecord): void {
  const token = encodeSessionToken(user);
  setSessionCookie(req, res, token);
}

// ---------- Stateless HMAC-signed download tokens (survives Vercel cold starts) ----------
const DOWNLOAD_TOKEN_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours
const MAX_INLINE_PREVIEW_BYTES = 2.5 * 1024 * 1024;

interface DownloadTokenPayload {
  id: string;
  o: string; // owner username
  p: string; // prompt
  s: string; // style
  a: string; // aspectRatio
  m: 'demo' | 'live';
  fn: string; // filename
  k?: string; // demoKey
  d?: number; // Pollinations seed
  exp: number;
}

function signDownloadToken(payload: Omit<DownloadTokenPayload, 'exp'>): string {
  const full: DownloadTokenPayload = {
    ...payload,
    exp: Date.now() + DOWNLOAD_TOKEN_TTL_MS,
  };
  const b64 = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`dl:${b64}`)
    .digest('base64url');
  return `${b64}.${sig}`;
}

function verifyDownloadToken(token: unknown): DownloadTokenPayload | null {
  if (typeof token !== 'string' || !token) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const b64 = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!sig) return null;

  const expected = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`dl:${b64}`)
    .digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as DownloadTokenPayload;
    if (
      typeof parsed?.id !== 'string' ||
      typeof parsed?.o !== 'string' ||
      typeof parsed?.p !== 'string' ||
      typeof parsed?.fn !== 'string' ||
      (parsed?.m !== 'demo' && parsed?.m !== 'live') ||
      typeof parsed?.exp !== 'number'
    ) {
      return null;
    }
    if (Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

// Verify Origin matches Host / X-Forwarded-Host on cookie-authenticated mutations.
function verifyCsrfOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  const origin = req.headers.origin;
  const customHeader = req.headers['x-requested-with'];
  if (customHeader === 'fetch' || !origin) {
    next();
    return;
  }
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost =
      typeof req.headers['x-forwarded-host'] === 'string'
        ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
        : '';
    const hostHeader = (req.headers.host ?? '').toLowerCase();
    if (originHost === forwardedHost || originHost === hostHeader) {
      next();
      return;
    }
  } catch {
    // fall through to 403
  }
  res.status(403).json({ error: 'Cross-origin request rejected.' });
}

app.use(verifyCsrfOrigin);

// Attach current user session to request
declare global {
  namespace Express {
    interface Request {
      currentUser?: SessionRecord;
    }
  }
}

app.use((req: Request, _res: Response, next: NextFunction) => {
  const cookies = parseCookies(req.headers.cookie);
  const session = decodeSessionToken(cookies[SESSION_COOKIE_NAME]);
  if (session) {
    req.currentUser = session;
  }
  next();
});

// ---------- Curated local demo images & generation store ----------
const DEMO_FILES = new Map<string, { file: string; label: string; aspect: string }>([
  ['cat-sunglasses', { file: 'cat-sunglasses.jpg', label: 'Cat wearing sunglasses', aspect: '1:1' }],
  ['nature-mountain', { file: 'nature-mountain.jpg', label: 'Alpine mountain lake', aspect: '4:3' }],
  ['animal-wildlife', { file: 'animal-wildlife.jpg', label: 'Bengal tiger in morning mist', aspect: '4:3' }],
  ['city-skyline', { file: 'city-skyline.jpg', label: 'City skyline at dusk', aspect: '4:3' }],
  ['studio-abstract', { file: 'studio-abstract.jpg', label: 'Architectural light study', aspect: '1:1' }],
]);

const ALLOWED_ASPECT_RATIOS = new Set(['1:1', '4:3', '3:4', '16:9']);

interface HistoryItem {
  id: string;
  owner: string;
  prompt: string;
  style: string;
  aspectRatio: string;
  mode: 'demo' | 'live';
  imageUrl: string;
  downloadUrl: string;
  filename: string;
  mimeType: string;
  createdAt: string;
  demoKey?: string;
  seed?: number;
}

interface StoredLiveImage {
  owner: string;
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

const HISTORY_BY_USER = new Map<string, HistoryItem[]>();
const LIVE_IMAGES = new Map<string, StoredLiveImage>();
const MAX_HISTORY_PER_USER = 20;
const MAX_LIVE_IMAGES = 40;

function sanitizeSlug(prompt: string): string {
  const cleaned = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || 'image-studio';
}

function matchDemoKey(prompt: string): string {
  const lower = prompt.toLowerCase();
  if (lower.includes('sunglasses') && lower.includes('cat')) {
    return 'cat-sunglasses';
  }
  if (
    ['nature', 'mountain', 'forest', 'river', 'lake', 'sunset', 'landscape', 'alpine', 'tree'].some((w) =>
      lower.includes(w),
    )
  ) {
    return 'nature-mountain';
  }
  if (
    ['animal', 'dog', 'cat', 'lion', 'tiger', 'wildlife', 'pet', 'fox', 'wolf', 'bird'].some((w) =>
      lower.includes(w),
    )
  ) {
    return 'animal-wildlife';
  }
  if (
    ['city', 'building', 'street', 'urban', 'night', 'skyline', 'architecture', 'bridge', 'tower'].some((w) =>
      lower.includes(w),
    )
  ) {
    return 'city-skyline';
  }
  return 'studio-abstract';
}

function addToHistory(owner: string, item: HistoryItem): void {
  const list = HISTORY_BY_USER.get(owner) ?? [];
  list.unshift(item);
  while (list.length > MAX_HISTORY_PER_USER) {
    const removed = list.pop();
    if (removed) {
      LIVE_IMAGES.delete(removed.id);
    }
  }
  HISTORY_BY_USER.set(owner, list);
}

function storeLiveImage(id: string, record: StoredLiveImage): void {
  LIVE_IMAGES.set(id, record);
  while (LIVE_IMAGES.size > MAX_LIVE_IMAGES) {
    const oldestKey = LIVE_IMAGES.keys().next().value;
    if (oldestKey !== undefined) {
      LIVE_IMAGES.delete(oldestKey);
    } else {
      break;
    }
  }
}

async function readDemoFileBuffer(filename: string): Promise<Buffer | null> {
  const resolved = path.resolve(STATIC_IMAGES_DIR, filename);
  if (!resolved.startsWith(STATIC_IMAGES_DIR + path.sep)) return null;
  try {
    return await fs.readFile(resolved);
  } catch {
    return null;
  }
}

function createDemoItem(
  owner: string,
  prompt: string,
  style: string,
  aspectRatio: string,
): HistoryItem {
  const demoKey = matchDemoKey(prompt);
  const demo = DEMO_FILES.get(demoKey) ?? DEMO_FILES.get('studio-abstract')!;
  const id = crypto.randomUUID();
  const filename = `${sanitizeSlug(prompt)}.jpg`;
  const dlToken = signDownloadToken({
    id,
    o: owner,
    p: prompt,
    s: style,
    a: aspectRatio,
    m: 'demo',
    fn: filename,
    k: demoKey,
  });
  const item: HistoryItem = {
    id,
    owner,
    prompt,
    style,
    aspectRatio,
    mode: 'demo',
    imageUrl: `/static/images/${demo.file}`,
    downloadUrl: `/api/download/${id}?t=${encodeURIComponent(dlToken)}`,
    filename,
    mimeType: 'image/jpeg',
    createdAt: new Date().toISOString(),
    demoKey,
  };
  addToHistory(owner, item);
  return item;
}

function findUserHistoryItem(owner: string, id: string): HistoryItem | null {
  const list = HISTORY_BY_USER.get(owner);
  if (!list) return null;
  return list.find((item) => item.id === id) ?? null;
}

// ---------- Public lightweight routes & auth guard ----------
const PUBLIC_PATHS = new Set(['/login', '/login/demo', '/signup', '/register', '/api/health', '/favicon.ico']);

app.get('/favicon.ico', (_req: Request, res: Response) => {
  res.status(204).end();
});

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok' });
});

function requireAuthPage(req: Request, res: Response, next: NextFunction): void {
  if (PUBLIC_PATHS.has(req.path) || req.path.startsWith('/static/')) {
    next();
    return;
  }
  if (!req.currentUser) {
    if (req.path.startsWith('/api/')) {
      res.status(401).json({ error: 'Please sign in to continue.' });
      return;
    }
    res.redirect('/login');
    return;
  }
  next();
}

app.use(requireAuthPage);

// ---------- Auth Routes ----------
app.get('/login', (req: Request, res: Response) => {
  if (req.currentUser) {
    res.redirect('/');
    return;
  }
  res.render('login', {
    error_message: null,
    success_message: null,
    username_value: '',
  });
});

app.post('/login', (req: Request, res: Response) => {
  const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const normalized = rawUsername.toLowerCase();

  if (!normalized || !password) {
    res.status(400).render('login', {
      error_message: 'Please enter both your username and password.',
      success_message: null,
      username_value: rawUsername,
    });
    return;
  }

  const user = USERS.get(normalized);
  if (!user || !verifyPassword(password, user)) {
    res.status(401).render('login', {
      error_message: 'Invalid username or password. You can also try the demo account below.',
      success_message: null,
      username_value: rawUsername,
    });
    return;
  }

  createSession(req, res, user);
  res.redirect('/');
});

app.post('/login/demo', (req: Request, res: Response) => {
  const demoUser = USERS.get('demo');
  if (!demoUser) {
    res.status(500).render('login', {
      error_message: 'Demo account is unavailable right now.',
      success_message: null,
      username_value: '',
    });
    return;
  }
  createSession(req, res, demoUser);
  res.redirect('/');
});

app.get('/signup', (req: Request, res: Response) => {
  if (req.currentUser) {
    res.redirect('/');
    return;
  }
  res.render('signup', {
    error_message: null,
    username_value: '',
  });
});

app.post('/signup', (req: Request, res: Response) => {
  const rawUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const confirmPassword =
    typeof req.body?.confirm_password === 'string' ? req.body.confirm_password : '';
  const normalized = rawUsername.toLowerCase();

  let errorMessage: string | null = null;

  if (!normalized || !password || !confirmPassword) {
    errorMessage = 'All fields are required.';
  } else if (normalized.length < 3 || normalized.length > 32) {
    errorMessage = 'Username must be between 3 and 32 characters.';
  } else if (!/^[a-z0-9._-]+$/.test(normalized)) {
    errorMessage = 'Username can only contain letters, numbers, dots, underscores, or hyphens.';
  } else if (password.length < 6) {
    errorMessage = 'Password must be at least 6 characters long.';
  } else if (password !== confirmPassword) {
    errorMessage = 'Passwords do not match.';
  } else if (USERS.has(normalized)) {
    errorMessage = 'That username is already taken. Try a different one.';
  }

  if (errorMessage) {
    res.status(400).render('signup', {
      error_message: errorMessage,
      username_value: rawUsername,
    });
    return;
  }

  const { salt, hash } = hashPassword(password);
  const newUser: UserRecord = {
    username: normalized,
    displayName: rawUsername,
    salt,
    hash,
  };
  USERS.set(normalized, newUser);
  createSession(req, res, newUser);
  res.redirect('/');
});

app.all('/register', (_req: Request, res: Response) => {
  res.redirect('/signup');
});

app.post('/logout', (req: Request, res: Response) => {
  clearSessionCookie(req, res);
  res.redirect('/login');
});

app.get('/logout', (req: Request, res: Response) => {
  clearSessionCookie(req, res);
  res.redirect('/login');
});

// ---------- Main Workspace ----------
app.get('/', (req: Request, res: Response) => {
  const user = req.currentUser!;
  const history = HISTORY_BY_USER.get(user.username) ?? [];
  const latest = history[0] ?? null;
  const liveConfigured = Boolean(getPollinationsApiKey());

  res.render('index', {
    username: user.displayName,
    history,
    latest,
    liveConfigured,
  });
});

// Fallback non-JS POST form submission on `/`
app.post('/', (req: Request, res: Response) => {
  const user = req.currentUser!;
  const rawPrompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  const liveConfigured = Boolean(getPollinationsApiKey());

  if (rawPrompt) {
    createDemoItem(user.username, rawPrompt.slice(0, 500), 'natural', '1:1');
  }

  const history = HISTORY_BY_USER.get(user.username) ?? [];
  res.render('index', {
    username: user.displayName,
    history,
    latest: history[0] ?? null,
    liveConfigured,
  });
});

// ---------- API Routes ----------
app.get('/api/status', (req: Request, res: Response) => {
  res.json({
    liveConfigured: Boolean(getPollinationsApiKey()),
    username: req.currentUser!.displayName,
  });
});

app.get('/api/history', (req: Request, res: Response) => {
  const user = req.currentUser!;
  const history = (HISTORY_BY_USER.get(user.username) ?? []).map(
    ({ owner: _o, demoKey: _d, seed: _s, ...rest }) => rest,
  );
  res.json({ items: history });
});

app.delete('/api/history/:id', (req: Request, res: Response) => {
  const user = req.currentUser!;
  const id = String(req.params.id ?? '');
  const list = HISTORY_BY_USER.get(user.username) ?? [];
  const idx = list.findIndex((item) => item.id === id);
  if (idx === -1) {
    res.status(404).json({ error: 'Item not found.' });
    return;
  }
  const [removed] = list.splice(idx, 1);
  HISTORY_BY_USER.set(user.username, list);
  if (removed) {
    LIVE_IMAGES.delete(removed.id);
  }
  res.json({ ok: true, id });
});

app.post('/api/generate', async (req: Request, res: Response) => {
  const user = req.currentUser!;
  const prompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
  const requestedMode = req.body?.mode === 'live' ? 'live' : 'demo';
  const requestedStyle =
    typeof req.body?.style === 'string' && Object.hasOwn(STYLE_HINTS, req.body.style)
      ? req.body.style
      : 'natural';
  const requestedAspect =
    typeof req.body?.aspectRatio === 'string' && ALLOWED_ASPECT_RATIOS.has(req.body.aspectRatio)
      ? req.body.aspectRatio
      : '1:1';

  if (!prompt) {
    res.status(400).json({ error: 'Please describe the image you want to create.' });
    return;
  }
  if (prompt.length > 500) {
    res.status(400).json({ error: 'Prompt must be 500 characters or fewer.' });
    return;
  }

  if (requestedMode === 'demo') {
    const item = createDemoItem(user.username, prompt, requestedStyle, requestedAspect);
    const { owner: _o, demoKey: _d, seed: _s, ...publicItem } = item;
    res.json({ item: publicItem });
    return;
  }

  // Live AI mode via Pollinations.ai (server-side POLLINATIONS_API_KEY only)
  const apiKey = getPollinationsApiKey();
  if (!apiKey) {
    res.status(503).json({
      error:
        'Live image generation is not configured yet. Add POLLINATIONS_API_KEY in Settings > Secrets (or Vercel Environment Variables), or switch to Demo Preview.',
    });
    return;
  }

  const seed = crypto.randomInt(1, 2_147_483_647);
  const result = await fetchVerifiedPollinationsImage({
    prompt,
    style: requestedStyle,
    aspectRatio: requestedAspect,
    seed,
    apiKey,
  });

  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }

  const id = crypto.randomUUID();
  const filename = withExtension(sanitizeSlug(prompt), result.data.format.ext);
  const dlToken = signDownloadToken({
    id,
    o: user.username,
    p: prompt,
    s: requestedStyle,
    a: requestedAspect,
    m: 'live',
    fn: filename,
    d: seed,
  });

  storeLiveImage(id, {
    owner: user.username,
    buffer: result.data.buffer,
    mimeType: result.data.format.mimeType,
    filename,
  });

  const item: HistoryItem = {
    id,
    owner: user.username,
    prompt,
    style: requestedStyle,
    aspectRatio: requestedAspect,
    mode: 'live',
    imageUrl: `/api/images/${id}`,
    downloadUrl: `/api/download/${id}?t=${encodeURIComponent(dlToken)}`,
    filename,
    mimeType: result.data.format.mimeType,
    createdAt: new Date().toISOString(),
    seed,
  };
  addToHistory(user.username, item);
  const { owner: _o, demoKey: _d, seed: _s, ...publicItem } = item;
  const previewDataUrl =
    result.data.buffer.length <= MAX_INLINE_PREVIEW_BYTES
      ? `data:${result.data.format.mimeType};base64,${result.data.buffer.toString('base64')}`
      : undefined;
  res.json({
    item: previewDataUrl ? { ...publicItem, previewDataUrl } : publicItem,
  });
});

app.get('/api/images/:id', (req: Request, res: Response) => {
  const user = req.currentUser!;
  const id = String(req.params.id ?? '');
  const record = LIVE_IMAGES.get(id);
  if (!record || record.owner !== user.username) {
    res.status(404).json({ error: 'Image not found or expired from server memory.' });
    return;
  }
  sendVerifiedImage(res, record.buffer, {
    filename: record.filename,
    attachment: false,
    cacheControl: 'private, max-age=3600',
  });
});

app.get('/api/download/:id', async (req: Request, res: Response) => {
  const user = req.currentUser!;
  const id = String(req.params.id ?? '');
  const inMemoryItem = findUserHistoryItem(user.username, id);
  const verifiedToken = verifyDownloadToken(req.query.t);

  // Allow either an in-memory history item owned by the user or a valid signed token for this user & id.
  const tokenMatch =
    verifiedToken && verifiedToken.id === id && verifiedToken.o === user.username
      ? verifiedToken
      : null;

  const source = inMemoryItem
    ? {
        mode: inMemoryItem.mode,
        prompt: inMemoryItem.prompt,
        style: inMemoryItem.style,
        aspectRatio: inMemoryItem.aspectRatio,
        filename: inMemoryItem.filename,
        demoKey: inMemoryItem.demoKey,
        seed: inMemoryItem.seed,
      }
    : tokenMatch
      ? {
          mode: tokenMatch.m,
          prompt: tokenMatch.p,
          style: tokenMatch.s,
          aspectRatio: tokenMatch.a,
          filename: tokenMatch.fn,
          demoKey: tokenMatch.k,
          seed: tokenMatch.d,
        }
      : null;

  if (!source) {
    res.status(404).json({ error: 'Image not found. Please generate it again before downloading.' });
    return;
  }

  if (source.mode === 'live') {
    const cached = LIVE_IMAGES.get(id);
    if (cached && cached.owner === user.username) {
      sendVerifiedImage(res, cached.buffer, {
        filename: cached.filename,
        attachment: true,
        cacheControl: 'private, no-store',
      });
      return;
    }

    // Re-fetch from Pollinations.ai using saved seed if server memory was cold/evicted (e.g. Vercel).
    const apiKey = getPollinationsApiKey();
    if (apiKey && typeof source.seed === 'number') {
      const refetched = await fetchVerifiedPollinationsImage({
        prompt: source.prompt,
        style: source.style,
        aspectRatio: source.aspectRatio,
        seed: source.seed,
        apiKey,
      });
      if (refetched.ok) {
        const filename = withExtension(source.filename, refetched.data.format.ext);
        storeLiveImage(id, {
          owner: user.username,
          buffer: refetched.data.buffer,
          mimeType: refetched.data.format.mimeType,
          filename,
        });
        sendVerifiedImage(res, refetched.data.buffer, {
          filename,
          attachment: true,
          cacheControl: 'private, no-store',
        });
        return;
      }
      res.status(refetched.status).json({ error: refetched.error });
      return;
    }

    res.status(404).json({
      error: 'This generated image expired from server memory. Click Regenerate to create it again.',
    });
    return;
  }

  const demo = source.demoKey ? DEMO_FILES.get(source.demoKey) : undefined;
  if (!demo) {
    res.status(404).json({ error: 'Preview file not found.' });
    return;
  }

  const buffer = await readDemoFileBuffer(demo.file);
  if (!buffer) {
    res.status(404).json({ error: 'Preview file could not be read from disk.' });
    return;
  }

  sendVerifiedImage(res, buffer, {
    filename: source.filename,
    attachment: true,
    cacheControl: 'private, no-store',
  });
});

// Global error handler so runtime errors are logged clearly without leaking secrets or crashing the process.
app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  console.error('[Image Studio] Request error:', {
    method: req.method,
    path: req.path,
    message,
    stack,
    viewsFound: fsSync.existsSync(path.join(VIEWS_DIR, 'login.ejs')),
    staticFound: fsSync.existsSync(path.join(STATIC_DIR, 'login_style.css')),
    sessionSecretConfigured: Boolean(process.env.SESSION_SECRET?.trim()),
    pollinationsKeyConfigured: Boolean(process.env.POLLINATIONS_API_KEY?.trim()),
  });

  if (res.headersSent) {
    return;
  }
  if (req.path.startsWith('/api/')) {
    res.status(500).json({ error: 'Internal server error. Please try again.' });
    return;
  }
  res
    .status(500)
    .type('html')
    .send(
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Image Studio — Temporary Error</title></head><body style="font-family:system-ui,sans-serif;max-width:460px;margin:80px auto;padding:24px;color:#111827"><h1>Something went wrong</h1><p>Image Studio hit an unexpected server error. Please refresh in a moment.</p><p><a href="/login">Back to Sign In</a></p></body></html>',
    );
});

// Start HTTP server when run directly (skipped when imported by Vercel serverless entry).
const isDirectRun =
  !process.env.VERCEL &&
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === __filename;

if (isDirectRun) {
  const server = app.listen(PORT, HOST, () => {
    console.log(`Image Studio running at http://${HOST}:${PORT}`);
  });
  server.on('error', (err) => {
    console.error('[Image Studio] Failed to start server:', err);
    process.exit(1);
  });
}

export default app;
