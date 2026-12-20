// Cut the clothing out of a photo with Cloudflare Images (BiRefNet segmentation).
// The binding decodes and encodes base64 itself, so the Worker never loops over the photo's
// bytes and stays well inside the Free plan's 10 ms CPU limit.

const IMAGE_DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,/i;
// Cloudflare Images Free returns this code once the 5,000 monthly transformations are used up.
const MONTHLY_LIMIT_CODE = 9422;

export interface RemovalFailure {
  status: 502 | 503;
  error: string;
  retryable: boolean;
}

export function isImageDataUrl(value: unknown): value is string {
  return typeof value === 'string' && IMAGE_DATA_URL.test(value);
}

// Takes "data:image/...;base64,..." and returns a transparent "data:image/webp;base64,..." cut-out.
export async function removeBackground(images: ImagesBinding, dataUrl: string): Promise<string> {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const result = await images
    .input(new Blob([base64]).stream(), { encoding: 'base64' })
    .transform({ segment: 'foreground' })
    .output({ format: 'image/webp' });
  const cutOut = await new Response(result.image({ encoding: 'base64' })).text();
  return `data:image/webp;base64,${cutOut}`;
}

// Turn an Images error into a message the closet popup can show.
// retryable tells the frontend whether "Try Again" makes sense.
export function describeFailure(error: unknown): RemovalFailure {
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  if (code === MONTHLY_LIMIT_CODE) {
    return {
      status: 503,
      error: 'Background removal has reached its free monthly limit. Keep the original photo for now.',
      retryable: false,
    };
  }
  return { status: 502, error: 'Background removal failed.', retryable: true };
}
