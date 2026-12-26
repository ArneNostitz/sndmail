import { DateTimePickerDialog } from "@/components/ui/DateTimePickerDialog";
import { getSnoozePresets } from "@/services/snooze/presets";

interface SnoozeDialogProps {
  isOpen?: boolean;
  onSnooze: (until: number) => void;
  onClose: () => void;
}

export function SnoozeDialog({ isOpen = true, onSnooze, onClose }: SnoozeDialogProps) {
  const presets = getSnoozePresets();

  return (
    <DateTimePickerDialog
      isOpen={isOpen}
      onClose={onClose}
      title="Snooze until..."
      presets={presets}
      onSelect={onSnooze}
      submitLabel="Snooze"
    />
  );
}
