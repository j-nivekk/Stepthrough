/**
 * The short "pressed" look of the filled buttons (`.analysis-pill`). `:active` alone would miss half of it: enter in a
 * field presses its button without touching it, and a button that keeps the focus in its field never becomes active in
 * every browser. So one listener marks the button, and the stylesheet does the rest.
 */

const BUTTON = 'button.analysis-pill';
/** What holds a field together with the button that enter presses. */
const FIELD_WITH_BUTTON = '.coding-scheme-field, .editable-name-edit, form';
/** How much narrower a pressed button is: the same for a small one and for one as wide as its panel. */
const PRESSED_IN_PX = 2.5;
/** A quick click or an enter would be over before it is seen. */
const SHOWN_AT_LEAST_MS = 110;

/** The button that enter presses from `target`: the button itself, or the one that belongs to its field. */
export function buttonForEnter(target: Element): HTMLButtonElement | null {
  const own = target.closest<HTMLButtonElement>('button, a, [role="button"]');
  if (own) return own.matches(BUTTON) ? own : null;
  if (!target.matches('input:not([type="checkbox"], [type="radio"]), textarea')) return null;
  const holder = target.closest(FIELD_WITH_BUTTON);
  if (!holder) return null;
  const buttons = holder.querySelectorAll<HTMLButtonElement>(BUTTON);
  if (holder.tagName !== 'FORM') return buttons.length === 1 ? buttons[0] : null;
  return Array.from(buttons).find((button) => button.type === 'submit') ?? null;
}

export function installPressResponse(root: Document = document): () => void {
  const shown = new Map<HTMLElement, { since: number; timer?: number }>();

  function press(button: HTMLElement) {
    window.clearTimeout(shown.get(button)?.timer);
    shown.set(button, { since: performance.now() });
    button.style.setProperty('--pressed-scale', String(1 - PRESSED_IN_PX / Math.max(40, button.offsetWidth)));
    button.dataset.pressed = '';
  }

  function release(button: HTMLElement) {
    const state = shown.get(button);
    if (!state) return;
    window.clearTimeout(state.timer);
    state.timer = window.setTimeout(
      () => {
        shown.delete(button);
        delete button.dataset.pressed;
      },
      Math.max(0, SHOWN_AT_LEAST_MS - (performance.now() - state.since)),
    );
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>(BUTTON);
    if (button && !button.disabled) press(button);
  };
  const releaseAll = () => {
    for (const button of shown.keys()) release(button);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.repeat || event.isComposing || !(event.target instanceof Element)) return;
    const button = buttonForEnter(event.target);
    if (!button || button.disabled) return;
    press(button);
    release(button);
  };

  root.addEventListener('pointerdown', onPointerDown, true);
  root.addEventListener('pointerup', releaseAll, true);
  root.addEventListener('pointercancel', releaseAll, true);
  root.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('blur', releaseAll);
  return () => {
    root.removeEventListener('pointerdown', onPointerDown, true);
    root.removeEventListener('pointerup', releaseAll, true);
    root.removeEventListener('pointercancel', releaseAll, true);
    root.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', releaseAll);
    for (const [button, state] of shown) {
      window.clearTimeout(state.timer);
      delete button.dataset.pressed;
    }
    shown.clear();
  };
}
