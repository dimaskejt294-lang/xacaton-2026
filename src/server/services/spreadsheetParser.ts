import zlib from 'node:zlib';
import { excelSerialToIsoDate, parseDelimitedTextToGrid } from '../../utils/moyklassParser.ts';

const MAX_UNCOMPRESSED_ENTRY_BYTES = 25 * 1024 * 1024; // 25 MB per-entry ZIP-bomb protection
const MAX_TOTAL_UNCOMPRESSED_BYTES = 40 * 1024 * 1024; // 40 MB cumulative ZIP-bomb protection
const MAX_ROWS = 5000;

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function isBuiltInExcelDateFmt(numFmtId: number): boolean {
  return (numFmtId >= 14 && numFmtId <= 22) || (numFmtId >= 45 && numFmtId <= 47);
}

function isCustomExcelDateFmt(formatCode: string): boolean {
  // Strip quoted literal strings and bracketed locale/color tokens
  const stripped = formatCode
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .toLowerCase();
  return /[dy]/.test(stripped) && /[mdy]/.test(stripped) && !/^[#0.,%\s+-]+$/.test(stripped);
}

function formatIsoToDmy(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${m[3]}.${m[2]}.${m[1]}`;
}

function formatNumericExcelCell(value: number, isDateStyle: boolean, date1904: boolean): string {
  if (!Number.isFinite(value)) return '';
  if (isDateStyle && value >= 1 && value <= 80000) {
    const iso = excelSerialToIsoDate(value, date1904);
    if (iso) return formatIsoToDmy(iso);
  }
  if (Number.isInteger(value)) {
    // Avoid scientific notation for 11-digit Russian phone numbers like 79221234567
    return value.toFixed(0);
  }
  // If close to integer (floating point noise in Excel), round cleanly
  if (Math.abs(value - Math.round(value)) < 1e-9 && Math.abs(value) >= 1e9) {
    return Math.round(value).toFixed(0);
  }
  return String(value);
}

/* =========================================================================
 * 1. Minimal, strict ZIP reader for .xlsx (OOXML)
 * ========================================================================= */

function extractZipEntries(buf: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end (max 65557 bytes)
  const searchStart = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= searchStart; i -= 1) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Некорректный формат файла .xlsx (не найден ZIP-каталог)');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  if (cdOffset + cdSize > buf.length || totalEntries > 2000) {
    throw new Error('Повреждённый или слишком большой архив .xlsx');
  }

  let offset = cdOffset;
  let cumulativeBytes = 0;
  for (let i = 0; i < totalEntries && offset + 46 <= cdOffset + cdSize; i += 1) {
    if (
      buf[offset] !== 0x50 ||
      buf[offset + 1] !== 0x4b ||
      buf[offset + 2] !== 0x01 ||
      buf[offset + 3] !== 0x02
    ) {
      break;
    }

    const compressionMethod = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);

    const fileName = buf
      .subarray(offset + 46, offset + 46 + nameLen)
      .toString('utf8')
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    offset += 46 + nameLen + extraLen + commentLen;

    // Only extract XML/rels files we actually need
    if (!fileName.endsWith('.xml') && !fileName.endsWith('.rels')) {
      continue;
    }
    if (
      uncompressedSize > MAX_UNCOMPRESSED_ENTRY_BYTES ||
      cumulativeBytes + uncompressedSize > MAX_TOTAL_UNCOMPRESSED_BYTES
    ) {
      throw new Error('Файл .xlsx превышает допустимый размер распаковки');
    }
    if (localHeaderOffset + 30 > buf.length) continue;
    if (
      buf[localHeaderOffset] !== 0x50 ||
      buf[localHeaderOffset + 1] !== 0x4b ||
      buf[localHeaderOffset + 2] !== 0x03 ||
      buf[localHeaderOffset + 3] !== 0x04
    ) {
      continue;
    }

    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) continue;

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let outputBuf: Buffer | null = null;
    if (compressionMethod === 0) {
      outputBuf = compressedSlice;
    } else if (compressionMethod === 8) {
      outputBuf = zlib.inflateRawSync(compressedSlice, {
        maxOutputLength: MAX_UNCOMPRESSED_ENTRY_BYTES,
      });
    }
    if (outputBuf) {
      cumulativeBytes += outputBuf.length;
      if (cumulativeBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
        throw new Error('Файл .xlsx превышает допустимый размер распаковки');
      }
      entries.set(fileName, outputBuf);
    }
  }

  return entries;
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRegex = /<(?:[a-zA-Z0-9_-]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?si>/g;
  let siMatch: RegExpExecArray | null;
  while ((siMatch = siRegex.exec(xml)) !== null) {
    const inner = siMatch[1];
    const withoutPhonetic = inner.replace(
      /<(?:[a-zA-Z0-9_-]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[a-zA-Z0-9_-]+:)?rPh>/g,
      ''
    );
    const tRegex = /<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>)/g;
    let combined = '';
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(withoutPhonetic)) !== null) {
      if (tMatch[1] !== undefined) {
        combined += decodeXmlEntities(tMatch[1]);
      }
    }
    strings.push(combined);
  }
  return strings;
}

function parseDateStyleIndicesFromStylesXml(xml: string): Set<number> {
  const customDateFmtIds = new Set<number>();
  const numFmtRegex = /<(?:[a-zA-Z0-9_-]+:)?numFmt\b[^>]*>/g;
  let m: RegExpExecArray | null;
  while ((m = numFmtRegex.exec(xml)) !== null) {
    const tag = m[0];
    const idMatch = tag.match(/\bnumFmtId="(\d+)"/);
    const codeMatch = tag.match(/\bformatCode="([^"]*)"/);
    if (idMatch && codeMatch) {
      const fmtId = Number(idMatch[1]);
      const fmtCode = decodeXmlEntities(codeMatch[1]);
      if (isCustomExcelDateFmt(fmtCode)) {
        customDateFmtIds.add(fmtId);
      }
    }
  }

  const dateStyleIndices = new Set<number>();
  const cellXfsMatch = xml.match(
    /<(?:[a-zA-Z0-9_-]+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?cellXfs>/
  );
  if (cellXfsMatch) {
    const xfRegex = /<(?:[a-zA-Z0-9_-]+:)?xf\b[^>]*>/g;
    let xfIdx = 0;
    let xfMatch: RegExpExecArray | null;
    while ((xfMatch = xfRegex.exec(cellXfsMatch[1])) !== null) {
      const idMatch = xfMatch[0].match(/\bnumFmtId="(\d+)"/);
      if (idMatch) {
        const fmtId = Number(idMatch[1]);
        if (isBuiltInExcelDateFmt(fmtId) || customDateFmtIds.has(fmtId)) {
          dateStyleIndices.add(xfIdx);
        }
      }
      xfIdx += 1;
    }
  }
  return dateStyleIndices;
}

function findEntryCaseInsensitive(entries: Map<string, Buffer>, targetPath: string): { key: string; buf: Buffer } | null {
  const direct = entries.get(targetPath);
  if (direct) return { key: targetPath, buf: direct };
  const lower = targetPath.toLowerCase();
  for (const [k, v] of entries.entries()) {
    if (k.toLowerCase() === lower) {
      return { key: k, buf: v };
    }
  }
  return null;
}

function resolveFirstSheetPath(entries: Map<string, Buffer>): { sheetPath: string; date1904: boolean } {
  let date1904 = false;
  const workbookEntry = findEntryCaseInsensitive(entries, 'xl/workbook.xml');
  const relsEntry = findEntryCaseInsensitive(entries, 'xl/_rels/workbook.xml.rels');

  if (workbookEntry) {
    const wbXml = workbookEntry.buf.toString('utf8');
    if (/\bdate1904="(?:1|true)"/i.test(wbXml)) {
      date1904 = true;
    }

    const sheets: Array<{ name: string; rId: string }> = [];
    const sheetRegex = /<(?:[a-zA-Z0-9_-]+:)?sheet\b[^>]*>/g;
    let sM: RegExpExecArray | null;
    while ((sM = sheetRegex.exec(wbXml)) !== null) {
      const tag = sM[0];
      const nameM = tag.match(/\bname="([^"]*)"/);
      const rIdM = tag.match(/\b(?:[a-zA-Z0-9_-]+:)?id="([^"]+)"/);
      if (rIdM?.[1]) {
        sheets.push({ name: decodeXmlEntities(nameM?.[1] ?? '').trim(), rId: rIdM[1] });
      }
    }

    // Prefer "Страница 1" (standard MoyKlass export sheet) if present, else first sheet
    const chosenSheet =
      sheets.find((s) => s.name.toLowerCase() === 'страница 1') ?? sheets[0];

    if (chosenSheet && relsEntry) {
      const relsXml = relsEntry.buf.toString('utf8');
      const relRegex = /<(?:[a-zA-Z0-9_-]+:)?Relationship\b[^>]*>/g;
      let relM: RegExpExecArray | null;
      while ((relM = relRegex.exec(relsXml)) !== null) {
        const tag = relM[0];
        const idM = tag.match(/\bId="([^"]+)"/);
        const targetM = tag.match(/\bTarget="([^"]+)"/);
        if (idM?.[1] === chosenSheet.rId && targetM?.[1]) {
          let target = targetM[1].replace(/\\/g, '/').replace(/^\/+/, '').replace(/^(?:\.\.\/)+/, '');
          if (!target.toLowerCase().startsWith('xl/')) {
            target = `xl/${target}`;
          }
          const found = findEntryCaseInsensitive(entries, target);
          if (found) {
            return { sheetPath: found.key, date1904 };
          }
        }
      }
    }
  }

  const sheet1 = findEntryCaseInsensitive(entries, 'xl/worksheets/sheet1.xml');
  if (sheet1) {
    return { sheetPath: sheet1.key, date1904 };
  }
  for (const key of entries.keys()) {
    if (key.toLowerCase().startsWith('xl/worksheets/sheet') && key.toLowerCase().endsWith('.xml')) {
      return { sheetPath: key, date1904 };
    }
  }
  throw new Error('В файле .xlsx не найден ни один лист с данными');
}

export function parseXlsxBufferToGrid(buf: Buffer): string[][] {
  const entries = extractZipEntries(buf);
  const sharedStringsEntry = findEntryCaseInsensitive(entries, 'xl/sharedStrings.xml');
  const sharedStrings = sharedStringsEntry
    ? parseSharedStringsXml(sharedStringsEntry.buf.toString('utf8'))
    : [];
  const stylesEntry = findEntryCaseInsensitive(entries, 'xl/styles.xml');
  const dateStyleIndices = stylesEntry
    ? parseDateStyleIndicesFromStylesXml(stylesEntry.buf.toString('utf8'))
    : new Set<number>();
  const { sheetPath, date1904 } = resolveFirstSheetPath(entries);
  const sheetXml = entries.get(sheetPath)!.toString('utf8');

  const grid: string[][] = [];
  const rowRegex = /<(?:[a-zA-Z0-9_-]+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?row>)/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null && grid.length < MAX_ROWS) {
    const rowContent = rowMatch[1];
    if (!rowContent) continue;

    const rowCells: string[] = [];
    const cellRegex = /<(?:[a-zA-Z0-9_-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?c>)/g;
    let cellMatch: RegExpExecArray | null;
    let autoColIdx = 0;

    while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] ?? '';

      const refMatch = attrs.match(/\br="([A-Za-z]+)\d+"/);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : autoColIdx;
      autoColIdx = colIdx + 1;
      if (colIdx < 0 || colIdx > 300) continue;

      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const styleMatch = attrs.match(/\bs="(\d+)"/);
      const cellType = typeMatch ? typeMatch[1] : 'n';
      const styleIdx = styleMatch ? Number(styleMatch[1]) : -1;

      let value = '';
      if (cellType === 'inlineStr') {
        const tRegex = /<(?:[a-zA-Z0-9_-]+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?t>)/g;
        let tM: RegExpExecArray | null;
        while ((tM = tRegex.exec(inner)) !== null) {
          if (tM[1] !== undefined) {
            value += decodeXmlEntities(tM[1]);
          }
        }
      } else {
        const vMatch = inner.match(/<(?:[a-zA-Z0-9_-]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : '';
        if (cellType === 's') {
          const sIdx = Number(rawV);
          value =
            Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length
              ? sharedStrings[sIdx]
              : '';
        } else if (cellType === 'str' || cellType === 'e') {
          value = rawV;
        } else if (cellType === 'b') {
          value = rawV === '1' ? 'Да' : 'Нет';
        } else if (rawV !== '') {
          const numVal = Number(rawV);
          if (Number.isFinite(numVal)) {
            value = formatNumericExcelCell(numVal, dateStyleIndices.has(styleIdx), date1904);
          } else {
            value = rawV;
          }
        }
      }

      while (rowCells.length <= colIdx) {
        rowCells.push('');
      }
      rowCells[colIdx] = value.trim();
    }

    if (rowCells.some((c) => c.length > 0)) {
      grid.push(rowCells);
    }
  }

  return grid;
}

/* =========================================================================
 * 2. Legacy .xls reader: BIFF8 (OLE2 Compound Binary) + XML / HTML fallback
 * ========================================================================= */

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

function readOle2WorkbookStream(buf: Buffer): Buffer {
  if (buf.length < 512) {
    throw new Error('Файл .xls повреждён (слишком маленький размер)');
  }
  const sectorShift = buf.readUInt16LE(30);
  const miniSectorShift = buf.readUInt16LE(32);
  const sectorSize = 1 << sectorShift; // typically 512 or 4096
  const miniSectorSize = 1 << miniSectorShift; // typically 64
  if (sectorSize !== 512 && sectorSize !== 4096) {
    throw new Error('Неподдерживаемый размер сектора OLE2 в файле .xls');
  }

  const firstDirSector = buf.readUInt32LE(48);
  const miniStreamCutoff = buf.readUInt32LE(56);
  const firstMiniFatSector = buf.readUInt32LE(60);
  const firstDifatSector = buf.readUInt32LE(68);
  const numDifatSectors = buf.readUInt32LE(72);

  const sectorOffset = (secId: number) => (secId + 1) * sectorSize;

  // Build DIFAT (list of FAT sector IDs)
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const s = buf.readUInt32LE(76 + i * 4);
    if (s < 0xfffffffc) fatSectors.push(s);
  }
  let difatSec = firstDifatSector;
  let difatGuard = 0;
  while (difatSec < 0xfffffffc && difatGuard < numDifatSectors + 4 && difatGuard < 256) {
    const off = sectorOffset(difatSec);
    if (off + sectorSize > buf.length) break;
    const count = sectorSize / 4 - 1;
    for (let i = 0; i < count; i += 1) {
      const s = buf.readUInt32LE(off + i * 4);
      if (s < 0xfffffffc) fatSectors.push(s);
    }
    difatSec = buf.readUInt32LE(off + count * 4);
    difatGuard += 1;
  }

  // Build FAT table
  const fat: number[] = [];
  for (const fsId of fatSectors) {
    const off = sectorOffset(fsId);
    if (off + sectorSize > buf.length) continue;
    for (let i = 0; i < sectorSize; i += 4) {
      fat.push(buf.readUInt32LE(off + i));
    }
  }

  const readChain = (startSector: number, maxBytes?: number): Buffer => {
    const chunks: Buffer[] = [];
    let sec = startSector;
    let total = 0;
    const visited = new Set<number>();
    while (sec < 0xfffffffc && !visited.has(sec) && total < MAX_UNCOMPRESSED_ENTRY_BYTES) {
      visited.add(sec);
      const off = sectorOffset(sec);
      if (off + sectorSize > buf.length) break;
      chunks.push(buf.subarray(off, off + sectorSize));
      total += sectorSize;
      sec = sec < fat.length ? fat[sec] : 0xfffffffe;
    }
    const full = Buffer.concat(chunks);
    return maxBytes !== undefined && maxBytes < full.length ? full.subarray(0, maxBytes) : full;
  };

  // Read Directory Stream
  const dirStream = readChain(firstDirSector);
  let rootStartSector = 0xfffffffe;
  let rootSize = 0;
  let wbEntry: { startSector: number; size: number } | null = null;

  for (let off = 0; off + 128 <= dirStream.length; off += 128) {
    const nameLen = dirStream.readUInt16LE(off + 64);
    const entryType = dirStream[off + 66];
    if (entryType === 0 || nameLen < 2 || nameLen > 64) continue;
    const name = dirStream
      .subarray(off, off + nameLen - 2)
      .toString('utf16le')
      .trim();
    const startSec = dirStream.readUInt32LE(off + 116);
    const size = dirStream.readUInt32LE(off + 120);

    if (entryType === 5) {
      rootStartSector = startSec;
      rootSize = size;
    } else if (entryType === 2 && /^(workbook|book)$/i.test(name)) {
      wbEntry = { startSector: startSec, size };
    }
  }

  if (!wbEntry) {
    throw new Error('В файле .xls не найден поток Workbook');
  }

  if (wbEntry.size >= miniStreamCutoff || rootStartSector >= 0xfffffffc) {
    return readChain(wbEntry.startSector, wbEntry.size);
  }

  // Read from MiniStream via MiniFAT
  const miniStream = readChain(rootStartSector, rootSize);
  const miniFatBuf = readChain(firstMiniFatSector);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatBuf.length; i += 4) {
    miniFat.push(miniFatBuf.readUInt32LE(i));
  }
  const miniChunks: Buffer[] = [];
  let mSec = wbEntry.startSector;
  const visitedMini = new Set<number>();
  while (mSec < 0xfffffffc && !visitedMini.has(mSec)) {
    visitedMini.add(mSec);
    const off = mSec * miniSectorSize;
    if (off + miniSectorSize > miniStream.length) break;
    miniChunks.push(miniStream.subarray(off, off + miniSectorSize));
    mSec = mSec < miniFat.length ? miniFat[mSec] : 0xfffffffe;
  }
  return Buffer.concat(miniChunks).subarray(0, wbEntry.size);
}

function decodeRkValue(rk: number): number {
  const isDiv100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2;
  } else {
    const ieee = Buffer.alloc(8);
    ieee.writeUInt32LE(0, 0);
    ieee.writeUInt32LE(rk & 0xfffffffc, 4);
    val = ieee.readDoubleLE(0);
  }
  return isDiv100 ? val / 100 : val;
}

function parseBiff8Sst(chunks: Buffer[]): string[] {
  if (chunks.length === 0 || chunks[0].length < 8) return [];
  const uniqueCount = chunks[0].readUInt32LE(4);
  const strings: string[] = [];

  let chunkIdx = 0;
  let pos = 8;

  const ensureByte = (): boolean => {
    while (chunkIdx < chunks.length && pos >= chunks[chunkIdx].length) {
      chunkIdx += 1;
      pos = 0;
    }
    return chunkIdx < chunks.length;
  };

  const readUInt8 = (): number => {
    if (!ensureByte()) return 0;
    const v = chunks[chunkIdx][pos];
    pos += 1;
    return v;
  };

  const readUInt16 = (): number => {
    const lo = readUInt8();
    const hi = readUInt8();
    return lo | (hi << 8);
  };

  const readUInt32 = (): number => {
    const b0 = readUInt8();
    const b1 = readUInt8();
    const b2 = readUInt8();
    const b3 = readUInt8();
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  };

  const skipBytes = (count: number) => {
    let rem = count;
    while (rem > 0 && ensureByte()) {
      const avail = chunks[chunkIdx].length - pos;
      const step = Math.min(rem, avail);
      pos += step;
      rem -= step;
    }
  };

  for (let s = 0; s < uniqueCount && s < 200_000 && ensureByte(); s += 1) {
    const charCount = readUInt16();
    const flags = readUInt8();
    let isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;
    const richRuns = hasRich ? readUInt16() : 0;
    const extSize = hasExt ? readUInt32() : 0;

    let charsRemaining = charCount;
    let out = '';
    while (charsRemaining > 0 && chunkIdx < chunks.length) {
      if (pos >= chunks[chunkIdx].length) {
        chunkIdx += 1;
        pos = 0;
        if (chunkIdx >= chunks.length) break;
        // Every CONTINUE record inside string data starts with a 1-byte compression flag
        const contFlag = chunks[chunkIdx][pos];
        pos += 1;
        isUtf16 = (contFlag & 0x01) !== 0;
      }
      const bytesPerChar = isUtf16 ? 2 : 1;
      const availChars = Math.floor((chunks[chunkIdx].length - pos) / bytesPerChar);
      if (availChars <= 0) {
        chunkIdx += 1;
        pos = 0;
        continue;
      }
      const take = Math.min(charsRemaining, availChars);
      const slice = chunks[chunkIdx].subarray(pos, pos + take * bytesPerChar);
      out += isUtf16 ? slice.toString('utf16le') : slice.toString('latin1');
      pos += take * bytesPerChar;
      charsRemaining -= take;
    }

    if (richRuns > 0) skipBytes(richRuns * 4);
    if (extSize > 0) skipBytes(extSize);
    strings.push(out);
  }

  return strings;
}

function readBiff8UnicodeString(data: Buffer, offset: number): string {
  if (offset + 3 > data.length) return '';
  const charCount = data.readUInt16LE(offset);
  const flags = data[offset + 2];
  const isUtf16 = (flags & 0x01) !== 0;
  const hasExt = (flags & 0x04) !== 0;
  const hasRich = (flags & 0x08) !== 0;
  let pos = offset + 3;
  if (hasRich) pos += 2;
  if (hasExt) pos += 4;
  const byteLen = charCount * (isUtf16 ? 2 : 1);
  if (pos + byteLen > data.length) return '';
  const slice = data.subarray(pos, pos + byteLen);
  return isUtf16 ? slice.toString('utf16le') : slice.toString('latin1');
}

function parseBiff8WorkbookToGrid(wb: Buffer): string[][] {
  let date1904 = false;
  const customDateFmtIds = new Set<number>();
  const xfDateFlags: boolean[] = [];
  let sst: string[] = [];

  // Map row -> col -> string (for first worksheet only)
  const cells = new Map<number, Map<number, string>>();
  let sheetDepth = 0;
  let sheetsSeen = 0;
  let inFirstSheet = false;
  let lastFormulaPos: { row: number; col: number } | null = null;

  const setCell = (row: number, col: number, val: string) => {
    if (row < 0 || row >= MAX_ROWS || col < 0 || col > 200) return;
    let rMap = cells.get(row);
    if (!rMap) {
      rMap = new Map<number, string>();
      cells.set(row, rMap);
    }
    rMap.set(col, val.trim());
  };

  let off = 0;
  while (off + 4 <= wb.length) {
    const recId = wb.readUInt16LE(off);
    const recLen = wb.readUInt16LE(off + 2);
    off += 4;
    if (off + recLen > wb.length) break;
    const data = wb.subarray(off, off + recLen);
    off += recLen;

    if (recId === 0x0809 && data.length >= 4) {
      // BOF
      const substreamType = data.readUInt16LE(2);
      sheetDepth += 1;
      if (substreamType === 0x0010) {
        sheetsSeen += 1;
        inFirstSheet = sheetsSeen === 1;
      }
      continue;
    }
    if (recId === 0x000a) {
      // EOF
      if (inFirstSheet) {
        inFirstSheet = false;
      }
      sheetDepth = Math.max(0, sheetDepth - 1);
      continue;
    }

    // Global workbook records
    if (sheetsSeen === 0) {
      if (recId === 0x0022 && data.length >= 2) {
        date1904 = data.readUInt16LE(0) === 1;
      } else if (recId === 0x041e && data.length >= 5) {
        // FORMAT
        const fmtId = data.readUInt16LE(0);
        const fmtStr = readBiff8UnicodeString(data, 2);
        if (isCustomExcelDateFmt(fmtStr)) {
          customDateFmtIds.add(fmtId);
        }
      } else if (recId === 0x00e0 && data.length >= 4) {
        // XF
        const fmtId = data.readUInt16LE(2);
        xfDateFlags.push(isBuiltInExcelDateFmt(fmtId) || customDateFmtIds.has(fmtId));
      } else if (recId === 0x00fc) {
        // SST (+ contiguous CONTINUE 0x003c records)
        const chunks: Buffer[] = [data];
        while (off + 4 <= wb.length && wb.readUInt16LE(off) === 0x003c) {
          const cLen = wb.readUInt16LE(off + 2);
          off += 4;
          if (off + cLen > wb.length) break;
          chunks.push(wb.subarray(off, off + cLen));
          off += cLen;
        }
        sst = parseBiff8Sst(chunks);
      }
      continue;
    }

    if (!inFirstSheet) continue;

    // Worksheet cell records
    if (recId === 0x00fd && data.length >= 10) {
      // LABELSST
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const sstIdx = data.readUInt32LE(6);
      if (sstIdx < sst.length) {
        setCell(row, col, sst[sstIdx]);
      }
    } else if (recId === 0x0204 && data.length >= 8) {
      // LABEL
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      setCell(row, col, readBiff8UnicodeString(data, 6));
    } else if (recId === 0x0203 && data.length >= 14) {
      // NUMBER
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const xf = data.readUInt16LE(4);
      const val = data.readDoubleLE(6);
      setCell(row, col, formatNumericExcelCell(val, Boolean(xfDateFlags[xf]), date1904));
    } else if (recId === 0x027e && data.length >= 10) {
      // RK
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const xf = data.readUInt16LE(4);
      const val = decodeRkValue(data.readInt32LE(6));
      setCell(row, col, formatNumericExcelCell(val, Boolean(xfDateFlags[xf]), date1904));
    } else if (recId === 0x00bd && data.length >= 10) {
      // MULRK
      const row = data.readUInt16LE(0);
      const firstCol = data.readUInt16LE(2);
      const lastCol = data.readUInt16LE(data.length - 2);
      let p = 4;
      for (let col = firstCol; col <= lastCol && p + 6 <= data.length - 2; col += 1) {
        const xf = data.readUInt16LE(p);
        const val = decodeRkValue(data.readInt32LE(p + 2));
        setCell(row, col, formatNumericExcelCell(val, Boolean(xfDateFlags[xf]), date1904));
        p += 6;
      }
    } else if (recId === 0x0006 && data.length >= 14) {
      // FORMULA
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const xf = data.readUInt16LE(4);
      const isSpecial = data[12] === 0xff && data[13] === 0xff;
      if (!isSpecial) {
        const val = data.readDoubleLE(6);
        setCell(row, col, formatNumericExcelCell(val, Boolean(xfDateFlags[xf]), date1904));
        lastFormulaPos = null;
      } else if (data[6] === 0) {
        // String result follows in STRING (0x0207) record
        lastFormulaPos = { row, col };
      } else {
        lastFormulaPos = null;
      }
    } else if (recId === 0x0207 && lastFormulaPos) {
      // STRING result of previous FORMULA
      setCell(lastFormulaPos.row, lastFormulaPos.col, readBiff8UnicodeString(data, 0));
      lastFormulaPos = null;
    } else {
      lastFormulaPos = null;
    }
  }

  const sortedRowIndices = Array.from(cells.keys()).sort((a, b) => a - b);
  const grid: string[][] = [];
  for (const rIdx of sortedRowIndices) {
    const rMap = cells.get(rIdx)!;
    const maxCol = Math.max(...Array.from(rMap.keys()));
    const rowArr = new Array<string>(maxCol + 1).fill('');
    for (const [cIdx, val] of rMap.entries()) {
      rowArr[cIdx] = val;
    }
    if (rowArr.some((c) => c.length > 0)) {
      grid.push(rowArr);
    }
  }
  return grid;
}

function parseXmlSpreadsheetOrHtmlToGrid(text: string): string[][] {
  const grid: string[][] = [];
  if (/<Row\b/i.test(text) && /<Cell\b/i.test(text)) {
    // SpreadsheetML 2003 XML
    const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
    let rM: RegExpExecArray | null;
    while ((rM = rowRegex.exec(text)) !== null && grid.length < MAX_ROWS) {
      const cells: string[] = [];
      const cellRegex = /<Cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Cell>)/gi;
      let cM: RegExpExecArray | null;
      let colIdx = 0;
      while ((cM = cellRegex.exec(rM[1])) !== null) {
        const idxAttr = cM[1].match(/ss:Index="(\d+)"/i);
        if (idxAttr) {
          colIdx = Math.max(0, Number(idxAttr[1]) - 1);
        }
        const dataM = (cM[2] ?? '').match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/i);
        const val = dataM ? decodeXmlEntities(dataM[1]).trim() : '';
        while (cells.length <= colIdx) cells.push('');
        cells[colIdx] = val;
        colIdx += 1;
      }
      if (cells.some((c) => c.length > 0)) grid.push(cells);
    }
    return grid;
  }

  if (/<tr\b/i.test(text) && /<t[dh]\b/i.test(text)) {
    // HTML table exported with .xls extension
    const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let trM: RegExpExecArray | null;
    while ((trM = trRegex.exec(text)) !== null && grid.length < MAX_ROWS) {
      const cells: string[] = [];
      const tdRegex = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let tdM: RegExpExecArray | null;
      while ((tdM = tdRegex.exec(trM[1])) !== null) {
        const plain = decodeXmlEntities(tdM[1].replace(/<[^>]+>/g, ' '))
          .replace(/\s+/g, ' ')
          .trim();
        cells.push(plain);
      }
      if (cells.some((c) => c.length > 0)) grid.push(cells);
    }
    return grid;
  }

  return parseDelimitedTextToGrid(text);
}

function decodeTextBufferAuto(buf: Buffer): string {
  // Check UTF-8 BOM
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString('utf8');
  }
  // Try strict UTF-8; fall back to Windows-1251 (common in Russian Excel CSV exports)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1251').decode(buf);
  }
}

/**
 * Parses an uploaded spreadsheet buffer (.xlsx, .xls, .csv, .tsv, .txt) into a 2D string grid.
 */
export function parseSpreadsheetBufferToGrid(buf: Buffer, ext: string): string[][] {
  if (buf.length === 0) {
    throw new Error('Загруженный файл пуст');
  }

  const lowerExt = ext.toLowerCase();
  const isZipMagic =
    buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05);
  const isOle2Magic = buf.length >= 8 && buf.subarray(0, 8).equals(OLE2_MAGIC);

  if (lowerExt === '.xlsx' || isZipMagic) {
    return parseXlsxBufferToGrid(buf);
  }

  if (lowerExt === '.xls') {
    if (isOle2Magic) {
      const wbStream = readOle2WorkbookStream(buf);
      return parseBiff8WorkbookToGrid(wbStream);
    }
    // Many CRMs export XML Spreadsheet 2003 or HTML tables with a .xls extension
    const decoded = decodeTextBufferAuto(buf);
    return parseXmlSpreadsheetOrHtmlToGrid(decoded);
  }

  // .csv / .tsv / .txt
  const text = decodeTextBufferAuto(buf);
  return parseDelimitedTextToGrid(text);
}
