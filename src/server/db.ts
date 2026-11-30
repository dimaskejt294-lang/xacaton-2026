import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';
import { syncOfficialLegalDocsIfUntouched } from './services/legalService.ts';

let dbInstance: DatabaseSync | null = null;

export function getDb(): DatabaseSync {
  if (dbInstance) {
    return dbInstance;
  }

  const dbDir = path.dirname(config.databasePath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }
  if (!fs.existsSync(config.uploadsDir)) {
    fs.mkdirSync(config.uploadsDir, { recursive: true });
  }

  const db = new DatabaseSync(config.databasePath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec('PRAGMA journal_mode = DELETE;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA busy_timeout = 5000;');

  initializeSchema(db);
  dbInstance = db;
  return db;
}

export function closeDb(): void {
  if (!dbInstance) {
    return;
  }
  try {
    dbInstance.close();
  } catch (err) {
    console.warn('[DB] Ошибка при закрытии SQLite:', err);
  } finally {
    dbInstance = null;
  }
}

function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS families (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      parent_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      max_contact TEXT NOT NULL DEFAULT '',
      vk_contact TEXT NOT NULL DEFAULT '',
      access_token TEXT NOT NULL UNIQUE,
      money_balance REAL NOT NULL DEFAULT 0.0,
      consented_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_families_access_token ON families(access_token);

    CREATE TABLE IF NOT EXISTS children (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      age INTEGER CHECK(age IS NULL OR (age >= 3 AND age <= 99)),
      birth_date TEXT NOT NULL DEFAULT '',
      notes TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_children_family_id ON children(family_id);

    CREATE TABLE IF NOT EXISTS tariffs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      lessons_count INTEGER NOT NULL CHECK(lessons_count >= 1),
      price REAL NOT NULL CHECK(price >= 0),
      validity_days INTEGER NOT NULL CHECK(validity_days >= 1),
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      tariff_id INTEGER REFERENCES tariffs(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      total_lessons INTEGER NOT NULL CHECK(total_lessons >= 1),
      remaining_lessons INTEGER NOT NULL CHECK(remaining_lessons >= 0),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_subscriptions_family_id ON subscriptions(family_id);

    CREATE TABLE IF NOT EXISTS lessons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      lesson_type TEXT NOT NULL CHECK(lesson_type IN ('group', 'masterclass', 'individual', 'birthday')),
      start_time TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL DEFAULT 120 CHECK(duration_minutes >= 15),
      capacity INTEGER NOT NULL CHECK(capacity >= 1),
      single_price REAL NOT NULL CHECK(single_price >= 0),
      description TEXT,
      is_canceled INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_lessons_start_time ON lessons(start_time);

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      child_id INTEGER NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('booked', 'attended', 'missed', 'canceled')),
      is_charged INTEGER NOT NULL DEFAULT 0,
      charged_subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
      charge_amount REAL NOT NULL DEFAULT 0.0,
      is_makeup INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_active_booking_lesson_child
      ON bookings(lesson_id, child_id)
      WHERE status != 'canceled';

    CREATE INDEX IF NOT EXISTS idx_bookings_lesson_id ON bookings(lesson_id);
    CREATE INDEX IF NOT EXISTS idx_bookings_child_id ON bookings(child_id);

    CREATE TABLE IF NOT EXISTS waitlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      child_id INTEGER NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('waiting', 'notified', 'converted', 'canceled')),
      created_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_active_waitlist_lesson_child
      ON waitlist(lesson_id, child_id)
      WHERE status IN ('waiting', 'notified');

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      old_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      reason TEXT,
      changed_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_attendance_logs_booking_id ON attendance_logs(booking_id);

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      tariff_id INTEGER REFERENCES tariffs(id) ON DELETE SET NULL,
      external_payment_id TEXT UNIQUE,
      amount REAL NOT NULL CHECK(amount > 0),
      lessons_count INTEGER NOT NULL DEFAULT 0 CHECK(lessons_count >= 0),
      payment_method TEXT NOT NULL CHECK(payment_method IN ('yookassa', 'cash', 'transfer')),
      status TEXT NOT NULL CHECK(status IN ('pending', 'succeeded', 'canceled')),
      confirmation_url TEXT,
      receipt_url TEXT,
      receipt_file_path TEXT,
      receipt_original_name TEXT,
      created_at TEXT NOT NULL,
      paid_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_payments_family_id ON payments(family_id);
    CREATE INDEX IF NOT EXISTS idx_payments_external_id ON payments(external_payment_id);

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_family_id ON notifications(family_id);

    CREATE TABLE IF NOT EXISTS workshop_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      free_cancel_hours INTEGER NOT NULL DEFAULT 24 CHECK(free_cancel_hours >= 0),
      charge_on_miss INTEGER NOT NULL DEFAULT 1,
      charge_on_late_cancel INTEGER NOT NULL DEFAULT 1,
      master_password_hash TEXT NOT NULL,
      show_hero_age INTEGER NOT NULL DEFAULT 1,
      hero_age_text TEXT NOT NULL DEFAULT 'От 6 лет',
      show_hero_duration INTEGER NOT NULL DEFAULT 1,
      hero_duration_text TEXT NOT NULL DEFAULT '2 часа',
      show_hero_groups INTEGER NOT NULL DEFAULT 1,
      hero_groups_text TEXT NOT NULL DEFAULT 'до 4 мест',
      show_hero_free_cancel INTEGER NOT NULL DEFAULT 0,
      default_group_capacity INTEGER NOT NULL DEFAULT 4 CHECK(default_group_capacity >= 1 AND default_group_capacity <= 100)
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      family_id INTEGER REFERENCES families(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      child_info TEXT,
      rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
      text TEXT NOT NULL,
      is_published INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_reviews_published ON reviews(is_published, created_at DESC);

    CREATE TABLE IF NOT EXISTS legal_documents (
      doc_key TEXT PRIMARY KEY CHECK(doc_key IN ('offer', 'personal_data', 'privacy')),
      title TEXT NOT NULL,
      file_path TEXT,
      original_name TEXT,
      mime_type TEXT,
      content_text TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_push_subscriptions_family_id ON push_subscriptions(family_id);

    CREATE TABLE IF NOT EXISTS vapid_config (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      public_key TEXT NOT NULL,
      private_key TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pending_checkouts (
      id TEXT PRIMARY KEY,
      lesson_id INTEGER NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      tariff_id INTEGER NOT NULL REFERENCES tariffs(id) ON DELETE CASCADE,
      parent_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      max_contact TEXT NOT NULL DEFAULT '',
      children_json TEXT NOT NULL,
      amount REAL NOT NULL,
      payment_mode TEXT NOT NULL CHECK(payment_mode IN ('yookassa', 'transfer')),
      external_payment_id TEXT,
      confirmation_url TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'succeeded', 'canceled')),
      family_token TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS master_push_subscriptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL DEFAULT 'Мастер',
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS master_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL DEFAULT 'general' CHECK(category IN ('booking', 'payment', 'cancel', 'subscription', 'birthday', 'general')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      dedupe_key TEXT UNIQUE,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_master_notifications_created ON master_notifications(created_at DESC);
  `);

  const paymentCols = db.prepare('PRAGMA table_info(payments)').all() as Array<{ name: string }>;
  if (!paymentCols.some((c) => c.name === 'consented_at')) {
    db.exec('ALTER TABLE payments ADD COLUMN consented_at TEXT;');
  }

  const bookingCols = db.prepare('PRAGMA table_info(bookings)').all() as Array<{ name: string }>;
  if (!bookingCols.some((c) => c.name === 'reminder_sent_at')) {
    db.exec('ALTER TABLE bookings ADD COLUMN reminder_sent_at TEXT;');
  }

  const settingsCols = db.prepare('PRAGMA table_info(workshop_settings)').all() as Array<{
    name: string;
  }>;
  const ensureSettingsCol = (name: string, def: string) => {
    if (!settingsCols.some((c) => c.name === name)) {
      db.exec(`ALTER TABLE workshop_settings ADD COLUMN ${name} ${def};`);
    }
  };
  ensureSettingsCol('show_hero_age', 'INTEGER NOT NULL DEFAULT 1');
  ensureSettingsCol('hero_age_text', "TEXT NOT NULL DEFAULT 'От 6 лет'");
  ensureSettingsCol('show_hero_duration', 'INTEGER NOT NULL DEFAULT 1');
  ensureSettingsCol('hero_duration_text', "TEXT NOT NULL DEFAULT '2 часа'");
  ensureSettingsCol('show_hero_groups', 'INTEGER NOT NULL DEFAULT 1');
  ensureSettingsCol('hero_groups_text', "TEXT NOT NULL DEFAULT 'до 4 мест'");
  ensureSettingsCol('show_hero_free_cancel', 'INTEGER NOT NULL DEFAULT 0');
  ensureSettingsCol('default_group_capacity', 'INTEGER NOT NULL DEFAULT 4');

  const familyCols = db.prepare('PRAGMA table_info(families)').all() as Array<{ name: string }>;
  if (!familyCols.some((c) => c.name === 'email')) {
    db.exec("ALTER TABLE families ADD COLUMN email TEXT NOT NULL DEFAULT '';");
  }
  if (!familyCols.some((c) => c.name === 'max_contact')) {
    db.exec("ALTER TABLE families ADD COLUMN max_contact TEXT NOT NULL DEFAULT '';");
  }
  if (!familyCols.some((c) => c.name === 'vk_contact')) {
    db.exec("ALTER TABLE families ADD COLUMN vk_contact TEXT NOT NULL DEFAULT '';");
  }
  if (!familyCols.some((c) => c.name === 'consented_at')) {
    db.exec('ALTER TABLE families ADD COLUMN consented_at TEXT;');
  }

  const childrenTableSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'children'")
    .get() as { sql: string } | undefined;
  const childrenCols = db.prepare('PRAGMA table_info(children)').all() as Array<{
    name: string;
    notnull: number;
  }>;
  const ageColInfo = childrenCols.find((c) => c.name === 'age');
  const hasBirthDateCol = childrenCols.some((c) => c.name === 'birth_date');
  if (
    childrenTableSql &&
    (childrenTableSql.sql.includes('age <= 18') || ageColInfo?.notnull === 1 || !hasBirthDateCol)
  ) {
    const birthDateSelect = hasBirthDateCol ? "COALESCE(birth_date, '')" : "''";
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE children_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        family_id INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        age INTEGER CHECK(age IS NULL OR (age >= 3 AND age <= 99)),
        birth_date TEXT NOT NULL DEFAULT '',
        notes TEXT
      );
      INSERT INTO children_new (id, family_id, name, age, birth_date, notes)
      SELECT id, family_id, name, age, ${birthDateSelect}, notes FROM children;
      DROP TABLE children;
      ALTER TABLE children_new RENAME TO children;
      CREATE INDEX IF NOT EXISTS idx_children_family_id ON children(family_id);
      COMMIT;
    `);
    db.exec('PRAGMA foreign_keys = ON;');
  }

  const lessonsTableSql = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'lessons'")
    .get() as { sql: string } | undefined;
  if (lessonsTableSql && !lessonsTableSql.sql.includes("'masterclass'")) {
    db.exec('PRAGMA foreign_keys = OFF;');
    db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE lessons_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        lesson_type TEXT NOT NULL CHECK(lesson_type IN ('group', 'masterclass', 'individual', 'birthday')),
        start_time TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL DEFAULT 120 CHECK(duration_minutes >= 15),
        capacity INTEGER NOT NULL CHECK(capacity >= 1),
        single_price REAL NOT NULL CHECK(single_price >= 0),
        description TEXT,
        is_canceled INTEGER NOT NULL DEFAULT 0
      );
      INSERT INTO lessons_new (id, title, lesson_type, start_time, duration_minutes, capacity, single_price, description, is_canceled)
      SELECT id, title, lesson_type, start_time, duration_minutes, capacity, single_price, description, is_canceled FROM lessons;
      DROP TABLE lessons;
      ALTER TABLE lessons_new RENAME TO lessons;
      CREATE INDEX IF NOT EXISTS idx_lessons_start_time ON lessons(start_time);
      COMMIT;
    `);
    db.exec('PRAGMA foreign_keys = ON;');
  }

  const versionRow = db.prepare('PRAGMA user_version;').get() as { user_version: number } | undefined;
  const userVersion = versionRow?.user_version ?? 0;
  if (userVersion < 2) {
    // 1. Update workshop settings defaults if untouched
    db.exec(`
      UPDATE workshop_settings
      SET hero_age_text = 'От 6 лет'
      WHERE id = 1 AND hero_age_text = '6–14 лет';

      UPDATE workshop_settings
      SET hero_groups_text = 'до 4 мест'
      WHERE id = 1 AND hero_groups_text = '2–4 места';

      UPDATE workshop_settings
      SET show_hero_free_cancel = 0
      WHERE id = 1;
    `);

    // 2. Sync existing tariffs (only when DB already has tariffs)
    const tariffCount = (db.prepare('SELECT COUNT(*) AS cnt FROM tariffs').get() as { cnt: number }).cnt;
    if (tariffCount > 0) {
      db.exec(`
        UPDATE tariffs
        SET price = 1600.00
        WHERE title = 'Разовое занятие' AND lessons_count = 1 AND price = 1200.00;

        UPDATE tariffs
        SET price = 5500.00
        WHERE title = 'Абонемент на 4 занятия' AND lessons_count = 4 AND price = 4200.00;

        UPDATE tariffs
        SET is_active = 0
        WHERE title = 'Абонемент на 8 занятий' AND lessons_count = 8;
      `);

      const trialTariff = db
        .prepare("SELECT id FROM tariffs WHERE title = 'Пробное занятие' LIMIT 1")
        .get();
      if (!trialTariff) {
        db.prepare(
          `INSERT INTO tariffs (title, lessons_count, price, validity_days, is_active)
           VALUES ('Пробное занятие', 1, 1000.00, 30, 1)`
        ).run();
      }
    }

    // 3. Rename seeded generic craft titles on group lessons to 'Групповое занятие'
    db.exec(`
      UPDATE lessons
      SET title = 'Групповое занятие',
          description = 'Групповое занятие (2 часа). Ребята работают над своими проектами из дерева под руководством мастера. Все материалы и инструменты включены.'
      WHERE lesson_type = 'group'
        AND title IN (
          'Столярное дело: полка из массива',
          'Скворечник из кедра',
          'Шкатулка с секретом',
          'Подставка под телефон из дуба',
          'Деревянный органайзер для стола',
          'Кормушка для птиц из лиственницы'
        );

      UPDATE lessons
      SET single_price = 1600.00
      WHERE lesson_type = 'group' AND single_price = 1200.00;
    `);

    // 4. Remove the 3 weekend slots on 2026-11-29 (Asia/Yekaterinburg UTC+5: 2026-11-28T19:00:00Z .. 2026-11-29T19:00:00Z)
    db.exec(`
      DELETE FROM lessons
      WHERE start_time >= '2026-11-28T19:00:00.000Z'
        AND start_time < '2026-11-29T19:00:00.000Z'
        AND id NOT IN (SELECT lesson_id FROM bookings WHERE status != 'canceled');

      UPDATE lessons
      SET is_canceled = 1
      WHERE start_time >= '2026-11-28T19:00:00.000Z'
        AND start_time < '2026-11-29T19:00:00.000Z';
    `);

    db.exec('PRAGMA user_version = 2;');
  }

  const versionAfter2Row = db.prepare('PRAGMA user_version;').get() as
    | { user_version: number }
    | undefined;
  if ((versionAfter2Row?.user_version ?? 0) < 3) {
    syncOfficialLegalDocsIfUntouched(db);
    db.exec('PRAGMA user_version = 3;');
  }
}

export function runInTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch (rollbackErr) {
      console.warn('[DB] Ошибка при откате транзакции:', rollbackErr);
    }
    throw err;
  }
}

export class HttpError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.name = 'HttpError';
  }
}
