import { createMiddleware } from '@tanstack/react-start';
import { env } from '@/libs/env';
import { createLogger } from '@/libs/logger';

const log = createLogger('http');

export const loggingFnMiddleware = createMiddleware({ type: 'function' }).server(async ({ next }) => {
  const start = performance.now();
  try {
    const result = await next();
    const ms = Math.round(performance.now() - start);
    if (env.NODE_ENV !== 'production') {
      log.info('Server function done', { ms });
    }
    return result;
  } catch (err) {
    const ms = Math.round(performance.now() - start);
    log.error('Server function failed', { ms, error: err });
    throw err;
  }
});

export const loggingRequestMiddleware = createMiddleware({ type: 'request' }).server(async ({ next, request }) => {
  const start = performance.now();
  const { pathname } = new URL(request.url);
  try {
    const result = await next();
    const ms = Math.round(performance.now() - start);
    if (env.NODE_ENV !== 'production') {
      log.info('Request done', { method: request.method, path: pathname, ms });
    }
    return result;
  } catch (err) {
    const ms = Math.round(performance.now() - start);
    log.error('Request failed', { method: request.method, path: pathname, ms, error: err });
    throw err;
  }
});
