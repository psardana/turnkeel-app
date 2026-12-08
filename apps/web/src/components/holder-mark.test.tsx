import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HolderMark } from './holder-mark';

describe('holder marks', () => {
  it('sets an agent’s name in mono, and “Agent”, a word for a Tester, in the body face', () => {
    render(
      <>
        <HolderMark holder={{ kind: 'agent', name: 'claude' }} />
        <HolderMark holder={{ kind: 'agent', name: 'Agent', generic: true }} />
      </>,
    );
    expect(screen.getByText('claude')).toHaveClass('font-mono');
    expect(screen.getByText('Agent')).not.toHaveClass('font-mono');
  });
});
