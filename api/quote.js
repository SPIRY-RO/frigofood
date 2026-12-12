// Receives the quote form and emails it to the office.
// Settings: see .env.example and the "Quote form" section of README.md. GET /api/quote reports whether mail is configured.
import nodemailer from 'nodemailer';

const FIELDS = {
  company: { label: 'Compania', required: true, max: 200 },
  person: { label: 'Persoana de contact', required: true, max: 200 },
  email: { label: 'E-mail', required: true, max: 200, kind: 'email' },
  phone: { label: 'Telefon', required: true, max: 40, kind: 'phone' },
  mode: { label: 'Tipul transportului', required: true, oneOf: ['FTL', 'Grupaj'] },
  fromCountry: { label: 'Țara de încărcare', required: true, max: 80 },
  fromCity: { label: 'Localitatea de încărcare', required: true, max: 120 },
  fromPostcode: { label: 'Cod poștal încărcare', max: 20 },
  toCountry: { label: 'Țara de descărcare', required: true, max: 80 },
  toCity: { label: 'Localitatea de descărcare', required: true, max: 120 },
  toPostcode: { label: 'Cod poștal descărcare', max: 20 },
  loadDate: { label: 'Data estimată a încărcării', required: true, kind: 'date' },
  deliverBy: { label: 'Data dorită a livrării', kind: 'date' },
  goods: { label: 'Tipul mărfii', required: true, max: 120 },
  temp: { label: 'Temperatura de transport solicitată', required: true, max: 60 },
  pallets: { label: 'Numărul paleților', required: true, kind: 'int', min: 1, maxValue: 1000 },
  palletSize: { label: 'Dimensiunile paleților', max: 120 },
  weight: { label: 'Greutatea totală (kg)', required: true, kind: 'number', min: 1, maxValue: 100000 },
  special: { label: 'Cerințe speciale', max: 1500 },
  notes: { label: 'Observații', max: 3000 },
};

const ALLOWED_HOSTS = [/^(www\.)?frigofood\.ro$/, /^frigofood[a-z0-9-]*\.vercel\.app$/, /^localhost(:\d+)?$/, /^127\.0\.0\.1(:\d+)?$/];
const MIN_FILL_MS = 4000;

// ponytail: per-instance memory, resets on cold start. Move to a shared store (e.g. Upstash) if spam gets through.
const hits = new Map();
function rateLimited(ip, now = Date.now()) {
  const recent = (hits.get(ip) || []).filter((t) => now - t < 10 * 60 * 1000);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > 5;
}

const clean = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
const oneLine = (v) => v.replace(/[\r\n]+/g, ' ');
const esc = (v) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const PARTNER_FIELDS = {
  company: FIELDS.company,
  country: { label: 'Țara', required: true, max: 80 },
  vat: { label: 'Cod fiscal / VAT', required: true, max: 40 },
  fleet: { label: 'Număr vehicule', required: true, kind: 'int', min: 1, maxValue: 99999, max: 5 },
  vehicle: { label: 'Tip vehicule', required: true, oneOf: ['Trailer', 'Truck', 'Van', 'Mixed'] },
  routes: { label: 'Rute preferate', required: true, max: 600 },
  range: { label: 'Temperaturi', required: true, max: 80 },
  person: FIELDS.person, email: FIELDS.email, phone: FIELDS.phone,
};

export function validate(body) {
  const data = {};
  const invalid = [];
  for (const [name, f] of Object.entries(body.kind === 'partner' ? PARTNER_FIELDS : FIELDS)) {
    let v = clean(body[name]);
    if (name !== 'special' && name !== 'notes') v = oneLine(v);
    data[name] = v;
    if (!v) { if (f.required) invalid.push(name); continue; }
    if (f.max && v.length > f.max) invalid.push(name);
    else if (f.oneOf && !f.oneOf.includes(v)) invalid.push(name);
    else if (f.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) invalid.push(name);
    else if (f.kind === 'phone' && !/^[+()\d\s./-]{6,40}$/.test(v)) invalid.push(name);
    else if (f.kind === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) invalid.push(name);
    else if (f.kind === 'int' && !(/^\d+$/.test(v) && +v >= f.min && +v <= f.maxValue)) invalid.push(name);
    else if (f.kind === 'number' && !(/^\d+([.,]\d+)?$/.test(v) && +v.replace(',', '.') >= f.min && +v.replace(',', '.') <= f.maxValue)) invalid.push(name);
  }
  if (data.loadDate && data.deliverBy && data.deliverBy < data.loadDate) invalid.push('deliverBy');
  if (body.consent !== true && body.consent !== 'on') invalid.push('consent');
  return { data, invalid: [...new Set(invalid)] };
}

