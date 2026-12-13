import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RecurrenceRuleFields } from '@turnkeel/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messages } from '@/messages';
import { RepeatDialog, weekdayOfDate } from './repeat-dialog';

// Thursday 12 Nov 2026, the workspace's date.
const TODAY = '2026-11-12';

// A checkbox in a form measures itself; jsdom has no ResizeObserver.
class NoResize {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', NoResize);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-12T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const onSubmit = vi.fn<(rule: RecurrenceRuleFields) => Promise<string | null>>(() =>
    Promise.resolve(null),
  );
  render(<RepeatDialog open today={TODAY} onClose={() => undefined} onSubmit={onSubmit} />);
  return { onSubmit, user: userEvent.setup() };
}

const nextCards = () => document.querySelector('[data-next-cards]')?.textContent;

describe('"Repeat this card"', () => {
  it('knows the day of the week of a date', () => {
    expect(weekdayOfDate('2026-11-12')).toBe(4);
    expect(weekdayOfDate('2026-11-16')).toBe(1);
    expect(weekdayOfDate('2026-11-15')).toBe(7);
  });

  it('starts every week on today’s weekday, from the first date after today', async () => {
    const { user, onSubmit } = setup();
    expect(screen.getByRole('dialog', { name: messages.planning.repeatTitle })).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Thursday' })).toBeChecked();
    // Today's card is the one being repeated: the first copy comes next Thursday.
    expect(screen.getByLabelText(messages.planning.firstCardOn)).toHaveValue('2026-11-19');
    expect(nextCards()).toBe(messages.planning.nextCards(['19 Nov', '26 Nov', '3 Dec']));
    await user.click(screen.getByRole('button', { name: messages.planning.makeRule }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ startsOn: '2026-11-19' }));
  });

  it('a daily rule starts tomorrow', async () => {
    const { user } = setup();
    await user.selectOptions(screen.getByLabelText(messages.planning.unit), 'day');
    expect(screen.getByLabelText(messages.planning.firstCardOn)).toHaveValue('2026-11-13');
  });

  it('follows the weekdays, and the first date follows the rule until it is picked', async () => {
    const { user, onSubmit } = setup();
    await user.click(screen.getByRole('checkbox', { name: 'Thursday' }));
    await user.click(screen.getByRole('checkbox', { name: 'Monday' }));
    expect(nextCards()).toBe(messages.planning.nextCards(['16 Nov', '23 Nov', '30 Nov']));
    expect(screen.getByLabelText(messages.planning.firstCardOn)).toHaveValue('2026-11-16');
    await user.click(screen.getByRole('button', { name: messages.planning.makeRule }));
    expect(onSubmit).toHaveBeenCalledWith({
      every: 1,
      unit: 'week',
      weekdays: [1],
      startsOn: '2026-11-16',
      dueAfterDays: 0,
    });
  });

  it('puts a card for the 31st on the last day of a shorter month, and names the year that is not this one', async () => {
    const { user } = setup();
    await user.selectOptions(screen.getByLabelText(messages.planning.unit), 'month');
    const day = screen.getByLabelText(messages.planning.monthDay);
    await user.clear(day);
    await user.type(day, '31');
    expect(nextCards()).toBe(messages.planning.nextCards(['30 Nov', '31 Dec', '31 Jan 2027']));
  });

  it('asks for a weekday, and says nothing of next dates while none is chosen', async () => {
    const { user, onSubmit } = setup();
    await user.click(screen.getByRole('checkbox', { name: 'Thursday' }));
    expect(nextCards()).toBeUndefined();
    await user.click(screen.getByRole('button', { name: messages.planning.makeRule }));
    expect(screen.getByText(messages.planning.pickWeekday)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
