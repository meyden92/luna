import { SettingsPanel, SettingsPanelHeader } from './settings-panel';
import styles from './sharex-panel.module.css';

/** The ShareX card: says where its config comes from. The config holds a key, which only exists while a token is being created. */
export function SharexPanel() {
  return (
    <SettingsPanel>
      <SettingsPanelHeader
        icon={
          <img
            src="/sharex.png"
            alt=""
            className={styles.icon}
          />
        }
        title="ShareX"
        description="Create an upload token below and download its config. Double-click it, and ShareX uploads straight to LunaShare."
      />
    </SettingsPanel>
  );
}
