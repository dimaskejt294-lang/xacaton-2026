export interface ParsedMoyKlassRow {
  child_name: string;
  parent_name: string;
  birth_date: string; // YYYY-MM-DD or ''
  age: string; // integer age string e.g. '6', '9', '15' or ''
  phone: string; // normalized '+7 (9XX) XXX-XX-XX' or ''
  vk_contact: string; // normalized 'https://vk.ru/...' or 'https://vk.com/...' or ''
  email: string;
  max_contact: string;
  remaining_lessons: string; // always '0' on import from MoyKlass
  responsible_master?: string; // admin tag/note only, never a student/parent
  lead_source?: string; // admin tag/note only, never a student/parent
}

export interface MoyKlassParseResult {
  rows: ParsedMoyKlassRow[];
  detectedColumns: string[];
  ignoredColumns: string[];
}

export function createEmptyMoyKlassRow(): ParsedMoyKlassRow {
  return {
    child_name: '',
    parent_name: '',
    birth_date: '',
    age: '',
    phone: '',
    vk_contact: '',
    email: '',
    max_contact: '',
    remaining_lessons: '0',
    responsible_master: '',
    lead_source: '',
  };
}

export function cleanCellText(raw: unknown, maxLen = 200): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Returns true if the digit sequence is a dummy/placeholder phone number
 * (e.g. 70000000000, 72222222222, 71222222222, 79222222222, 79999999999).
 */
export function isPlaceholderPhoneDigits(rawDigits: string): boolean {
  const digits = rawDigits.replace(/\D/g, '');
  if (digits.length < 9) return true;

  let local = digits;
  if (local.length === 12 && local.startsWith('779')) {
    local = local.slice(2);
  } else if (local.length === 11 && local.startsWith('779')) {
    local = local.slice(2);
  } else if (local.length === 11 && (local.startsWith('7') || local.startsWith('8'))) {
    local = local.slice(1);
  }

  // 6 or more consecutive identical digits (catches 70000000000, 72222222222, 71222222222, 79222222222, 79220000000)
  if (/(\d)\1{5,}/.test(local)) return true;
  if (/^(\d)\1+$/.test(local)) return true;
  if (local === '1234567890' || local === '0123456789' || local === '9876543210') return true;

  // In Russia, valid 10-digit subscriber numbers start with 3, 4, 8, or 9 (never 0, 1, 2, 5, 6, 7)
  if (local.length === 10 && !/^[3489]/.test(local)) return true;
  if (local.length === 9 && !/^9/.test(local)) return true;

  return false;
}

/**
 * Normalizes Russian phone numbers to "+7 (9XX) XXX-XX-XX":
 * - Fixes the common MoyKlass typo where a leading duplicate "7" produces "779..." (11 or 12 digits):
 *   "779222510334" -> "+7 (922) 251-03-34", "77922251033" -> "+7 (922) 251-03-3".
 * - Filters out dummy/placeholder numbers (70000000000, 72222222222, 71222222222, 79222222222) -> "".
 * - Keeps empty strings empty.
 */
export function normalizePhoneRu(raw: unknown): string {
  const cleaned = cleanCellText(raw, 100);
  if (!cleaned) return '';

  const parts = cleaned
    .split(/[,;\n/|]+/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    const digits = part.replace(/\D/g, '');
    if (!digits || isPlaceholderPhoneDigits(digits)) {
      continue;
    }

    // Typo fix: 12 digits starting with "779..." -> drop extra leading "7"
    if (digits.length === 12 && digits.startsWith('779')) {
      const tenDigits = digits.slice(2);
      if (!isPlaceholderPhoneDigits(tenDigits)) {
        return `+7 (${tenDigits.slice(0, 3)}) ${tenDigits.slice(3, 6)}-${tenDigits.slice(6, 8)}-${tenDigits.slice(8, 10)}`;
      }
      continue;
    }

    // Typo fix: 11 digits starting with "779..." (e.g. 77922251033) -> drop extra leading "7"
    if (digits.length === 11 && digits.startsWith('779')) {
      const nineDigits = digits.slice(2);
      if (!isPlaceholderPhoneDigits(nineDigits)) {
        return `+7 (${nineDigits.slice(0, 3)}) ${nineDigits.slice(3, 6)}-${nineDigits.slice(6, 8)}-${nineDigits.slice(8)}`;
      }
      continue;
    }

    let tenDigits = '';
    if (digits.length === 11 && (digits.startsWith('7') || digits.startsWith('8'))) {
      tenDigits = digits.slice(1);
    } else if (digits.length === 10 && /^[3489]/.test(digits)) {
      tenDigits = digits;
    }

    if (tenDigits.length === 10 && /^[3489]/.test(tenDigits) && !isPlaceholderPhoneDigits(tenDigits)) {
      return `+7 (${tenDigits.slice(0, 3)}) ${tenDigits.slice(3, 6)}-${tenDigits.slice(6, 8)}-${tenDigits.slice(8, 10)}`;
    }
  }

  return '';
}

