#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

function gh(args) {
  const ghPath = process.env.GH_PATH || join(homedir(), '.local', 'bin', 'gh');
  return JSON.parse(execFileSync(ghPath, ['api', ...args], { encoding: 'utf8' }));
}

const repo = process.env.GITHUB_REPOSITORY || 'sawsansafi2000/Agent-Dashboard';
const rulesets = gh([`repos/${repo}/rulesets`]);
const active = rulesets.find(rule => rule.name === 'Protect main' && rule.enforcement === 'active');
if (!active) {
  console.error('GitHub ruleset "Protect main" ist nicht aktiv.');
  process.exit(1);
}
const details = gh([`repos/${repo}/rulesets/${active.id}`]);
const types = new Set(details.rules.map(rule => rule.type));
for (const required of ['pull_request', 'required_status_checks', 'non_fast_forward', 'deletion']) {
  if (!types.has(required)) {
    console.error(`Fehlende GitHub-Regel: ${required}`);
    process.exit(1);
  }
}
console.log(`GitHub-Schutz aktiv: ${active.name} (${active.id})`);
