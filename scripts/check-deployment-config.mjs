import { deploymentPreflight } from '../lib/deployment-preflight.ts';

const args = process.argv.slice(2);
const profile = args[0] === '--profile' ? args[1] : undefined;
if (args.length !== 2 || !['preview', 'sandbox', 'live'].includes(profile)) {
  process.stderr.write('Usage: npm run check:deployment-config -- --profile preview|sandbox|live\nConfiguration is read only from the process environment. No files or services are modified.\n');
  process.exitCode = 2;
} else {
  const result = deploymentPreflight(process.env, profile);
  process.stdout.write(`Fangcun ${profile}: offline configuration inspection\n`);
  for (const check of result.checks) process.stdout.write(`${check.passed ? 'PASS' : 'FAIL'} ${check.id}: ${check.message}\n`);
  process.stdout.write(`\n${result.configurationPassed ? 'Structural configuration checks passed.' : 'Configuration issues remain.'} External acceptance is still required:\n`);
  for (const item of result.requiresExternalAcceptance) process.stdout.write(`- ${item}\n`);
  process.exitCode = result.configurationPassed ? 0 : 1;
}
