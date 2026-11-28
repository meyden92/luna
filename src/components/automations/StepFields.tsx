import { useQuery } from '@tanstack/react-query';
import { assistantStatusQueryOptions } from '@/components/assistant/assistant-status';
import { Input } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TagChipInput } from '@/components/ui/TagChipInput';
import { Textarea } from '@/components/ui/textarea';
import {
  CONDITION_FIELD_LABELS,
  CONDITION_FIELDS,
  type ConditionField,
  MAX_TAGS_PER_STEP,
  type StepNode,
  TRIGGER_LABELS,
  TRIGGER_TYPES,
  type TriggerType,
} from '@/libs/flows/linear-flow';
import { QUESTION_MAX_LENGTH } from '@/schemas/flow-schema';
import styles from './StepFields.module.css';

type FolderOption = { id: string; name: string };

/*
 * Base UI's SelectValue renders the raw value unless the Select root is handed
 * the options, so these triggers would read "upload" and "title" rather than
 * their labels. Same reason the folder select below builds its items inline.
 */
const TRIGGER_ITEMS = TRIGGER_TYPES.map((trigger) => ({ value: trigger, label: TRIGGER_LABELS[trigger] }));
const ANALYSED_HINT = 'Titles and tags set by the Assistant are only visible to “A file is analysed”.';
const CONDITION_FIELD_ITEMS = CONDITION_FIELDS.map((field) => ({ value: field, label: CONDITION_FIELD_LABELS[field] }));

/**
 * The "When" select. Its width is fixed so the longest trigger label fits on one line. "A file is analysed"
 * is only offered while the Assistant is enabled, but stays listed for an Automation that already uses it.
 */
function TriggerField({ value, onChange }: { value: TriggerType; onChange: (trigger: TriggerType) => void }) {
  const { data: assistant } = useQuery(assistantStatusQueryOptions);
  const assistantEnabled = assistant?.enabled === true;
  const offered = TRIGGER_ITEMS.filter((item) => item.value !== 'analysed' || assistantEnabled || value === 'analysed');
  return (
    <>
      <Select
        items={offered}
        value={value}
        onValueChange={(next: string | null) => next && onChange(next as TriggerType)}
      >
        <SelectTrigger
          size="sm"
          aria-label="Trigger"
          className={styles.triggerSelect}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {offered.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {value === 'upload' && assistantEnabled ? <span className={styles.note}>{ANALYSED_HINT}</span> : null}
    </>
  );
}

/**
 * The editable part of a step card, one branch per node type. The card shell owns
 * the row layout, so each branch only returns its controls.
 */
function StepFields({ step, folders, onChange }: { step: StepNode; folders: FolderOption[]; onChange: (step: StepNode) => void }) {
  if (step.type === 'condition') {
    return (
      <>
        <Select
          items={CONDITION_FIELD_ITEMS}
          value={step.config.field}
          onValueChange={(next: string | null) => next && onChange({ ...step, config: { ...step.config, field: next as ConditionField } })}
        >
          <SelectTrigger
            size="sm"
            aria-label="Field to check"
            className={styles.fieldSelect}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CONDITION_FIELD_ITEMS.map((item) => (
              <SelectItem
                key={item.value}
                value={item.value}
              >
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span>contains</span>
        <Input
          value={step.config.contains}
          aria-label="Text to look for"
          placeholder="e.g. screenshot"
          className={styles.textInput}
          onChange={(event) => onChange({ ...step, config: { ...step.config, contains: event.target.value } })}
        />
      </>
    );
  }

  if (step.type === 'route-folder') {
    // Without a folder there is nowhere to move files, and the step cannot be saved.
    if (folders.length === 0) return <span className={styles.note}>Create a folder in Files first.</span>;

    return (
      <Select
        items={folders.map((folder) => ({ value: folder.id, label: folder.name }))}
        value={step.config.folderId || null}
        onValueChange={(next: string | null) => next && onChange({ ...step, config: { folderId: next } })}
      >
        <SelectTrigger
          size="sm"
          aria-label="Destination folder"
          className={styles.folderSelect}
        >
          <SelectValue placeholder="Choose a folder" />
        </SelectTrigger>
        <SelectContent>
          {folders.map((folder) => (
            <SelectItem
              key={folder.id}
              value={folder.id}
            >
              {folder.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  if (step.type === 'tag') {
    return (
      <TagChipInput
        tags={step.config.tags}
        max={MAX_TAGS_PER_STEP}
        onChange={(tags) => onChange({ ...step, config: { tags } })}
      />
    );
  }

  if (step.type === 'question') {
    return (
      <Textarea
        value={step.config.question}
        maxLength={QUESTION_MAX_LENGTH}
        rows={2}
        aria-label="Question for the Assistant"
        placeholder="e.g. Is this an invoice?"
        className={styles.questionInput}
        onChange={(event) => onChange({ ...step, config: { question: event.target.value } })}
      />
    );
  }

  return (
    <Segmented
      label="Visibility"
      value={step.config.private ? 'private' : 'public'}
      onValueChange={(next) => onChange({ ...step, config: { private: next === 'private' } })}
      items={[
        { value: 'private', label: 'Only me' },
        { value: 'public', label: 'Anyone with the link' },
      ]}
    />
  );
}

export { type FolderOption, StepFields, TriggerField };
