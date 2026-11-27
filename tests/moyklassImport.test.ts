import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const tempDbPath = path.join(os.tmpdir(), `yasna-test-moyklass-${Date.now()}.db`);
process.env.DATABASE_PATH = tempDbPath;

const { getDb, HttpError } = await import('../src/server/db.ts');
const { seedInitialDataIfEmpty } = await import('../src/server/seed.ts');
const { masterRouter } = await import('../src/server/routes/masterRoutes.ts');
const { parentRouter } = await import('../src/server/routes/parentRoutes.ts');
const { signMasterSession } = await import('../src/server/security.ts');
const {
  normalizePhoneRu,
  normalizeVkContact,
  extractNameAndAge,
  parseDelimitedTextToGrid,
  parseTableGrid,
} = await import('../src/utils/moyklassParser.ts');

/**
 * Minimal valid ZIP builder (Deflate method 8) for constructing authentic .xlsx test fixtures.
 */
function buildZip(files: Array<{ name: string; content: string }>): Buffer {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc = crcTable[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  };

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const rawBuf = Buffer.from(f.content, 'utf8');
    const deflated = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(deflated.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localParts.push(lh, nameBuf, deflated);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(deflated.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);

    centralParts.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + deflated.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

/**
 * Builds a minimal real binary BIFF8 .xls (OLE2 Compound Binary) file with shared strings & numbers.
 */
function buildMinimalBiff8Xls(rows: Array<Array<string | number>>): Buffer {
  const biffRec = (id: number, payload: Buffer): Buffer => {
    const hdr = Buffer.alloc(4);
    hdr.writeUInt16LE(id, 0);
    hdr.writeUInt16LE(payload.length, 2);
    return Buffer.concat([hdr, payload]);
  };

  const encodeUtf16BiffStr = (s: string): Buffer => {
    const textBuf = Buffer.from(s, 'utf16le');
    const hdr = Buffer.alloc(3);
    hdr.writeUInt16LE(s.length, 0);
    hdr[2] = 0x01; // UTF-16LE flag
    return Buffer.concat([hdr, textBuf]);
  };

  // Build Workbook Global substream
  const globalParts: Buffer[] = [];
  const wbBof = Buffer.alloc(16);
  wbBof.writeUInt16LE(0x0600, 0);
  wbBof.writeUInt16LE(0x0005, 2); // Workbook globals
  globalParts.push(biffRec(0x0809, wbBof));

  // Add XF #0 (general) and XF #1 (built-in date numFmtId 14)
  const xf0 = Buffer.alloc(20);
  xf0.writeUInt16LE(0, 2);
  globalParts.push(biffRec(0x00e0, xf0));

  // Build SST
  const uniqueStrings: string[] = [];
  const strIndex = new Map<string, number>();
  for (const r of rows) {
    for (const c of r) {
      if (typeof c === 'string' && !strIndex.has(c)) {
        strIndex.set(c, uniqueStrings.length);
        uniqueStrings.push(c);
      }
    }
  }
  const sstHdr = Buffer.alloc(8);
  sstHdr.writeUInt32LE(uniqueStrings.length, 0);
  sstHdr.writeUInt32LE(uniqueStrings.length, 4);
  const sstPayload = Buffer.concat([sstHdr, ...uniqueStrings.map(encodeUtf16BiffStr)]);
  globalParts.push(biffRec(0x00fc, sstPayload));
  globalParts.push(biffRec(0x000a, Buffer.alloc(0))); // EOF globals

  // Build Worksheet substream
  const sheetParts: Buffer[] = [];
  const wsBof = Buffer.alloc(16);
  wsBof.writeUInt16LE(0x0600, 0);
  wsBof.writeUInt16LE(0x0010, 2); // Worksheet
  sheetParts.push(biffRec(0x0809, wsBof));

  rows.forEach((row, rIdx) => {
    row.forEach((val, cIdx) => {
      if (typeof val === 'string') {
        const p = Buffer.alloc(10);
        p.writeUInt16LE(rIdx, 0);
        p.writeUInt16LE(cIdx, 2);
        p.writeUInt16LE(0, 4);
        p.writeUInt32LE(strIndex.get(val)!, 6);
        sheetParts.push(biffRec(0x00fd, p)); // LABELSST
      } else {
        const p = Buffer.alloc(14);
        p.writeUInt16LE(rIdx, 0);
        p.writeUInt16LE(cIdx, 2);
        p.writeUInt16LE(0, 4);
        p.writeDoubleLE(val, 6);
        sheetParts.push(biffRec(0x0203, p)); // NUMBER
      }
    });
  });
  sheetParts.push(biffRec(0x000a, Buffer.alloc(0))); // EOF worksheet

  const workbookStream = Buffer.concat([...globalParts, ...sheetParts]);
  // Pad workbook stream to >= 4096 bytes so it lives in regular FAT sectors
  const paddedWbSize = Math.max(4096, Math.ceil(workbookStream.length / 512) * 512);
  const wbSectors = paddedWbSize / 512;
  const wbPadded = Buffer.alloc(paddedWbSize);
  workbookStream.copy(wbPadded);

  // Layout (512-byte sectors):
  // Header: bytes 0..511
  // Sector 0: FAT
  // Sector 1: Directory
  // Sector 2 .. 2+wbSectors-1: Workbook stream
  const header = Buffer.alloc(512, 0xff);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24);
  header.writeUInt16LE(0x0003, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30); // sectorSize = 512
  header.writeUInt16LE(6, 32); // miniSectorSize = 64
  header.writeUInt32LE(0, 40);
  header.writeUInt32LE(1, 44); // numFatSectors
  header.writeUInt32LE(1, 48); // firstDirSector = 1
  header.writeUInt32LE(0, 52);
  header.writeUInt32LE(4096, 56); // miniStreamCutoff
  header.writeUInt32LE(0xfffffffe, 60); // no MiniFAT
  header.writeUInt32LE(0, 64);
  header.writeUInt32LE(0xfffffffe, 68); // no extra DIFAT
  header.writeUInt32LE(0, 72);
  header.writeUInt32LE(0, 76); // DIFAT[0] = sector 0 (FAT)

  const fat = Buffer.alloc(512, 0xff);
  fat.writeUInt32LE(0xfffffffd, 0); // sector 0 = FATSECT
  fat.writeUInt32LE(0xfffffffe, 4); // sector 1 = ENDOFCHAIN (Directory)
  for (let i = 0; i < wbSectors; i += 1) {
    const secId = 2 + i;
    const nextSec = i === wbSectors - 1 ? 0xfffffffe : secId + 1;
    fat.writeUInt32LE(nextSec, secId * 4);
  }

  const dir = Buffer.alloc(512);
  // Entry 0: Root Entry
  const rootName = Buffer.from('Root Entry\0', 'utf16le');
  rootName.copy(dir, 0);
  dir.writeUInt16LE(rootName.length, 64);
  dir[66] = 5; // Root Storage
  dir.writeUInt32LE(0xfffffffe, 116);
  dir.writeUInt32LE(0, 120);

  // Entry 1: Workbook
  const wbName = Buffer.from('Workbook\0', 'utf16le');
  wbName.copy(dir, 128);
  dir.writeUInt16LE(wbName.length, 128 + 64);
  dir[128 + 66] = 2; // Stream
  dir.writeUInt32LE(2, 128 + 116); // startSector = 2
  dir.writeUInt32LE(workbookStream.length, 128 + 120);

  return Buffer.concat([header, fat, dir, wbPadded]);
}

describe('MoyKlass Excel (.xlsx / .xls) smart import & LK profile completion', () => {
  let server: http.Server;
  let baseUrl = '';
  let sessionToken = '';

  beforeAll(async () => {
    getDb();
    seedInitialDataIfEmpty();
    sessionToken = signMasterSession();

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/master', masterRouter);
    app.use('/api/lk', parentRouter);
    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (err instanceof HttpError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Internal test error' });
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${tempDbPath}${suffix}`)) {
        fs.unlinkSync(`${tempDbPath}${suffix}`);
      }
    }
  });

  it('normalizes RU phones, extracts embedded ages, and sanitizes VK links', () => {
    expect(normalizePhoneRu('79221234567')).toBe('+7 (922) 123-45-67');
    expect(normalizePhoneRu('8 (922) 123-45-67')).toBe('+7 (922) 123-45-67');
    expect(normalizePhoneRu('')).toBe('');

    expect(extractNameAndAge('Максим 13л')).toEqual({ name: 'Максим', age: 13 });
    expect(extractNameAndAge('Соня (8 лет)')).toEqual({ name: 'Соня', age: 8 });
    expect(extractNameAndAge('Иван Петров')).toEqual({ name: 'Иван Петров', age: null });

    expect(normalizeVkContact('https://vk.com/id123456')).toBe('https://vk.com/id123456');
    expect(normalizeVkContact('javascript:alert(1)')).toBe('');
    expect(normalizeVkContact('data:text/html,xss')).toBe('');
  });

  it('parses a real .xlsx upload with MoyKlass service columns ignored and missing fields preserved empty', async () => {
    const sharedStrings = [
      'ФИО',
      'Телефон',
      'Email',
      'Из клиента',
      'Создан',
      'Создал',
      'Дата рождения',
      'ВК',
      'Максим 13л',
      'maksim@example.com',
      'Виджет ВКонтакте',
      'Денис',
      'https://vk.com/maksim_surgut',
      'Анна Соколова',
      '14.05.2015',
    ];
    const sstXml = `<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sharedStrings.length}" uniqueCount="${sharedStrings.length}">
        ${sharedStrings.map((s) => `<si><t>${s}</t></si>`).join('')}
      </sst>`;

    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="s"><v>1</v></c>
            <c r="C1" t="s"><v>2</v></c>
            <c r="D1" t="s"><v>3</v></c>
            <c r="E1" t="s"><v>4</v></c>
            <c r="F1" t="s"><v>5</v></c>
            <c r="G1" t="s"><v>6</v></c>
            <c r="H1" t="s"><v>7</v></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>8</v></c>
            <c r="B2"><v>79221112233</v></c>
            <c r="C2" t="s"><v>9</v></c>
            <c r="D2"><v>554123</v></c>
            <c r="E2" t="inlineStr"><is><t>12.01.2026 14:20</t></is></c>
            <c r="F2" t="s"><v>11</v></c>
            <c r="H2" t="s"><v>12</v></c>
          </row>
          <row r="3">
            <c r="A3" t="s"><v>13</v></c>
            <c r="B3"><v>79224445566</v></c>
            <c r="D3"><v>554124</v></c>
            <c r="E3" t="inlineStr"><is><t>13.01.2026 09:10</t></is></c>
            <c r="F3" t="s"><v>10</v></c>
            <c r="G3" t="s"><v>14</v></c>
          </row>
        </sheetData>
      </worksheet>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Ученики" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`;

    const xlsxBuf = buildZip([
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: relsXml },
      { name: 'xl/sharedStrings.xml', content: sstXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
    ]);

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(xlsxBuf)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      'moyklass_export.xlsx'
    );

    const res = await fetch(`${baseUrl}/api/master/import-parse-file`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
      body: form,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      rows: Array<Record<string, string>>;
      detected_columns: string[];
      ignored_columns: string[];
    };

    expect(body.ok).toBe(true);
    expect(body.ignored_columns).toEqual(expect.arrayContaining(['Из клиента', 'Создан']));
    expect(body.rows).toHaveLength(2);

    expect(body.rows[0]).toMatchObject({
      child_name: 'Максим',
      parent_name: '',
      age: '13',
      birth_date: '',
      phone: '+7 (922) 111-22-33',
      email: 'maksim@example.com',
      vk_contact: 'https://vk.com/maksim_surgut',
      responsible_master: 'Денис',
    });

    expect(body.rows[1]).toMatchObject({
      child_name: 'Анна Соколова',
      parent_name: '',
      birth_date: '2015-05-14',
      phone: '+7 (922) 444-55-66',
      email: '',
      vk_contact: '',
    });
  });

  it('parses both binary BIFF8 .xls and SpreadsheetML 2003 .xls uploads', async () => {
    const biffBuf = buildMinimalBiff8Xls([
      ['ФИО родителя', 'Имя ребёнка', 'Телефон', 'ВК', 'Из клиента'],
      ['Ольга Морозова', 'Егор 9л', 79227778899, 'id987654', 10042],
    ]);

    const formBiff = new FormData();
    formBiff.append(
      'file',
      new Blob([new Uint8Array(biffBuf)], { type: 'application/vnd.ms-excel' }),
      'clients.xls'
    );

    const resBiff = await fetch(`${baseUrl}/api/master/import-parse-file`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
      body: formBiff,
    });
    expect(resBiff.status).toBe(200);
    const bodyBiff = (await resBiff.json()) as { rows: Array<Record<string, string>>; ignored_columns: string[] };
    expect(bodyBiff.ignored_columns).toContain('Из клиента');
    expect(bodyBiff.rows[0]).toMatchObject({
      parent_name: 'Ольга Морозова',
      child_name: 'Егор',
      age: '9',
      phone: '+7 (922) 777-88-99',
      vk_contact: 'https://vk.ru/id987654',
    });

    const xmlXls = `<?xml version="1.0" encoding="UTF-8"?>
      <Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
        <Worksheet ss:Name="Sheet1"><Table>
          <Row><Cell><Data ss:Type="String">ФИО</Data></Cell><Cell><Data ss:Type="String">Телефон</Data></Cell></Row>
          <Row><Cell><Data ss:Type="String">Тимур (11 лет)</Data></Cell><Cell><Data ss:Type="String">79220001122</Data></Cell></Row>
        </Table></Worksheet>
      </Workbook>`;
    const formXml = new FormData();
    formXml.append('file', new Blob([xmlXls], { type: 'application/vnd.ms-excel' }), 'legacy.xls');

    const resXml = await fetch(`${baseUrl}/api/master/import-parse-file`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
      body: formXml,
    });
    expect(resXml.status).toBe(200);
    const bodyXml = (await resXml.json()) as { rows: Array<Record<string, string>> };
    expect(bodyXml.rows[0]).toMatchObject({
      child_name: 'Тимур',
      age: '11',
      phone: '+7 (922) 000-11-22',
      parent_name: '',
    });
  });

  it('handles real 47-column MoyKlass «Страница 1» export: ignores financial sums, cleans phones/placeholders, parses decimal ages, tags masters/sources, and links siblings', async () => {
    const headers47 = [
      '№ клиента',
      'ФИО',
      'Телефон',
      'Email',
      'Дата рождения',
      'Возраст',
      'Пол',
      'Филиал',
      'Статус',
      'Причина',
      'Источник клиента',
      'Название виджета/интеграции',
      'Отв. менеджер',
      'Создал',
      'Создан',
      'Обновлен',
      'Теги',
      'Группы',
      'Абонементы',
      'Баланс',
      'Приход',
      'Расход',
      'Расход из абонементов всего, сумма',
      'Остаток в абонементах',
      'Долг',
      'Скидка',
      'Родитель (имя, телефон)',
      'VK',
      'Адрес',
      'Комментарий',
      'Школа',
      'Класс',
      'UTM Source',
      'UTM Medium',
      'UTM Campaign',
      'UTM Content',
      'UTM Term',
      'Договор',
      'Первый визит',
      'Последний визит',
      'Посещений',
      'Пропусков',
      'Бонусы',
      'Депозит',
      'Паспорт',
      'Согласие на рассылку',
      'Архив',
    ];
    expect(headers47).toHaveLength(47);

    // Helper: index (0..46) -> Excel column letters (A..AU)
    const idxToCol = (idx: number): string => {
      let n = idx + 1;
      let out = '';
      while (n > 0) {
        const rem = (n - 1) % 26;
        out = String.fromCharCode(65 + rem) + out;
        n = Math.floor((n - 1) / 26);
      }
      return out;
    };

    const makeRowCells = (rowNum: number, values: Record<number, string | number>): string => {
      const cells = Object.entries(values).map(([colIdxStr, val]) => {
        const colRef = `${idxToCol(Number(colIdxStr))}${rowNum}`;
        if (typeof val === 'number') {
          return `<c r="${colRef}"><v>${val}</v></c>`;
        }
        const escaped = val.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        return `<c r="${colRef}" t="inlineStr"><is><t>${escaped}</t></is></c>`;
      });
      return `<row r="${rowNum}">${cells.join('')}</row>`;
    };

    const headerMap: Record<number, string> = {};
    headers47.forEach((h, i) => {
      headerMap[i] = h;
    });

    // Row 2: Child 1 of parent with phone typo 77922251033, decimal age "6,9 лет", big financial sum 28500
    const row2 = makeRowCells(2, {
      0: 1001,
      1: 'Арсений Волков',
      2: 77922251033,
      3: 'volkova@example.ru',
      4: '',
      5: '6,9 лет',
      10: 'Соцсети',
      11: 'ВКонтакте',
      12: 'Денис',
      13: 'Виджет: Вконтакте',
      14: '10.09.2025 11:15',
      19: -1500,
      20: 30000,
      22: 28500,
      23: 8,
      26: 'Екатерина Волкова +7 922 251-03-30',
      27: 'https://vk.ru/id844622585',
    });

    // Row 3: Sibling (Child 2) of SAME parent (same VK link without https://, placeholder phone 79222222222, decimal age "9,5 лет", sum 16875)
    const row3 = makeRowCells(3, {
      0: 1002,
      1: 'Михаил Волков',
      2: 79222222222,
      4: '15.04.2016',
      5: '9,5 лет',
      10: 'Друзья/знакомые',
      12: 'Мария',
      13: 'Мария',
      22: 16875,
      23: 4,
      26: 'Екатерина Волкова',
      27: 'vk.ru/id844622585',
    });

    // Row 4: Student with placeholder phone 70000000000, no parent, no VK, age "15 лет"
    const row4 = makeRowCells(4, {
      0: 1003,
      1: 'Кирилл Орлов',
      2: 70000000000,
      5: '15 лет',
      10: 'Давно знаю',
      12: 'Денис',
      13: 'Денис',
      22: 12000,
    });

    // Row 5: Empty student/parent row that ONLY has master "Денис" and source "Интернет" — must NOT create a student!
    const row5 = makeRowCells(5, {
      0: 1004,
      2: 71222222222,
      10: 'Интернет',
      12: 'Денис',
      13: 'Мария',
      22: 5000,
    });

    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          ${makeRowCells(1, headerMap)}
          ${row2}
          ${row3}
          ${row4}
          ${row5}
        </sheetData>
      </worksheet>`;

    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Страница 1" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`;

    const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`;

    const xlsxBuf = buildZip([
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: relsXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
    ]);

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(xlsxBuf)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      'moyklass_47cols.xlsx'
    );

    const parseRes = await fetch(`${baseUrl}/api/master/import-parse-file`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
      body: form,
    });
    expect(parseRes.status).toBe(200);
    const parsed = (await parseRes.json()) as {
      rows: Array<Record<string, string>>;
      ignored_columns: string[];
    };

    // Row 5 (only Денис/Мария without student name) MUST be skipped -> only 3 real students
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.ignored_columns).toEqual(
      expect.arrayContaining([
        '№ клиента',
        'Баланс',
        'Приход',
        'Расход из абонементов всего, сумма',
        'Остаток в абонементах',
      ])
    );

    // Verify Row 2 (Арсений Волков)
    expect(parsed.rows[0]).toMatchObject({
      child_name: 'Арсений Волков',
      parent_name: 'Екатерина Волкова',
      age: '6',
      phone: '+7 (922) 251-03-3',
      vk_contact: 'https://vk.ru/id844622585',
      email: 'volkova@example.ru',
      remaining_lessons: '0',
      responsible_master: 'Денис',
      lead_source: 'Соцсети (ВКонтакте)',
    });

    // Verify Row 3 (Михаил Волков): placeholder phone 79222222222 stripped to '', VK normalized, sum 16875 ignored
    expect(parsed.rows[1]).toMatchObject({
      child_name: 'Михаил Волков',
      parent_name: 'Екатерина Волкова',
      birth_date: '2016-04-15',
      phone: '',
      vk_contact: 'https://vk.ru/id844622585',
      remaining_lessons: '0',
      responsible_master: 'Мария',
      lead_source: 'Друзья/знакомые',
    });

    // Verify Row 4 (Кирилл Орлов): placeholder phone 70000000000 stripped, 15 лет -> '15', no VK/parent
    expect(parsed.rows[2]).toMatchObject({
      child_name: 'Кирилл Орлов',
      parent_name: '',
      age: '15',
      phone: '',
      vk_contact: '',
      email: '',
      remaining_lessons: '0',
      responsible_master: 'Денис',
      lead_source: 'Давно знаю',
    });

    // Now import these 3 parsed rows into DB and verify sibling grouping by VK + zero paid lessons + admin notes!
    const importRes = await fetch(`${baseUrl}/api/master/import-csv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ rows: parsed.rows }),
    });
    expect(importRes.status).toBe(200);
    const importBody = (await importRes.json()) as {
      importedFamilies: number;
      importedChildren: number;
      importedLinks: Array<{ family_id: number; child_name: string; access_token: string }>;
    };

    // 2 families (Волковы with 2 siblings + Кирилл Орлов), 3 children!
    expect(importBody.importedFamilies).toBe(2);
    expect(importBody.importedChildren).toBe(3);
    expect(importBody.importedLinks[0].family_id).toBe(importBody.importedLinks[1].family_id);
    expect(importBody.importedLinks[0].access_token).toBe(importBody.importedLinks[1].access_token);
    expect(importBody.importedLinks[2].family_id).not.toBe(importBody.importedLinks[0].family_id);

    // Check DB records directly: 0 subscriptions created, master/source stored in child notes
    const db = getDb();
    const volkovFamilyId = importBody.importedLinks[0].family_id;
    const volkovSubs = db
      .prepare('SELECT COUNT(*) AS cnt FROM subscriptions WHERE family_id = ?')
      .get(volkovFamilyId) as { cnt: number };
    expect(volkovSubs.cnt).toBe(0);

    const volkovChildren = db
      .prepare('SELECT name, age, birth_date, notes FROM children WHERE family_id = ? ORDER BY id ASC')
      .all(volkovFamilyId) as Array<{ name: string; age: number | null; birth_date: string; notes: string }>;
    expect(volkovChildren).toHaveLength(2);
    expect(volkovChildren[0].notes).toContain('Отв. мастер: Денис');
    expect(volkovChildren[0].notes).toContain('Источник: Соцсети (ВКонтакте)');
    expect(volkovChildren[1].notes).toContain('Отв. мастер: Мария');

    // Verify phone placeholder helpers directly on all examples from the brief
    expect(normalizePhoneRu('70000000000')).toBe('');
    expect(normalizePhoneRu('72222222222')).toBe('');
    expect(normalizePhoneRu('71222222222')).toBe('');
    expect(normalizePhoneRu('79222222222')).toBe('');
    expect(normalizePhoneRu('77922251033')).toBe('+7 (922) 251-03-3');
    expect(normalizePhoneRu('779222510334')).toBe('+7 (922) 251-03-34');
  });

  it('rejects unauthenticated requests and disallowed extensions on /import-parse-file', async () => {
    const form = new FormData();
    form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'payload.exe');

    const unauthRes = await fetch(`${baseUrl}/api/master/import-parse-file`, {
      method: 'POST',
      body: form,
    });
    expect(unauthRes.status).toBe(401);

    const badExtRes = await fetch(`${baseUrl}/api/master/import-parse-file`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sessionToken}` },
      body: form,
    });
    expect(badExtRes.status).toBe(400);
  });

  it('imports partial rows without fake defaults, generates unique LK tokens, and lets parent fill missing profile fields in LK', async () => {
    // Headerless pasted TSV with only child name (with age) and raw phone
    const pasted = 'Даниил 10л\t79225550101\nМилана\t';
    const parsedGrid = parseTableGrid(parseDelimitedTextToGrid(pasted));
    expect(parsedGrid.rows).toHaveLength(2);
    expect(parsedGrid.rows[0].parent_name).toBe('');
    expect(parsedGrid.rows[1].age).toBe('');

    const importRes = await fetch(`${baseUrl}/api/master/import-csv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ rows: parsedGrid.rows }),
    });
    expect(importRes.status).toBe(200);
    const importBody = (await importRes.json()) as {
      ok: boolean;
      importedFamilies: number;
      importedChildren: number;
      importedLinks: Array<{
        family_id: number;
        child_name: string;
        parent_name: string;
        phone: string;
        access_token: string;
      }>;
    };

    expect(importBody.importedFamilies).toBe(2);
    expect(importBody.importedChildren).toBe(2);
    expect(importBody.importedLinks).toHaveLength(2);

    const [link1, link2] = importBody.importedLinks;
    expect(link1.access_token).toBeTruthy();
    expect(link2.access_token).toBeTruthy();
    expect(link1.access_token).not.toBe(link2.access_token);
    expect(link1.parent_name).toBe('');
    expect(link1.phone).toBe('+7 (922) 555-01-01');
    expect(link2.phone).toBe('');

    // Open LK for second imported student (missing parent_name, phone, birth_date, age, vk, email)
    const lkBeforeRes = await fetch(`${baseUrl}/api/lk/${encodeURIComponent(link2.access_token)}`);
    expect(lkBeforeRes.status).toBe(200);
    const lkBefore = (await lkBeforeRes.json()) as {
      family: { parent_name: string; phone: string; vk_contact: string; email: string };
      children: Array<{ id: number; name: string; age: number | null; birth_date: string }>;
    };
    expect(lkBefore.family.parent_name).toBe('');
    expect(lkBefore.family.phone).toBe('');
    expect(lkBefore.family.vk_contact).toBe('');
    expect(lkBefore.children[0].name).toBe('Милана');
    expect(lkBefore.children[0].age).toBeNull();
    expect(lkBefore.children[0].birth_date).toBe('');

    // Parent fills missing profile details directly in LK
    const updateRes = await fetch(`${baseUrl}/api/lk/${encodeURIComponent(link2.access_token)}/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        parent_name: 'Светлана Кузнецова',
        phone: '79229998877',
        vk_contact: 'https://vk.com/svetlana_k',
        email: 'svetlana@example.com',
        max_contact: '@svetlana_max',
        children: [
          {
            id: lkBefore.children[0].id,
            name: 'Милана',
            birth_date: '2016-03-20',
          },
        ],
      }),
    });
    expect(updateRes.status).toBe(200);

    // Reload LK and verify persisted profile & auto-calculated age
    const lkAfterRes = await fetch(`${baseUrl}/api/lk/${encodeURIComponent(link2.access_token)}`);
    expect(lkAfterRes.status).toBe(200);
    const lkAfter = (await lkAfterRes.json()) as {
      family: { parent_name: string; phone: string; vk_contact: string; email: string; max_contact: string };
      children: Array<{ id: number; name: string; age: number | null; birth_date: string }>;
    };
    expect(lkAfter.family).toMatchObject({
      parent_name: 'Светлана Кузнецова',
      phone: '+7 (922) 999-88-77',
      vk_contact: 'https://vk.com/svetlana_k',
      email: 'svetlana@example.com',
      max_contact: '@svetlana_max',
    });
    expect(lkAfter.children[0].birth_date).toBe('2016-03-20');
    expect(lkAfter.children[0].age).toBeGreaterThanOrEqual(9);
  });
});
