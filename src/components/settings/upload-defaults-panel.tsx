import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toast } from 'sonner';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useAppMutation } from '@/hooks/use-app-mutation';
import { settingsOverviewQuery } from '@/routes/_dashboard/_settings';
import type { SettingsOverview } from '@/server/fns/dashboard/settings-overview';
import { updateTokenSettings } from '@/server/fns/user';
import { SettingsPanel, SettingsPanelHeader } from './settings-panel';
import { SettingsRow } from './settings-row';
import styles from './upload-defaults-panel.module.css';

const ROOT_FOLDER_VALUE = '__root__';

type Token = SettingsOverview['tokens'][number];

interface UploadDefaultsPanelProps {
  tokens: Token[];
  folders: { id: string; name: string }[];
  /** Whether the instance runs the Assistant, which the per-token switches are about. */
  assistantEnabled: boolean;
}

/**
 * "Defaults for new uploads": the folder applies to every one of the owner's
 * upload tokens at once — the folder ShareX and the Upload button should
 * default to, not a setting per token — read from the first token and written
 * to all of them. Only "Allow Assistant" is set per token.
 */
export function UploadDefaultsPanel({ tokens, folders, assistantEnabled }: UploadDefaultsPanelProps) {
  const queryClient = useQueryClient();
  const primary = tokens[0] ?? null;
  const [isSaving, setIsSaving] = useState(false);

  const { mutateAsync: saveTokenSettings } = useAppMutation(updateTokenSettings, { errorMessage: false });

  // The server takes every setting of a token at once, so each save resends the ones it does not change.
  const saveTokens = async (targets: Token[], partial: { folderId?: string | null; allowAssistant?: boolean }) => {
    setIsSaving(true);
    try {
      await Promise.all(
        targets.map((token) =>
          saveTokenSettings({
            tokenId: token.id,
            compressImage: token.compressImage,
            convertToJpeg: token.convertToJpeg,
            jpegQuality: token.jpegQuality,
            flowId: token.flowId,
            folderId: partial.folderId !== undefined ? partial.folderId : token.folderId,
            allowAssistant: partial.allowAssistant ?? token.allowAssistant,
          }),
        ),
      );
      await queryClient.invalidateQueries({ queryKey: settingsOverviewQuery.queryKey });
    } catch {
      toast.error('Could not update upload defaults');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <SettingsPanel>
      <SettingsPanelHeader
        title="Defaults for new uploads"
        description="Applies to ShareX and the Upload button."
      />
      <SettingsRow label="Folder">
        {/* Base UI's SelectValue renders the raw value unless the root is handed the
            options, so the trigger would read a folder's UUID rather than its name. */}
        <Select
          items={[
            { value: ROOT_FOLDER_VALUE, label: 'Not in a folder' },
            ...folders.map((folder) => ({ value: folder.id, label: folder.name })),
          ]}
          value={primary?.folderId ?? ROOT_FOLDER_VALUE}
          onValueChange={(value) => void saveTokens(tokens, { folderId: value === ROOT_FOLDER_VALUE ? null : value })}
          disabled={!primary || isSaving}
        >
          <SelectTrigger
            size="sm"
            className={styles.select}
          >
            <SelectValue placeholder="Not in a folder" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ROOT_FOLDER_VALUE}>Not in a folder</SelectItem>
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
      </SettingsRow>
      <SettingsRow
        label="Who can open links"
        hint="Not configurable yet — new uploads keep their current visibility."
      >
        <ToggleGroup
          variant="outline"
          size="sm"
          value={['public']}
          disabled
        >
          <ToggleGroupItem value="public">Anyone with the link</ToggleGroupItem>
          <ToggleGroupItem value="private">Only me</ToggleGroupItem>
        </ToggleGroup>
      </SettingsRow>
      {assistantEnabled && tokens.length > 0 && (
        <SettingsRow
          label="Allow Assistant"
          hint="Images uploaded through a token that is off are never analysed."
        >
          <div className={styles.tokenSwitches}>
            {tokens.map((token) => (
              <label
                key={token.id}
                className={styles.tokenSwitch}
              >
                <Switch
                  aria-label={`Allow Assistant for ${token.name}`}
                  checked={token.allowAssistant}
                  disabled={isSaving}
                  onCheckedChange={(checked) => void saveTokens([token], { allowAssistant: checked })}
                />
                {token.name}
              </label>
            ))}
          </div>
        </SettingsRow>
      )}
      {!primary && <p className={styles.hint}>Create an upload token above to set defaults.</p>}
    </SettingsPanel>
  );
}
