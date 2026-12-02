import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { WaitingForInput } from '@turnkeel/protocol';
import { describe, expect, it, vi } from 'vitest';
import { testId } from '@/testing/events';
import { messages } from '@/messages';
import { WaitingDialog } from './waiting-dialog';

const APPLE = { id: testId(301), name: 'Apple' };

function setup() {
  const onSubmit = vi.fn<(waitingFor: WaitingForInput) => void>();
  render(
    <WaitingDialog
      open
      preset={{ partyId: null, until: null, note: null }}
      parties={[APPLE]}
      onCancel={() => undefined}
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit, user: userEvent.setup() };
}

describe('the dialog "Waiting on whom, or until when?"', () => {
  it('names a party the workspace has by its id, in any case', async () => {
    const { onSubmit, user } = setup();
    await user.type(screen.getByLabelText(messages.waiting.party), 'apple');
    await user.click(screen.getByRole('button', { name: messages.waiting.save }));
    expect(onSubmit).toHaveBeenCalledWith({ partyId: APPLE.id, note: null });
  });

  it('sends a new name as party:Name, the one form that makes a party', async () => {
    const { onSubmit, user } = setup();
    await user.type(screen.getByLabelText(messages.waiting.party), ' Store review ');
    await user.click(screen.getByRole('button', { name: messages.waiting.save }));
    expect(onSubmit).toHaveBeenCalledWith({ party: 'party:Store review', note: null });
  });

  it('keeps what was typed when the page draws the dialog again, and starts again from the preset on the next opening', async () => {
    const user = userEvent.setup();
    const props = {
      parties: [APPLE],
      onCancel: () => undefined,
      onSubmit: () => undefined,
    };
    const preset = () => ({ partyId: APPLE.id, until: null, note: 'From the card' });
    const { rerender } = render(<WaitingDialog open preset={preset()} {...props} />);
    const party = screen.getByLabelText(messages.waiting.party);
    expect(party).toHaveValue('Apple');
    await user.clear(party);
    await user.type(party, 'Store review');
    // The page draws again, as it does when the card is read again: a new, equal preset.
    rerender(<WaitingDialog open preset={preset()} {...props} />);
    expect(screen.getByLabelText(messages.waiting.party)).toHaveValue('Store review');
    rerender(<WaitingDialog open={false} preset={preset()} {...props} />);
    rerender(<WaitingDialog open preset={preset()} {...props} />);
    expect(screen.getByLabelText(messages.waiting.party)).toHaveValue('Apple');
  });
});
