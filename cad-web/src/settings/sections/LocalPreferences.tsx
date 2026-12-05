import { SettingsPage } from '../ui';
import { settingsSections } from '../registry';
import LocalDiagnostics from './LocalDiagnostics';
import WorkWithBot from '@/panels/WorkWithBot';
import { isHostedWorkspace } from '@/hosted';
/** Settings → Work with a Bot: the guide (no built-in chat or AI-provider sign-in), plus local diagnostics on desktop. */
export default function LocalPreferences() {
 return <SettingsPage section={settingsSections().find(s => s.id === 'steve')!}>
  <WorkWithBot />
  {isHostedWorkspace() ? null : <LocalDiagnostics />}
 </SettingsPage>;
}
