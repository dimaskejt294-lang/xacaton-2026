import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.ts';
import { getDb, HttpError, runInTransaction } from '../db.ts';
import { generateAccessToken } from '../security.ts';
import {
  cleanCellText,
  extractNameAndAge,
  getVkCanonicalKey,
  normalizePhoneRu,
  normalizeVkContact,
  parseBirthDateAndAge,
  parseDelimitedTextToGrid,
  parseParentNameAndPhone,
  parseTableGrid,
} from '../../utils/moyklassParser.ts';

function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  let sanitized = raw.replace(/\r?\n/g, ' ');
  // Prevent CSV Formula Injection while keeping normal phone numbers (+7...) and negative numbers (-1200.00) intact
  if (/^[=@\t\r]/.test(sanitized) || /^[+-][A-Za-z=]/.test(sanitized)) {
    sanitized = `'${sanitized}`;
  }
  if (sanitized.includes(';') || sanitized.includes('"') || sanitized.startsWith("'")) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(escapeCsvCell).join(';')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(';'));
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function exportClientsCsv(): string {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare(
      `SELECT f.id, f.parent_name, f.phone, f.money_balance, f.created_at,
              COALESCE(GROUP_CONCAT(CASE WHEN c.age IS NOT NULL THEN c.name || ' (' || c.age || ' л.)' ELSE c.name END, ', '), '') AS children_list,
              COALESCE((SELECT SUM(s.remaining_lessons) FROM subscriptions s WHERE s.family_id = f.id AND s.remaining_lessons > 0 AND s.expires_at > ?), 0) AS remaining_lessons
       FROM families f
       LEFT JOIN children c ON c.family_id = f.id
       GROUP BY f.id
       ORDER BY f.id ASC`
    )
    .all(nowIso) as Array<{
    id: number;
    parent_name: string;
    phone: string;
    money_balance: number;
    created_at: string;
    children_list: string;
    remaining_lessons: number;
  }>;

  return toCsv(
    ['ID', 'Родитель', 'Телефон', 'Дети', 'Остаток занятий', 'Денежный баланс (₽)', 'Дата регистрации'],
    rows.map((r) => [
      r.id,
      r.parent_name,
      r.phone,
      r.children_list,
      r.remaining_lessons,
      r.money_balance.toFixed(2),
      r.created_at,
    ])
  );
}

