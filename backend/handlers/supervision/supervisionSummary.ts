// src/handlers/supervision/supervisionSummary.ts
import { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../../lib/prisma';
import {
  CycleStatus,
  TargetLevel,
  CycleType,
} from '@prisma/client';
import { getCycleSupervisionTotals } from '../../utils/getCycleSupervisionTotals';
import { getSupervisorBonusPracticeHours } from '../../utils/getSupervisorBonusPracticeHours';
import { separateLegacyPracticeFromBalance } from '../../domain/supervision/practiceBreakdown';
import { getCycleMentorshipTotal } from '../../utils/getCycleMentorshipTotal';

type SummaryTotals = {
  practice: number;
  supervision: number;
  supervisor: number; // менторские часы
};

type PracticeBreakdown = {
  total: number;
  legacy: number;
  implementing: number;
  programming: number;
  bonus: number;
};

type PendingPracticeBreakdown = {
  total: number;
  legacy: number;
  implementing: number;
  programming: number;
};

type Distribution = {
  directIndividual: number;
  directGroup: number;
  nonObservingIndividual: number;
  nonObservingGroup: number;
};

type SupervisionBreakdown = {
  total: number;
  direct: number;
  nonObserving: number;
  directIndividual: number;
  directGroup: number;
  nonObservingIndividual: number;
  nonObservingGroup: number;
  distributedTotal: number;
  remaining: number;
};


export async function supervisionSummaryHandler(req: FastifyRequest, reply: FastifyReply) {
  const { user } = req as any;
  if (!user?.userId) return reply.code(401).send({ error: 'Не авторизован' });

  const dbUser = await prisma.user.findUnique({
    where: { id: user.userId },
    select: {
      id: true,
      groups: { select: { group: { select: { name: true, rank: true } } } },
    },
  });

  if (!dbUser) return reply.code(404).send({ error: 'Пользователь не найден' });

  const activeCycle = await prisma.certificationCycle.findFirst({
    where: { userId: user.userId, status: CycleStatus.ACTIVE },
    select: { id: true, targetLevel: true, type: true },
  });

  if (!activeCycle) {
    return reply.send({
      required: null,
      percent: null,
      usable: emptyTotals(),
      pending: emptyTotals(),
      mentor: null,
      bonus: null,
      distribution: null,
      pendingDistribution: emptyDistribution(),
      practiceBreakdown: emptyPracticeBreakdown(),
      pendingPracticeBreakdown: emptyPendingPracticeBreakdown(),
      supervisionBreakdown: emptySupervisionBreakdown(),
    });
  }

  const groups = dbUser.groups.map((g) => g.group).sort((a, b) => b.rank - a.rank);
  const current = groups[0]?.name;

  const isRenewal = activeCycle.type === CycleType.RENEWAL;
  const isExperiencedSupervisor = current === 'Опытный Супервизор';

  // Experienced supervisors have no hour requirements for certification or renewal —
  // consistent with the same bypass in buildExamReadiness.
  const shouldShowMentor = !isExperiencedSupervisor && (isRenewal
    ? activeCycle.targetLevel === TargetLevel.SUPERVISOR
    : current === 'Супервизор');

  const { value: bonusPractice, sourceCycleId: bonusSourceCycleId } =
    await getSupervisorBonusPracticeHours(user.userId, activeCycle);

  const [cycleTotals, mentorshipTotals] = await Promise.all([
    getCycleSupervisionTotals(activeCycle.id, activeCycle.targetLevel, bonusPractice),
    getCycleMentorshipTotal(activeCycle.id),
  ]);
  const reqSet = isExperiencedSupervisor ? null : cycleTotals.requirements;
  const practiceCorrection = cycleTotals.adminCorrection;

  const usable: SummaryTotals = {
    practice: cycleTotals.practiceConfirmed,
    supervision: cycleTotals.supervisionConfirmed,
    supervisor: mentorshipTotals.confirmed,
  };

  const pending: SummaryTotals = {
    practice: cycleTotals.practicePending,
    supervision: cycleTotals.supervisionPending,
    supervisor: mentorshipTotals.pending,
  };

  const legacyPractice = practiceCorrection ? 0 : cycleTotals.confirmedBreakdown.legacy;
  const modernPractice = separateLegacyPracticeFromBalance({
    implementing: cycleTotals.practiceImplementingConfirmedRaw,
    programming: cycleTotals.practiceProgrammingConfirmedRaw,
    legacy: legacyPractice,
  });
  const practiceBreakdown: PracticeBreakdown = {
    total: cycleTotals.practiceConfirmed,
    legacy: legacyPractice,
    implementing: modernPractice.implementing,
    programming: modernPractice.programming,
    bonus: bonusPractice,
  };

  const pendingPracticeBreakdown: PendingPracticeBreakdown = {
    total: cycleTotals.practicePending,
    legacy: cycleTotals.pendingBreakdown.legacy,
    ...separateLegacyPracticeFromBalance(cycleTotals.pendingBreakdown),
  };

  const confirmedDistribution = cycleTotals.practiceDistributionConfirmed;
  const distribution = Object.values(confirmedDistribution).some((hours) => hours > 0)
    ? confirmedDistribution
    : null;
  const pendingDistribution = roundDistribution(cycleTotals.practiceDistributionPending);

  const supervisionBreakdown = cycleTotals.supervisionBreakdown;

  if (!reqSet) {
    const mentor = shouldShowMentor ? calcMentor(usable, pending, 24) : null;

    return reply.send({
      required: null,
      percent: null,
      usable,
      pending,
      mentor,
      bonus: bonusPractice > 0 ? { practice: bonusPractice, fromCycleId: bonusSourceCycleId } : null,
      distribution,
      pendingDistribution,
      practiceBreakdown,
      pendingPracticeBreakdown,
      supervisionBreakdown,
    });
  }

  const percent = {
    practice:
      reqSet.practice > 0
        ? Math.floor((Math.min(usable.practice, reqSet.practice) / reqSet.practice) * 100)
        : 0,
    supervision:
      reqSet.supervision > 0
        ? Math.floor((Math.min(usable.supervision, reqSet.supervision) / reqSet.supervision) * 100)
        : 0,
    supervisor:
      reqSet.supervisor > 0
        ? Math.floor((Math.min(usable.supervisor, reqSet.supervisor) / reqSet.supervisor) * 100)
        : 0,
  };

  const mentor = shouldShowMentor && reqSet.supervisor > 0
    ? calcMentor(usable, pending, reqSet.supervisor)
    : null;

  return reply.send({
    required: reqSet,
    percent,
    usable,
    pending,
    mentor,
    bonus: bonusPractice > 0 ? { practice: bonusPractice, fromCycleId: bonusSourceCycleId } : null,
    distribution,
    pendingDistribution,
    practiceBreakdown,
    pendingPracticeBreakdown,
    supervisionBreakdown,
  });
}

// ================= helpers ==================

function emptyTotals(): SummaryTotals {
  return { practice: 0, supervision: 0, supervisor: 0 };
}

function emptyDistribution(): Distribution {
  return {
    directIndividual: 0,
    directGroup: 0,
    nonObservingIndividual: 0,
    nonObservingGroup: 0,
  };
}

function emptyPracticeBreakdown(): PracticeBreakdown {
  return {
    total: 0,
    legacy: 0,
    implementing: 0,
    programming: 0,
    bonus: 0,
  };
}

function emptyPendingPracticeBreakdown(): PendingPracticeBreakdown {
  return {
    total: 0,
    legacy: 0,
    implementing: 0,
    programming: 0,
  };
}

function emptySupervisionBreakdown(): SupervisionBreakdown {
  return {
    total: 0,
    direct: 0,
    nonObserving: 0,
    directIndividual: 0,
    directGroup: 0,
    nonObservingIndividual: 0,
    nonObservingGroup: 0,
    distributedTotal: 0,
    remaining: 0,
  };
}

function roundDistribution(distribution: Distribution): Distribution {
  return {
    directIndividual: round2(distribution.directIndividual),
    directGroup: round2(distribution.directGroup),
    nonObservingIndividual: round2(distribution.nonObservingIndividual),
    nonObservingGroup: round2(distribution.nonObservingGroup),
  };
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function calcMentor(usable: SummaryTotals, pending: SummaryTotals, requiredTotal: number) {
  const total = usable.supervisor;
  const percent = requiredTotal > 0 ? Math.floor((Math.min(total, requiredTotal) / requiredTotal) * 100) : 0;
  return { total, required: requiredTotal, percent, pending: pending.supervisor };
}
