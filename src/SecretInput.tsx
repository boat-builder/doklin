// The field for a key or a token of another service, pasted once: read as
// dots, and no `type="password"`. A browser offers to keep what goes into one
// of those as this site's password, whatever `autocomplete` says, and then
// fills it into the next.

import type { InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "className" | "value" | "onChange"> & {
  value: string;
  onValue: (value: string) => void;
};

export function SecretInput({ onValue, ...input }: Props) {
  return (
    <input
      autoComplete="off"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      {...input}
      type="text"
      className="modal-field-input is-secret"
      onChange={(e) => onValue(e.target.value)}
    />
  );
}
