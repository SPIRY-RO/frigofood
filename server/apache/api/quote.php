<?php
// Quote form handler for classic hosting (cPanel / Apache with PHP). Same rules as api/quote.js (used on Vercel),
// sends with PHP mail() through the hosting's own mail server, so no password is stored here.
// GET /api/quote reports whether mail() is available.

$TO = 'office@frigofood.ro';   // who receives the requests (several: comma-separated)
$FROM = 'office@frigofood.ro'; // sender; must be a mailbox on this hosting, or the email may land in spam

ini_set('display_errors', '0'); // a PHP warning in the output would break the JSON answer; it still goes to the error log
header('Content-Type: application/json; charset=utf-8');
function out($code, $data) { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'GET') out(200, ['ok' => true, 'mail' => function_exists('mail') ? 'php_mail' : 'not_configured']);
if ($method !== 'POST') { header('Allow: GET, POST'); out(405, ['error' => 'method']); }

// Only the site's own pages may post here.
$origin = $_SERVER['HTTP_ORIGIN'] ?? ($_SERVER['HTTP_REFERER'] ?? '');
$ownHost = preg_replace('/:\d+$/', '', $_SERVER['HTTP_HOST'] ?? '');
if ($origin !== '' && parse_url($origin, PHP_URL_HOST) !== $ownHost) out(403, ['error' => 'origin']);

$body = json_decode(file_get_contents('php://input') ?: '', true);
if (!is_array($body)) $body = $_POST;

