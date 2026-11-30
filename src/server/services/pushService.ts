import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import * as webpushNamespace from 'web-push';
import { config } from '../config.ts';
import { getDb, HttpError, runInTransaction } from '../db.ts';

const webpush = (
  'default' in webpushNamespace && webpushNamespace.default
    ? webpushNamespace.default
    : webpushNamespace
) as typeof webpushNamespace;

export interface PushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

interface PushSubscriptionRow {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface VapidKeysRecord {
  publicKey: string;
  privateKey: string;
}

let cachedVapid: VapidKeysRecord | null = null;
let reminderTimer: NodeJS.Timeout | null = null;

export function getVapidJsonPath(): string {
  if (process.env.VAPID_KEYS_FILE) {
    return path.resolve(process.env.VAPID_KEYS_FILE);
  }
  const dbDir = path.dirname(config.databasePath);
  if (path.basename(dbDir) === 'data' || dbDir.endsWith('/data')) {
    return path.join(dbDir, 'vapid.json');
  }
  return path.resolve(process.cwd(), 'data', 'vapid.json');
}

function loadVapidFromFile(filePath: string): VapidKeysRecord | null {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      const data = JSON.parse(raw) as Record<string, unknown>;
      const pub = typeof data.publicKey === 'string' ? data.publicKey.trim() : '';
      const priv = typeof data.privateKey === 'string' ? data.privateKey.trim() : '';
      if (pub && priv) {
        return { publicKey: pub, privateKey: priv };
      }
    }
  } catch (err) {
    console.warn('[Ясна Push] Не удалось прочитать vapid.json:', err);
  }
  return null;
}

function saveVapidToFile(filePath: string, keys: VapidKeysRecord): void {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(keys, null, 2), { encoding: 'utf-8', mode: 0o600 });
  } catch (err) {
    console.warn('[Ясна Push] Не удалось сохранить vapid.json на диск:', err);
  }
}

export function ensureVapidConfig(): VapidKeysRecord {
  if (cachedVapid) {
    return cachedVapid;
  }

  const vapidSubject = (process.env.VAPID_SUBJECT || 'mailto:master@yasna-surgut.ru').trim();

  // 1. Environment variables have highest priority
  const envPub = (process.env.VAPID_PUBLIC_KEY ?? '').trim();
  const envPriv = (process.env.VAPID_PRIVATE_KEY ?? '').trim();
  if (envPub && envPriv) {
    webpush.setVapidDetails(vapidSubject, envPub, envPriv);
    cachedVapid = { publicKey: envPub, privateKey: envPriv };
    return cachedVapid;
  }

  // 2. Persistent vapid.json file in data directory
  const vapidFile = getVapidJsonPath();
  const fileKeys = loadVapidFromFile(vapidFile);
  if (fileKeys) {
    webpush.setVapidDetails(vapidSubject, fileKeys.publicKey, fileKeys.privateKey);
    cachedVapid = fileKeys;
    try {
      const db = getDb();
      db.prepare(
        `INSERT INTO vapid_config (id, public_key, private_key)
         VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET public_key = excluded.public_key, private_key = excluded.private_key`
      ).run(fileKeys.publicKey, fileKeys.privateKey);
    } catch (dbErr) {
      console.warn('[Ясна Push] Синхронизация vapid_config в БД пропущена:', dbErr);
    }
    return cachedVapid;
  }

  // 3. Database table
  const db = getDb();
  const dbRow = db
    .prepare('SELECT public_key, private_key FROM vapid_config WHERE id = 1')
    .get() as { public_key: string; private_key: string } | undefined;

  let publicKey = dbRow?.public_key;
  let privateKey = dbRow?.private_key;

  // 4. Auto-generate new VAPID keys if none found
  if (!publicKey || !privateKey) {
    const generated = webpush.generateVAPIDKeys();
    publicKey = generated.publicKey;
    privateKey = generated.privateKey;

    db.prepare(
      `INSERT INTO vapid_config (id, public_key, private_key)
       VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET public_key = excluded.public_key, private_key = excluded.private_key`
    ).run(publicKey, privateKey);
  }

  // Persist keys to file so they survive restarts / image rebuilds
  saveVapidToFile(vapidFile, { publicKey, privateKey });

  webpush.setVapidDetails(vapidSubject, publicKey, privateKey);
  cachedVapid = { publicKey, privateKey };
  return cachedVapid;
}

