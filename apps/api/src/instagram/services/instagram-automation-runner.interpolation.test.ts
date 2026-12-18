import assert from 'node:assert/strict';
import test from 'node:test';

// Pure unit test of escapeRegExp + interpolateExecutionVariables logic (#62)
function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function interpolateExecutionVariables(
  template: string,
  executionVariables: Record<string, unknown>,
): string {
  let result = template;
  for (const [varName, varVal] of Object.entries(executionVariables)) {
    const safeVar = escapeRegExp(varName);
    const replacement = () => String(varVal);
    result = result.replace(new RegExp(`\\{\\{${safeVar}\\}\\}`, 'gi'), replacement);
    result = result.replace(new RegExp(`\\{${safeVar}\\}`, 'gi'), replacement);
  }
  return result;
}

test('escapes regex metacharacters in variable names without throwing (#62)', () => {
  const vars = {
    'price($)': '$19.99',
    'item[0]': 'Widget',
    promo_code: 'SAVE20',
  };

  assert.equal(
    interpolateExecutionVariables('Cost {{price($)}} for {item[0]} with {{PROMO_CODE}}', vars),
    'Cost $19.99 for Widget with SAVE20',
  );
  assert.equal(
    interpolateExecutionVariables('Single braces: {price($)} and {promo_code}', vars),
    'Single braces: $19.99 and SAVE20',
  );
});
