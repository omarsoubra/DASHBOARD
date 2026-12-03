// Client add-ons (the *-client.js files push-client.js loads) share one page, so each needs its OWN style id, class
// prefix and saved-data prefix. 2026-12-04: habits-client.js reused health-client.js's "lih" names; whichever loaded
// second got no styling at all (Omar's phone: an unstyled habits card). This fails if two add-ons share a name again.
const fs = require('fs'), path = require('path');
const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
const t = (n, c, d) => { if (c) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n + (d !== undefined ? '  -- ' + JSON.stringify(d).slice(0, 400) : '')); } };
const files = fs.readdirSync(ROOT).filter((f) => /-client\.js$/.test(f));
const seen = { css: {}, ls: {}, cls: {} }, clash = [];
const note = (kind, name, file) => { const prev = seen[kind][name]; if (prev && prev !== file) clash.push(kind + ' "' + name + '": ' + prev + ' + ' + file); else seen[kind][name] = file; };
for (const f of files) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const m of src.matchAll(/s\.id = '([a-z0-9-]+-css)'/g)) note('css', m[1], f);
  for (const m of src.matchAll(/return '([a-z0-9]+_)' \+ k \+/g)) note('ls', m[1], f);
  const prefixes = new Set(); for (const m of src.matchAll(/'[.#]([a-z0-9]+)-[a-z0-9-]+\{/g)) prefixes.add(m[1]);
  for (const p of prefixes) note('cls', p, f);
}
console.log('client add-on names');
t('there are add-ons to check (' + files.length + ')', files.length >= 10);
t('no two add-ons share a style id, class prefix or saved-data prefix', clash.length === 0, clash);
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