/**
 * Splits MoyKlass "Родитель (имя, телефон)" cells like "Анна Иванова +7 922 123-45-67"
 * or "Ольга (79221112233)" into clean parentName and normalized phone (filtering placeholders).
 */
export function parseParentNameAndPhone(raw: unknown): { parentName: string; phone: string } {
  const cleaned = cleanCellText(raw, 180);
  if (!cleaned || /^[-—–]+$/.test(cleaned)) {
    return { parentName: '', phone: '' };
  }

  let extractedPhone = '';
  // Find phone-like substrings (at least 10 digits with optional +, spaces, dashes, parens)
  const phoneRegex = /(?:\+?\d[\d\s()\-]{8,19}\d)/g;
  const matches = cleaned.match(phoneRegex) ?? [];
  for (const m of matches) {
    const norm = normalizePhoneRu(m);
    if (norm && !extractedPhone) {
      extractedPhone = norm;
    }
  }

  // Remove all phone-like sequences (including placeholders) from parent name
  let namePart = cleaned
    .replace(phoneRegex, ' ')
    .replace(/\(\s*[,;:\-–—]*\s*\)/g, ' ')
    .replace(/\b(?:тел\.?|телефон|моб\.?)\s*:?/gi, ' ')
    .replace(/\s*[,;:\-–—/]+\s*$/g, '')
    .replace(/^\s*[,;:\-–—/]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // If what remains is only punctuation or digits, discard as name
  if (!namePart || /^[\d\s()+\-.,;:/]+$/.test(namePart)) {
    namePart = '';
  }

  return {
    parentName: namePart.slice(0, 120),
    phone: extractedPhone,
  };
}

/**
 * Normalizes a VK link or ID safely to a unified URL ("https://vk.ru/..." or "https://vk.com/...").
 * Blocks javascript:/data:/vbscript: schemes and returns '' for empty/dash values.
 */
export function normalizeVkContact(raw: unknown): string {
  const cleaned = cleanCellText(raw, 180);
  if (!cleaned || /^[-—–]+$/.test(cleaned) || /^(нет|none|null|n\/a)$/i.test(cleaned)) {
    return '';
  }
  const lower = cleaned.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:') || lower.startsWith('vbscript:')) {
    return '';
  }

  // Match full or protocol-less vk.ru / vk.com URLs
  const vkUrlMatch = cleaned.match(
    /^(?:https?:\/\/)?(?:www\.|m\.)?(vk\.(?:ru|com))\/([^\s?#]+)/i
  );
  if (vkUrlMatch) {
    const domain = vkUrlMatch[1].toLowerCase();
    const handle = vkUrlMatch[2].replace(/\/+$/, '');
    if (!handle) return '';
    return `https://${domain}/${handle}`;
  }

  // Bare VK ID like "id844622585" or "@id844622585"
  const bareIdMatch = cleaned.match(/^@?(id\d{3,})$/i);
  if (bareIdMatch) {
    return `https://vk.ru/${bareIdMatch[1].toLowerCase()}`;
  }

  return cleaned;
}

/**
 * Returns a canonical lowercase comparison key for matching two VK references
 * across domains/protocols (e.g. "vk.ru/id844622585" == "https://vk.com/id844622585").
 */
export function getVkCanonicalKey(raw: unknown): string {
  const norm = normalizeVkContact(raw);
  if (!norm) return '';
  const m = norm.match(/^https?:\/\/(?:www\.|m\.)?vk\.(?:ru|com)\/([^\s?#]+)/i);
  if (m) {
    return m[1].replace(/\/+$/, '').toLowerCase();
  }
  return norm.toLowerCase();
}

/**
 * Computes integer age in full years from a YYYY-MM-DD birth date.
 */
export function computeAgeFromBirthDate(birthDateIso: string, now: Date = new Date()): number | null {
  const match = birthDateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentDay = now.getDate();

  let age = currentYear - year;
  if (currentMonth < month || (currentMonth === month && currentDay < day)) {
    age -= 1;
  }
  if (age < 3 || age > 99) return null;
  return age;
}

/**
 * Converts Excel serial date number (1900 / 1904 date system) into YYYY-MM-DD.
 */
export function excelSerialToIsoDate(serial: number, date1904 = false): string {
  if (!Number.isFinite(serial) || serial < 1 || serial > 80000) return '';
  const days = Math.floor(serial);
  const baseUtcMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const adjustedDays = !date1904 && days < 60 ? days + 1 : days;
  const dt = new Date(baseUtcMs + adjustedDays * 86_400_000);
  if (Number.isNaN(dt.getTime())) return '';
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses a date of birth (DD.MM.YYYY / YYYY-MM-DD / Excel serial) or age value
 * including MoyKlass decimal Russian ages ("6,9 лет", "9,5 лет", "15 лет", "10,2 года").
 * Returns empty string / null if absent or invalid (never invents a fake default).
 */
export function parseBirthDateAndAge(raw: unknown): {
  birthDate: string;
  age: number | null;
} {
  if (raw === undefined || raw === null) {
    return { birthDate: '', age: null };
  }
  const str = cleanCellText(raw, 40);
  if (!str) return { birthDate: '', age: null };

  // DD.MM.YYYY or DD/MM/YYYY or DD-MM-YYYY
  const dmy = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:\s|$)/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1920 && year <= new Date().getFullYear()) {
      const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { birthDate: iso, age: computeAgeFromBirthDate(iso) };
    }
  }

  // YYYY-MM-DD or YYYY.MM.DD
  const ymd = str.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})(?:[T\s]|$)/);
  if (ymd) {
    const year = Number(ymd[1]);
    const month = Number(ymd[2]);
    const day = Number(ymd[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31 && year >= 1920 && year <= new Date().getFullYear()) {
      const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { birthDate: iso, age: computeAgeFromBirthDate(iso) };
    }
  }

  // Excel serial date (e.g. 42505 -> 2016-05-15)
  if (/^\d{5}(?:\.\d+)?$/.test(str)) {
    const serial = Number(str);
    if (serial >= 15000 && serial <= 55000) {
      const iso = excelSerialToIsoDate(serial);
      const age = computeAgeFromBirthDate(iso);
      if (iso && age !== null) {
        return { birthDate: iso, age };
      }
    }
  }

  // Integer or decimal age: "6,9 лет", "9,5 лет", "15 лет", "13л", "8 года", "7.4", "12"
  const ageMatch = str.match(/^(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:л\.?|лет|год(?:а|ов)?)?$/i);
  if (ageMatch) {
    const numericAge = Number(ageMatch[1].replace(',', '.'));
    if (Number.isFinite(numericAge)) {
      const fullYears = Math.floor(numericAge);
      if (fullYears >= 3 && fullYears <= 99) {
        return { birthDate: '', age: fullYears };
      }
    }
  }

  return { birthDate: '', age: null };
}

/**
 * Extracts embedded age from student names like:
 * - "Максим 13л" -> { name: "Максим", age: 13 }
 * - "Иван Петров (8 лет)" -> { name: "Иван Петров", age: 8 }
 * - "Соня, 10 л." -> { name: "Соня", age: 10 }
 */
export function extractNameAndAge(raw: unknown): { name: string; age: number | null } {
  const cleaned = cleanCellText(raw, 120);
  if (!cleaned) return { name: '', age: null };

  const parenMatch = cleaned.match(/\s*\(\s*(\d{1,2}(?:[.,]\d)?)\s*(?:л\.?|лет|год(?:а|ов)?)?\s*\)\s*$/i);
  if (parenMatch) {
    const ageNum = Math.floor(Number(parenMatch[1].replace(',', '.')));
    if (ageNum >= 3 && ageNum <= 99) {
      const stripped = cleaned.slice(0, parenMatch.index).replace(/[,\-–—\s]+$/, '').trim();
      if (stripped.length > 0) {
        return { name: stripped, age: ageNum };
      }
    }
  }

  const suffixMatch = cleaned.match(/[\s,–—-]+(\d{1,2}(?:[.,]\d)?)\s*(?:л\.?|лет|год(?:а|ов)?)\s*$/i);
  if (suffixMatch) {
    const ageNum = Math.floor(Number(suffixMatch[1].replace(',', '.')));
    if (ageNum >= 3 && ageNum <= 99) {
      const stripped = cleaned.slice(0, suffixMatch.index).replace(/[,\-–—\s]+$/, '').trim();
      if (stripped.length > 0) {
        return { name: stripped, age: ageNum };
      }
    }
  }

  const inlineMatch = cleaned.match(/\s+(\d{1,2}(?:[.,]\d)?)\s*(?:л\.|лет|год(?:а|ов)?)(?=\s|$|[),])/i);
  if (inlineMatch) {
    const ageNum = Math.floor(Number(inlineMatch[1].replace(',', '.')));
    if (ageNum >= 3 && ageNum <= 99) {
      const stripped = cleaned
        .replace(inlineMatch[0], ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (stripped.length > 0) {
        return { name: stripped, age: ageNum };
      }
    }
  }

  return { name: cleaned, age: null };
}

/**
 * RFC-4180 aware parser for CSV / TSV / semicolon-separated pasted text.
 */
export function parseDelimitedTextToGrid(rawText: string): string[][] {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const trimmed = normalized.trim();
  if (!trimmed) return [];

  const sampleLines = trimmed.split('\n').slice(0, 5);
  let tabCount = 0;
  let semiCount = 0;
  let commaCount = 0;
  for (const line of sampleLines) {
    let inQuotes = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes) {
        if (ch === '\t') tabCount += 1;
        else if (ch === ';') semiCount += 1;
        else if (ch === ',') commaCount += 1;
      }
    }
  }
  const delimiter =
    tabCount >= semiCount && tabCount >= commaCount && tabCount > 0
      ? '\t'
      : semiCount >= commaCount && semiCount > 0
        ? ';'
        : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }

  return rows;
}

