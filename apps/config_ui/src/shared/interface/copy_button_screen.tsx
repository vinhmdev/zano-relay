import { useEffect, useRef, useState } from "preact/hooks";

/** Writes text to the clipboard; screens take one as a prop so tests can hand in a fake. */
export type CopyText = (text: string) => Promise<void>;

/** The browser clipboard. The page runs on http://127.0.0.1, a secure context, so `navigator.clipboard` is there. */
export function copyTextToClipboard(text: string): Promise<void> {
  const clipboard = globalThis.navigator?.clipboard;
  if (clipboard === undefined) return Promise.reject(new Error("Trình duyệt không cho sao chép."));
  return clipboard.writeText(text);
}

export interface CopyButtonScreenProps {
  /** the exact text put on the clipboard */
  value: string;
  /** the button's words, e.g. "Sao chép lệnh"; "Sao chép" when left out */
  label?: string;
  /**
   * id of the element that says what is copied ("File cấu hình"): a description, so the button's name stays its
   * visible words (WCAG 2.5.3, a voice user says what they see)
   */
  describedBy?: string;
  /** the browser refused: the caller shows the text so it can be selected by hand */
  onCopyFailed?: () => void;
  copyText?: CopyText;
  /** primary: the one thing to do on a card (copy the command); otherwise a small secondary button */
  isPrimary?: boolean;
  testId?: string;
}

type CopyState = { kind: "idle" } | { kind: "copying" } | { kind: "copied" } | { kind: "error" };

/** How long "Đã sao chép" stays on the button before it reads its label again. */
const COPIED_SHOWN_MS = 2_000;

/**
 * One Sao chép button: says "Đã sao chép" for two seconds, and when the browser refuses says so in words and how to copy
 * by hand. The result is announced (aria-live), so a keyboard or screen-reader user hears it too.
 */
export function CopyButtonScreen({ value, label = "Sao chép", describedBy, onCopyFailed, copyText = copyTextToClipboard, isPrimary = false, testId }: CopyButtonScreenProps) {
  const [state, setState] = useState<CopyState>({ kind: "idle" });
  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  useEffect(() => setState({ kind: "idle" }), [value]);
  useEffect(() => {
    if (state.kind !== "copied") return undefined;
    const timer = setTimeout(() => isMounted.current && setState({ kind: "idle" }), COPIED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [state]);

  const copy = (): void => {
    setState({ kind: "copying" });
    copyText(value).then(
      () => isMounted.current && setState({ kind: "copied" }),
      () => {
        if (!isMounted.current) return;
        setState({ kind: "error" });
        onCopyFailed?.();
      },
    );
  };
  return (
    <span class="copy">
      <button
        type="button"
        class={`button button--small${isPrimary ? " button--primary" : ""}`}
        disabled={state.kind === "copying"}
        aria-describedby={describedBy}
        onClick={copy}
        data-testid={testId}
      >
        {state.kind === "copied" ? "Đã sao chép" : label}
      </button>
      <span class="copy__status small" role="status" aria-live="polite">
        {state.kind === "copied" ? <span class="sr-only">Đã sao chép</span> : null}
        {state.kind === "error" ? <span class="text-bad">Trình duyệt không cho sao chép: chọn chữ trong khung bên dưới rồi bấm Cmd+C.</span> : null}
      </span>
    </span>
  );
}
