import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@/i18n';
import { CirclePhotoField } from '../CirclePhotoField';

const prepare = vi.fn();
vi.mock('@/api/circlePhoto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/circlePhoto')>();
  return { ...actual, prepareCirclePhoto: (f: File) => prepare(f) };
});

const props = { previewUrl: null, name: 'Rose', colorKey: null, onPick: vi.fn(), onRemove: vi.fn() };
beforeEach(() => vi.clearAllMocks());

describe('CirclePhotoField', () => {
  it('NITS: exactly ONE control is named "Change photo" (the hidden file input is not a second one)', () => {
    render(<CirclePhotoField {...props} />);
    expect(screen.getAllByRole('button', { name: 'Change photo' })).toHaveLength(1);
    expect(screen.queryAllByLabelText('Change photo')).toHaveLength(0);
  });

  it('NITS: a busy Change button keeps focus: aria-disabled, never the native disabled', () => {
    render(<CirclePhotoField {...props} disabled />);
    const button = screen.getByTestId('circle-photo-change');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    button.focus();
    expect(button).toHaveFocus();
  });

  it('POSITIVE: the picked file goes through prepareCirclePhoto and the PREPARED file reaches onPick', async () => {
    const prepared = new File(['x'], 'circle.jpg', { type: 'image/jpeg' });
    prepare.mockResolvedValue({ file: prepared });
    render(<CirclePhotoField {...props} />);
    fireEvent.change(screen.getByTestId('circle-photo-input'), { target: { files: [new File(['y'], 'big.png', { type: 'image/png' })] } });
    await waitFor(() => expect(props.onPick).toHaveBeenCalledWith(prepared));
  });

  it('NEGATIVE: a photo that cannot fit says the size message (no "2 MB") and is never picked', async () => {
    prepare.mockResolvedValue({ problem: 'size' });
    render(<CirclePhotoField {...props} />);
    fireEvent.change(screen.getByTestId('circle-photo-input'), { target: { files: [new File(['y'], 'big.png', { type: 'image/png' })] } });
    expect(await screen.findByTestId('circle-photo-error')).toHaveTextContent('The photo is too large. It must be under 512 KB. Please choose a smaller picture.');
    expect(screen.getByTestId('circle-photo-error')).not.toHaveTextContent('2 MB');
    expect(props.onPick).not.toHaveBeenCalled();
  });
});
