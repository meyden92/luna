import { sql } from 'drizzle-orm';
import { db } from '../client';

/** Whether the database answers a query within `timeoutMs`. Never throws. */
export async function databaseResponds(timeoutMs: number): Promise<boolean> {
  const answered = db.execute(sql`select 1`).then(
    () => true,
    () => false,
  );
  // The pool waits for a connection without a limit of its own.
  const timedOut = new Promise<false>((resolve) => setTimeout(resolve, timeoutMs, false));
  return Promise.race([answered, timedOut]);
}