type ColumnRole =
  | 'child_name'
  | 'parent_name'
  | 'birth_date'
  | 'age'
  | 'phone'
  | 'vk_contact'
  | 'email'
  | 'max_contact'
  | 'responsible_master'
  | 'created_by'
  | 'lead_source'
  | 'widget_source'
  | 'ignored';

/**
 * Strict header-name classifier tailored for real 47-column MoyKlass exports ("Страница 1").
 * Never maps financial/subscription/CRM columns (e.g. "№ клиента", "Баланс", "Приход",
 * "Расход из абонементов всего, сумма", "Остаток в абонементах", "Создал", "Отв. менеджер")
 * to student/parent/lessons fields.
 */
function classifyHeaderCell(rawHeader: string): { role: ColumnRole; priority: number } | null {
  const h = cleanCellText(rawHeader, 140)
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\s+/g, ' ')
    .trim();
  if (!h) return null;

  // 1. Metadata columns about master / lead source (saved ONLY as admin note/tag, NEVER student/parent!)
  if (/^(отв\.?\s*менеджер|ответственный(\s+менеджер)?|менеджер)$/.test(h)) {
    return { role: 'responsible_master', priority: 10 };
  }
  if (/^(создал|кем\s+создан|добавил)$/.test(h)) {
    return { role: 'created_by', priority: 9 };
  }
  if (/^(источник\s+клиента|источник|откуда\s+узнал[иа]?)$/.test(h)) {
    return { role: 'lead_source', priority: 10 };
  }
  if (/^(название\s+виджета(\s*\/\s*интеграции)?|виджет|интеграция)$/.test(h)) {
    return { role: 'widget_source', priority: 9 };
  }

  // 2. Explicitly ignore financial, subscription, and CRM system columns FIRST
  if (
    /^(№|#|id|№\s*клиента|номер\s+клиента|код\s+клиента|id\s+клиента)$/.test(h) ||
    /^из\s+клиент/.test(h) ||
    /^(создан|дата\s+создан|обновлен|изменен|дата\s+изменен)/.test(h) ||
    /(баланс|приход|расход|сумма|остаток|абонемент|оплат|платеж|долг|скидк|выручк|тариф|стоимост|цена|бонус|депозит|кэшбэк|занят|урок|посещен|пропуск)/.test(
      h
    ) ||
    /^(статус|филиал|групп|причин|тег|пол|адрес|договор|коммент|примеч|описан|заметк|utm|реклам|архив|согласие|рассылк|паспорт|школа|класс)/.test(
      h
    )
  ) {
    return { role: 'ignored', priority: 0 };
  }

  // 3. Exact & canonical student/parent/contact headers
  // Parent: "Родитель (имя, телефон)", "ФИО родителя", "Родитель", etc.
  if (h === 'родитель (имя, телефон)' || h === 'родитель(имя, телефон)') {
    return { role: 'parent_name', priority: 100 };
  }
  if (/^(фио\s+родител[яей]?|имя\s+родител[яей]?|родител[ьи]|заказчик|представитель|контактное\s+лицо)$/.test(h)) {
    return { role: 'parent_name', priority: 90 };
  }
  if (/^родитель\b/.test(h)) {
    return { role: 'parent_name', priority: 80 };
  }

  // Student / Child: exact "ФИО" highest priority!
  if (h === 'фио') {
    return { role: 'child_name', priority: 100 };
  }
  if (/^(фио\s+(ребенка|ученика)|имя\s+(ребенка|ученика)|ученик|ребенок|имя\s+и\s+фамилия)$/.test(h)) {
    return { role: 'child_name', priority: 90 };
  }
  if (h === 'имя' || h === 'фио клиента') {
    return { role: 'child_name', priority: 70 };
  }

  // Phone: exact "Телефон" highest priority!
  if (h === 'телефон') {
    return { role: 'phone', priority: 100 };
  }
  if (/^(мобильный(\s+телефон)?|основной\s+телефон|телефоны|номер\s+телефона|тел\.?|phone)$/.test(h)) {
    return { role: 'phone', priority: 90 };
  }

  // Birth date
  if (h === 'дата рождения') {
    return { role: 'birth_date', priority: 100 };
  }
  if (/^(день\s+рождения|др|birth\s*date|birthdate|birthday)$/.test(h)) {
    return { role: 'birth_date', priority: 90 };
  }

  // Age
  if (h === 'возраст') {
    return { role: 'age', priority: 100 };
  }
  if (/^(возраст\s+(ребенка|ученика)|age)$/.test(h)) {
    return { role: 'age', priority: 90 };
  }

  // VK
  if (h === 'vk' || h === 'вк') {
    return { role: 'vk_contact', priority: 100 };
  }
  if (/^(вконтакте|vk\.com|vk\.ru|ссылка\s+(вк|vk)|id\s+(вк|vk)|страница\s+(вк|vk)|профиль\s+(вк|vk))$/.test(h)) {
    return { role: 'vk_contact', priority: 90 };
  }

  // Email
  if (h === 'email' || h === 'e-mail') {
    return { role: 'email', priority: 100 };
  }
  if (/^(эл\.?\s*почта|электронная\s+почта|почта|mail)$/.test(h)) {
    return { role: 'email', priority: 90 };
  }

  // MAX messenger
  if (/^(max|макс|мессенджер\s*(max|макс))$/.test(h)) {
    return { role: 'max_contact', priority: 90 };
  }

  return null;
}

