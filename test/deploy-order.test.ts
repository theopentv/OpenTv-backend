import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * The Worker reads columns its migrations add (0076: shared_list_members.tracking),
 * so code deployed ahead of its schema answers 500. `npm run deploy` migrates first.
 */
describe('npm run deploy', () => {
  it('applies the remote migrations before deploying', () => {
    const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts.predeploy).toBe('npm run db:remote');
    expect(scripts['db:remote']).toBe('wrangler d1 migrations apply opentv --remote');
  });
});
