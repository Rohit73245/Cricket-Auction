import { fromBufferPromise } from 'yauzl';
import { SaxesParser } from 'saxes';
import { readSheet as readExcelFile } from 'read-excel-file/node';

import {
  importPreviousSquadSheet,
  type PreviousSquadDraftPlayer,
} from './custom-retention-previous-squad-import.js';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 128;
const MAX_ROWS = 10_001;
const MAX_COLUMNS = 64;

function fail(message: string): never {
  throw new Error(`Invalid previous squad Excel file: ${message}`);
}

function checkCellReference(reference: string) {
  const match = /^([A-Z]{1,3})([1-9][0-9]*)$/.exec(reference);

  if (!match) fail('invalid worksheet cell reference');

  let column = 0;

  for (const letter of match[1]) {
    column = column * 26 + letter.charCodeAt(0) - 64;
  }

  const row = Number(match[2]);

  if (
    !Number.isSafeInteger(row) ||
    row > MAX_ROWS ||
    column > MAX_COLUMNS
  ) {
    fail('worksheet dimensions exceed import limits');
  }
}

function inspectXml(bytes: Buffer): number {
  const xml = new TextDecoder('utf-8', {
    fatal: true,
  }).decode(bytes);

  if (xml.includes('\0')) fail('invalid XML encoding');

  const parser = new SaxesParser({ xmlns: true });

  let worksheet = false;
  let rowCount = 0;
  let cellCount = 0;

  parser.on('doctype', () => fail('XML document types are prohibited'));

  parser.on('error', error => {
    throw error;
  });

  parser.on('opentag', tag => {
    const attributes = Object.values(tag.attributes);

    function attr(name: string): string | undefined {
      return attributes.find(
        item => item.local === name && !item.uri,
      )?.value;
    }

    if (tag.local === 'worksheet') {
      worksheet = true;
    }

    if (tag.local === 'Relationship') {
      if (
        attr('TargetMode')?.toLowerCase() === 'external' &&
        !attr('Type')?.endsWith('/hyperlink')
      ) {
        fail('external workbook relationships are prohibited');
      }
    }

    if (
      tag.local === 'Override' &&
      /macroenabled|vbaproject/i.test(attr('ContentType') ?? '')
    ) {
      fail('macro-enabled workbooks are prohibited');
    }

    if (!worksheet) return;

    if (tag.local === 'f' || tag.local === 'formula') {
      fail('formula cells are prohibited');
    }

    if (tag.local === 'dimension') {
      const reference = attr('ref');

      if (reference) {
        const parts = reference.split(':');

        if (parts.length > 2) fail('invalid worksheet dimensions');

        for (const part of parts) {
          checkCellReference(part);
        }
      }
    }

    if (tag.local === 'row') {
      rowCount++;

      const row = attr('r');

      if (
        rowCount > MAX_ROWS ||
        !row ||
        !/^[1-9][0-9]*$/.test(row) ||
        Number(row) > MAX_ROWS
      ) {
        fail('worksheet row limit exceeded');
      }
    }

    if (tag.local === 'c') {
      cellCount++;

      if (cellCount > MAX_ROWS * MAX_COLUMNS) {
        fail('worksheet cell limit exceeded');
      }

      const reference = attr('r');

      if (!reference) fail('missing worksheet cell reference');

      checkCellReference(reference);
    }
  });

  parser.write(xml).close();

  return worksheet ? 1 : 0;
}

async function inspectArchive(bytes: Buffer): Promise<void> {
  const archive = await fromBufferPromise(bytes, {
    lazyEntries: true,
    validateEntrySizes: true,
    strictFileNames: true,
  });

  const names = new Set<string>();

  let expanded = 0;
  let worksheets = 0;

  try {
    if (archive.entryCount > MAX_ENTRIES) {
      fail('too many archive entries');
    }

    for await (const entry of archive.eachEntry()) {
      const name = entry.fileName;
      const key = name.toLowerCase();

      if (names.has(key)) {
        fail('duplicate archive entry');
      }

      names.add(key);

      if (
        name.startsWith('/') ||
        name.includes('\\') ||
        name.split('/').includes('..')
      ) {
        fail('unsafe archive entry');
      }

      if (
        /^xl\/(?:externalLinks|embeddings|activeX)\//i.test(name) ||
        /vbaproject\.bin$/i.test(name)
      ) {
        fail('unsupported active workbook content');
      }

      if (
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0 ||
        entry.uncompressedSize > MAX_ENTRY_BYTES ||
        expanded + entry.uncompressedSize > MAX_EXPANDED_BYTES
      ) {
        fail('expanded archive size exceeds import limits');
      }

      if (
        (entry.generalPurposeBitFlag & 1) !== 0 ||
        ![0, 8].includes(entry.compressionMethod)
      ) {
        fail('unsupported archive compression or encryption');
      }

      if (name.endsWith('/')) {
        if (entry.uncompressedSize !== 0) {
          fail('invalid archive directory');
        }

        continue;
      }

      const xml = /\.(xml|rels)$/i.test(name);

      const chunks: Buffer[] = [];
      let received = 0;

      const stream = await archive.openReadStreamPromise(entry);

      try {
        for await (const chunk of stream) {
          const buffer = Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk);

          received += buffer.length;
          expanded += buffer.length;

          if (
            received > entry.uncompressedSize ||
            received > MAX_ENTRY_BYTES ||
            expanded > MAX_EXPANDED_BYTES
          ) {
            fail('expanded archive size exceeds import limits');
          }

          if (xml) chunks.push(buffer);
        }
      } finally {
        stream.destroy();
      }

      if (received !== entry.uncompressedSize) {
        fail('archive size mismatch');
      }

      if (xml) {
        worksheets += inspectXml(Buffer.concat(chunks, received));

        if (worksheets > 1) {
          fail('single worksheet required');
        }
      }
    }

    if (
      worksheets !== 1 ||
      !names.has('[content_types].xml') ||
      !names.has('xl/workbook.xml')
    ) {
      fail('single worksheet workbook required');
    }
  } finally {
    archive.close();
  }
}

export async function importPreviousSquadExcel(
  input: unknown,
): Promise<readonly PreviousSquadDraftPlayer[]> {
  if (
    !Buffer.isBuffer(input) ||
    input.length < 4 ||
    input.length > MAX_FILE_BYTES
  ) {
    fail('invalid file size or content');
  }

  const bytes = Buffer.from(input);

  if (bytes.readUInt32LE(0) !== 0x04034b50) {
    fail('XLSX archive required');
  }

  await inspectArchive(bytes);

  const rows = await readExcelFile(bytes);

  return importPreviousSquadSheet(rows);
}
