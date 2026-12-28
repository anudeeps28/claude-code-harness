// The one folder of the harness in the person's home: HARNESS_HOME, else ~/.harness, as the worker reads it.
import path from 'node:path';

type Environment = Readonly<Record<string, string | undefined>>;

export const harnessHome = (env: Environment, userHome: string): string =>
  env['HARNESS_HOME'] || path.join(userHome, '.harness');