const ROLE_DISPLAY_LABEL: Record<Exclude<ColumnRole, 'ignored'>, string> = {
  child_name: 'ФИО ребёнка',
  parent_name: 'Родитель',
  birth_date: 'Дата рождения',
  age: 'Возраст',
  phone: 'Телефон',
  vk_contact: 'VK',
  email: 'Email',
  max_contact: 'MAX',
  responsible_master: 'Отв. мастер (в заметку)',
  created_by: 'Создал (в заметку)',
  lead_source: 'Источник (в заметку)',
  widget_source: 'Виджет (в заметку)',
};

function looksLikePhone(val: string): boolean {
  return normalizePhoneRu(val) !== '';
}

function looksLikeEmail(val: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val);
}

function looksLikeVk(val: string): boolean {
  const lower = val.toLowerCase();
  return (
    /(?:https?:\/\/)?(?:www\.|m\.)?(?:vk\.com|vk\.ru)\/[^\s]+/.test(lower) ||
    /^id\d{4,}$/.test(lower)
  );
}

function looksLikeTimestamp(val: string): boolean {
  return (
    /^\d{1,2}[./-]\d{1,2}[./-]\d{4}\s+\d{1,2}:\d{2}/.test(val) ||
    /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(val)
  );
}

function looksLikeBirthDate(val: string): boolean {
  if (looksLikeTimestamp(val)) return false;
  const parsed = parseBirthDateAndAge(val);
  return Boolean(parsed.birthDate && parsed.age !== null);
}

