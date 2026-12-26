import { Section } from "../SettingsSection";
import { FilterEditor } from "../FilterEditor";
import { SmartLabelEditor } from "../SmartLabelEditor";
import { SmartFolderEditor } from "../SmartFolderEditor";
import { QuickStepEditor } from "../QuickStepEditor";
import { BundleSettings } from "../BundleSettings";

/** Everything that acts on mail after it arrives. */
export function MailRulesTab() {
  return (
    <>
      <Section title="Filters">
        <p className="text-xs text-text-tertiary mb-3">
          Filters automatically apply actions to new incoming emails during sync.
        </p>
        <FilterEditor />
      </Section>

      <Section title="Smart Labels" folded>
        <p className="text-xs text-text-tertiary mb-3">
          Describe what emails should get a label using plain English. AI automatically labels matching emails during sync.
        </p>
        <SmartLabelEditor />
      </Section>

      <Section title="Smart Folders" folded>
        <p className="text-xs text-text-tertiary mb-3">
          Smart folders are saved searches that automatically show matching emails. Use search operators like <code className="bg-bg-tertiary px-1 rounded">is:unread</code>, <code className="bg-bg-tertiary px-1 rounded">from:</code>, <code className="bg-bg-tertiary px-1 rounded">has:attachment</code>, <code className="bg-bg-tertiary px-1 rounded">after:</code>.
        </p>
        <SmartFolderEditor />
      </Section>

      <Section title="Quick Steps" folded>
        <p className="text-xs text-text-tertiary mb-3">
          Quick steps let you chain multiple actions together into a single click.
          Apply them from the right-click menu on any thread.
        </p>
        <QuickStepEditor />
      </Section>

      <Section title="Bundles" folded>
        <p className="text-xs text-text-tertiary mb-3">
          Collapse categories into a single row in the inbox. Optionally hold a category back and show it at set times.
        </p>
        <BundleSettings />
      </Section>
    </>
  );
}