export function getVapidPublicKey(): string {
  return ensureVapidConfig().publicKey;
}

export function getPushSubscriptionCount(familyId: number): number {
  const db = getDb();
  const row = db
    .prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions WHERE family_id = ?')
    .get(familyId) as { cnt: number };
  return row.cnt;
}

function isPrivateOrDisallowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    !host.includes('.') && net.isIP(host) === 0
  ) {
    return true;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    const parts = host.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    ) {
      return true;
    }
    return false;
  }

  if (ipVersion === 6) {
    if (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe8') ||
      host.startsWith('fe9') ||
      host.startsWith('fea') ||
      host.startsWith('feb') ||
      host.startsWith('::ffff:')
    ) {
      return true;
    }
  }

  // Reject integer/hex/octal obfuscated IPv4 literals (e.g. 2130706433, 0x7f000001)
  if (/^(0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host)) {
    return true;
  }

  return false;
}

export function validatePushEndpoint(rawEndpoint: unknown): string {
  if (typeof rawEndpoint !== 'string' || !rawEndpoint.trim() || rawEndpoint.length > 1000) {
    throw new HttpError(400, 'Некорректный адрес push-подписки');
  }
  const trimmed = rawEndpoint.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new HttpError(400, 'Некорректный URL push-подписки');
  }
  if (parsed.protocol !== 'https:') {
    throw new HttpError(400, 'Push-подписка должна использовать HTTPS-адрес');
  }
  if (parsed.username || parsed.password) {
    throw new HttpError(400, 'URL push-подписки не должен содержать учётные данные');
  }
  if (isPrivateOrDisallowedHost(parsed.hostname)) {
    throw new HttpError(400, 'Указан недопустимый внутренний адрес push-подписки');
  }
  return trimmed;
}

export function savePushSubscription(
  familyId: number,
  input: PushSubscriptionInput
): { count: number } {
  const endpoint = validatePushEndpoint(input?.endpoint);
  const p256dh = typeof input?.keys?.p256dh === 'string' ? input.keys.p256dh.trim() : '';
  const auth = typeof input?.keys?.auth === 'string' ? input.keys.auth.trim() : '';

  if (!p256dh || p256dh.length > 512 || !auth || auth.length > 256) {
    throw new HttpError(400, 'Некорректные ключи шифрования push-подписки');
  }

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO push_subscriptions (family_id, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       family_id = excluded.family_id,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       created_at = excluded.created_at`
  ).run(familyId, endpoint, p256dh, auth, now);

  return { count: getPushSubscriptionCount(familyId) };
}

export function removePushSubscription(familyId: number, endpoint: string): { count: number } {
  const trimmed = typeof endpoint === 'string' ? endpoint.trim() : '';
  const db = getDb();
  if (trimmed) {
    db.prepare('DELETE FROM push_subscriptions WHERE family_id = ? AND endpoint = ?').run(
      familyId,
      trimmed
    );
  }
  return { count: getPushSubscriptionCount(familyId) };
}

export async function sendPushToFamily(
  familyId: number,
  payload: PushPayload
): Promise<{ sent: number; removed: number }> {
  const db = getDb();
  const subs = db
    .prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE family_id = ?')
    .all(familyId) as unknown as PushSubscriptionRow[];

  if (subs.length === 0) {
    return { sent: 0, removed: 0 };
  }

  const familyRow = db
    .prepare('SELECT access_token FROM families WHERE id = ?')
    .get(familyId) as { access_token: string } | undefined;

  const targetUrl =
    payload.url || (familyRow ? `/lk/${encodeURIComponent(familyRow.access_token)}` : '/');

  ensureVapidConfig();

  const bodyJson = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: targetUrl,
    tag: payload.tag || 'yasna-notification',
  });

  let sent = 0;
  let removed = 0;

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          bodyJson,
          { TTL: 24 * 3600 }
        );
        sent += 1;
      } catch (err) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: unknown }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(sub.id);
          removed += 1;
        } else {
          console.warn('[Ясна Push] Ошибка отправки на эндпоинт:', statusCode, err);
        }
      }
    })
  );

  return { sent, removed };
}

export interface MasterPushDeviceInfo {
  id: number;
  label: string;
  created_at: string;
}

export function listMasterPushSubscriptions(): MasterPushDeviceInfo[] {
  const db = getDb();
  return db
    .prepare('SELECT id, label, created_at FROM master_push_subscriptions ORDER BY id DESC')
    .all() as unknown as MasterPushDeviceInfo[];
}

export function saveMasterPushSubscription(
  label: string,
  input: PushSubscriptionInput
): { count: number; devices: MasterPushDeviceInfo[] } {
  const endpoint = validatePushEndpoint(input?.endpoint);
  const p256dh = typeof input?.keys?.p256dh === 'string' ? input.keys.p256dh.trim() : '';
  const auth = typeof input?.keys?.auth === 'string' ? input.keys.auth.trim() : '';
  if (!p256dh || p256dh.length > 512 || !auth || auth.length > 256) {
    throw new HttpError(400, 'Некорректные ключи шифрования push-подписки');
  }
  const safeLabel =
    String(label || '')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .trim()
      .slice(0, 60) || 'Устройство мастера';

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO master_push_subscriptions (label, endpoint, p256dh, auth, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       label = excluded.label,
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       created_at = excluded.created_at`
  ).run(safeLabel, endpoint, p256dh, auth, now);

  const devices = listMasterPushSubscriptions();
  return { count: devices.length, devices };
}

