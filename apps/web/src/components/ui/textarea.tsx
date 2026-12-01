import * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * The text area of the note box: ground fill in both themes, a
 * 1 px field line, 6 px corners, 14 / 21 px (16 px on a phone). It grows with its text
 * from its first rows up to twelve rows. The focus ring is the one of app.css.
 */
function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'field-sizing-content max-h-[calc(12*1.3125rem+1.25rem+2px)] min-h-16 w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2.5 text-body text-foreground placeholder:text-muted-foreground aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
