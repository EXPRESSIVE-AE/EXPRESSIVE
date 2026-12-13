import { useEffect, useLayoutEffect, useRef } from "react";
import { Icon, type IconName } from "./icons";

export interface PickerRow {
  key: string;
  label: string;
  detail?: string;
  group?: string;
  icon?: IconName;
  selected?: boolean;
}

const EDGE = 8;
const MAX_HEIGHT = 240;

export function Picker({ rows, active, onPick, onHover }: { rows: PickerRow[]; active: number; onPick: (index: number) => void; onHover: (index: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    const node = list.current!;
    const anchorTop = (node.offsetParent as HTMLElement).getBoundingClientRect().top;
    node.style.maxHeight = `${Math.min(MAX_HEIGHT, anchorTop - EDGE)}px`;
  });

  useEffect(() => {
    (list.current!.children[active] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <div ref={list} className="mention-picker" role="listbox">
      {rows.map((row, index) => (
        <div key={row.key}>
          {row.group !== undefined && (index === 0 || rows[index - 1]!.group !== row.group) && <div className="mention-group">{row.group}</div>}
          <div
            role="option"
            aria-selected={index === active}
            className={`mention-item${index === active ? " is-active" : ""}`}
            onMouseDown={(event) => {
              event.preventDefault();
              onPick(index);
            }}
            onMouseMove={(event) => {
              const moved = pointer.current?.x !== event.clientX || pointer.current?.y !== event.clientY;
              pointer.current = { x: event.clientX, y: event.clientY };
              if (moved && index !== active) onHover(index);
            }}
          >
            {row.icon && <Icon name={row.icon} size={14} />}
            <span className="mention-name">{row.label}</span>
            {row.detail && <span className="mention-detail">{row.detail}</span>}
            {row.selected && <Icon name="check" size={12} />}
          </div>
        </div>
      ))}
    </div>
  );
}