export function exportAttendanceCsv(): string {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT b.id, l.title AS lesson_title, l.start_time, l.lesson_type,
              c.name AS child_name, f.parent_name, b.status, b.is_charged, b.updated_at
       FROM bookings b
       JOIN lessons l ON l.id = b.lesson_id
       JOIN children c ON c.id = b.child_id
       JOIN families f ON f.id = c.family_id
       ORDER BY l.start_time DESC, b.id DESC`
    )
    .all() as Array<{
    id: number;
    lesson_title: string;
    start_time: string;
    lesson_type: string;
    child_name: string;
    parent_name: string;
    status: string;
    is_charged: number;
    updated_at: string;
  }>;

  return toCsv(
    ['ID записи', 'Занятие', 'Дата и время', 'Формат', 'Ребёнок', 'Родитель', 'Статус', 'Списано', 'Обновлено'],
    rows.map((r) => [
      r.id,
      r.lesson_title,
      r.start_time,
      r.lesson_type === 'group'
        ? 'Группа'
        : r.lesson_type === 'masterclass'
          ? 'Мастер-класс'
          : r.lesson_type === 'birthday'
            ? 'День рождения'
            : 'Индивидуальное',
      r.child_name,
      r.parent_name,
      r.status,
      r.is_charged ? 'Да' : 'Нет',
      r.updated_at,
    ])
  );
}

export function exportPaymentsCsv(): string {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT p.id, f.parent_name, f.phone, p.amount, p.lessons_count, p.payment_method,
              p.status, p.external_payment_id, p.receipt_url, p.created_at, p.paid_at
       FROM payments p
       JOIN families f ON f.id = p.family_id
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all() as Array<{
    id: number;
    parent_name: string;
    phone: string;
    amount: number;
    lessons_count: number;
    payment_method: string;
    status: string;
    external_payment_id: string | null;
    receipt_url: string | null;
    created_at: string;
    paid_at: string | null;
  }>;

  return toCsv(
    [
      'ID платежа',
      'Родитель',
      'Телефон',
      'Сумма (₽)',
      'Занятий',
      'Способ',
      'Статус',
      'ID ЮKassa',
      'Ссылка на чек',
      'Создан',
      'Оплачен',
    ],
    rows.map((r) => [
      r.id,
      r.parent_name,
      r.phone,
      r.amount.toFixed(2),
      r.lessons_count,
      r.payment_method,
      r.status,
      r.external_payment_id ?? '',
      r.receipt_url ?? '',
      r.created_at,
      r.paid_at ?? '',
    ])
  );
}

export function createDatabaseBackupFile(): { filePath: string; cleanup: () => void } {
  const db = getDb();
  const tmpFile = path.join(os.tmpdir(), `yasna-backup-${crypto.randomUUID()}.db`);
  if (fs.existsSync(tmpFile)) {
    fs.unlinkSync(tmpFile);
  }
  db.prepare('VACUUM INTO ?').run(tmpFile);
  return {
    filePath: tmpFile,
    cleanup: () => {
      if (fs.existsSync(tmpFile)) {
        fs.unlinkSync(tmpFile);
      }
    },
  };
}

export interface MoyKlassImportRow {
  child_name?: string;
  parent_name?: string;
  birth_date?: string;
  age?: string | number | null;
  phone?: string;
  vk_contact?: string;
  email?: string;
  max_contact?: string;
  remaining_lessons?: string | number;
  responsible_master?: string;
  lead_source?: string;
}

export interface ImportedStudentLink {
  family_id: number;
  child_name: string;
  parent_name: string;
  phone: string;
  access_token: string;
}

function buildImportChildNotes(responsibleMaster: string, leadSource: string): string {
  const parts: string[] = [];
  if (responsibleMaster) {
    parts.push(`Отв. мастер: ${responsibleMaster}`);
  }
  if (leadSource) {
    parts.push(`Источник: ${leadSource}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Импортировано из МойКласс';
}

