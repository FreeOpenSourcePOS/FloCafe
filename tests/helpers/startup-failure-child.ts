import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as path from 'node:path';

export interface StartupFailureChildOptions {
  label: string;
  startupRace?: boolean;
  startupFailureRace?: boolean;
  backgroundLaunch?: boolean;
  newerDbMode?: string;
}

export async function runStartupFailureChild(options: StartupFailureChildOptions): Promise<void> {
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
  };
  if (options.startupRace) childEnv.FLO_STARTUP_RACE = '1';
  else delete childEnv.FLO_STARTUP_RACE;
  if (options.startupFailureRace) childEnv.FLO_STARTUP_FAILURE_RACE = '1';
  else delete childEnv.FLO_STARTUP_FAILURE_RACE;
  if (options.backgroundLaunch) childEnv.FLOCAFE_BACKGROUND_LAUNCH = '1';
  else delete childEnv.FLOCAFE_BACKGROUND_LAUNCH;
  if (options.newerDbMode) childEnv.FLO_STARTUP_NEWER_DB_MODE = options.newerDbMode;
  else delete childEnv.FLO_STARTUP_NEWER_DB_MODE;

  const testsDir = path.resolve(__dirname, '..');
  const child = spawn(
    process.execPath,
    [
      '-r',
      path.join(testsDir, 'register-tsx.cjs'),
      path.join(testsDir, 'startup-failure-child.cjs'),
    ],
    {
      cwd: path.resolve(testsDir, '..'),
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const formatOutput = () => (stderr ? `${stdout}\n${stderr}` : stdout);
  try {
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          reject(new Error(`${options.label} timed out: ${formatOutput()}`));
        }, 20_000);
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once('close', (exitCode, exitSignal) => {
          clearTimeout(timer);
          resolve([exitCode, exitSignal]);
        });
      },
    );
    const output = formatOutput();
    assert.equal(signal, null, `${options.label} exited by signal: ${output}`);
    assert.equal(code, 0, `${options.label} failed: ${output}`);
    const resultLine = stdout.trim().split('\n').at(-1) || '';
    assert.equal(
      JSON.parse(resultLine).passed,
      true,
      `${options.label} reported passed=false: ${output}`,
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}
