/**
 * Settings → Classification: the class a new document starts at. It is given silently when the document is made (no
 * prompt); the right panel shows it and changes it at any time. Palette: blue, orange, purple, each with its own shape and words.
 */
import { CLASS_CHOICES, DEFAULT_CHOICES } from '@/state/documentClassText';
import { settingsSections } from '../registry';
import { updateSetting, useSetting } from '../store';
import { Card, Row, SettingsPage } from '../ui';

export default function ClassificationSection() {
  const section = settingsSections().find((item) => item.id === 'classification')!;
  const level = useSetting('classification.default');
  const choices = CLASS_CHOICES.filter((choice) => DEFAULT_CHOICES.includes(choice.id));
  return (
    <SettingsPage section={section}>
      <Card title="New documents" id="classification-default" description="Every new document gets this class when it is made, without asking. Change a document's class later in its Properties panel.">
        <Row label="Default class" hint="Internal: Grok can read and edit it, and it can go in a private share. Confidential: Grok cannot see it and it stays out of every share and export. Public is never a default: you choose it for one document, after a warning." setting="classification.default">
          <div role="radiogroup" aria-label="Default class" id="classification-default-choices" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {choices.map((choice) => {
              const on = level === choice.id;
              return (
                <button key={choice.id} type="button" role="radio" aria-checked={on} data-class={choice.id} onClick={() => void updateSetting('classification.default', choice.id as 'internal' | 'confidential')}
                  style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 12px', borderRadius: 8, cursor: 'pointer', font: 'inherit', color: 'inherit', background: 'rgba(127,127,127,.08)',
                    border: `2px solid ${choice.color}`, outline: on ? `2px solid ${choice.color}` : 'none', outlineOffset: 2 }}>
                  <span aria-hidden style={{ color: choice.color, fontSize: 18, lineHeight: 1 }}>{choice.shape}</span>
                  <b>{choice.label}</b>{on ? <span style={{ fontSize: 12, opacity: 0.85 }}>(default)</span> : null}
                </button>
              );
            })}
          </div>
        </Row>
      </Card>
    </SettingsPage>
  );
}
