import "server-only";
import { z } from "zod";

/**
 * DocuSeal wire shapes, validated with zod. Only the fields the adapter reads are declared;
 * unknown fields pass through untouched (`z.looseObject`) because DocuSeal adds fields over time.
 * Shapes observed live in TEST mode (Phase 0 and the PR1 contract check, Dec 2026).
 */

const isoString = z.string().min(1);

export const docusealEventSchema = z.looseObject({
  id: z.number().optional(),
  submitter_id: z.number().nullable().optional(),
  event_type: z.string(),
  event_timestamp: isoString,
});
export type DocusealEvent = z.infer<typeof docusealEventSchema>;

export const docusealSubmitterSchema = z.looseObject({
  id: z.number(),
  submission_id: z.number().optional(),
  slug: z.string().optional(),
  external_id: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  status: z.string().optional(),
  opened_at: z.string().nullable().optional(),
  completed_at: z.string().nullable().optional(),
  declined_at: z.string().nullable().optional(),
  created_at: z.string().optional(),
  embed_src: z.string().optional(),
  preferences: z.record(z.string(), z.unknown()).nullable().optional(),
  submission_events: z.array(docusealEventSchema).optional(),
});
export type DocusealSubmitter = z.infer<typeof docusealSubmitterSchema>;

export const docusealSubmissionSchema = z.looseObject({
  id: z.number(),
  status: z.string(),
  source: z.string().optional(),
  created_at: isoString,
  completed_at: z.string().nullable().optional(),
  archived_at: z.string().nullable().optional(),
  expire_at: z.string().nullable().optional(),
  audit_log_url: z.string().nullable().optional(),
  submitters: z.array(docusealSubmitterSchema),
  submission_events: z.array(docusealEventSchema).optional(),
});
export type DocusealSubmission = z.infer<typeof docusealSubmissionSchema>;

/** `POST /submissions/pdf` returns one submission object (observed; not an array). */
export const docusealCreateResponseSchema = z.looseObject({
  id: z.number(),
  submitters: z.array(docusealSubmitterSchema).min(1),
});

export const docusealSubmitterListSchema = z.looseObject({
  data: z.array(docusealSubmitterSchema),
  pagination: z.looseObject({ count: z.number().optional(), next: z.number().nullable().optional() }).optional(),
});

export const docusealDocumentsSchema = z.looseObject({
  documents: z.array(z.looseObject({ name: z.string().optional(), url: z.string() })),
});

export const docusealArchiveResponseSchema = z.looseObject({
  id: z.number(),
  archived_at: z.string().nullable().optional(),
});

export const docusealUserSchema = z.looseObject({
  id: z.number(),
  first_name: z.string().nullable().optional(),
  last_name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
});
export type DocusealUser = z.infer<typeof docusealUserSchema>;

/** Webhook payloads carry no event id: `{ event_type, timestamp, data }`. */
export const docusealWebhookSchema = z.looseObject({
  event_type: z.string().min(1).max(64),
  timestamp: z.string().min(1).max(64),
  data: z.looseObject({
    id: z.union([z.number(), z.string()]),
    external_id: z.string().nullable().optional(),
    submission_id: z.number().nullable().optional(),
    submission: z.looseObject({ id: z.number().optional() }).nullable().optional(),
  }),
});
export type DocusealWebhook = z.infer<typeof docusealWebhookSchema>;

/** Create body sent to `POST /submissions/pdf`. Built only by the adapter. */
export type DocusealCreateBody = {
  name: string;
  send_email: false;
  expire_at: string;
  documents: {
    name: string;
    file: string;
    fields: { name: string; type: string; role: string; required: boolean; areas: { x: number; y: number; w: number; h: number; page: number }[] }[];
  }[];
  submitters: {
    role: string;
    name: string;
    email: string;
    external_id: string;
    metadata: Record<string, string>;
    send_email: false;
    require_email_2fa: true;
  }[];
};
