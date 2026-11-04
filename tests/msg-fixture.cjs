// Synthetic Outlook compound files. No private mailbox data is used in tests.
const { CFB } = require('xlsx');
function makeMessage(options = {}) {
  const cfb = CFB.utils.cfb_new();
  const add = (name, bytes) => CFB.utils.cfb_add(cfb, name, Buffer.from(bytes));
  const text = (tag, value, parent = '') => add(parent + '__substg1.0_' + tag, Buffer.from(value + '\0', options.ansi ? 'latin1' : 'utf16le'));
  const type = options.ansi ? '001E' : '001F';
  const props = Buffer.alloc(48);
  props.writeUInt32LE(0x3ffd0003, 32); props.writeUInt32LE(1252, 40);
  add('__properties_version1.0', props);
  text('001A' + type, 'IPM.Note');
  text('0037' + type, options.subject || 'Project update — preview test');
  text('0C1A' + type, 'Alex Example');
  text('5D01' + type, 'alex@example.test');
  if (options.html) add('__substg1.0_10130102', Buffer.from(options.html));
  else if (options.rtf) {
    const bytes = Buffer.from(options.rtf, 'latin1'), header = Buffer.alloc(16);
    let payload = bytes;
    if (options.compressed) {
      // Valid LZFu stream using literal groups and an end-of-dictionary reference.
      const chunks = []; let offset = 0;
      while (offset + 8 <= bytes.length) { chunks.push(Buffer.from([0]), bytes.subarray(offset, offset + 8)); offset += 8; }
      const end = ((207 + bytes.length) % 4096) << 4;
      chunks.push(Buffer.from([1 << (bytes.length - offset)]), bytes.subarray(offset), Buffer.from([end >> 8, end & 255]));
      payload = Buffer.concat(chunks);
      let crc = 0;
      for (const byte of payload) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
      header.writeUInt32LE(crc >>> 0, 12);
    }
    header.writeUInt32LE(payload.length + 12, 0); header.writeUInt32LE(bytes.length, 4); header.writeUInt32LE(options.compressed ? 0x75465a4c : 0x414c454d, 8);
    add('__substg1.0_10090102', Buffer.concat([header, payload]));
  } else text('1000' + type, options.body || 'Hi Jimmy,\r\n\r\nThe saved email preview is ready.\r\n\r\nThanks,\r\nAlex');
  const recipient = '__recip_version1.0_#00000000/';
  text('3001' + type, 'Jimmy', recipient); text('39FE' + type, 'jimmy@example.test', recipient);
  const recipientProps = Buffer.alloc(24); recipientProps.writeUInt32LE(0x0c150003, 8); recipientProps.writeUInt32LE(1, 16);
  add(recipient + '__properties_version1.0', recipientProps);
  const attachment = '__attach_version1.0_#00000000/';
  text('3707' + type, 'Project notes.txt', attachment);
  add(attachment + '__substg1.0_37010102', Buffer.from('Synthetic attachment content'));
  add(attachment + '__properties_version1.0', Buffer.alloc(8));
  return CFB.write(cfb, { type: 'buffer' });
}
module.exports = { makeMessage };
if (require.main === module) {
  const fs = require('fs'), path = require('path'), folder = process.argv[2];
  if (!folder) throw new Error('Pass the fixture output folder');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, '01 Plain message.msg'), makeMessage());
  fs.writeFileSync(path.join(folder, '02 HTML message.msg'), makeMessage({ html: '<meta charset="utf-8"><h2>Project status</h2><p>Hi Jimmy,</p><p>The <strong>email preview</strong> is ready for testing.</p><table><tr><th>Item</th><th>Status</th></tr><tr><td>Headers and attachments</td><td>Ready</td></tr></table><p>Thanks,<br>Alex</p><img src="https://example.test/tracker.png"><script>alert(1)</script>' }));
  fs.writeFileSync(path.join(folder, '03 Rich text message.msg'), makeMessage({ compressed: true, rtf: '{\\rtf1\\ansi\\ansicpg1252 Hello from an older rich-text message.\\par Second line with \\b bold\\b0  text.}' }));
  fs.writeFileSync(path.join(folder, '04 Invalid message.msg'), Buffer.from('Not a message'));
}
