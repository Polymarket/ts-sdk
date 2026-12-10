import type { HexString, Tagged } from '@polymarket/types';
import { z } from 'zod';
import {
  type ConditionId,
  type PositionId,
  toConditionId,
  toPositionId,
} from '../shared';

/** Canonical bytes29 protocol event ID of a directional event. */
export type DirectionalEventId = Tagged<HexString, 'DirectionalEventId'>;

/** Protocol module ID of directional events, in the top byte of their IDs. */
export const DIRECTIONAL_MODULE_ID = 4;

const UINT256_MAX = (1n << 256n) - 1n;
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

/** Returns the event containing a validated bytes31 directional condition. */
export function directionalEventIdOf(
  conditionId: ConditionId,
): DirectionalEventId {
  return conditionId.slice(0, 60) as DirectionalEventId;
}

/** Validates a decimal directional bucket, Void, or threshold position ID. */
export const DirectionalPositionIdSchema = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,77})$/)
  .transform(BigInt)
  .refine((value) => value <= UINT256_MAX, 'Expected a uint256 position ID')
  .refine(
    (value) =>
      (value & 0xffn) <= 1n && hasDirectionalConditionDescriptor(value),
    'Expected a directional position ID',
  )
  .transform((value) => toPositionId(value.toString()));

export type DecodedDirectionalPositionId = {
  eventId: DirectionalEventId;
  conditionId: ConditionId;
  /** Ordinal threshold line; absent for bucket and Void positions. */
  line?: number;
  /** 0 is YES or ABOVE; 1 is NO or BELOW. */
  outcomeIndex: 0 | 1;
};

/** Decodes a validated decimal directional position ID. */
export function decodeDirectionalPositionId(
  positionId: PositionId,
): DecodedDirectionalPositionId {
  const value = BigInt(positionId);
  const hex = value.toString(16).padStart(64, '0');
  const conditionIndex = conditionIndexOf(value);
  return {
    eventId: `0x${hex.slice(0, 58)}` as DirectionalEventId,
    conditionId: toConditionId(`0x${hex.slice(0, 62)}`),
    ...((conditionIndex & THRESHOLD_FLAG) === 0
      ? {}
      : { line: conditionIndex & THRESHOLD_INDEX_MASK }),
    outcomeIndex: Number(value & 0xffn) as 0 | 1,
  };
}

/** Derives the YES position of a real bucket at a validated index. */
export function deriveBucketYesPositionId(
  eventId: DirectionalEventId,
  bucketIndex: number,
): PositionId {
  return deriveOutcomePositionId(
    toConditionId(`${eventId}${bucketIndex.toString(16).padStart(4, '0')}`),
    0,
  );
}

/**
 * Derives one outcome of a validated bytes31 directional condition. Outcome 0
 * is YES or ABOVE; outcome 1 is NO or BELOW.
 */
export function deriveOutcomePositionId(
  conditionId: ConditionId,
  outcomeIndex: 0 | 1,
): PositionId {
  return toPositionId(
    (BigInt(`${conditionId}00`) | BigInt(outcomeIndex)).toString(),
  );
}