function clean($v) { return trim(preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F]/', '', is_scalar($v) ? (string) $v : '')); }
function oneLine($v) { return preg_replace('/[\r\n]+/', ' ', $v); }

// Spam traps: a hidden field people never fill, and a minimum time on the form.
if (clean($body['website'] ?? '') !== '') out(200, ['ok' => true]);
$started = (float) ($body['startedAt'] ?? 0);
if (!$started || microtime(true) * 1000 - $started < 4000) out(400, ['error' => 'too_fast']);

// ponytail: per-IP file counter in the temp folder (5 requests per 10 minutes); a shared store if spam gets through.
$file = sys_get_temp_dir() . '/ffquote_' . md5($_SERVER['REMOTE_ADDR'] ?? 'unknown');
$now = time();
$hits = array_values(array_filter(json_decode(@file_get_contents($file) ?: '[]', true) ?: [], function ($t) use ($now) { return $now - $t < 600; }));
$hits[] = $now;
@file_put_contents($file, json_encode($hits));
if (count($hits) > 5) out(429, ['error' => 'rate_limited']);

// label, required, max length, type. Keep in step with FIELDS in api/quote.js.
$FIELDS = [
  'company' => ['Compania', true, 200],
  'person' => ['Persoana de contact', true, 200],
  'email' => ['E-mail', true, 200, 'email'],
  'phone' => ['Telefon', true, 40, 'phone'],
  'mode' => ['Tipul transportului', true, 10, 'mode'],
  'fromCountry' => ['Țara de încărcare', true, 80],
  'fromCity' => ['Localitatea de încărcare', true, 120],
  'fromPostcode' => ['Cod poștal încărcare', false, 20],
  'toCountry' => ['Țara de descărcare', true, 80],
  'toCity' => ['Localitatea de descărcare', true, 120],
  'toPostcode' => ['Cod poștal descărcare', false, 20],
  'loadDate' => ['Data estimată a încărcării', true, 10, 'date'],
  'deliverBy' => ['Data dorită a livrării', false, 10, 'date'],
  'goods' => ['Tipul mărfii', true, 120],
  'temp' => ['Temperatura de transport solicitată', true, 60],
  'pallets' => ['Numărul paleților', true, 10, 'int'],
  'palletSize' => ['Dimensiunile paleților', false, 120],
  'weight' => ['Greutatea totală (kg)', true, 20, 'number'],
  'special' => ['Cerințe speciale', false, 1500],
  'notes' => ['Observații', false, 3000],
];

$partner = ($body['kind'] ?? '') === 'partner';
if ($partner) {
  $TO = getenv('PARTNER_TO') ?: $TO;
  $FIELDS = [
    'company' => $FIELDS['company'],
    'country' => ['Țara', true, 80],
    'vat' => ['Cod fiscal / VAT', true, 40],
    'fleet' => ['Număr vehicule', true, 5, 'fleet'],
    'vehicle' => ['Tip vehicule', true, 10, 'vehicle'],
    'routes' => ['Rute preferate', true, 600],
    'range' => ['Temperaturi', true, 80],
    'person' => $FIELDS['person'], 'email' => $FIELDS['email'], 'phone' => $FIELDS['phone'],
  ];
}
$d = [];
$invalid = [];
foreach ($FIELDS as $name => $f) {
  $v = clean($body[$name] ?? '');
  if ($name !== 'special' && $name !== 'notes') $v = oneLine($v);
  $d[$name] = $v;
  if ($v === '') { if ($f[1]) $invalid[] = $name; continue; }
  $kind = $f[3] ?? '';
  $num = (float) str_replace(',', '.', $v);
  if (mb_strlen($v) > $f[2]) $invalid[] = $name;
  elseif ($kind === 'email' && !filter_var($v, FILTER_VALIDATE_EMAIL)) $invalid[] = $name;
  elseif ($kind === 'phone' && !preg_match('/^[+()\d\s.\/-]{6,40}$/', $v)) $invalid[] = $name;
  elseif ($kind === 'vehicle' && !in_array($v, ['Trailer', 'Truck', 'Van', 'Mixed'], true)) $invalid[] = $name;
  elseif ($kind === 'fleet' && !(ctype_digit($v) && $num >= 1 && $num <= 99999)) $invalid[] = $name;
  elseif ($kind === 'mode' && !in_array($v, ['FTL', 'Grupaj'], true)) $invalid[] = $name;
  elseif ($kind === 'date' && !preg_match('/^\d{4}-\d{2}-\d{2}$/', $v)) $invalid[] = $name;
  elseif ($kind === 'int' && !(ctype_digit($v) && $num >= 1 && $num <= 1000)) $invalid[] = $name;
  elseif ($kind === 'number' && !(preg_match('/^\d+([.,]\d+)?$/', $v) && $num >= 1 && $num <= 100000)) $invalid[] = $name;
}
if (!$partner && $d['loadDate'] && $d['deliverBy'] && $d['deliverBy'] < $d['loadDate']) $invalid[] = 'deliverBy';
$consent = $body['consent'] ?? null;
if ($consent !== true && $consent !== 'on') $invalid[] = 'consent';
if ($invalid) out(400, ['error' => 'invalid', 'fields' => array_values(array_unique($invalid))]);

$subject = $partner ? oneLine('În atenția lui Costi | Partener transport: ' . $d['company']) : mb_substr("Cerere ofertă {$d['mode']}: {$d['fromCity']}, {$d['fromCountry']} → {$d['toCity']}, {$d['toCountry']} ({$d['loadDate']})", 0, 250);
$title = $partner ? 'Cerere de parteneriat' : 'Cerere de ofertă';
$heading = $partner ? $d['company'] : $d['fromCity'] . ' → ' . $d['toCity'];
$vehicles = ['Trailer' => 'Semiremorcă frigorifică', 'Truck' => 'Camion frigorific',
  'Van' => 'Autoutilitară frigorifică', 'Mixed' => 'Flotă mixtă'];
if ($partner) $d['vehicle'] = $vehicles[$d['vehicle']];
$contact = ['Contact', ['company', 'person', 'phone', 'email']];
$sections = $partner ? [
  $contact, ['Înregistrare', ['country', 'vat']],
  ['Flotă și disponibilitate', ['fleet', 'vehicle', 'range', 'routes']],
] : [
  ['Transport', ['mode', 'fromCity', 'fromCountry', 'fromPostcode', 'loadDate',
    'toCity', 'toCountry', 'toPostcode', 'deliverBy']],
  ['Marfă', ['goods', 'temp', 'pallets', 'palletSize', 'weight']],
  ['Instrucțiuni', ['special', 'notes']], $contact,
];
$language = ($body['lang'] ?? '') === 'en' ? 'EN' : 'RO';
$lines = [$title . ' | ' . $language, $heading];
$esc = function ($s) { return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); };
$rows = '';
foreach ($sections as [$section, $keys]) {
  $filled = array_filter($keys, function ($key) use ($d) { return $d[$key] !== ''; });
  if (!$filled) continue;
  $lines[] = '';
  $lines[] = mb_strtoupper($section, 'UTF-8');
  $rows .= '<tr><th colspan="2" style="background:#eef4fb;color:#0066cc;padding:12px 16px;text-align:left">' . $section . '</th></tr>';
  foreach ($filled as $key) {
    $label = $FIELDS[$key][0];
    $value = $d[$key];
    $lines[] = $label . ': ' . $value;
    $href = '';
    if ($key === 'email') $href = 'mailto:' . str_replace('%40', '@', rawurlencode($value));
    if ($key === 'phone') $href = 'tel:' . preg_replace('/[^+0-9]/', '', $value);
    $safe = preg_replace('/\r\n?|\n/', '<br>', $esc($value));
    $content = $href ? '<a style="color:#0066cc" href="' . $esc($href) . '">' . $safe . '</a>' : $safe;
    $rows .= '<tr><td width="40%" valign="top" style="padding:10px 16px;color:#49617b;border-bottom:1px solid #e3e8ef">' . $label . '</td><td valign="top" style="padding:10px 16px;border-bottom:1px solid #e3e8ef;font-weight:bold">' . $content . '</td></tr>';
  }
}
$text = implode("\n", $lines);
$summary = $esc(implode(' · ', $partner ? [$d['fleet'] . ' veh.', $d['vehicle'], $d['range']]
  : [$d['mode'], $d['loadDate'], $d['weight'] . ' kg', $d['temp']]));
