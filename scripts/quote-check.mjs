// Self-check for api/quote.js without sending real mail: `npm run check`.
import assert from 'node:assert/strict';

process.env.QUOTE_DRY_RUN = '1';
const { default: handler } = await import('../api/quote.js');

let ipCounter = 0;
async function call(body, headers = {}) {
  const res = { code: 0, payload: null, status(c) { this.code = c; return this; }, setHeader() { return this; }, json(p) { this.payload = p; return this; } };
  await handler({ method: 'POST', body, headers: { origin: 'https://frigofood.vercel.app', 'x-forwarded-for': `10.0.0.${++ipCounter}`, ...headers } }, res);
  return res;
}

const valid = {
  company: 'Test Lactate SRL', person: 'Ioana Marin', email: 'ioana@example.test', phone: '+40 700 000 000',
  mode: 'FTL', fromCountry: 'Olanda', fromCity: 'Rotterdam', toCountry: 'România', toCity: 'Pantelimon',
  loadDate: '2026-11-20', deliverBy: '2026-11-23', goods: 'Lactate și produse refrigerate', temp: '+2 / +4 °C',
  pallets: '22', weight: '12000', consent: true, startedAt: Date.now() - 60000, lang: 'ro',
};

const ok = await call(valid);
assert.equal(ok.code, 200, JSON.stringify(ok.payload));
assert.equal(ok.payload.preview.to[0].address, 'office@frigofood.ro');
assert.match(ok.payload.preview.subject, /Rotterdam, Olanda → Pantelimon, România/);
assert.match(ok.payload.preview.text, /Numărul paleților: 22/);
assert.equal(ok.payload.preview.replyTo[0].address, 'ioana@example.test');

const missing = await call({ ...valid, weight: '', temp: '' });
assert.equal(missing.code, 400);
assert.deepEqual(missing.payload.fields.sort(), ['temp', 'weight']);

assert.deepEqual((await call({ ...valid, email: 'nu-e-email' })).payload.fields, ['email']);
assert.deepEqual((await call({ ...valid, deliverBy: '2026-11-01' })).payload.fields, ['deliverBy']);
assert.deepEqual((await call({ ...valid, consent: false })).payload.fields, ['consent']);
assert.equal((await call({ ...valid, startedAt: Date.now() })).payload.error, 'too_fast');

const trap = await call({ ...valid, website: 'http://spam.example' });
assert.equal(trap.code, 200);
assert.equal(trap.payload.preview, undefined, 'honeypot must not send');

assert.equal((await call(valid, { origin: 'https://evil.example' })).code, 403);
assert.equal((await call(valid, { origin: 'https://transport.example', host: 'transport.example' })).code, 200, 'own domain is allowed');

const status = { code: 0, payload: null, status(c) { this.code = c; return this; }, setHeader() { return this; }, json(p) { this.payload = p; return this; } };
await handler({ method: 'GET', headers: {} }, status);
assert.deepEqual([status.code, status.payload.mail], [200, 'configured']);

const injected = await call({ ...valid, fromCity: 'Rotterdam\r\nBcc: x@evil.example' });
assert.ok(!/\n/.test(injected.payload.preview.subject), 'subject must stay on one line');

const sameIp = { 'x-forwarded-for': '10.9.9.9' };
const codes = [];
for (let i = 0; i < 6; i++) codes.push((await call(valid, sameIp)).code);
assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);

console.log('quote-check: all assertions passed');

const partner = { ...valid, kind: 'partner', country: 'NL', vat: 'NL123', fleet: '3',
  vehicle: 'Trailer', routes: 'NL → RO', range: '-20 / +4' };
process.env.PARTNER_TO = 'carrier@example.test';
const application = await call(partner);
assert.equal(application.code, 200);
assert.equal(application.payload.preview.to[0].address, process.env.PARTNER_TO);
assert.match(application.payload.preview.subject, /Costi/);
assert.ok(application.payload.preview.text.includes(partner.routes));
for (const changes of [{ fleet: '0' }, { vehicle: 'other' }, { consent: false }, { vat: '' }]) {
  assert.equal((await call({ ...partner, ...changes })).code, 400);
}
console.log('partner-check: all assertions passed');

const formatted = (await call({ ...valid, notes: 'Rampă 2\nA & B <test>', temp: '0' })).payload.preview;
assert.match(formatted.html, /Rampă 2<br>A &amp; B &lt;test&gt;/);
assert.doesNotMatch(formatted.html, /Cod poștal|<test>/);
assert.match(formatted.text, /solicitată: 0/);
assert.match(application.payload.preview.text, /Semiremorcă frigorifică/);
for (const mail of [formatted, application.payload.preview]) {
  assert.match(mail.html, /Text pentru copiere/);
  assert.match(mail.html, /href="tel:\+40700000000"/);
  assert.match(mail.html, /href="mailto:ioana@example.test"/);
  assert.ok(mail.text.includes('CONTACT\nCompania: ' + valid.company));
}
console.log('email layouts: all assertions passed');

const { composeEmail, validate } = await import('../api/quote.js');
const sample = composeEmail(validate({ ...valid, company: '=1+2', notes: 'Dock "4", A', person: 'Ana; Pop' }).data, 'ro');
assert.match(sample.attachments[0].content, /"'=1\+2"/);
assert.ok(sample.attachments[0].content.includes('"Dock ""4"", A"'));
assert.ok(sample.attachments[1].content.includes('FN:Ana\\; Pop\r\n'));
assert.deepEqual(ok.payload.preview.attachments.map((a) => a.filename), ['oferta.csv', 'contact.vcf']);
assert.deepEqual(application.payload.preview.attachments.map((a) => a.filename), ['partener.csv', 'contact.vcf']);
console.log('contact imports: all assertions passed');
const localCsv = composeEmail(validate({ ...valid, weight: '1200.50', notes: 'A;B' }).data, 'ro').attachments[0].content;
assert.ok(localCsv.startsWith('\uFEFF"Tip transport";"Data încărcării";"Încărcare · localitate"'));
assert.ok(localCsv.includes('"1200,50"') && localCsv.includes('"A;B"'));
assert.ok(formatted.html.includes('user-select:all'));
console.log('RO CSV: all assertions passed');
