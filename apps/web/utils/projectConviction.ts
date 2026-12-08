const SCALE = 10_000_000n;
const ONE = 1n << 128n;
const HALF = ONE >> 1n;

function multiplyFixed(a: bigint, b: bigint) {
  return (a * b + HALF) >> 128n;
}

// Mirrors ConvictionsUtils: the contract rounds each fixed-point multiplication.
export function projectConviction(
  blocks: bigint,
  lastConviction: bigint,
  stake: bigint,
  decay: bigint,
): bigint {
  if (blocks <= 0n || decay < 0n || decay >= SCALE) return lastConviction;

  let base = (decay * ONE) / SCALE;
  let power = ONE;
  let remaining = blocks;
  while (remaining > 0n) {
    if (remaining & 1n) {
      power = multiplyFixed(power, base);
      remaining -= 1n;
    } else {
      base = multiplyFixed(base, base);
      remaining >>= 1n;
    }
  }

  const stakeTerm = (stake * SCALE * (ONE - power)) / (SCALE - decay);
  return (lastConviction * power + stakeTerm + HALF) >> 128n;
}
