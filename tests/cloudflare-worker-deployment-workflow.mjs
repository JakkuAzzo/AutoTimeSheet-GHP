import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflow = fs.readFileSync(path.join(repo, '.github', 'workflows', 'deploy-cloudflare-worker.yml'), 'utf8');
const config = fs.readFileSync(path.join(repo, 'cloudflare-worker', 'wrangler.toml'), 'utf8');

const triggers = workflow.split('\non:\n')[1].split('\npermissions:')[0];
assert.deepEqual(triggers.match(/^  \S.*$/gm), ['  workflow_dispatch:']);
assert.match(triggers, /^      approved_sha:\n(?:        description: .*\n)?        required: true\n        type: string$/m);
const jobs = workflow.split('\njobs:\n')[1];
assert.deepEqual(jobs.match(/^  \S.*$/gm), ['  deploy:']);
const [settings, steps] = jobs.split('\n    steps:\n');
assert.ok(settings.includes("    if: github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.approved_sha == github.sha"));
assert.match(settings, /^    environment: production$/m);

// Require exact, case-sensitive comparisons before checkout or any provider action.
const guard = 'test "$GITHUB_REF" = "refs/heads/main" && test "$GITHUB_SHA" = "$APPROVED_SHA"';
assert.ok(steps.startsWith([
  '      - name: Verify exact release ref and commit',
  '        shell: bash',
  '        env:',
  '          APPROVED_SHA: ${{ inputs.approved_sha }}',
  '        run: |',
  '          ' + guard,
  '',
  '      - name: Check out repository',
  '        uses: actions/checkout@v6\n'
].join('\n')), 'the exact release check must be the first step');
assert.match(workflow, /cloudflare\/wrangler-action@v4/);
assert.match(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
assert.match(workflow, /vars\.CLOUDFLARE_ACCOUNT_ID/);
assert.match(workflow, /d1 migrations apply gmt-portal --remote/);
assert.match(workflow, /command:\s*deploy --config cloudflare-worker\/wrangler\.toml --keep-vars/);
assert.match(workflow, /npm run test:xero:integration-contract/);
assert.match(config, /\[secrets\][\s\S]*required\s*=\s*\[[^\]]*"PRIVATE_TIMESHEET_ADMIN_GROUP_ID"/);
assert.match(config, /"PRIVATE_TIMESHEET_SITE_OWNER_GROUP_ID"/);
assert.match(config, /"PRIVATE_TIMESHEET_ADMIN_USERS_JSON"/);
assert.match(config, /TIMESHEET_PRIVATE_ROUTE_RESOLVER_ENABLED\s*=\s*"false"/);
assert.doesNotMatch(config, /^\s*DISPATCH_ENABLED\s*=/m, 'preserve the deployed schedule switch');
assert.match(config, /^PAY_MONTH_REPLAY_READY\s*=\s*"false"$/m);
assert.doesNotMatch(config, /^[A-Z0-9_]+\s*=\s*"[^"]*@[^\"]*"/m, 'tenant user addresses must not be stored in Worker source config');

console.log('Cloudflare Worker GitHub deployment workflow contract: PASS');
