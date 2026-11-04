import MsgReader, { type FieldsData } from '@kenjiuno/msgreader';
import { Reader } from '@kenjiuno/msgreader/lib/Reader';
import { decompressRTF } from '@kenjiuno/decompressrtf';
import { deEncapsulateSync } from 'rtf-stream-parser';
import { Buffer } from 'buffer';
import iconv from 'iconv-lite';
import type { MessagePreview } from './msgTypes';

const MAX_FILE = 32 * 1024 * 1024;
const MAX_BODY = 512 * 1024;
const MAX_RTF = 2 * 1024 * 1024;
const clean = (value?: string) => (value || '').replace(/\0/g, '').slice(0, 4096).trim();
const address = (name?: string, email?: string) => {
  const n = clean(name), e = clean(email);
  return n && e && n !== e ? `${n} <${e}>` : n || e;
};

// Inspect stream lengths before MsgReader allocates buffers from untrusted directory entries.
// Reader.parse only walks allocation tables/directories; it does not read property contents.
function preflight(buffer: ArrayBuffer): Reader {
  if (buffer.byteLength < 512 || buffer.byteLength > MAX_FILE) throw new Error('MSG preview supports files up to 32 MB.');
  const header = new DataView(buffer);
  const shift = header.getUint16(30, true);
  if (![9, 12].includes(shift) || header.getUint16(32, true) !== 6) throw new Error('Invalid MSG storage header.');
  const sectors = Math.floor(buffer.byteLength / (2 ** shift)) - 1;
  for (const offset of [44, 64, 72]) {
    if (header.getUint32(offset, true) > sectors) throw new Error('Invalid MSG allocation table.');
  }
  const reader = new Reader(buffer);
  if (!reader.isMSGFile()) throw new Error('This file is not an Outlook MSG message.');
  reader.parse();
  const root = reader.rootFolder();
  if (!root.fileNames().some(name => name.startsWith('__substg1.0_') || name === '__properties_version1.0')) {
    throw new Error('This file does not contain Outlook message properties.');
  }
  const pending = [{ folder: root, depth: 0 }];
  const visited = new Set<number>();
  let total = 0, entries = 0;
  while (pending.length) {
    const { folder, depth } = pending.pop()!;
    if (visited.has(folder.dataId) || depth > 32) throw new Error('Invalid or excessively nested MSG storage.');
    visited.add(folder.dataId);
    const files = folder.fileNameSets();
    entries += files.length + 1;
    if (entries > 10000) throw new Error('Message has too many properties to preview.');
    for (const file of files) {
      if (file.length < 0 || file.length > buffer.byteLength) throw new Error('Invalid MSG stream size.');
      total += file.length;
      if (total > MAX_FILE * 2) throw new Error('Message exceeds the preview memory budget.');
    }
    pending.push(...folder.subFolders().map(folder => ({ folder, depth: depth + 1 })));
  }
  return reader;
}

function encoding(codepage?: number): string {
  const name = codepage === 65001 ? 'utf8' : codepage === 1200 ? 'utf16le' : `cp${codepage || 1252}`;
  return iconv.encodingExists(name) ? name : 'cp1252';
}

function richText(bytes: Uint8Array): { text: string; mode: 'html' | 'text' } {
  if (bytes.length < 16 || bytes.length > 256 * 1024) throw new Error('RTF preview limit');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(0, true) + 4;
  const rawLength = view.getUint32(4, true);
  const magic = view.getUint32(8, true);
  if (length < 16 || length > bytes.length || rawLength > MAX_RTF || ![0x75465a4c, 0x414c454d].includes(magic)) {
    throw new Error('Invalid compressed RTF');
  }
  const expanded = magic === 0x414c454d
    ? bytes.slice(16, length)
    : Uint8Array.from(decompressRTF(Array.from(bytes.subarray(0, length))));
  if (expanded.length > MAX_RTF || expanded.length !== rawLength) throw new Error('Invalid expanded RTF length');
  let rtf = Buffer.from(expanded).toString('latin1');
  if (!/^\{\\rtf\d/.test(rtf)) throw new Error('Invalid RTF body');
  // Ordinary RTF uses the parser's text mode; encapsulated HTML retains its own mode.
  if (!/\\from(?:html|text)(?:\d+)?\b/.test(rtf.slice(0, 256))) rtf = rtf.replace(/^(\{\\rtf\d+)/, '$1\\fromtext');
  const result = deEncapsulateSync(Buffer.from(rtf, 'latin1'), {
    outputMode: 'string', maxTokenSize: MAX_RTF, decode: (data, enc) => iconv.decode(data, enc), warn: () => {},
  });
  return { text: String(result.text), mode: result.mode };
}

export function parseMessage(buffer: ArrayBuffer): MessagePreview {
  const storage = preflight(buffer);
  const root = storage.rootFolder();
  // ANSI messages store their code page in the fixed-size property table.
  const props = root.readFile('__properties_version1.0');
  let codepage = 1252;
  if (props) {
    const view = new DataView(props.buffer, props.byteOffset, props.byteLength);
    for (let i = 32; i + 16 <= props.length; i += 16) {
      if (view.getUint32(i, true) === 0x3ffd0003) codepage = view.getUint32(i + 8, true);
    }
  }
  const reader = new MsgReader(buffer);
  reader.parserConfig = { ansiEncoding: encoding(codepage) };
  const data = reader.getFileData();
  if (data.error || data.dataType !== 'msg') throw new Error('This MSG message could not be read.');
  const notices: string[] = [];
  let body = data.bodyHtml || '', html = !!body;
  if (!body && data.html?.length) {
    // HTML often declares its charset even when the MAPI code page is absent.
    const prefix = Buffer.from(data.html.subarray(0, 2048)).toString('latin1');
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(prefix)?.[1];
    body = iconv.decode(Buffer.from(data.html), charset && iconv.encodingExists(charset) ? charset : encoding(data.internetCodepage || data.messageCodepage));
    html = true;
  }
  if (!body && data.body?.trim()) body = data.body;
  if (!body && data.compressedRtf?.length) {
    try {
      const result = richText(data.compressedRtf);
      body = result.text; html = result.mode === 'html';
    } catch { notices.push('The rich-text body could not be previewed. Open this message in Outlook to read it.'); }
  }
  if (body.length > MAX_BODY) notices.push('Message body shortened for preview.');
  const recipients = (data.recipients || []).slice(0, 500);
  const addresses = (kind: 'to' | 'cc' | 'bcc') => recipients
    .filter(person => (person.recipType || 'to') === kind)
    .map((person: FieldsData) => address(person.name, person.smtpAddress || person.email)).filter(Boolean);
  if ((data.recipients?.length || 0) > 500) notices.push('Showing the first 500 recipients.');
  if ((data.attachments?.length || 0) > 200) notices.push('Showing the first 200 attachment names.');
  return {
    subject: clean(data.subject || data.normalizedSubject) || '(No subject)',
    from: address(data.senderName, data.senderSmtpAddress || data.senderEmail),
    to: addresses('to'), cc: addresses('cc'), bcc: addresses('bcc'),
    date: clean(data.clientSubmitTime || data.messageDeliveryTime),
    body: body.slice(0, MAX_BODY).replace(/\0/g, ''), html,
    attachments: (data.attachments || []).slice(0, 200).map(item => clean(item.fileName || item.fileNameShort || item.name) || (item.innerMsgContent ? 'Attached message.msg' : 'Unnamed attachment')),
    notices,
  };
}
