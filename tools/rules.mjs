#!/usr/bin/env node
// Print the rules bundle and rules_hash built from this checkout. Compare with <engine>/rules and the pre-round proof.
//   node tools/rules.mjs [--json]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { rules } = require('../src/rules.js');
const r = rules();
if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2)); else console.log(r.rules_hash);
