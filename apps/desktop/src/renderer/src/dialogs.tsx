import { useEffect, useState } from "react";
import { Button } from "@every-app/desktop-ui/components/button";
import { Input } from "@every-app/desktop-ui/components/input";
import { ConfirmAction, GlassDialog } from "@every-app/desktop-ui/optic";

/** Name a new folder, or rename one: Optic's glass dialog. */
export function NameDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  initialName = "",
  placeholder,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  initialName?: string;
  placeholder?: string;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initialName);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (open) setName(initialName);
  }, [open, initialName]);
  return (
    <GlassDialog
      open={open}
      size="sm"
      title={title}
      description={description}
      busy={pending}
      onClose={() => onOpenChange(false)}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (!name.trim()) return;
          setPending(true);
          try {
            await onSubmit(name.trim());
          } finally {
            setPending(false);
          }
        }}
      >
        <Input
          autoFocus
          aria-label="Name"
          placeholder={placeholder}
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="o-dialog-actions">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim()} pending={pending}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </GlassDialog>
  );
}

/** "Delete this?" with a destructive confirm: Optic's one confirmation. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return (
    <ConfirmAction
      title={title}
      confirmLabel={confirmLabel}
      onClose={() => onOpenChange(false)}
      onConfirm={() => {
        onConfirm();
        onOpenChange(false);
      }}
    >
      {description}
    </ConfirmAction>
  );
}
