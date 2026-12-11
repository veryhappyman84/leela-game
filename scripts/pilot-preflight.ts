/**
 * npm run pilot:preflight -- --provider openai|anthropic
 * Configuration check before a cloud pilot (Stage D11.7). No network, no provider call.
 * "Ready" is necessary but NOT sufficient: the owner's separate permission is required.
 */
import { loadServerConfig } from '../server/config';
import { pilotPreflight } from '../server/pilotPreflight';

const i = process.argv.indexOf('--provider');
const provider = (i >= 0 ? process.argv[i + 1] : 'anthropic') as 'openai' | 'anthropic';
if (provider !== 'openai' && provider !== 'anthropic') { console.error('--provider openai | anthropic'); process.exit(2); }
const r = pilotPreflight(loadServerConfig(process.env), provider, process.env);
for (const it of r.items) console.log(`${it.ok ? 'OK  ' : it.level === 'required' ? 'FAIL' : 'WARN'} [${it.level === 'required' ? 'обяз.' : 'реком.'}] ${it.message}`);
console.log(r.ready
  ? 'Конфигурация готова. Запуск пилота — только после отдельного письменного разрешения владельца (docs/CLOUD_PILOT.md).'
  : 'Не готово к пилоту (так и должно быть, пока владелец не принял решение).');
process.exit(r.ready ? 0 : 1);
