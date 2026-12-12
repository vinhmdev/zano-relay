import type { ComponentChildren } from "preact";
import { useId, useRef, useState } from "preact/hooks";
import { CopyButtonScreen } from "./copy_button_screen.tsx";
import type { CopyText } from "./copy_button_screen.tsx";

/** One technical fact kept out of the main text: a command, a file path, an id, a config key. */
export interface DetailItem {
  /** plain words for what it is: "File cấu hình", "Lệnh trong Terminal", "Mã tài khoản Zalo" */
  label: string;
  value: string;
  /** false: plain text (a server message); true (default): code, a path or an id, in monospace */
  isCode?: boolean;
  /** false: no Sao chép button (a value nobody pastes anywhere) */
  canCopy?: boolean;
  /** the copy button's words; "Sao chép" when left out */
  copyLabel?: string;
  /** how the value is drawn when plain text is not enough (code that wraps at sensible places); its text must equal `value` */
  display?: ComponentChildren;
  /** an extra class on the value element */
  valueClass?: string;
  testId?: string;
}

export interface DetailDisclosureScreenProps {
  /**
   * collapsed: a "Chi tiết" text button under a sentence, the details open below it.
   * info: a small (i) button right after a word or value, for one fact; the details open on the next line.
   */
  kind?: "collapsed" | "info";
  /** the toggle's words (collapsed) or its accessible name (info); "Chi tiết" when left out */
  summary?: string;
  /** a hint sentence at the top of the opened details */
  children?: ComponentChildren;
  items?: readonly DetailItem[];
  /** one value worth copying without opening anything (the command to run): a Sao chép button beside the toggle */
  quickCopy?: { value: string; label: string };
  isInitiallyOpen?: boolean;
  copyText?: CopyText;
  testId?: string;
}

/**
 * The page's one way to keep long code, paths, ids and config keys out of sight (owner rule 12/12/2026): plain words
 * first, the technical part one click away, each value with its own Sao chép button. `info` is built from phrasing
 * elements only, so it fits inside a sentence, a <dd> or a <p>; `collapsed` is a block and may hold lists. Keyboard: the toggle is a button (Enter or Space), Escape closes and puts
 * focus back on it.
 */
export function DetailDisclosureScreen({
  kind = "collapsed",
  summary = "Chi tiết",
  children,
  items = [],
  quickCopy,
  isInitiallyOpen = false,
  copyText,
  testId,
}: DetailDisclosureScreenProps) {
  const [isOpen, setIsOpen] = useState(isInitiallyOpen);
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const close = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !isOpen) return;
    event.stopPropagation();
    setIsOpen(false);
    toggle.current?.focus();
  };
  const isInfo = kind === "info";
  const Box = isInfo ? "span" : "div";
  return (
    <Box class={`disclosure disclosure--${kind}${isOpen ? " disclosure--open" : ""}`} data-testid={testId} onKeyDown={close}>
      <span class="disclosure__bar">
        {quickCopy !== undefined && (
          <CopyButtonScreen value={quickCopy.value} label={quickCopy.label} copyText={copyText} isPrimary onCopyFailed={() => setIsOpen(true)} />
        )}
        <button
          type="button"
          ref={toggle}
          class={isInfo ? "disclosure__info" : "disclosure__toggle"}
          aria-expanded={isOpen}
          aria-controls={panelId}
          aria-label={isInfo ? summary : undefined}
          title={isInfo ? summary : undefined}
          onClick={() => setIsOpen(!isOpen)}
        >
          {isInfo ? <span aria-hidden="true">i</span> : summary}
        </button>
      </span>
      <Box class="disclosure__panel" id={panelId} hidden={!isOpen}>
        {children !== undefined && children !== null && <Box class="disclosure__hint">{children}</Box>}
        {items.map((item, index) => (
          <span class="disclosure__item" key={index}>
            <span class="disclosure__label" id={`${panelId}-label-${index}`}>
              {item.label}
            </span>
            <span class="disclosure__row">
              {item.isCode === false ? (
                <span class={`disclosure__text${item.valueClass === undefined ? "" : ` ${item.valueClass}`}`} data-testid={item.testId}>
                  {item.display ?? item.value}
                </span>
              ) : (
                <code class={`disclosure__value${item.valueClass === undefined ? "" : ` ${item.valueClass}`}`} data-testid={item.testId}>
                  {item.display ?? item.value}
                </code>
              )}
              {item.canCopy !== false && (
                <CopyButtonScreen value={item.value} label={item.copyLabel} describedBy={`${panelId}-label-${index}`} copyText={copyText} />
              )}
            </span>
          </span>
        ))}
      </Box>
    </Box>
  );
}
