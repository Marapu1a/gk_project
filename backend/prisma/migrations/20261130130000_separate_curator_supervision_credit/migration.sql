BEGIN;

ALTER TABLE "CertificationCycle"
  ADD COLUMN "separateCuratorSupervisionCredit" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CertificationCycle"
  ALTER COLUMN "separateCuratorSupervisionCredit" SET DEFAULT true;

-- The August 24 backfill and relocation journals identify these exact rows.
-- Leave a row untouched if its distribution has changed since then.
WITH source("cycleId", "id") AS (
  VALUES
    ('cmsg9mws400gdqh013gmwg7a6', 'cmt6tu6rc0013md4betvuhgng'),
    ('cmowokozq00gqpf01s3bpdvv8', 'cmt6tu6rj0014md4b3zhz2nac'),
    ('cms693l3k001hqh0159q4zai7', 'cmt6tu6s80017md4b2bjrcffm')
), moved AS (
  UPDATE "SupervisionDistribution" d
  SET "nonObservingIndividual" = 0
  FROM source s
  WHERE d.id = s.id AND d."cycleId" = s."cycleId"
    AND d."directIndividual" = 0 AND d."directGroup" = 0
    AND d."nonObservingIndividual" = 25 AND d."nonObservingGroup" = 0
  RETURNING d."cycleId"
)
UPDATE "CertificationCycle" c SET "separateCuratorSupervisionCredit" = true
FROM moved WHERE c.id = moved."cycleId";

WITH verified("cycleId", "id", hours) AS (
  VALUES
    ('cmmzznvmf0033la35bpo5norz', 'cmnj1lq9s00aglf01kny1pc9r', 30),
    ('cmnkgqexd0003ob01p13m4k36', 'cmrdb1460025ppn01896abssz', 45),
    ('cmnrepd4k0011ny01j629oxu2', 'cmp458mo30106pf0167ehnc2c', 75)
), moved AS (
  UPDATE "SupervisionRecord" r
  SET "draftNonObservingIndividual" = v.hours - 25
  FROM verified v
  WHERE r.id = v.id AND r."cycleId" = v."cycleId"
    AND r."draftDirectIndividual" = 0 AND r."draftDirectGroup" = 0
    AND r."draftNonObservingIndividual" = v.hours AND r."draftNonObservingGroup" = 0
  RETURNING r."cycleId"
)
UPDATE "CertificationCycle" c SET "separateCuratorSupervisionCredit" = true
FROM moved WHERE c.id = moved."cycleId";

-- Empty active cycles have no stored allocation that could include the credit.
UPDATE "CertificationCycle" c
SET "separateCuratorSupervisionCredit" = true
WHERE c.status = 'ACTIVE'
  AND NOT EXISTS (SELECT 1 FROM "SupervisionRecord" r WHERE r."cycleId" = c.id)
  AND NOT EXISTS (SELECT 1 FROM "SupervisionDistribution" d WHERE d."cycleId" = c.id)
  AND NOT EXISTS (SELECT 1 FROM "SupervisionAdminCorrection" a WHERE a."cycleId" = c.id);

COMMIT;