$safeHeading = $esc($heading);
$safeText = preg_replace('/\r\n?|\n/', '<br>', $esc($text));
$html = <<<HTML
<!doctype html><html lang="ro"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f2f6fb;padding:12px">
<table align="center" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;table-layout:fixed;border-collapse:collapse;font:15px/1.45 Arial,sans-serif;color:#061e3c;background:white;overflow-wrap:anywhere;word-break:break-word">
<tr><td colspan="2" style="background:#061e3c;color:white;padding:22px 16px;border-top:4px solid #0066cc">
<div style="font-size:12px;letter-spacing:1px;color:#b5dfff">FRIGO FOOD DISTRIBUTION</div>
<div style="margin-top:16px">$title · $language</div>
<strong style="font-size:23px">$safeHeading</strong>
<div style="margin-top:8px;color:#d4e8ff">$summary</div></td></tr>
$rows
<tr><td colspan="2" style="padding:18px 16px;background:#eef4fb">
<strong>Text pentru copiere</strong>
<div style="color:#49617b;font-size:13px;margin:6px 0">Selectează textul de mai jos și apasă Ctrl+C sau ⌘C. Pentru Excel, folosește fișierul CSV atașat.</div>
<div style="background:white;padding:14px;margin-top:8px;font:14px/1.5 Arial,sans-serif;white-space:normal;-moz-user-select:all;user-select:all">$safeText</div>
</td></tr></table></body></html>
HTML;

// Both parts carry the same data. The boundary cannot occur in the encoded body.
$boundary = 'ffd_' . bin2hex(random_bytes(16));
$message = '';
foreach (['plain' => $text, 'html' => $html] as $type => $part) {
  $message .= "--$boundary\r\nContent-Type: text/$type; charset=UTF-8\r\n";
  $message .= "Content-Transfer-Encoding: base64\r\n\r\n" . chunk_split(base64_encode($part));
}
$message .= "--$boundary--\r\n";

