export { returnFocusTo };

/**
 * The focus an overlay returns to on close: its trigger, `target`, unless another dialog opened since
 * has it. Base UI returns focus to an explicit `finalFocus` whatever has focus, so a dialog that closes
 * while the next one opens (its exit transition still runs) would take focus from that dialog. Focus can
 * sit on a focus guard or on `<body>` while the newer dialog is open, so the check looks at the open dialogs instead.
 *
 * An overlay its app removes while it is open still reads as open when it asks, and so does a dialog opened from
 * inside it: pass it as `closing`.
 *
 * @internal Shared by Dialog and Sheet; apps don't need it. Pass it from `finalFocus` as a function that
 * reads the ref when the overlay closes: `finalFocus: () => returnFocusTo(triggerRef.current)`.
 * @claim "Focus can sit on a focus guard or on `<body>` while the newer dialog is open" test:registry/ouro/components/ouro/dialog/dialog.sheet-overlap.test.tsx::an overlay opened while the one before it is still closing > keeps Tab inside the second sheet, and the page behind it hidden, after Escape on the first verify:testExists(registry/ouro/components/ouro/dialog/dialog.sheet-overlap.test.tsx::an overlay opened while the one before it is still closing > keeps Tab inside the second sheet, and the page behind it hidden, after Escape on the first)
 */
function returnFocusTo(target: HTMLElement | null, closing?: HTMLElement | null): HTMLElement | null | undefined {
  // A dialog opened from inside another draws in the other's portal.
  const leaving = closing?.closest("[data-base-ui-portal]");
  const newer = [...document.querySelectorAll<HTMLElement>('[role="dialog"][data-open], [role="alertdialog"][data-open]')].some(
    (dialog) => !leaving?.contains(dialog) && !dialog.contains(target),
  );
  return newer ? undefined : target;
}
