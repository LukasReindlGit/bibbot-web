// `npm run providers` — list valid PROVIDER ids. No config/env needed.
import providers from '../vendor/bibbot/providers'
if (process.argv[2] === 'providers') {
  for (const [id, p] of Object.entries<any>(providers)) console.log(`${id}\t${p.name}\t[${p.options.map((o: any) => 'PROVIDER_' + o.id.toUpperCase()).join(', ')}]`)
} else console.log('usage: cli providers')