function looksLikeAge(val: string): boolean {
  const m = val.match(/^(\d{1,2}(?:[.,]\d{1,2})?)\s*(?:л\.?|лет|год(?:а|ов)?)$/i);
  if (!m) return false;
  const n = Math.floor(Number(m[1].replace(',', '.')));
  return n >= 3 && n <= 99;
}

function looksLikeServiceOrMoneyValue(val: string): boolean {
  const lower = val.toLowerCase();
  // Pure numbers (CRM IDs or financial sums like 28500, 16875, 0)
  if (/^-?\d+(?:[.,]\d+)?\s*(?:₽|руб\.?)?$/.test(val)) return true;
  if (
    /^(денис|мария|администратор|менеджер|новый|активный|архив|лид|вконтакте|соцсети|давно знаю|друзья\/знакомые|интернет|радио\/тв)$/.test(
      lower
    ) ||
    /^виджет[:\s]/.test(lower)
  ) {
    return true;
  }
  return false;
}

/**
 * Smart parser that transforms any 2D spreadsheet/CSV/TSV/pasted grid into structured MoyKlass rows.
 * Uses strict header-name mapping (ignoring column order and all financial/system columns),
 * cleans/normalizes RU phones (fixing 779... typos and stripping placeholder numbers),
 * normalizes VK links, parses decimal Russian ages ("6,9 лет"), preserves missing fields empty,
 * and always sets remaining_lessons = '0'.
 */
