import { customAlphabet } from 'nanoid';

export const SUBID_LENGTH = 12;
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/** 12-character random subid, lowercase letters and digits. */
export const createSubid = customAlphabet(ALPHABET, SUBID_LENGTH);

const SUBID_RE = /^[0-9a-z]{12}$/;
export function isValidSubid(value) {
  return typeof value === 'string' && SUBID_RE.test(value);
}

const KEY_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** Random secret (postback key): 16 characters by default. */
export function createSecretKey(length = 16) {
  return customAlphabet(KEY_ALPHABET, length)();
}
