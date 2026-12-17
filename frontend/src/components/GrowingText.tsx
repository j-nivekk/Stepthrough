import type { ComponentProps } from 'react';

/** Text as it is kept in a field of one paragraph: a line break (pasted, as enter saves) becomes a space. */
export function oneParagraph(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ');
}

/**
 * A text field of one line that grows with its text, so that all of it can be read, and scrolls once it is many lines.
 * The height comes from a hidden copy of the text behind the field (in the styles), not from measuring it.
 */
export function GrowingText({
  onValueChange,
  value,
  ...field
}: Omit<ComponentProps<'textarea'>, 'onChange' | 'rows' | 'value'> & {
  onValueChange: (value: string) => void;
  value: string;
}) {
  return (
    <span className="growing-text" data-text={value}>
      <textarea
        {...field}
        onChange={(event) => {
          const node = event.currentTarget;
          const text = oneParagraph(node.value);
          if (text !== node.value) {
            // put in here, so that the caret stays after what was pasted instead of going to the end
            const caret = oneParagraph(node.value.slice(0, node.selectionEnd)).length;
            node.value = text;
            node.setSelectionRange(caret, caret);
          }
          onValueChange(text);
        }}
        rows={1}
        value={value}
      />
    </span>
  );
}
