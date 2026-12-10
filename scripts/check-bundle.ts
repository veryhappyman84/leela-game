/**
 * Fails if the production frontend bundle contains server SDKs, provider
 * endpoints or anything that looks like an API key. Run after `vite build`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const FORBIDDEN: { name: string; re: RegExp }[] = [
  { name: 'Anthropic SDK / endpoint', re: /@anthropic-ai\/sdk|api\.anthropic\.com|anthropic-version/ },
  { name: 'OpenAI SDK / endpoint', re: /api\.openai\.com|openai-organization|OpenAI-Beta/ },
  { name: 'API key variable', re: /OPENAI_API_KEY|ANTHROPIC_API_KEY|LEELA_GATEWAY_TOKEN/ },
  { name: 'API key literal', re: /sk-(ant-|proj-)?[A-Za-z0-9_-]{20,}/ },
];

export function scanBundle(dir = 'dist'): string[] {
  if (!existsSync(dir)) return [`${dir} not found — run npm run build first`];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = path.join(d, f);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (!/\.(js|mjs|html|json|webmanifest|css|map)$/.test(f)) continue;
      const text = readFileSync(p, 'utf8');
      for (const x of FORBIDDEN) if (x.re.test(text)) out.push(`${p}: ${x.name}`);
    }
  };
  walk(dir);
  return out;
}

if (process.argv[1]?.endsWith('check-bundle.ts')) {
  const problems = scanBundle();
  for (const p of problems) console.error(`error: ${p}`);
  console.log(problems.length ? 'BUNDLE CHECK: FAILED' : 'BUNDLE CHECK: OK (no server SDKs, endpoints or keys)');
  process.exit(problems.length ? 1 : 0);
}
