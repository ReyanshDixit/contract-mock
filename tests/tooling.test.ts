import { ESLint } from 'eslint';
import { expect, expectTypeOf, it } from 'vitest';

it('requires callers to handle missing array entries', () => {
  const items: string[] = [];
  expect(items[0]).toBeUndefined();
  expectTypeOf(items[0]).toEqualTypeOf<string | undefined>();
});

it('rejects explicit any and unhandled promises in TypeScript sources', async () => {
  const eslint = new ESLint();
  const [result] = await eslint.lintText('const value: any = 1; Promise.resolve(value);', {
    filePath: import.meta.filename,
  });
  expect(result?.messages.map(({ ruleId }) => ruleId)).toEqual(
    expect.arrayContaining([
      '@typescript-eslint/no-explicit-any',
      '@typescript-eslint/no-floating-promises',
    ]),
  );
});
