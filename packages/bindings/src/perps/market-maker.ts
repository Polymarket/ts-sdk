import { z } from 'zod';
import { EpochMillisecondsSchema } from '../shared';
import {
  PerpsClientOrderIdSchema,
  PerpsOrderIdSchema,
  PerpsUint64Schema,
} from './common';
import { PerpsAccountIdSchema } from './delegation';

const hex32 = z.string().regex(/^[a-f0-9]{64}$/);
const requestId = z.number().int().nonnegative();
const receipt = z.object({ wal_sequence: PerpsUint64Schema });
const terminal = z.object({
  status: z.enum([
    'accepted',
    'business_rejected',
    'session_rejected',
    'rate_limited',
  ]),
  order_id: PerpsOrderIdSchema.optional(),
  reject_label: z.string().optional(),
  outcome_code: z.uint32().optional(),
});
const member = z.object({
  index: z.uint32(),
  client_order_id: PerpsClientOrderIdSchema.optional(),
  error: z.string().optional(),
  terminal: terminal.optional(),
  status: z.enum(['accepted', 'business_rejected']).optional(),
  outcome_code: z.uint32().optional(),
});

/** @experimental This API may change in a breaking way in any release, including patch releases. */
export const PerpsMarketMakerFrameSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello_challenge'),
    version: z.literal(1),
    challenge: hex32,
    gateway_public_keys: z.array(hex32).min(1).max(2).optional(),
  }),
  z.object({
    type: z.literal('session_epoch_changed'),
    version: z.literal(1),
    lossy: z.boolean(),
    resyncRequired: z.boolean(),
  }),
  z.object({
    type: z.literal('hello_ack'),
    version: z.literal(1),
    account_id: PerpsAccountIdSchema,
    features: z.object({ cancel_on_disconnect: z.boolean() }),
  }),
  z.object({
    type: z.enum(['error', 'order_rejected']),
    request_id: requestId.optional(),
    client_order_id: PerpsClientOrderIdSchema.optional(),
    code: z.string().optional(),
    reason: z.string().optional(),
    message: z.string().optional(),
    retryable: z.boolean().optional(),
  }),
  receipt.extend({
    type: z.literal('order_placed'),
    request_id: requestId,
    market_id: z.uint32(),
    order_id: PerpsOrderIdSchema,
    client_order_id: PerpsClientOrderIdSchema.optional(),
    leg_ids: z.array(PerpsOrderIdSchema).optional(),
  }),
  z.object({
    type: z.literal('batch_result'),
    request_id: requestId,
    results: z.array(member),
  }),
  receipt.extend({
    type: z.literal('cancel_all_accepted'),
    market_id: z.uint32().optional(),
    failed_count: z.literal(0).optional(),
  }),
  receipt.extend({ type: z.literal('update_margin_accepted') }),
  receipt.extend({
    type: z.literal('parent_accepted'),
    ts: EpochMillisecondsSchema.optional(),
    operation: z.string(),
    market_id: z.uint32(),
    parent_id: PerpsUint64Schema,
    client_order_id: PerpsClientOrderIdSchema.optional(),
  }),
]);
