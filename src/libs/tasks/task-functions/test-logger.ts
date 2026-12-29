import { throwIfAborted, waitFor } from '@/libs/abort';
import { createLogger } from '@/libs/logger';
import type { TaskFunction } from '@/types/tasks';

const log = createLogger('test-logger');

export const testLoggerTask: TaskFunction = async (...args) => {
  const { signal } = args[args.length - 1];
  const startTime = Date.now();
  const steps: string[] = [];

  log.info('Starting');
  steps.push('Started test logger task');

  // Simulate some processing time
  await waitFor(1000, signal);

  log.info('Generating random data');
  const randomData = Math.floor(Math.random() * 1000);
  steps.push(`Generated random data: ${randomData}`);

  log.info('Simulating work');

  // Simulate different types of work
  for (let i = 1; i <= 3; i++) {
    throwIfAborted(signal);
    log.info('Processing a step', { step: i });
    steps.push(`Completed processing step ${i}`);
    await waitFor(300, signal);
  }

  // Random chance of warning
  if (randomData > 800) {
    log.warn('High random value detected, proceeding with caution', { randomData });
    steps.push('Warning: High random value detected');
  }

  const processingTime = Date.now() - startTime;

  log.info('Completed', { ms: processingTime });
  steps.push(`Task completed in ${processingTime}ms`);

  const summary = `Test logger task completed: processed ${randomData} with ${steps.length} steps`;

  return {
    summary,
    details: {
      steps,
      randomData,
      processingTime,
    },
  };
};
