#!/usr/bin/env node
/**
 * CLI snapshot runner for the /usage-status skill.
 * Usage:
 *   node snapshot.mjs [--conv <id>] [--limit <tokens>] [--lang zh|en] [--json] [--no-quota]
 */
import { buildSnapshot } from '../../../lib/telemetry.mjs';

function parseArgs(argv) {
  const opts = {
    conversationId: null,
    overrideLimit: null,
    lang: 'zh',
    json: false,
    includeQuota: true,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') opts.json = true;
    else if (arg === '--no-quota') opts.includeQuota = false;
    else if (arg === '--conv' && argv[i + 1]) opts.conversationId = argv[++i];
    else if (arg === '--limit' && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 16_000) opts.overrideLimit = Math.round(n);
    } else if (arg === '--lang' && argv[i + 1]) {
      opts.lang = argv[++i] === 'en' ? 'en' : 'zh';
    }
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const snapshot = await buildSnapshot(opts);

if (opts.json) {
  const { rawQuota, ...clean } = snapshot;
  if (clean.quota && 'raw' in clean.quota) {
    const { raw, ...qRest } = clean.quota;
    clean.quota = qRest;
  }
  process.stdout.write(`${JSON.stringify(clean, null, 2)}\n`);
} else {
  process.stdout.write(`${snapshot.ascii}\n`);
}
