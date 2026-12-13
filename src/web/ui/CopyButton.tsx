import { useState } from "react";
import { copyText } from "../clipboard";
import { Icon } from "./icons";
import { Pressable } from "./Pressable";
import { useT } from "./store";

export function CopyButton({ text, className = "message-action" }: { text: () => string; className?: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  return (
    <Pressable
      className={className}
      label={t("ui.copy")}
      onPress={() =>
        void copyText(text()).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
    </Pressable>
  );
}
