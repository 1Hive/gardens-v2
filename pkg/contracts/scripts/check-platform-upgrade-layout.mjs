import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Frozen from the pre-upgrade 0.8.23 artifacts, including gaps and recursive
// mapping/struct layouts. AST identifiers and compiler-generated IDs are omitted.
const baselines = [
  [
    "PlatformRevenueRouter",
    "PlatformCommunityRouter",
    26,
    247,
    "c5102e721d509dc568dd0825389851b2b62ab97701d576afafa4cfb499d26a9d",
  ],
  [
    "GardensMarkeeRouter",
    "PlatformRevenueRouter",
    18,
    197,
    "10261f6eaf614ee45c31b25707248d0ced41e837c9d7a6913d771476d10ce10d",
  ],
  [
    "SquidGardensRevenueReceiver",
    "PlatformRevenueReceiver",
    13,
    201,
    "a5259cb3497753de3757162270004efa38a9861587007aa64904e96efb925681",
  ],
];
const out = fileURLToPath(new URL("../out/", import.meta.url));
function normalized(layout) {
  const field = (f) => ({
    label: f.label,
    slot: f.slot,
    offset: f.offset,
    type: type(f.type),
  });
  const type = (id) => {
    const t = layout.types[id];
    return {
      label: t.label,
      encoding: t.encoding,
      numberOfBytes: t.numberOfBytes,
      ...(t.key ? { key: type(t.key), value: type(t.value) } : {}),
      ...(t.base ? { base: type(t.base) } : {}),
      ...(t.members ? { members: t.members.map(field) } : {}),
    };
  };
  return layout.storage.map(field);
}
for (const [legacy, next, count, firstNewSlot, hash] of baselines) {
  const load = (name) =>
    JSON.parse(readFileSync(`${out}/${name}.sol/${name}.json`)).storageLayout;
  const original = normalized(load(legacy));
  const upgraded = normalized(load(next));
  assert.equal(
    original.length,
    count,
    `${legacy}: frozen storage count changed`,
  );
  assert.equal(
    createHash("sha256").update(JSON.stringify(original)).digest("hex"),
    hash,
    `${legacy}: pre-upgrade layout changed`,
  );
  assert.deepEqual(
    upgraded.slice(0, count),
    original,
    `${next}: legacy prefix changed`,
  );
  assert.equal(
    Number(upgraded[count].slot),
    firstNewSlot,
    `${next}: new fields overlap legacy storage`,
  );
  console.log(
    `${legacy} -> ${next}: all ${count} legacy fields unchanged; additions start at ${firstNewSlot}`,
  );
}
