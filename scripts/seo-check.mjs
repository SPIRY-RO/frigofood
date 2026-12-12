import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const read = (file) => readFileSync('public/' + file, 'utf8');
const site = JSON.parse(readFileSync('data/site.json', 'utf8'));
const base = new URL(process.env.SITE_BASE || site.base).origin;
const urls = [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
const titles = new Set();
const examples = new Set();
const expected = 2 * (Object.keys(site.pages).length - 1 + site.routes.countries.length);
assert.equal(new Set(urls).size, expected);
assert.equal(urls.length, expected);
for (const address of urls) {
  const { pathname, origin } = new URL(address);
  assert.equal(origin, base);
  const lang = pathname.startsWith('/en/') ? 'en' : 'ro';
  const page = read(pathname + (pathname.endsWith('/') ? 'index.html' : ''));
  assert.ok(page.includes('<html lang="' + lang + '"'), address);
  assert.doesNotMatch(page, /<!--ff:|noindex|frigofood\.vercel\.app/);
  assert.equal(page.match(/<h1\b/g)?.length, 1, address);
  const title = page.match(/<title>(.+?)<\/title>/)?.[1];
  assert.ok(title && !titles.has(title), address);
  titles.add(title);
  assert.match(page, /<meta name="description" content="[^"]+"/);
  assert.ok(page.includes('rel="canonical" href="' + address + '"'), address);
  for (const alternate of ['ro', 'en', 'x-default']) {
    const link = page.match(new RegExp('rel="alternate" hreflang="' + alternate + '" href="([^"]+)"'))?.[1];
    assert.ok(urls.includes(link), address + ' ' + alternate);
  }
  for (const [, path] of page.matchAll(/(?:href|src)="(\/[^"?#]*)/g)) {
    assert.ok(existsSync('public' + path), address + ' missing ' + path);
  }
  const nodes = [...page.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)]
    .flatMap((m) => { const data = JSON.parse(m[1]); return data['@graph'] || data; });
  assert.ok(nodes.some((n) => n.url === address && n.inLanguage === lang), address);
  for (const q of nodes.find((n) => n['@type'] === 'FAQPage')?.mainEntity || []) {
    assert.ok(page.includes('<summary>' + q.name) && page.includes('<p>' + q.acceptedAnswer.text + '</p>'), address);
    if (/^(Exemplu de solicitare|Sample enquiry)/.test(q.name)) examples.add(q.acceptedAnswer.text);
  }
}
assert.equal(examples.size, 2 * site.routes.countries.length);
for (const file of ['404.html', 'en/404.html']) assert.match(read(file), /noindex/);
for (const rule of ['Allow: /brand/logo/', 'Allow: /brand/social/og-image.png']) {
  assert.equal(read('robots.txt').split(rule).length, 3);
}
assert.ok(read('robots.txt').includes('Sitemap: ' + base + '/sitemap.xml'));
for (const path of ['/devino-partener.html', '/en/become-a-partner.html']) assert.ok(read('llms.txt').includes(base + path));
console.log('SEO OK:', base, urls.length, 'URLs,', examples.size, 'route examples');
