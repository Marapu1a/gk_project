// src/handlers/supervision/upsertSupervisionDistributionHandler.ts
import { FastifyRequest, FastifyReply } from 'fastify';
import { CycleStatus } from '@prisma/client';
import { getDistributionTotal } from '../../domain/supervision/cycleSupervision';
import { prisma } from '../../lib/prisma';
import {
  supervisionDistributionSchema,
  SupervisionDistributionInput,
} from '../../schemas/supervisionDistributionSchema';
import { getCycleSupervisionTotals } from '../../utils/getCycleSupervisionTotals';
import { getSupervisorBonusPracticeHours } from '../../utils/getSupervisorBonusPracticeHours';

export async function upsertSupervisionDistributionHandler(
  req: FastifyRequest,
  reply: FastifyReply
) {
  const userId = req.user?.userId;

  if (!userId) {
    return reply.code(401).send({ error: 'Не авторизован' });
  }

  const parsed = supervisionDistributionSchema.safeParse(req.body);

  if (!parsed.success) {
    return reply.code(400).send({
      error: 'Неверные данные',
      details: parsed.error.flatten(),
    });
  }

  const activeCycle = await prisma.certificationCycle.findFirst({
    where: {
      userId,
      status: CycleStatus.ACTIVE,
    },
    select: {
      id: true,
      targetLevel: true,
      type: true,
    },
  });

  if (!activeCycle) {
    return reply.code(400).send({ error: 'NO_ACTIVE_CYCLE' });
  }

  const { value: bonusPractice } = await getSupervisorBonusPracticeHours(userId, activeCycle);

  const payload = normalize(parsed.data);
  const distributedTotal = getDistributionTotal(payload);
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${activeCycle.id}))`;
    const cycle = await tx.certificationCycle.findUnique({
      where: { id: activeCycle.id },
      select: { status: true },
    });
    if (cycle?.status !== CycleStatus.ACTIVE) return { error: 'NO_ACTIVE_CYCLE' } as const;

    const totals = await getCycleSupervisionTotals(
      activeCycle.id, activeCycle.targetLevel, bonusPractice, tx,
    );
    if (totals.adminCorrection) return { error: 'DISTRIBUTION_MANAGED_BY_ADMIN' } as const;
    const availableSupervision = Math.max(0, round2(
      totals.supervisionConfirmed - totals.creditedSupervision -
        getDistributionTotal(totals.confirmedRecordDistribution),
    ));
    if (Math.abs(distributedTotal - availableSupervision) >= 0.01) {
      return {
        error: 'INVALID_DISTRIBUTION_SUM',
        details: { availableSupervision, distributedTotal, difference: round2(distributedTotal - availableSupervision) },
      } as const;
    }

    const distribution = await tx.supervisionDistribution.upsert({
      where: { cycleId: activeCycle.id },
      update: payload,
      create: { cycleId: activeCycle.id, ...payload },
    });
    return { success: true, distribution } as const;
  });

  return 'error' in result ? reply.code(400).send(result) : reply.send(result);
}

function normalize(data: SupervisionDistributionInput): SupervisionDistributionInput {
  return {
    directIndividual: round2(data.directIndividual),
    directGroup: round2(data.directGroup),
    nonObservingIndividual: round2(data.nonObservingIndividual),
    nonObservingGroup: round2(data.nonObservingGroup),
  };
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}
