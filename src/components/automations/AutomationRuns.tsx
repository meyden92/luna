import { useQuery } from '@tanstack/react-query';
import { formatDistanceToNow } from 'date-fns';
import { ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { STEP_LABELS, type StepType } from '@/libs/flows/linear-flow';
import { queryKeys } from '@/libs/query-keys';
import { listFlowRuns } from '@/server/fns/flows';
import styles from './AutomationRuns.module.css';

type Run = Awaited<ReturnType<typeof listFlowRuns>>[number];

const stepLabel = (nodeType: string) => STEP_LABELS[nodeType as StepType] ?? nodeType;

const formatDuration = (ms: number | null) => (ms === null ? '' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * The Runs of one automation, newest first. The list mounts when the section is
 * opened, so every opening fetches again.
 */
function AutomationRuns({ flowId }: { flowId: string }) {
  return (
    <Collapsible className={styles.section}>
      <CollapsibleTrigger className={styles.sectionTrigger}>
        <ChevronRight
          size={14}
          className={styles.chevron}
        />
        Runs
      </CollapsibleTrigger>
      <CollapsibleContent>
        <RunList flowId={flowId} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function RunList({ flowId }: { flowId: string }) {
  const {
    data: runs,
    isPending,
    isError,
  } = useQuery({
    queryKey: queryKeys.automations.runs(flowId),
    queryFn: () => listFlowRuns({ data: { id: flowId } }),
    staleTime: 0,
  });

  if (isPending) return <p className={styles.note}>Loading…</p>;
  if (isError) return <p className={styles.note}>Could not load the runs.</p>;
  if (runs.length === 0) return <p className={styles.note}>This automation has not run yet.</p>;

  return (
    <ul className={styles.runs}>
      {runs.map((run) => (
        <li key={run.id}>
          <RunRow run={run} />
        </li>
      ))}
    </ul>
  );
}

function RunRow({ run }: { run: Run }) {
  return (
    <Collapsible className={styles.run}>
      <CollapsibleTrigger className={styles.runTrigger}>
        <Badge variant={run.status === 'failed' ? 'destructive' : run.status === 'success' ? 'secondary' : 'outline'}>{run.status}</Badge>
        <span>{formatDistanceToNow(new Date(run.startedAt), { addSuffix: true })}</span>
        <span className={styles.meta}>
          {formatDuration(run.duration)}
          {run.duration === null ? '' : ' · '}
          {run.itemCount} {run.itemCount === 1 ? 'file' : 'files'}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ol
          className={styles.steps}
          aria-label="Steps of this run"
        >
          {run.logs.map((log) => (
            <li
              key={log.nodeId}
              className={styles.step}
              data-status={log.status}
            >
              <b>{stepLabel(log.nodeType)}</b>
              <span className={styles.stepStatus}>{log.status}</span>
              <span>{log.message}</span>
              {log.answers?.length ? (
                <ul className={styles.answers}>
                  {log.answers.map((answer) => (
                    <li key={answer.fileId}>
                      {answer.title}: {answer.answer} ({answer.reason})
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
}

export { AutomationRuns };
