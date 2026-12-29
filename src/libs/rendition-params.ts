import { z } from 'zod';

const formatSchema = z.enum(['avif', 'webp', 'jpeg', 'png']);
const fitSchema = z.enum(['cover', 'contain', 'inside', 'fill', 'outside']);

export const renditionParamsSchema = z.object({
  w: z.coerce.number().int().min(16).max(4096).optional(),
  h: z.coerce.number().int().min(16).max(4096).optional(),
  fit: fitSchema.default('inside'),
  fmt: formatSchema.optional(),
  q: z.coerce.number().int().min(20).max(95).default(75),
  dpr: z.coerce.number().min(1).max(3).default(1),
  rot: z.coerce
    .number()
    .int()
    .refine((value) => [0, 90, 180, 270].includes(value))
    .default(0),
});

type RequestedParams = z.infer<typeof renditionParamsSchema>;

/** What a rendition is made with, on the size and quality steps. `dpr` is part of `w` and `h`. */
export type RenditionParams = Omit<RequestedParams, 'dpr' | 'fmt'> & { fmt: z.infer<typeof formatSchema> };

const SIZE_STEPS = [64, 100, 200, 300, 400, 500, 600, 800, 1200, 1600, 2400, 4096];
const QUALITY_STEPS = [50, 75, 95];
/** Divides evenly into 16:9, 4:3, 3:2 and 1:1. */
const RATIO_STEPS = 48;

/** The first step that is at least `value`, so nobody gets less than they asked for; the last step for anything beyond. */
function stepUp(value: number, steps: number[]): number {
  return steps.find((step) => step >= value) ?? steps[steps.length - 1]!;
}

/** Raises a size to the next step. A box keeps its proportions: the long side takes the step, the short side follows. */
function snapSize({ w, h, dpr }: RequestedParams): Pick<RenditionParams, 'w' | 'h'> {
  if (!w || !h) return { w: w && stepUp(w * dpr, SIZE_STEPS), h: h && stepUp(h * dpr, SIZE_STEPS) };
  const long = stepUp(Math.max(w, h) * dpr, SIZE_STEPS);
  const ratio = Math.max(1, Math.round((Math.min(w, h) / Math.max(w, h)) * RATIO_STEPS)) / RATIO_STEPS;
  const short = Math.round(long * ratio);
  return w >= h ? { w: long, h: short } : { w: short, h: long };
}

/** Reads `w=800,fmt=webp`. Without `fmt` the Accept header picks the format, which `negotiated` reports. */
export function parseRenditionParamSegment(
  segment: string,
  acceptHeader?: string | null,
): { params: RenditionParams; negotiated: boolean } {
  const entries = segment
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [key, value] = part.split('=');
      return [key, value ?? ''] as const;
    });

  const { dpr, fmt, q, ...requested } = renditionParamsSchema.parse(Object.fromEntries(entries));
  return {
    params: {
      ...requested,
      ...snapSize({ ...requested, q, dpr }),
      q: stepUp(q, QUALITY_STEPS),
      fmt: fmt ?? negotiateFormat(acceptHeader),
    },
    negotiated: fmt === undefined,
  };
}

export function canonicalRenditionParams(params: RenditionParams): string {
  const ordered: Record<string, string | number> = {};
  for (const key of ['w', 'h', 'fit', 'fmt', 'q', 'rot'] as const) {
    const value = params[key];
    if (value !== undefined) ordered[key] = value;
  }
  return Object.entries(ordered)
    .map(([key, value]) => `${key}=${value}`)
    .join(',');
}

function negotiateFormat(acceptHeader?: string | null): RenditionParams['fmt'] {
  const accept = acceptHeader ?? '';
  if (accept.includes('image/avif')) return 'avif';
  if (accept.includes('image/webp')) return 'webp';
  return 'jpeg';
}