// Fixed CSV columns, including empty optional fields. Treat formula-like input as text.
function imports(values, language, partner) {
  const csvCell = (v) => {
    const safe = /^[\s\uFEFF]*[=+@-]/u.test(v) ? "'" + v : v;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const headers = partner ? {
    company: 'Companie', country: 'Țara înregistrării',
    vat: 'Cod fiscal / TVA', fleet: 'Vehicule (buc.)',
    vehicle: 'Tip vehicule', range: 'Interval de temperatură',
    routes: 'Rute preferate', person: 'Persoană de contact',
    phone: 'Telefon', email: 'E-mail',
  } : {
    mode: 'Tip transport', loadDate: 'Data încărcării',
    fromCity: 'Încărcare · localitate', fromCountry: 'Încărcare · țară',
    fromPostcode: 'Încărcare · cod poștal', deliverBy: 'Data livrării dorite',
    toCity: 'Descărcare · localitate', toCountry: 'Descărcare · țară',
    toPostcode: 'Descărcare · cod poștal', goods: 'Marfă',
    temp: 'Temperatură solicitată', pallets: 'Paleți (buc.)',
    weight: 'Greutate (kg)', palletSize: 'Dimensiuni paleți',
    company: 'Companie', person: 'Persoană de contact',
    phone: 'Telefon', email: 'E-mail',
    special: 'Cerințe speciale', notes: 'Observații',
  };
  const row = Object.keys(headers).map((key) => {
    const value = values[key] || '';
    return key === 'weight' ? value.replace('.', ',') : value;
  });
  const csv = '\uFEFF' + [
    [...Object.values(headers), 'Limba formularului'],
    [...row, language],
  ].map((cells) => cells.map(csvCell).join(';')).join('\r\n') + '\r\n';
  const card = (v) => oneLine(v).replace(/[\\;,]/g, '\\$&');
  const name = card(values.person);
  const vcf = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:' + name, 'N:' + name + ';;;;',
    'ORG:' + card(values.company), 'TEL;TYPE=WORK,VOICE:' + values.phone.replace(/[^+0-9]/g, ''),
    'EMAIL;TYPE=INTERNET,WORK:' + card(values.email), 'END:VCARD', ''].join('\r\n');
  return [
    { filename: partner ? 'partener.csv' : 'oferta.csv', content: csv, contentType: 'text/csv; charset=utf-8' },
    { filename: 'contact.vcf', content: vcf, contentType: 'text/vcard; charset=utf-8' },
  ];
}

export function composeEmail(d, lang) {
  const partner = 'fleet' in d;
  const subject = partner ? oneLine(`În atenția lui Costi | Partener transport: ${d.company}`) : oneLine(`Cerere ofertă ${d.mode}: ${d.fromCity}, ${d.fromCountry} → ${d.toCity}, ${d.toCountry} (${d.loadDate})`).slice(0, 250);
  const title = partner ? 'Cerere de parteneriat' : 'Cerere de ofertă';
  const heading = partner ? d.company : `${d.fromCity} → ${d.toCity}`;
  const vehicle = { Trailer: 'Semiremorcă frigorifică', Truck: 'Camion frigorific', Van: 'Autoutilitară frigorifică', Mixed: 'Flotă mixtă' };
  const values = { ...d, vehicle: vehicle[d.vehicle] };
  const fields = partner ? PARTNER_FIELDS : FIELDS;
  const contact = ['Contact', ['company', 'person', 'phone', 'email']];
  const sections = partner ? [
    contact, ['Înregistrare', ['country', 'vat']],
    ['Flotă și disponibilitate', ['fleet', 'vehicle', 'range', 'routes']],
  ] : [
    ['Transport', ['mode', 'fromCity', 'fromCountry', 'fromPostcode', 'loadDate',
      'toCity', 'toCountry', 'toPostcode', 'deliverBy']],
    ['Marfă', ['goods', 'temp', 'pallets', 'palletSize', 'weight']],
    ['Instrucțiuni', ['special', 'notes']], contact,
  ];
  const language = lang === 'en' ? 'EN' : 'RO';
  const summary = partner ? [d.fleet + ' veh.', values.vehicle, d.range]
    : [d.mode, d.loadDate, d.weight + ' kg', d.temp];
  const lines = [title + ' | ' + language, heading];
  let rows = '';
  for (const [section, keys] of sections) {
    const filled = keys.filter((key) => values[key]);
    if (!filled.length) continue;
    lines.push('', section.toUpperCase());
    rows += `<tr><th colspan="2" style="background:#eef4fb;color:#0066cc;padding:12px 16px;text-align:left">${section}</th></tr>`;
    for (const key of filled) {
      const label = fields[key].label;
      const value = values[key];
      lines.push(`${label}: ${value}`);
      const href = key === 'email' ? 'mailto:' + encodeURIComponent(value).replace('%40', '@')
        : key === 'phone' ? 'tel:' + value.replace(/[^+0-9]/g, '') : '';
      const safe = esc(value).replace(/\r\n?|\n/g, '<br>');
      const content = href ? `<a style="color:#0066cc" href="${esc(href)}">${safe}</a>` : safe;
      rows += `<tr><td width="40%" valign="top" style="padding:10px 16px;color:#49617b;border-bottom:1px solid #e3e8ef">${label}</td><td valign="top" style="padding:10px 16px;border-bottom:1px solid #e3e8ef;font-weight:bold">${content}</td></tr>`;
    }
  }
  const text = lines.join('\n');
  const html = `<!doctype html><html lang="ro"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f2f6fb;padding:12px">
<table align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;table-layout:fixed;border-collapse:collapse;font:15px/1.45 Arial,sans-serif;color:#061e3c;background:white;overflow-wrap:anywhere;word-break:break-word">
<tr><td colspan="2" style="background:#061e3c;color:white;padding:22px 16px;border-top:4px solid #0066cc">
<div style="font-size:12px;letter-spacing:1px;color:#b5dfff">FRIGO FOOD DISTRIBUTION</div>
<div style="margin-top:16px">${title} · ${language}</div>
<strong style="font-size:23px">${esc(heading)}</strong>
<div style="margin-top:8px;color:#d4e8ff">${esc(summary.join(' · '))}</div></td></tr>
${rows}
<tr><td colspan="2" style="padding:18px 16px;background:#eef4fb">
<strong>Text pentru copiere</strong>
<div style="color:#49617b;font-size:13px;margin:6px 0">Selectează textul de mai jos și apasă Ctrl+C sau ⌘C. Pentru Excel, folosește fișierul CSV atașat.</div>
<div style="background:white;padding:14px;margin-top:8px;font:14px/1.5 Arial,sans-serif;white-space:normal;-moz-user-select:all;user-select:all">${esc(text).replace(/\r\n?|\n/g, '<br>')}</div>
</td></tr></table></body></html>`;
  return { subject, text, html, attachments: imports(values, language, partner) };
}

