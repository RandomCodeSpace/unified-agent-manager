import { useApp } from '../common';
import { OutputStyleSettings } from '../OutputStyles';
import { PendingSection, Section, type AddSetting, type SearchSources, type SettingsSave } from './parts';

export function searchOutputStyles(add: AddSetting, { settings, meta }: SearchSources) {
  add(
    'output-styles',
    'output-style-default',
    'Default style',
    'tone formatting',
    settings.output_style || "Copilot's own",
    ["Copilot's own", ...[...(meta?.output_styles ?? []), ...(settings.output_styles ?? [])].map((s) => s.name)],
  );
}

export function OutputStylesPage({ saving, save }: Readonly<Pick<SettingsSave, 'saving' | 'save'>>) {
  const { settings, meta, loaded } = useApp();
  return loaded ? (
    <Section
      id="output-style"
      title="Output styles"
      help="How agents write their replies: tone, length, formatting. A style replaces Copilot's own style instructions rather than adding to them, so it costs only its own length in the context. New threads use a change; a started thread keeps the style it began with."
    >
      <OutputStyleSettings settings={settings} builtin={meta?.output_styles} saving={saving} onSave={save} />
    </Section>
  ) : (
    <PendingSection id="output-style" title="Output styles" label="Loading settings…" />
  );
}