// Same stable, UTF-8 CSV and vCard as the Node handler.
$csvRow = function ($values) {
  $cells = array_map(function ($v) {
    if (preg_match('/^[\s\x{FEFF}]*[=+@-]/u', $v)) $v = "'" . $v;
    return '"' . str_replace('"', '""', $v) . '"';
  }, $values);
  return implode(';', $cells) . "\r\n";
};
$headersCsv = $partner ? [
    'company' => 'Companie', 'country' => 'Țara înregistrării',
    'vat' => 'Cod fiscal / TVA', 'fleet' => 'Vehicule (buc.)',
    'vehicle' => 'Tip vehicule', 'range' => 'Interval de temperatură',
    'routes' => 'Rute preferate', 'person' => 'Persoană de contact',
    'phone' => 'Telefon', 'email' => 'E-mail',
  ] : [
    'mode' => 'Tip transport', 'loadDate' => 'Data încărcării',
    'fromCity' => 'Încărcare · localitate', 'fromCountry' => 'Încărcare · țară',
    'fromPostcode' => 'Încărcare · cod poștal', 'deliverBy' => 'Data livrării dorite',
    'toCity' => 'Descărcare · localitate', 'toCountry' => 'Descărcare · țară',
    'toPostcode' => 'Descărcare · cod poștal', 'goods' => 'Marfă',
    'temp' => 'Temperatură solicitată', 'pallets' => 'Paleți (buc.)',
    'weight' => 'Greutate (kg)', 'palletSize' => 'Dimensiuni paleți',
    'company' => 'Companie', 'person' => 'Persoană de contact',
    'phone' => 'Telefon', 'email' => 'E-mail',
    'special' => 'Cerințe speciale', 'notes' => 'Observații',
  ];
$csvValues = [];
foreach ($headersCsv as $key => $label) {
  $csvValues[] = $key === 'weight' ? str_replace('.', ',', $d[$key]) : $d[$key];
}
$csv = "\xEF\xBB\xBF" . $csvRow(array_merge(array_values($headersCsv), ['Limba formularului']))
  . $csvRow(array_merge($csvValues, [$language]));
$card = function ($v) { return strtr(oneLine($v), ['\\' => '\\\\', ';' => '\\;', ',' => '\\,']); };
$name = $card($d['person']);
$vcf = implode("\r\n", ['BEGIN:VCARD', 'VERSION:3.0', 'FN:' . $name, 'N:' . $name . ';;;;',
  'ORG:' . $card($d['company']), 'TEL;TYPE=WORK,VOICE:' . preg_replace('/[^+0-9]/', '', $d['phone']),
  'EMAIL;TYPE=INTERNET,WORK:' . $card($d['email']), 'END:VCARD', '']);
$mixed = 'files_' . bin2hex(random_bytes(16));
$message = "--$mixed\r\nContent-Type: multipart/alternative; boundary=\"$boundary\"\r\n\r\n" . $message;
foreach ([[$partner ? 'partener.csv' : 'oferta.csv', 'text/csv', $csv], ['contact.vcf', 'text/vcard', $vcf]] as [$filename, $mime, $content]) {
  $message .= "--$mixed\r\nContent-Type: $mime; charset=UTF-8\r\n";
  $message .= "Content-Disposition: attachment; filename=\"$filename\"\r\n";
  $message .= "Content-Transfer-Encoding: base64\r\n\r\n" . chunk_split(base64_encode($content));
}
$message .= "--$mixed--\r\n";

$b64 = function ($s) { return '=?UTF-8?B?' . base64_encode($s) . '?='; };
$headers = [
  'From: ' . $b64('Formular frigofood.ro') . " <$FROM>",
  'Reply-To: ' . $b64(str_replace('"', '', $d['person'])) . " <{$d['email']}>",
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="' . $mixed . '"',
];
if (!mail($TO, $b64($subject), $message, implode("\r\n", $headers), '-f' . $FROM)) {
  error_log('quote mail failed');
  out(502, ['error' => 'send_failed']);
}
out(200, ['ok' => true]);
