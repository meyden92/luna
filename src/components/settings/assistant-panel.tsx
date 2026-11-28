import { useState } from 'react';
import { Segmented } from '@/components/ui/segmented';
import { Switch } from '@/components/ui/switch';
import { useAppMutation } from '@/hooks/use-app-mutation';
import type { Locale } from '@/libs/locales';
import { settingsOverviewQuery } from '@/routes/_dashboard/_settings';
import { updateUserProfile } from '@/server/fns/user';
import { SettingsPanel, SettingsPanelHeader } from './settings-panel';
import { SettingsRow } from './settings-row';

const LANGUAGE_ITEMS: { value: Locale; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'de', label: 'Deutsch' },
];

interface AssistantPanelProps {
  enabled: boolean;
  language: Locale;
}

/** The User's Assistant switch and reply language, each saved as soon as it changes. */
export function AssistantPanel({ enabled, language }: AssistantPanelProps) {
  const [isEnabled, setIsEnabled] = useState(enabled);
  const [replyLanguage, setReplyLanguage] = useState(language);

  const save = useAppMutation(updateUserProfile, {
    successMessage: 'Assistant settings saved',
    invalidates: [settingsOverviewQuery.queryKey],
    onError: () => {
      setIsEnabled(enabled);
      setReplyLanguage(language);
    },
  });

  return (
    <SettingsPanel>
      <SettingsPanelHeader
        title="Assistant"
        description="Gives new images a descriptive title and tags, and lets you find them by what they show and the text in them. Each analysed image is sent to Anthropic."
      />
      <SettingsRow
        label="Analyse new images"
        hint="Never for images you upload as private, or through a token that does not allow it."
      >
        <Switch
          aria-label="Analyse new images"
          checked={isEnabled}
          disabled={save.isPending}
          onCheckedChange={(checked) => {
            setIsEnabled(checked);
            save.mutate({ assistantEnabled: checked });
          }}
        />
      </SettingsRow>
      <SettingsRow
        label="Language"
        hint="Text found in an image is kept as written."
      >
        <Segmented
          label="Assistant language"
          items={LANGUAGE_ITEMS}
          value={replyLanguage}
          onValueChange={(value) => {
            setReplyLanguage(value);
            save.mutate({ assistantLanguage: value });
          }}
        />
      </SettingsRow>
    </SettingsPanel>
  );
}