function transport() {
  if (process.env.QUOTE_DRY_RUN === '1') return nodemailer.createTransport({ jsonTransport: true });
  const { SMTP_HOST, SMTP_PORT = '465', SMTP_USER, SMTP_PASS } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  return nodemailer.createTransport({ host: SMTP_HOST, port: +SMTP_PORT, secure: +SMTP_PORT === 465, auth: { user: SMTP_USER, pass: SMTP_PASS } });
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    const { SMTP_HOST, SMTP_PORT = '465', SMTP_USER } = process.env;
    const missing = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'].filter((n) => !process.env[n]);
    // Never report the password itself, only whether it is set.
    return res.status(200).json({ ok: true, mail: transport() ? 'configured' : 'not_configured', missing, host: SMTP_HOST || null, port: +SMTP_PORT, user: SMTP_USER || null });
  }
  if (req.method !== 'POST') return res.status(405).setHeader('Allow', 'GET, POST').json({ error: 'method' });

  const origin = req.headers.origin || req.headers.referer || '';
  let host = '';
  try { host = origin ? new URL(origin).host : ''; } catch { host = ''; }
  // The site's own domain is always allowed, so a new custom domain works without editing this list.
  const ownHost = req.headers['x-forwarded-host'] || req.headers.host;
  if (host && host !== ownHost && !ALLOWED_HOSTS.some((re) => re.test(host))) return res.status(403).json({ error: 'origin' });

  const body = req.body && typeof req.body === 'object' ? req.body : (() => { try { return JSON.parse(req.body || '{}'); } catch { return {}; } })();

  // Spam traps: a hidden field people never fill, and a minimum time on the form.
  if (clean(body.website)) return res.status(200).json({ ok: true });
  const started = Number(body.startedAt);
  if (!started || Date.now() - started < MIN_FILL_MS) return res.status(400).json({ error: 'too_fast' });

  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  if (rateLimited(ip)) return res.status(429).json({ error: 'rate_limited' });

  const { data, invalid } = validate(body);
  if (invalid.length) return res.status(400).json({ error: 'invalid', fields: invalid });

  const mailer = transport();
  if (!mailer) return res.status(503).json({ error: 'not_configured' });

  const { subject, text, html, attachments } = composeEmail(data, body.lang);
  const from = process.env.QUOTE_FROM || process.env.SMTP_USER || 'office@frigofood.ro';
  try {
    const info = await mailer.sendMail({
      from: `"Formular frigofood.ro" <${from}>`,
      to: (body.kind === 'partner' && process.env.PARTNER_TO) || process.env.QUOTE_TO || 'office@frigofood.ro',
      replyTo: `"${oneLine(data.person).replace(/"/g, '')}" <${data.email}>`,
      subject,
      text,
      html, attachments,
    });
    return res.status(200).json(process.env.QUOTE_DRY_RUN === '1' ? { ok: true, preview: JSON.parse(info.message) } : { ok: true });
  } catch (err) {
    console.error('quote mail failed', err?.code || err?.message);
    return res.status(502).json({ error: 'send_failed' });
  }
}
