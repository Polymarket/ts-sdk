import type { HexString, Tagged } from '@polymarket/types';
import { z } from 'zod';
import { toConditionId } from '../shared';

/** Canonical bytes29 protocol event ID of a directional event. */
export type DirectionalEventId = Tagged<HexString, 'DirectionalEventId'>;

// Protocol module ID of directional events, in the top byte of their IDs.
const DIRECTIONAL_MODULE_ID = 4;

const UINT16_MASK = 0xffffn;
const RESERVED_BITS_MASK = ((1n << 64n) - 1n) << 40n;
const THRESHOLD_FLAG = 0x8000;
const THRESHOLD_INDEX_MASK = 0x7fff;
const MAX_BUCKET_COUNT = 0x7fff;

function bucketCountOf(value: bigint): number {
  return Number((value >> 104n) & UINT16_MASK);
}

function conditionIndexOf(value: bigint): number {
  return Number((value >> 8n) & UINT16_MASK);
}

// `value` is the 32-byte position-ID layout. Reserved bits 40-103 must be zero.
function isDirectionalIdentity(value: bigint): boolean {
  const bucketCount = bucketCountOf(value);
  return (
    Number(value >> 248n) === DIRECTIONAL_MODULE_ID &&
    (value & RESERVED_BITS_MASK) === 0n &&
    bucketCount >= 2 &&
    bucketCount <= MAX_BUCKET_COUNT
  );
}

function hasDirectionalConditionDescriptor(value: bigint): boolean {
  if (!isDirectionalIdentity(value)) return false;

  const bucketCount = bucketCountOf(value);
  const conditionIndex = conditionIndexOf(value);
  if ((conditionIndex & THRESHOLD_FLAG) === 0) {
    return conditionIndex <= bucketCount;
  }
  const line = conditionIndex & THRESHOLD_INDEX_MASK;
  return line >= 1 && line < bucketCount;
}

/**
 * Validates a directional event ID and normalizes it to bytes29.
 * A bytes32 representation is accepted only when its final three bytes are zero.
 */
export const DirectionalEventIdSchema = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{58}|[0-9a-fA-F]{64})$/)
  .refine(
    (value) => value.length === 60 || value.endsWith('000000'),
    'Expected a canonical event ID',
  )
  .transform((value) => value.slice(0, 60).toLowerCase() as DirectionalEventId)
  .refine(
    (eventId) => isDirectionalIdentity(BigInt(`${eventId}000000`)),
    'Expected a directional event ID',
  );

/**
 * Validates a directional bucket, Void, or threshold condition and normalizes
 * it to bytes31. Padded bytes32 inputs must have a zero outcome byte.
 */
export const DirectionalConditionIdSchema = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{62}|[0-9a-fA-F]{64})$/)
  .refine(
    (value) => value.length === 64 || value.endsWith('00'),
    'Expected a canonical condition ID',
  )
  .transform((value) => toConditionId(value.slice(0, 64).toLowerCase()))
  .refine(
    (conditionId) =>
      hasDirectionalConditionDescriptor(BigInt(`${conditionId}00`)),
    'Expected a directional condition ID',
  );

/** Returns whether a value is a valid directional condition ID. */
export function isDirectionalConditionId(value: string): boolean {
  return DirectionalConditionIdSchema.safeParse(value).success;
}
