import { Sheet } from '@nw/ui/Sheet.tsx';
import { Key } from '@nw/ui/Key.tsx';

/** The 30-second warning before an idle sign-out. Any tap (or closing the sheet) counts as "I'm here". */
export function StillThere({ onHere }: { onHere: () => void }) {
  return (
    <Sheet title="Still there?" description="You'll be signed out in 30 seconds." onClose={onHere}>
      <Key tone="dark" data-autofocus onPress={onHere}>I'm here</Key>
    </Sheet>
  );
}
