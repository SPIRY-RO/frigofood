// Apache Combined Log Format on stdin. Count requests, not unique visitors.
// No IPs, raw referrals, user agents, paths or query strings are written out.
import { createInterface } from 'node:readline';
const totals = { referrals: {}, crawlerClaims: {} };
const sources = ['chatgpt.com', 'chat.openai.com', 'claude.ai', 'perplexity.ai',
  'gemini.google.com', 'copilot.microsoft.com', 'chat.mistral.ai'];
function count(bucket, key) { bucket[key] = (bucket[key] || 0) + 1; }
for await (const line of createInterface({ input: process.stdin })) {
  const match = line.match(/"GET ([^ ]+) HTTP\/[\d.]+" (?:200|304) \S+ "([^"]*)" "([^"]*)"/);
  if (!match) continue;
  const [, target, ref, agent] = match;
  let page;
  try { page = new URL(target, 'https://www.frigofood.ro'); } catch { continue; }
  if (!/\/$|\.html$/.test(page.pathname) || page.pathname.startsWith('/brand/')) continue;
  const bot = agent.match(/\b(OAI-SearchBot|ChatGPT-User|GPTBot|ClaudeBot|Claude-SearchBot|Claude-User|PerplexityBot|Perplexity-User|Bingbot|Googlebot)\b/i);
  if (bot) { count(totals.crawlerClaims, bot[1].toLowerCase()); continue; }
  let host = '';
  try { host = new URL(ref).hostname; } catch { /* missing referrer */ }
  const source = sources.find((s) => host === s || host.endsWith('.' + s));
  if (source) count(totals.referrals, source);
  else if (page.searchParams.get('utm_source') === 'chatgpt.com') count(totals.referrals, 'chatgpt.com');
}
console.log(JSON.stringify(totals));
