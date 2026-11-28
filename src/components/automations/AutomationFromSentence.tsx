import { useMutation, useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { assistantStatusQueryOptions } from '@/components/assistant/assistant-status';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { SENTENCE_MAX_LENGTH } from '@/schemas/flow-schema';
import { createFlowFromSentence } from '@/server/fns/flows';
import styles from './AutomationFromSentence.module.css';

type CreatedFlow = NonNullable<Awaited<ReturnType<typeof createFlowFromSentence>>['flow']>;

type AutomationFromSentenceProps = {
  onCreated: (flow: CreatedFlow) => void;
};

/**
 * One sentence in, an Automation the Assistant wrote out, stored switched off.
 * Problems are listed under the sentence, which stays for editing. Renders
 * nothing while the Assistant is disabled.
 */
function AutomationFromSentence({ onCreated }: AutomationFromSentenceProps) {
  const { data: assistant } = useQuery(assistantStatusQueryOptions);
  const [sentence, setSentence] = useState('');
  const [problems, setProblems] = useState<string[]>([]);

  const draft = useMutation({
    mutationFn: (text: string) => createFlowFromSentence({ data: { sentence: text } }),
    onMutate: () => setProblems([]),
    onSuccess: (result) => {
      if (!result.flow) {
        setProblems(result.problems ?? []);
        return;
      }
      setSentence('');
      onCreated(result.flow);
    },
    onError: (error) => setProblems([error.message]),
  });

  if (assistant?.enabled !== true) return null;

  return (
    <form
      className={styles.root}
      onSubmit={(event) => {
        event.preventDefault();
        if (sentence.trim()) draft.mutate(sentence);
      }}
    >
      <Textarea
        value={sentence}
        maxLength={SENTENCE_MAX_LENGTH}
        rows={3}
        aria-label="Describe an automation"
        placeholder="e.g. Move uploaded invoices to Taxes and make them private"
        onChange={(event) => setSentence(event.target.value)}
      />
      <p className={styles.note}>The names of your folders are sent to the Assistant with your sentence.</p>
      <Button
        type="submit"
        size="sm"
        variant="outline"
        disabled={draft.isPending || !sentence.trim()}
      >
        <Sparkles />
        {draft.isPending ? 'Writing…' : 'Write automation'}
      </Button>
      {problems.length > 0 ? (
        <ul
          className={styles.problems}
          aria-label="Problems with this sentence"
        >
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
    </form>
  );
}

export { AutomationFromSentence };