export function removeMasterPushSubscription(endpoint: string): {
  count: number;
  devices: MasterPushDeviceInfo[];
} {
  const trimmed = typeof endpoint === 'string' ? endpoint.trim() : '';
  const db = getDb();
  if (trimmed) {
    db.prepare('DELETE FROM master_push_subscriptions WHERE endpoint = ?').run(trimmed);
  }
  const devices = listMasterPushSubscriptions();
  return { count: devices.length, devices };
}

export function removeMasterPushSubscriptionById(id: number): {
  count: number;
  devices: MasterPushDeviceInfo[];
} {
  const db = getDb();
  db.prepare('DELETE FROM master_push_subscriptions WHERE id = ?').run(id);
  const devices = listMasterPushSubscriptions();
  return { count: devices.length, devices };
}

export async function sendPushToMasters(
  payload: PushPayload
): Promise<{ sent: number; removed: number }> {
  const db = getDb();
  const subs = db
    .prepare('SELECT id, endpoint, p256dh, auth FROM master_push_subscriptions')
    .all() as unknown as PushSubscriptionRow[];

  if (subs.length === 0) {
    return { sent: 0, removed: 0 };
  }

  ensureVapidConfig();

  const bodyJson = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url || '/master',
    tag: payload.tag || 'yasna-master-notification',
  });

  let sent = 0;
  let removed = 0;

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          bodyJson,
          { TTL: 24 * 3600 }
        );
        sent += 1;
      } catch (err) {
        const statusCode =
          typeof err === 'object' && err !== null && 'statusCode' in err
            ? Number((err as { statusCode?: unknown }).statusCode)
            : 0;
        if (statusCode === 404 || statusCode === 410) {
          db.prepare('DELETE FROM master_push_subscriptions WHERE id = ?').run(sub.id);
          removed += 1;
        } else {
          console.warn('[Ясна Push Master] Ошибка отправки на устройство мастера:', statusCode, err);
        }
      }
    })
  );

  return { sent, removed };
}

function formatLessonStartRu(isoDate: string): string {
  return new Date(isoDate).toLocaleString('ru-RU', {
    timeZone: 'Asia/Yekaterinburg',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getSurgutDateParts(date: Date): { year: number; month: number; day: number; timeStr: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Yekaterinburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const getVal = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    year: Number(getVal('year')),
    month: Number(getVal('month')),
    day: Number(getVal('day')),
    timeStr: `${getVal('hour')}:${getVal('minute')}`,
  };
}

function parseBirthDateDayMonthYear(
  raw: string | null | undefined
): { day: number; month: number; year: number | null } | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const ruMatch = trimmed.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?$/);
  if (ruMatch) {
    const day = Number(ruMatch[1]);
    const month = Number(ruMatch[2]);
    const year = ruMatch[3] ? Number(ruMatch[3]) : null;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { day, month, year };
    }
  }
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return { day, month, year };
    }
  }
  return null;
}

