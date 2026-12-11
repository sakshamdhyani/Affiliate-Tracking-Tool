// Small zod pieces shared by several routes.
import { z } from 'zod';
import { STATUSES, TRACKING_FIELDS } from '@tracker/core';

/** [{ param: "click_id", field: "external_id" }, ...] */
export const mappingSchema = z
  .array(
    z.object({
      param: z.string().trim().min(1, 'Parameter name is required').max(100),
      field: z.enum(TRACKING_FIELDS, { error: 'Unknown field' }),
    }),
  )
  .max(100)
  .default([])
  .refine((rows) => new Set(rows.map((r) => r.param)).size === rows.length, 'Each parameter can be mapped once');

export const statusList = z.array(z.enum(STATUSES)).default([]);

/** http(s) URL that may contain {placeholders}. */
export const urlTemplate = z
  .string()
  .trim()
  .max(2000)
  .regex(/^https?:\/\/(?:[^\s{}]|\{[^{}]*\})+$/i, 'Must start with http:// or https:// and contain no spaces outside {placeholders}');

export const method = z.enum(['GET', 'POST']).default('GET');

export const currency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2,10}$/, 'Use a currency code such as INR or USD');

export const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .optional()
  .or(z.literal('').transform(() => undefined));

export const optionalId = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.coerce.number().int().positive().optional(),
);

export const page = z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(100000).optional());
