import { describe, expect, it } from 'vitest';
import { describeFailure, isImageDataUrl, removeBackground } from './backgroundRemoval';
import { fakeImages } from './test-helpers';

describe('isImageDataUrl', () => {
  it('accepts base64 image data URLs only', () => {
    expect(isImageDataUrl('data:image/jpeg;base64,AAAA')).toBe(true);
    expect(isImageDataUrl('data:text/plain;base64,AAAA')).toBe(false);
    expect(isImageDataUrl('data:image/png,rawbytes')).toBe(false);
    expect(isImageDataUrl(42)).toBe(false);
  });
});

describe('removeBackground', () => {
  it('passes the base64 photo to Cloudflare Images and returns a WebP data URL', async () => {
    const { binding, calls } = fakeImages('V0VCUA==');

    const image = await removeBackground(binding, 'data:image/jpeg;base64,SlBFRw==');

    expect(image).toBe('data:image/webp;base64,V0VCUA==');
    expect(calls).toEqual([
      {
        input: 'SlBFRw==',
        inputOptions: { encoding: 'base64' },
        transform: { segment: 'foreground' },
        output: { format: 'image/webp' },
        imageOptions: { encoding: 'base64' },
      },
    ]);
  });
});

describe('describeFailure', () => {
  it('says when the free monthly limit is used up', () => {
    expect(describeFailure(Object.assign(new Error('limit'), { code: 9422 }))).toEqual({
      status: 503,
      error: 'Background removal has reached its free monthly limit. Keep the original photo for now.',
      retryable: false,
    });
  });

  it('lets the user try again after any other failure', () => {
    expect(describeFailure(new Error('boom'))).toEqual({ status: 502, error: 'Background removal failed.', retryable: true });
  });
});