function pluralizeYearsRu(age: number): string {
  const mod10 = age % 10;
  const mod100 = age % 100;
  if (mod10 === 1 && mod100 !== 11) return `${age} год`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${age} года`;
  return `${age} лет`;
}

export interface UpcomingBirthdayItem {
  child_id: number;
  child_name: string;
  family_id: number;
  parent_name: string;
  phone: string;
  birth_date: string;
  days_until: number;
  turning_age: number | null;
  date_label: string;
}

export function getUpcomingBirthdays(
  nowDate: Date = new Date(),
  withinDays = 14
): UpcomingBirthdayItem[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.id AS child_id, c.name AS child_name, c.birth_date, c.family_id,
              f.parent_name, f.phone
       FROM children c
       JOIN families f ON f.id = c.family_id
       WHERE c.birth_date IS NOT NULL AND TRIM(c.birth_date) != ''`
    )
    .all() as Array<{
    child_id: number;
    child_name: string;
    birth_date: string;
    family_id: number;
    parent_name: string;
    phone: string;
  }>;

  const today = getSurgutDateParts(nowDate);
  const todayUtcMs = Date.UTC(today.year, today.month - 1, today.day);
  const results: UpcomingBirthdayItem[] = [];

  for (const row of rows) {
    const parsed = parseBirthDateDayMonthYear(row.birth_date);
    if (!parsed) continue;

    let targetYear = today.year;
    let bdayUtcMs = Date.UTC(targetYear, parsed.month - 1, parsed.day);
    if (bdayUtcMs < todayUtcMs) {
      targetYear += 1;
      bdayUtcMs = Date.UTC(targetYear, parsed.month - 1, parsed.day);
    }

    const daysUntil = Math.round((bdayUtcMs - todayUtcMs) / (24 * 60 * 60 * 1000));
    if (daysUntil >= 0 && daysUntil <= withinDays) {
      const turningAge =
        parsed.year && targetYear > parsed.year && targetYear - parsed.year <= 99
          ? targetYear - parsed.year
          : null;
      results.push({
        child_id: row.child_id,
        child_name: row.child_name,
        family_id: row.family_id,
        parent_name: row.parent_name,
        phone: row.phone,
        birth_date: row.birth_date,
        days_until: daysUntil,
        turning_age: turningAge,
        date_label: `${String(parsed.day).padStart(2, '0')}.${String(parsed.month).padStart(2, '0')}`,
      });
    }
  }

  return results.sort((a, b) => a.days_until - b.days_until || a.child_name.localeCompare(b.child_name, 'ru'));
}

