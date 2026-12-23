import type { Tagged } from 'type-fest';

/**
 * A string encoded as hexadecimal and prefixed with `0x`.
 */
export type HexString = `0x${string}`;

/**
 * A hex-encoded 32-byte private key prefixed with `0x`.
 */
export type PrivateKey = Tagged<HexString, 'PrivateKey'>;

/**
 * A 32-byte Ed25519 private key encoded as `0x`-prefixed hex.
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type Ed25519PrivateKey = Tagged<HexString, 'Ed25519PrivateKey'>;

/**
 * A 32-byte Ed25519 public key encoded as `0x`-prefixed hex.
 * @experimental This API may change in a breaking way in any release, including patch releases.
 */
export type Ed25519PublicKey = Tagged<HexString, 'Ed25519PublicKey'>;

/**
 * An EVM account or contract address.
 */
export type EvmAddress = Tagged<HexString, 'EvmAddress'>;

/**
 * A hex-encoded EVM signature.
 */
export type EvmSignature = Tagged<HexString, 'EvmSignature'>;

/**
 * A hex-encoded ERC-1271 contract signature payload.
 */
export type Erc1271Signature = Tagged<HexString, 'Erc1271Signature'>;

/**
 * A hex-encoded signature envelope produced by a Deposit Wallet session signer.
 */
export type SessionSignerSignature = Tagged<
  HexString,
  'SessionSignerSignature'
>;

/**
 * A transaction hash returned by an EVM-compatible network.
 */
export type TxHash = Tagged<HexString, 'TxHash'>;

/**
 * Checks whether a value is a hex string prefixed with `0x`.
 */
export function isHexString(value: unknown): value is HexString {
  return typeof value === 'string' && /^0x[a-fA-F0-9]+$/.test(value);
}

/**
 * Returns `true` when two EVM addresses are equal, ignoring checksum casing.
 */
export function isSameEvmAddress(left: EvmAddress, right: EvmAddress): boolean {
  return left.toLowerCase() === right.toLowerCase();
}

/**
 * Checks whether a value is a hex-encoded 32-byte private key.
 */
export function isPrivateKey(value: unknown): value is PrivateKey {
  return isHexString(value) && value.length === 66;
}
