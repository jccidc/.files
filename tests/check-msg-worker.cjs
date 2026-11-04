// Execute the production worker without Node globals, catching missing browser polyfills.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { makeMessage } = require('./msg-fixture.cjs');
const asset = fs.readdirSync('dist/assets').find(name => /^msg\.worker-.*\.js$/.test(name));
assert.ok(asset, 'Production MSG worker missing');
let result;
const context = { self: { postMessage: value => { result = value; } }, TextDecoder, TextEncoder, setTimeout, clearTimeout, console };
vm.createContext(context);
vm.runInContext(fs.readFileSync('dist/assets/' + asset, 'utf8'), context, { timeout: 10000 });
for (const options of [{}, { html: '<meta charset="utf-8"><p>Hello</p>' }, { compressed: true, rtf: '{\\rtf1\\ansi Hello\\par RTF}' }]) {
  const bytes = Uint8Array.from(makeMessage(options));
  context.input = bytes;
  vm.runInContext('self.onmessage({ data: Uint8Array.from(input).buffer })', context, { timeout: 10000 });
  assert.equal(result.error, undefined, result.error);
  assert.ok(result.message.body.length > 0);
  assert.equal(result.message.notices.length, 0);
}
console.log('Production MSG worker: plain, HTML and compressed RTF passed without Node globals.');