export function importClientsFromCsv(
  csvText: string,
  structuredRows?: MoyKlassImportRow[]
): {
  importedFamilies: number;
  importedChildren: number;
  importedLinks: ImportedStudentLink[];
} {
  const parsedRows: Array<{
    parentName: string;
    childName: string;
    phone: string;
    vkContact: string;
    vkKey: string;
    email: string;
    maxContact: string;
    birthDate: string;
    childAge: number | null;
    lessons: number;
    notes: string;
  }> = [];

  if (Array.isArray(structuredRows) && structuredRows.length > 0) {
    if (structuredRows.length > 2000) {
      throw new HttpError(400, 'За один импорт можно загрузить не более 2000 строк');
    }
    for (const r of structuredRows) {
      const extractedChild = extractNameAndAge(r.child_name ?? '');
      const parsedParent = parseParentNameAndPhone(r.parent_name ?? '');
      const childName = extractedChild.name || parsedParent.parentName;
      if (!childName) continue;

      // Preserve empty parentName if not explicitly provided
      const parentName = parsedParent.parentName;
      const phone = normalizePhoneRu(r.phone ?? '') || parsedParent.phone;
      const vkContact = normalizeVkContact(r.vk_contact ?? '');
      const vkKey = getVkCanonicalKey(vkContact);
      const email = cleanCellText(r.email ?? '', 120);
      const maxContact = cleanCellText(r.max_contact ?? '', 120);

      const fromBirth = parseBirthDateAndAge(r.birth_date);
      const fromAge = parseBirthDateAndAge(r.age ?? undefined);
      const birthDate = fromBirth.birthDate || fromAge.birthDate;
      const childAge = fromBirth.age ?? fromAge.age ?? extractedChild.age;

      // Only accept reasonable manual lesson counts entered in the UI (never financial sums like 28500)
      const lessonsNum = Number(String(r.remaining_lessons ?? '0').replace(/[^\d-]/g, ''));
      const lessons =
        Number.isFinite(lessonsNum) && lessonsNum > 0 && lessonsNum <= 200
          ? Math.round(lessonsNum)
          : 0;

      const responsibleMaster = cleanCellText(r.responsible_master ?? '', 80);
      const leadSource = cleanCellText(r.lead_source ?? '', 80);

      parsedRows.push({
        parentName,
        childName: childName.slice(0, 80),
        phone,
        vkContact,
        vkKey,
        email,
        maxContact,
        birthDate,
        childAge,
        lessons,
        notes: buildImportChildNotes(responsibleMaster, leadSource),
      });
    }
  } else {
    if (csvText.length > 1_000_000) {
      throw new HttpError(400, 'Размер таблицы не должен превышать 1 МБ');
    }
    const grid = parseDelimitedTextToGrid(csvText);
    if (grid.length === 0) {
      throw new HttpError(400, 'Таблица для импорта пуста');
    }
    if (grid.length > 2005) {
      throw new HttpError(400, 'За один импорт можно загрузить не более 2000 строк');
    }

    const parsed = parseTableGrid(grid);
    for (const r of parsed.rows) {
      const childName = r.child_name || r.parent_name;
      if (!childName) continue;
      const fromBirth = parseBirthDateAndAge(r.birth_date);
      const fromAge = parseBirthDateAndAge(r.age);
      const birthDate = fromBirth.birthDate || fromAge.birthDate;
      const childAge = fromBirth.age ?? fromAge.age;
      const vkContact = normalizeVkContact(r.vk_contact);
      const vkKey = getVkCanonicalKey(vkContact);

      parsedRows.push({
        parentName: r.parent_name,
        childName: childName.slice(0, 80),
        phone: normalizePhoneRu(r.phone),
        vkContact,
        vkKey,
        email: r.email,
        maxContact: r.max_contact,
        birthDate,
        childAge,
        lessons: 0,
        notes: buildImportChildNotes(r.responsible_master ?? '', r.lead_source ?? ''),
      });
    }
  }

  if (parsedRows.length === 0) {
    throw new HttpError(
      400,
      'Не удалось распознать строки таблицы «МойКласс». Проверьте, что указано хотя бы имя ученика.'
    );
  }

  return runInTransaction((db) => {
    let importedFamilies = 0;
    let importedChildren = 0;
    const importedLinks: ImportedStudentLink[] = [];
    const now = new Date();

    // Build an in-transaction lookup map for VK matching across domains (vk.ru vs vk.com)
    const existingFamiliesWithVk = db
      .prepare("SELECT id, access_token, vk_contact FROM families WHERE vk_contact != ''")
      .all() as Array<{ id: number; access_token: string; vk_contact: string }>;
    const familyByVkKey = new Map<string, { id: number; access_token: string }>();
    for (const f of existingFamiliesWithVk) {
      const k = getVkCanonicalKey(f.vk_contact);
      if (k && !familyByVkKey.has(k)) {
        familyByVkKey.set(k, { id: f.id, access_token: f.access_token });
      }
    }

    for (const row of parsedRows) {
      // Link multiple children of the same parent to ONE family account by real phone OR real VK
      // (NEVER match when both phone and VK are empty!)
      let family: { id: number; access_token: string } | undefined;

      if (row.phone.length >= 10) {
        family = db
          .prepare('SELECT id, access_token FROM families WHERE phone = ? LIMIT 1')
          .get(row.phone) as { id: number; access_token: string } | undefined;
      }
      if (!family && row.vkKey) {
        family = familyByVkKey.get(row.vkKey);
      }

      if (!family) {
        const token = generateAccessToken();
        const famRes = db
          .prepare(
            `INSERT INTO families (parent_name, phone, email, max_contact, vk_contact, access_token, money_balance, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            row.parentName,
            row.phone,
            row.email,
            row.maxContact,
            row.vkContact,
            token,
            now.toISOString()
          );
        family = { id: Number(famRes.lastInsertRowid), access_token: token };
        importedFamilies += 1;

        if (row.vkKey) {
          familyByVkKey.set(row.vkKey, family);
        }

        if (row.lessons > 0) {
          const expires = new Date(now.getTime() + 45 * 24 * 60 * 60 * 1000);
          db.prepare(
            `INSERT INTO subscriptions (family_id, tariff_id, title, total_lessons, remaining_lessons, expires_at, created_at)
             VALUES (?, NULL, 'Импорт из МойКласс', ?, ?, ?, ?)`
          ).run(family.id, row.lessons, row.lessons, expires.toISOString(), now.toISOString());
        }
      } else {
        // Fill in any previously empty parent contact fields without overwriting existing real values
        if (row.parentName || row.phone || row.email || row.maxContact || row.vkContact) {
          db.prepare(
            `UPDATE families
             SET parent_name = CASE WHEN parent_name = '' AND ? != '' THEN ? ELSE parent_name END,
                 phone = CASE WHEN phone = '' AND ? != '' THEN ? ELSE phone END,
                 email = CASE WHEN email = '' AND ? != '' THEN ? ELSE email END,
                 max_contact = CASE WHEN max_contact = '' AND ? != '' THEN ? ELSE max_contact END,
                 vk_contact = CASE WHEN vk_contact = '' AND ? != '' THEN ? ELSE vk_contact END
             WHERE id = ?`
          ).run(
            row.parentName,
            row.parentName,
            row.phone,
            row.phone,
            row.email,
            row.email,
            row.maxContact,
            row.maxContact,
            row.vkContact,
            row.vkContact,
            family.id
          );
          if (row.vkKey && !familyByVkKey.has(row.vkKey)) {
            familyByVkKey.set(row.vkKey, family);
          }
        }
      }

      // Check if this exact child already exists in this family (avoid duplicates on re-import, allow all siblings!)
      const existingChild = db
        .prepare(
          'SELECT id, age, birth_date FROM children WHERE family_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1'
        )
        .get(family.id, row.childName) as
        | { id: number; age: number | null; birth_date: string }
        | undefined;

      if (existingChild) {
        db.prepare(
          `UPDATE children
           SET age = CASE WHEN age IS NULL AND ? IS NOT NULL THEN ? ELSE age END,
               birth_date = CASE WHEN birth_date = '' AND ? != '' THEN ? ELSE birth_date END,
               notes = CASE WHEN (notes IS NULL OR notes = '' OR notes = 'Импортировано из МойКласс') AND ? != '' THEN ? ELSE notes END
           WHERE id = ?`
        ).run(
          row.childAge,
          row.childAge,
          row.birthDate,
          row.birthDate,
          row.notes,
          row.notes,
          existingChild.id
        );
      } else {
        db.prepare(
          'INSERT INTO children (family_id, name, age, birth_date, notes) VALUES (?, ?, ?, ?, ?)'
        ).run(family.id, row.childName, row.childAge, row.birthDate, row.notes);
        importedChildren += 1;
      }

      importedLinks.push({
        family_id: family.id,
        child_name: row.childName,
        parent_name: row.parentName,
        phone: row.phone,
        access_token: family.access_token,
      });
    }

    return { importedFamilies, importedChildren, importedLinks };
  });
}

export function getDatabaseFileSizeBytes(): number {
  if (!fs.existsSync(config.databasePath)) {
    return 0;
  }
  return fs.statSync(config.databasePath).size;
}
