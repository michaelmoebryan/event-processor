import {
  spawnSync,
  type SpawnSyncReturns,
  type StdioOptions,
} from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type FoundryTool = 'anvil' | 'cast' | 'forge';

const require = createRequire(import.meta.url);

const architectureName = (): string => {
  if (process.arch === 'x64') {
    return 'amd64';
  }
  if (process.arch === 'arm64') {
    return 'arm64';
  }
  throw new Error(`Unsupported architecture: ${process.arch}`);
};

export const resolveFoundryBinary = (tool: FoundryTool): string => {
  if (!['darwin', 'linux', 'win32'].includes(process.platform)) {
    throw new Error(`Unsupported platform: ${process.platform}`);
  }
  if (process.platform === 'win32' && process.arch !== 'x64') {
    throw new Error(`Unsupported Windows architecture: ${process.arch}`);
  }

  const packageName = `@foundry-rs/${tool}-${process.platform}-${architectureName()}`;
  const binaryName = process.platform === 'win32' ? `${tool}.exe` : tool;
  return require.resolve(`${packageName}/bin/${binaryName}`);
};

export const runFoundrySync = (
  tool: FoundryTool,
  arguments_: string[],
  stdio: StdioOptions = 'inherit',
): SpawnSyncReturns<Buffer> =>
  spawnSync(resolveFoundryBinary(tool), arguments_, { stdio });

const invokedPath = process.argv[1];
if (
  invokedPath &&
  resolve(invokedPath) === resolve(fileURLToPath(import.meta.url))
) {
  const [tool, ...arguments_] = process.argv.slice(2);
  if (tool !== 'anvil' && tool !== 'cast' && tool !== 'forge') {
    console.error(
      'Usage: tsx scripts/foundryBinary.ts <forge|cast|anvil> [...args]',
    );
    process.exitCode = 1;
  } else {
    const result = runFoundrySync(tool, arguments_);
    if (result.error) {
      throw result.error;
    }
    process.exitCode = result.status ?? 1;
  }
}
