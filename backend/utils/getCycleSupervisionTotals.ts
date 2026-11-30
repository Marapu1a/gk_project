// src/utils/getCycleSupervisionTotals.ts
import { prisma } from '../lib/prisma';
import { createHash } from 'node:crypto';
import { PracticeLevel, TargetLevel, CycleType, Prisma, SupervisionAdminCorrectionKind } from '@prisma/client';
import {
  getCycleSupervisionRequirements,
  getPracticeSupervisionAllowance,
  getDistributionTotal,
} from '../domain/supervision/cycleSupervision';
import { aggregatePracticeBreakdown } from '../domain/supervision/practiceBreakdown';
import {
  resolveCumulativePracticeBalance,
  resolveCumulativePracticeDistribution,
} from '../domain/supervision/practiceBalance';

export async function getCycleSupervisionTotals(
  cycleId: string,
  targetLevel: TargetLevel,
  extraConfirmedPracticeHours = 0,
  db: Prisma.TransactionClient = prisma,
) {
  const practiceTypes = [
    PracticeLevel.PRACTICE,
    PracticeLevel.IMPLEMENTING,
    PracticeLevel.PROGRAMMING,
  ];

  const [
    cycle,
    confirmed,
    pending,
    adminCorrection,
    confirmedDistributionRecords,
    pendingDistributionRecords,
    legacyDistribution,
  ] = await Promise.all([
    db.certificationCycle.findUnique({
      where: { id: cycleId },
      select: { type: true, separateCuratorSupervisionCredit: true },
    }),
    db.supervisionHour.groupBy({
      by: ['type'],
      where: {
        status: 'CONFIRMED',
        type: { in: practiceTypes },
        record: { cycleId },
      },
      _sum: { value: true },
    }),
    db.supervisionHour.groupBy({
      by: ['type'],
      where: {
        status: 'UNCONFIRMED',
        type: { in: practiceTypes },
        record: { cycleId },
      },
      _sum: { value: true },
    }),
    db.supervisionAdminCorrection.findUnique({
      where: {
        cycleId_kind: {
          cycleId,
          kind: SupervisionAdminCorrectionKind.PRACTICE,
        },
      },
      select: {
        id: true,
        implementing: true,
        programming: true,
        directIndividual: true,
        directGroup: true,
        nonObservingIndividual: true,
        nonObservingGroup: true,
        updatedAt: true,
      },
    }),
    db.supervisionRecord.findMany({
      where: {
        cycleId,
        hours: {
          some: {
            status: 'CONFIRMED',
            type: { in: practiceTypes },
          },
          every: { status: 'CONFIRMED' },
        },
      },
      select: {
        draftDirectIndividual: true,
        draftDirectGroup: true,
        draftNonObservingIndividual: true,
        draftNonObservingGroup: true,
        hours: {
          where: {
            status: 'CONFIRMED',
            type: { in: practiceTypes },
          },
          select: { reviewedAt: true },
        },
      },
    }),
    db.supervisionRecord.findMany({
      where: {
        cycleId,
        hours: {
          some: {
            status: 'UNCONFIRMED',
            type: { in: practiceTypes },
          },
          every: { status: 'UNCONFIRMED' },
        },
      },
      select: {
        draftDirectIndividual: true,
        draftDirectGroup: true,
        draftNonObservingIndividual: true,
        draftNonObservingGroup: true,
      },
    }),
    db.supervisionDistribution.findUnique({ where: { cycleId } }),
  ]);

  const confirmedBreakdown = aggregatePracticeBreakdown(confirmed);
  const pendingBreakdown = aggregatePracticeBreakdown(pending);
  const confirmedRowsAfterCorrection = adminCorrection
    ? await db.supervisionHour.groupBy({
          by: ['type'],
          where: {
            status: 'CONFIRMED',
            type: { in: practiceTypes },
            reviewedAt: { gt: adminCorrection.updatedAt },
            record: { cycleId },
          },
          _sum: { value: true },
        })
    : null;
  const confirmedAfterCorrection = confirmedRowsAfterCorrection
    ? aggregatePracticeBreakdown(confirmedRowsAfterCorrection)
    : confirmedBreakdown;
  const effectiveRawBalance = resolveCumulativePracticeBalance({
    confirmed: confirmedAfterCorrection,
    correction: adminCorrection,
  });
  const practiceConfirmedRaw = round2(
    effectiveRawBalance.implementing + effectiveRawBalance.programming,
  );
  const practicePending = pendingBreakdown.total;

  const confirmedBalance = resolveCumulativePracticeBalance({
    confirmed: effectiveRawBalance,
    neutralBonus: extraConfirmedPracticeHours,
  });

  const effectiveDistributionRecords = adminCorrection
    ? confirmedDistributionRecords.filter((record) =>
        record.hours.some(
          (hour) => hour.reviewedAt != null && hour.reviewedAt > adminCorrection.updatedAt,
        ),
      )
    : confirmedDistributionRecords;
  const addedDistribution = sumDistribution(effectiveDistributionRecords);
  const editableDistribution = resolveCumulativePracticeDistribution({
    correction: adminCorrection ?? legacyDistribution,
    added: addedDistribution,
  });
  const practiceDistributionPending = sumDistribution(pendingDistributionRecords);

  const practiceConfirmed = practiceConfirmedRaw + extraConfirmedPracticeHours;
  const practiceTotalWithPending = practiceConfirmed + practicePending;

  const requirements = getCycleSupervisionRequirements(
    targetLevel, cycle?.type ?? CycleType.CERTIFICATION,
  );
  const allowance = (practice: number) => getPracticeSupervisionAllowance({
    practice,
    bonusPractice: extraConfirmedPracticeHours,
    separateCredit: cycle?.separateCuratorSupervisionCredit ?? false,
    requirements,
  });
  const confirmedAllowance = allowance(practiceConfirmedRaw);
  const practiceDistributionConfirmed = {
    ...editableDistribution,
    nonObservingIndividual: round2(
      editableDistribution.nonObservingIndividual + confirmedAllowance.credited,
    ),
  };
  const supervisionConfirmed = confirmedAllowance.total;
  const supervisionTotalWithPending = allowance(practiceConfirmedRaw + practicePending).total;

  const supervisionPending = Math.max(0, round2(supervisionTotalWithPending - supervisionConfirmed));
  const distributedTotal = getDistributionTotal(practiceDistributionConfirmed);
  const supervisionBreakdown = {
    total: supervisionConfirmed,
    ...practiceDistributionConfirmed,
    direct: round2(practiceDistributionConfirmed.directIndividual + practiceDistributionConfirmed.directGroup),
    nonObserving: round2(practiceDistributionConfirmed.nonObservingIndividual + practiceDistributionConfirmed.nonObservingGroup),
    distributedTotal,
    remaining: Math.max(0, round2(supervisionConfirmed - distributedTotal)),
    excess: Math.max(0, round2(distributedTotal - supervisionConfirmed)),
    credited: confirmedAllowance.credited,
  };
  const correctionRevision = createHash('sha256').update(JSON.stringify([
    cycleId,
    effectiveRawBalance,
    editableDistribution,
    confirmedAllowance.credited,
    requirements,
    adminCorrection?.updatedAt,
  ])).digest('hex');

  return {
    practiceConfirmedRaw,
    practiceConfirmed,
    practicePending,
    practiceTotalWithPending,
    practiceImplementingConfirmedRaw: effectiveRawBalance.implementing,
    practiceProgrammingConfirmedRaw: effectiveRawBalance.programming,
    practiceImplementingConfirmed: confirmedBalance.implementing,
    practiceProgrammingConfirmed: confirmedBalance.programming,
    practiceImplementingPending: pendingBreakdown.implementing,
    practiceProgrammingPending: pendingBreakdown.programming,
    extraConfirmedPracticeHours,

    supervisionConfirmed,
    supervisionPending,
    supervisionTotalWithPending,
    practiceDistributionConfirmed,
    supervisionBreakdown,
    editableDistribution,
    confirmedRecordDistribution: addedDistribution,
    creditedSupervision: confirmedAllowance.credited,
    correctionRevision,
    requirements,
    confirmedBreakdown,
    pendingBreakdown,
    practiceDistributionPending,
    adminCorrection,
  };
}

type DistributionRecord = {
  draftDirectIndividual: number | null;
  draftDirectGroup: number | null;
  draftNonObservingIndividual: number | null;
  draftNonObservingGroup: number | null;
};

function sumDistribution(records: DistributionRecord[]) {
  return records.reduce(
    (sum, record) => ({
      directIndividual: sum.directIndividual + (record.draftDirectIndividual ?? 0),
      directGroup: sum.directGroup + (record.draftDirectGroup ?? 0),
      nonObservingIndividual:
        sum.nonObservingIndividual + (record.draftNonObservingIndividual ?? 0),
      nonObservingGroup: sum.nonObservingGroup + (record.draftNonObservingGroup ?? 0),
    }),
    {
      directIndividual: 0,
      directGroup: 0,
      nonObservingIndividual: 0,
      nonObservingGroup: 0,
    },
  );
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}
