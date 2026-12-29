import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { createLogger, keepLogContext, withLogContext } from './logger';

const log = createLogger('test');
const nodeEnv = process.env.NODE_ENV;
let written: string[] = [];
const output = spyOn(console, 'error');

beforeEach(() => {
  process.env.NODE_ENV = 'production';
  written = [];
  output.mockImplementation((line: string) => {
    written.push(line);
  });
});

afterEach(() => {
  process.env.NODE_ENV = nodeEnv;
  output.mockReset();
});

const lines = () => written.map((line) => JSON.parse(line));

describe('the log in production', () => {
  test('is one JSON object per line, with the stack and cause of an error', () => {
    log.error('Storing failed', { fileId: 'f1', error: new Error('outer\nmessage', { cause: new Error('inner') }) });

    expect(written[0]).not.toContain('\n');
    expect(lines()).toMatchObject([
      {
        level: 'error',
        scope: 'test',
        message: 'Storing failed',
        fileId: 'f1',
        error: { name: 'Error', message: 'outer\nmessage', stack: expect.stringContaining('logger.test.ts'), cause: { message: 'inner' } },
      },
    ]);
  });

  test('carries the request id through work the request leaves behind', async () => {
    let background = Promise.resolve();
    withLogContext({ requestId: 'r1' }, () => {
      background = new Promise<void>((resolve) => setTimeout(resolve, 5)).then(() => log.error('later'));
    });
    await background;
    log.error('outside');

    expect(lines().map((line) => line.requestId)).toEqual(['r1', undefined]);
  });

  test('a queued job keeps the request that queued it, whoever starts it', () => {
    const job = withLogContext({ requestId: 'r1' }, () => keepLogContext(() => log.error('job')));
    withLogContext({ requestId: 'r2' }, job);

    expect(lines()[0].requestId).toBe('r1');
  });
});
