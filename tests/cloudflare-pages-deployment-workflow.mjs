import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workflowPath = path.join(repo, '.github', 'workflows', 'deploy-cloudflare-pages.yml');
const workflow = fs.readFileSync(workflowPath, 'utf8');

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
assert.match(workflow, /contents:\s*read/);
assert.match(workflow, /deployments:\s*write/);
assert.match(workflow, /npm run test:pages:public-root/);
assert.match(workflow, /tools\/build-cloudflare-pages\.mjs \.\/dist\/gmt-pages/);
assert.match(workflow, /cloudflare\/wrangler-action@v4/);
assert.match(workflow, /secrets\.CLOUDFLARE_API_TOKEN/);
assert.match(workflow, /vars\.CLOUDFLARE_ACCOUNT_ID/);
assert.match(workflow, /pages deploy \.\/dist\/gmt-pages --project-name=gmt-timesheets --branch=main/);
assert.match(workflow, /github\.token/);

console.log('Cloudflare Pages GitHub deployment workflow contract: PASS');
