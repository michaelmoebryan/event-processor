import { describe, expect, it } from 'vitest';

import {
  resolveFoundryBinary,
  runFoundrySync,
} from '../../scripts/foundryBinary.js';

describe('Foundry binary runner', () => {
  it('resolves the platform-native binary', () => {
    expect(resolveFoundryBinary('forge')).toMatch(/forge(?:\.exe)?$/);
  });

  it('propagates a native Forge command failure', () => {
    const result = runFoundrySync(
      'forge',
      ['definitely-not-a-command'],
      'pipe',
    );

    expect(result.status).not.toBe(0);
  });
});
