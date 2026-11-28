import { useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Bot } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Segmented } from '@/components/ui/segmented';
import { useAppMutation } from '@/hooks/use-app-mutation';
import { ASSISTANT_MODELS, type AssistantModelId, DEFAULT_ASSISTANT_MODEL } from '@/libs/assistant/models';
import { queryKeys } from '@/libs/query-keys';
import { formatUsd } from '@/libs/studio/format';
import { saveAssistantSettings } from '@/server/fns/admin/assistant';
import styles from '../studio/ModelList.module.css';
import { assistantSettingsQueryOptions } from './queries';

type CapChoice = 'amount' | 'none';

const MODEL_ITEMS = ASSISTANT_MODELS.map((model) => ({ value: model.id, label: model.label }));
const CAP_ITEMS: { value: CapChoice; label: string }[] = [
  { value: 'amount', label: 'Monthly amount' },
  { value: 'none', label: 'No cap' },
];

function savedModel(model: string | undefined): AssistantModelId {
  return ASSISTANT_MODELS.find((candidate) => candidate.id === model)?.id ?? DEFAULT_ASSISTANT_MODEL;
}

/** The Assistant's setup: its model and the mandatory Spending cap choice. The key is set in the Vault. */
export function AssistantSettingsForm() {
  const { data } = useSuspenseQuery(assistantSettingsQueryOptions);
  const [model, setModel] = useState<AssistantModelId>(savedModel(data.saved?.model));
  // Nothing is preselected on the first visit: the cap has to be a deliberate choice.
  const [capChoice, setCapChoice] = useState<CapChoice | ''>(data.saved ? (data.saved.spendingCapUsd === null ? 'none' : 'amount') : '');
  const [amount, setAmount] = useState(data.saved?.spendingCapUsd == null ? '' : String(data.saved.spendingCapUsd));

  const save = useAppMutation(saveAssistantSettings, {
    successMessage: 'Assistant settings saved',
    invalidates: [queryKeys.adminAssistant.settings, queryKeys.assistant.status],
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (capChoice === '') return;
    save.mutate({ model, spendingCapUsd: capChoice === 'none' ? null : Number(amount) });
  };

  return (
    <div className="stack space-6">
      <div>
        <h1 className="cluster space-2 type-2xl weight-bold">
          <Bot className={styles.titleIcon} />
          Assistant settings
        </h1>
        <p className={styles.muted}>The model the Assistant uses and what it may spend each month.</p>
      </div>

      {!data.hasKey && (
        <Alert>
          <AlertDescription>
            The Assistant has no key yet. Add the Anthropic key under <Link to="/admin/settings/vault">Vault</Link>.
          </AlertDescription>
        </Alert>
      )}
      {data.hasKey && !data.saved && (
        <Alert>
          <AlertDescription>The Assistant is off until you choose a Spending cap and save.</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Model and Spending cap</CardTitle>
          <CardDescription>
            The cap counts the calls&apos; cost at list prices per calendar month (UTC). Calls in flight when it is reached may still
            finish.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="stack space-4"
            onSubmit={onSubmit}
          >
            <div className="stack space-2">
              <Label>Model</Label>
              <Segmented
                label="Model"
                items={MODEL_ITEMS}
                value={model}
                onValueChange={setModel}
              />
            </div>
            <div className="stack space-2">
              <Label>Spending cap</Label>
              <Segmented
                label="Spending cap"
                items={CAP_ITEMS}
                value={capChoice}
                onValueChange={setCapChoice}
              />
            </div>
            {capChoice === 'amount' && (
              <div className="stack space-2">
                <Label htmlFor="assistant-cap-amount">Monthly cap (USD)</Label>
                <Input
                  id="assistant-cap-amount"
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  disabled={save.isPending}
                />
              </div>
            )}
            <p className={styles.muted}>
              Spent this month: <strong>{formatUsd(data.spentUsd)}</strong>
            </p>
            <div>
              <Button
                type="submit"
                disabled={save.isPending || capChoice === ''}
              >
                Save settings
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