export function processUpcomingLessonReminders(nowDate: Date = new Date()): number {
  const nowIso = nowDate.toISOString();
  const horizonIso = new Date(nowDate.getTime() + 24 * 60 * 60 * 1000).toISOString();
  const todayParts = getSurgutDateParts(nowDate);

  const candidates = runInTransaction((db) => {
    const rows = db
      .prepare(
        `SELECT b.id AS booking_id, c.family_id, c.name AS child_name,
                l.title AS lesson_title, l.start_time
         FROM bookings b
         JOIN children c ON c.id = b.child_id
         JOIN lessons l ON l.id = b.lesson_id
         WHERE b.status = 'booked'
           AND b.reminder_sent_at IS NULL
           AND l.is_canceled = 0
           AND l.start_time > ?
           AND l.start_time <= ?`
      )
      .all(nowIso, horizonIso) as Array<{
      booking_id: number;
      family_id: number;
      child_name: string;
      lesson_title: string;
      start_time: string;
    }>;

    const created: Array<{ familyId: number; title: string; message: string }> = [];
    for (const row of rows) {
      const upd = db
        .prepare(
          'UPDATE bookings SET reminder_sent_at = ? WHERE id = ? AND reminder_sent_at IS NULL'
        )
        .run(nowIso, row.booking_id);
      if (upd.changes > 0) {
        const lessonParts = getSurgutDateParts(new Date(row.start_time));
        const isSameDay =
          lessonParts.year === todayParts.year &&
          lessonParts.month === todayParts.month &&
          lessonParts.day === todayParts.day;
        const title = isSameDay
          ? `Сегодня в ${lessonParts.timeStr} занятие`
          : `Завтра в ${lessonParts.timeStr} занятие`;
        const message = `${row.child_name} ждём на «${row.lesson_title}» (${formatLessonStartRu(
          row.start_time
        )}). Мастерская «Ясна», ул. 30 лет Победы, 21/3.`;
        db.prepare(
          `INSERT INTO notifications (family_id, title, message, is_read, created_at)
           VALUES (?, ?, ?, 0, ?)`
        ).run(row.family_id, title, message, nowIso);
        created.push({ familyId: row.family_id, title, message });
      }
    }

    return created;
  });

  for (const item of candidates) {
    void sendPushToFamily(item.familyId, {
      title: item.title,
      body: item.message,
      tag: 'yasna-lesson-reminder',
    }).catch((pushErr) => {
      console.warn('[Ясна Push] Ошибка отправки напоминания о занятии:', pushErr);
    });
  }

  return candidates.length;
}