export function parseTableGrid(rawGrid: string[][]): MoyKlassParseResult {
  const grid = rawGrid
    .map((row) => row.map((cell) => cleanCellText(cell, 200)))
    .filter((row) => row.some((c) => c.length > 0));

  if (grid.length === 0) {
    return { rows: [], detectedColumns: [], ignoredColumns: [] };
  }

  // Scan first 10 rows to locate the best header row (MoyKlass may have title/blank rows above headers)
  let headerRowIdx = -1;
  let headerClassifications: Array<{ role: ColumnRole; priority: number } | null> = [];
  let bestScore = 0;

  const usefulCoreRoles = new Set<ColumnRole>([
    'child_name',
    'parent_name',
    'phone',
    'birth_date',
    'age',
    'vk_contact',
    'email',
    'max_contact',
  ]);

  for (let r = 0; r < Math.min(10, grid.length); r += 1) {
    const classes = grid[r].map(classifyHeaderCell);
    const coreCount = classes.filter((c) => c !== null && usefulCoreRoles.has(c.role)).length;
    const anyRecognized = classes.filter((c) => c !== null).length;
    const isCandidate =
      coreCount >= 2 ||
      (coreCount >= 1 && anyRecognized >= 2) ||
      (coreCount === 1 && grid[r].length <= 2);

    if (isCandidate) {
      const score = coreCount * 10 + anyRecognized;
      if (score > bestScore) {
        bestScore = score;
        headerRowIdx = r;
        headerClassifications = classes;
      }
    }
  }

  const detectedColumns: string[] = [];
  const ignoredColumns: string[] = [];

  if (headerRowIdx !== -1) {
    const headerRow = grid[headerRowIdx];
    const colIndex: Partial<Record<Exclude<ColumnRole, 'ignored'>, { idx: number; priority: number }>> = {};

    headerClassifications.forEach((cls, idx) => {
      const colName = headerRow[idx] || `Колонка ${idx + 1}`;
      if (!cls || cls.role === 'ignored') {
        if (headerRow[idx]) {
          ignoredColumns.push(colName);
        }
        return;
      }
      const existing = colIndex[cls.role];
      if (!existing || cls.priority > existing.priority) {
        if (existing) {
          const prevName = headerRow[existing.idx];
          if (prevName) ignoredColumns.push(prevName);
        }
        colIndex[cls.role] = { idx, priority: cls.priority };
      } else if (headerRow[idx]) {
        ignoredColumns.push(colName);
      }
    });

    (Object.keys(colIndex) as Array<Exclude<ColumnRole, 'ignored'>>).forEach((role) => {
      detectedColumns.push(ROLE_DISPLAY_LABEL[role]);
    });

    const getCell = (cols: string[], role: Exclude<ColumnRole, 'ignored'>): string => {
      const entry = colIndex[role];
      return entry !== undefined ? (cols[entry.idx] ?? '') : '';
    };

    const rows: ParsedMoyKlassRow[] = [];
    for (let r = headerRowIdx + 1; r < grid.length; r += 1) {
      const cols = grid[r];
      if (cols.every((c) => !c)) continue;

      const rawChildCell = getCell(cols, 'child_name');
      const rawParentCell = getCell(cols, 'parent_name');
      const rawBirthCell = getCell(cols, 'birth_date');
      const rawAgeCell = getCell(cols, 'age');
      const rawPhoneCell = getCell(cols, 'phone');
      const rawVkCell = getCell(cols, 'vk_contact');
      const rawEmailCell = getCell(cols, 'email');
      const rawMaxCell = getCell(cols, 'max_contact');
      const rawMasterCell = getCell(cols, 'responsible_master');
      const rawCreatedByCell = getCell(cols, 'created_by');
      const rawLeadSourceCell = getCell(cols, 'lead_source');
      const rawWidgetSourceCell = getCell(cols, 'widget_source');

      const extractedChild = extractNameAndAge(rawChildCell);
      const childName = extractedChild.name;

      const parsedParent = parseParentNameAndPhone(rawParentCell);
      const parentName = parsedParent.parentName;

      // Skip rows that have neither student name nor parent name (NEVER promote master/creator to student!)
      if (!childName && !parentName) continue;

      const fromBirth = parseBirthDateAndAge(rawBirthCell);
      const fromAge = parseBirthDateAndAge(rawAgeCell);
      const birthDate = fromBirth.birthDate || fromAge.birthDate;
      const resolvedAge = fromBirth.age ?? fromAge.age ?? extractedChild.age;

      // Primary phone from "Телефон"; if empty or placeholder, fall back to phone inside "Родитель (имя, телефон)"
      const phone = normalizePhoneRu(rawPhoneCell) || parsedParent.phone;
      const vkContact = normalizeVkContact(rawVkCell);
      const email = cleanCellText(rawEmailCell, 120);
      const maxContact = cleanCellText(rawMaxCell, 120);

      // Admin-only metadata tags (responsible master & lead source)
      let responsibleMaster = cleanCellText(rawMasterCell, 80);
      let leadSource = cleanCellText(rawLeadSourceCell, 80);
      const createdByClean = cleanCellText(rawCreatedByCell, 80);
      const widgetClean = cleanCellText(rawWidgetSourceCell, 80);

      if (!responsibleMaster && createdByClean && !/^виджет[:\s]/i.test(createdByClean)) {
        responsibleMaster = createdByClean;
      }
      if (!leadSource && widgetClean) {
        leadSource = widgetClean;
      } else if (leadSource && widgetClean && !leadSource.toLowerCase().includes(widgetClean.toLowerCase())) {
        leadSource = `${leadSource} (${widgetClean})`;
      } else if (!leadSource && createdByClean && /^виджет[:\s]/i.test(createdByClean)) {
        leadSource = createdByClean;
      }

      rows.push({
        child_name: childName,
        parent_name: parentName,
        birth_date: birthDate,
        age: resolvedAge !== null ? String(resolvedAge) : '',
        phone,
        vk_contact: vkContact,
        email,
        max_contact: maxContact,
        remaining_lessons: '0',
        responsible_master: responsibleMaster,
        lead_source: leadSource,
      });
    }

    return { rows, detectedColumns, ignoredColumns };
  }

  // Headerless mode (for pasted raw rows without headers): infer columns strictly by format.
  // Never infer remaining_lessons or money_balance from raw numbers.
  const maxCols = Math.max(...grid.map((r) => r.length));
  const sampleSize = Math.min(grid.length, 25);

  let idxPhone = -1;
  let idxEmail = -1;
  let idxVk = -1;
  let idxBirthDate = -1;
  let idxAge = -1;
  const textCandidateCols: number[] = [];

  for (let c = 0; c < maxCols; c += 1) {
    const vals = grid
      .slice(0, sampleSize)
      .map((r) => r[c] ?? '')
      .filter((v) => v.length > 0);
    if (vals.length === 0) continue;

    const ratio = (pred: (v: string) => boolean) => vals.filter(pred).length / vals.length;

    if (ratio(looksLikeTimestamp) >= 0.5) {
      ignoredColumns.push(`Колонка ${c + 1} (дата/время)`);
      continue;
    }
    if (idxPhone === -1 && ratio(looksLikePhone) >= 0.5) {
      idxPhone = c;
      detectedColumns.push('Телефон');
      continue;
    }
    if (idxEmail === -1 && ratio(looksLikeEmail) >= 0.5) {
      idxEmail = c;
      detectedColumns.push('Email');
      continue;
    }
    if (idxVk === -1 && ratio(looksLikeVk) >= 0.5) {
      idxVk = c;
      detectedColumns.push('VK');
      continue;
    }
    if (idxBirthDate === -1 && ratio(looksLikeBirthDate) >= 0.5) {
      idxBirthDate = c;
      detectedColumns.push('Дата рождения');
      continue;
    }
    if (idxAge === -1 && ratio(looksLikeAge) >= 0.5) {
      idxAge = c;
      detectedColumns.push('Возраст');
      continue;
    }
    if (ratio(looksLikeServiceOrMoneyValue) >= 0.5) {
      ignoredColumns.push(`Колонка ${c + 1} (служебная/числовая)`);
      continue;
    }
    textCandidateCols.push(c);
  }

  let idxChild = -1;
  let idxParent = -1;
  if (textCandidateCols.length === 1) {
    idxChild = textCandidateCols[0];
    detectedColumns.unshift('ФИО ребёнка');
  } else if (textCandidateCols.length >= 2) {
    idxChild = textCandidateCols[0];
    idxParent = textCandidateCols[1];
    detectedColumns.unshift('ФИО ребёнка', 'Родитель');
  }

  const rows: ParsedMoyKlassRow[] = [];
  for (const cols of grid) {
    const rawChild = idxChild !== -1 ? (cols[idxChild] ?? '') : '';
    const rawParent = idxParent !== -1 ? (cols[idxParent] ?? '') : '';
    const extracted = extractNameAndAge(rawChild);
    const parsedParent = parseParentNameAndPhone(rawParent);
    const childName = extracted.name;
    const parentName = parsedParent.parentName;
    if (!childName && !parentName) continue;

    const fromBirth =
      idxBirthDate !== -1 ? parseBirthDateAndAge(cols[idxBirthDate]) : { birthDate: '', age: null };
    const fromAge = idxAge !== -1 ? parseBirthDateAndAge(cols[idxAge]) : { birthDate: '', age: null };
    const resolvedAge = fromBirth.age ?? fromAge.age ?? extracted.age;

    const phone = (idxPhone !== -1 ? normalizePhoneRu(cols[idxPhone]) : '') || parsedParent.phone;
    const email = idxEmail !== -1 ? cleanCellText(cols[idxEmail], 120) : '';
    const vkContact = idxVk !== -1 ? normalizeVkContact(cols[idxVk]) : '';

    rows.push({
      child_name: childName,
      parent_name: parentName,
      birth_date: fromBirth.birthDate || fromAge.birthDate,
      age: resolvedAge !== null ? String(resolvedAge) : '',
      phone,
      vk_contact: vkContact,
      email,
      max_contact: '',
      remaining_lessons: '0',
      responsible_master: '',
      lead_source: '',
    });
  }

  return { rows, detectedColumns, ignoredColumns };
}
