/**
 * The seek slider, in and out of a room.
 *
 * The contract is narrow and easy to break: while dragging, nothing but the
 * preview moves; on release, exactly one thing happens. Inside a room that one
 * thing is a request to the server — never a local seek, which would move this
 * device off the room's timeline.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { Slider } from '@/components/primitives';

/**
 * The slider is the unit under test: it owns the preview/commit split. Which
 * callback PlayerView wires to the commit is covered by roomTransport.test.tsx
 * (authority) and by the guarded seek in App, because rendering PlayerView here
 * would pull the YouTube iframe into a jsdom test.
 */
describe('Slider seek semantics', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reports movement through onChange but does not commit', async () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(<Slider label="Seek" value={0} max={1000} onChange={onChange} onCommit={onCommit} />);
    const input = screen.getByLabelText('Seek') as HTMLInputElement;
    // Several movements mid-drag: the thumb is still down.
    fireEvent.change(input, { target: { value: '300' } });
    fireEvent.change(input, { target: { value: '400' } });
    fireEvent.change(input, { target: { value: '500' } });
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('commits exactly once on release, with the released value', async () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(<Slider label="Seek" value={0} max={1000} onChange={onChange} onCommit={onCommit} />);
    const input = screen.getByLabelText('Seek') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '300' } });
    fireEvent.change(input, { target: { value: '500' } });
    fireEvent.pointerUp(input, { target: { value: '500' } });
    expect(onCommit).toHaveBeenCalledTimes(1);
    // Not the intermediate 300: the release decides.
    expect(onCommit).toHaveBeenCalledWith(500);
  });

  it('ignores input entirely when disabled', async () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    render(
      <Slider label="Seek" value={0} max={1000} onChange={onChange} onCommit={onCommit} disabled />,
    );
    expect(screen.getByLabelText('Seek')).toBeDisabled();
  });
});