export function processSubscriptionAndBirthdayReminders(nowDate: Date = new Date()): {
  masterCreated: number;
  parentCreated: number;
} {
  const nowIso = nowDate.toISOString();
  const sevenDaysIso = new Date(nowDate.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const todayParts = getSurgutDateParts(nowDate);

  const upcomingBirthdays = getUpcomingBirthdays(nowDate, 3);

  const created = runInTransaction((db) => {
    const masterPushes: Array<{ title: string; body: string; tag: string }> = [];
    const parentPushes: Array<{ familyId: number; title: string; body: string; tag: string }> = [];

    const insertMasterIfNew = (
      category: 'subscription' | 'birthday',
      title: string,
      message: string,
      dedupeKey: string
    ) => {
      const res = db
        .prepare(
          `INSERT OR IGNORE INTO master_notifications (category, title, message, dedupe_key, is_read, created_at)
           VALUES (?, ?, ?, ?, 0, ?)`
        )
        .run(category, title, message, dedupeKey, nowIso);
      if (res.changes > 0) {
        masterPushes.push({ title, body: message, tag: `yasna-master-${category}` });
      }
    };

    // 1. Expiring or low-balance subscriptions (<= 1 lesson OR expires within 7 days)
    const expiringSubs = db
      .prepare(
        `SELECT s.id, s.family_id, s.title, s.remaining_lessons, s.expires_at,
                f.parent_name, f.phone
         FROM subscriptions s
         JOIN families f ON f.id = s.family_id
         WHERE s.remaining_lessons > 0
           AND s.expires_at > ?
           AND (s.remaining_lessons = 1 OR s.expires_at <= ?)
         ORDER BY s.expires_at ASC`
      )
      .all(nowIso, sevenDaysIso) as Array<{
      id: number;
      family_id: number;
      title: string;
      remaining_lessons: number;
      expires_at: string;
      parent_name: string;
      phone: string;
    }>;

    for (const sub of expiringSubs) {
      const childRows = db
        .prepare('SELECT name FROM children WHERE family_id = ? ORDER BY id ASC')
        .all(sub.family_id) as Array<{ name: string }>;
      const childList = childRows.map((c) => c.name).join(', ');
      const who = childList ? `${sub.parent_name} (${childList})` : sub.parent_name;
      const expDateRu = new Date(sub.expires_at).toLocaleDateString('ru-RU', {
        timeZone: 'Asia/Yekaterinburg',
      });

      if (sub.remaining_lessons === 1) {
        insertMasterIfNew(
          'subscription',
          'Осталось 1 занятие в абонементе',
          `У семьи ${who} остался 1 урок по тарифу «${sub.title}» (до ${expDateRu}).`,
          `sub-low-master:${sub.id}`
        );
      }

      if (sub.expires_at <= sevenDaysIso) {
        insertMasterIfNew(
          'subscription',
          'Истекает срок абонемента',
          `У семьи ${who} истекает «${sub.title}» ${expDateRu} (осталось занятий: ${sub.remaining_lessons}).`,
          `sub-exp-master:${sub.id}`
        );

        // Also gently remind parent once if <= 3 days left
        const daysToExpiry =
          (new Date(sub.expires_at).getTime() - nowDate.getTime()) / (24 * 60 * 60 * 1000);
        if (daysToExpiry <= 3) {
          const alreadyNotified = db
            .prepare(
              `SELECT 1 FROM notifications
               WHERE family_id = ? AND title = 'Заканчивается срок абонемента' AND message LIKE ?
               LIMIT 1`
            )
            .get(sub.family_id, `%${expDateRu}%`);
          if (!alreadyNotified) {
            const pTitle = 'Заканчивается срок абонемента';
            const pMsg = `Срок вашего абонемента «${sub.title}» заканчивается ${expDateRu} (осталось занятий: ${sub.remaining_lessons}). Запишитесь на занятие или продлите абонемент в разделе «Оплаты и чеки».`;
            db.prepare(
              `INSERT INTO notifications (family_id, title, message, is_read, created_at)
               VALUES (?, ?, ?, 0, ?)`
            ).run(sub.family_id, pTitle, pMsg, nowIso);
            parentPushes.push({
              familyId: sub.family_id,
              title: pTitle,
              body: pMsg,
              tag: `yasna-sub-exp-${sub.id}`,
            });
          }
        }
      }
    }

    // 2. Student birthdays (today or in 1..3 days)
    for (const bday of upcomingBirthdays) {
      const yearKey = bday.days_until === 0 ? todayParts.year : todayParts.year;
      const agePart = bday.turning_age ? ` (исполняется ${pluralizeYearsRu(bday.turning_age)})` : '';
      const contactPart = bday.phone && bday.phone !== 'Не указан' ? `, ${bday.phone}` : '';

      if (bday.days_until === 0) {
        insertMasterIfNew(
          'birthday',
          `Сегодня день рождения: ${bday.child_name}`,
          `Сегодня (${bday.date_label}) день рождения у ученика ${bday.child_name}${agePart}! Родитель: ${bday.parent_name}${contactPart}.`,
          `bday-today:${bday.child_id}:${yearKey}`
        );
      } else {
        insertMasterIfNew(
          'birthday',
          `Скоро день рождения: ${bday.child_name}`,
          `Через ${bday.days_until} дн. (${bday.date_label}) день рождения у ученика ${bday.child_name}${agePart}. Родитель: ${bday.parent_name}${contactPart}.`,
          `bday-soon:${bday.child_id}:${yearKey}`
        );
      }
    }

    return { masterPushes, parentPushes };
  });

  for (const mp of created.masterPushes) {
    void sendPushToMasters(mp).catch((err) => {
      console.warn('[Ясна Push Master] Ошибка отправки напоминания мастеру:', err);
    });
  }
  for (const pp of created.parentPushes) {
    void sendPushToFamily(pp.familyId, {
      title: pp.title,
      body: pp.body,
      tag: pp.tag,
    }).catch((err) => {
      console.warn('[Ясна Push] Ошибка отправки напоминания по абонементу родителю:', err);
    });
  }

  return {
    masterCreated: created.masterPushes.length,
    parentCreated: created.parentPushes.length,
  };
}

export function startReminderScheduler(): void {
  if (reminderTimer) {
    return;
  }
  const runAllChecks = () => {
    try {
      processUpcomingLessonReminders();
      processSubscriptionAndBirthdayReminders();
    } catch (err) {
      console.error('[Ясна Push] Ошибка проверки автоматических напоминаний:', err);
    }
  };

  try {
    ensureVapidConfig();
    runAllChecks();
  } catch (err) {
    console.error('[Ясна Push] Ошибка инициализации напоминаний:', err);
  }

  reminderTimer = setInterval(runAllChecks, 5 * 60 * 1000);
  reminderTimer.unref();
}
