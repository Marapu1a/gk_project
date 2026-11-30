// src/handlers/admin/supervision/getUserSupervisionMatrixAdminHandler.ts
import { FastifyRequest, FastifyReply, RouteGenericInterface } from 'fastify';
import { prisma } from '../../../lib/prisma';
import {
  PracticeLevel,
  RecordStatus,
  CycleStatus,
} from '@prisma/client';
import { getCycleSupervisionTotals } from '../../../utils/getCycleSupervisionTotals';
import { getSupervisorBonusPracticeHours } from '../../../utils/getSupervisorBonusPracticeHours';
import { getCycleMentorshipTotal } from '../../../utils/getCycleMentorshipTotal';

type Level = 'PRACTICE' | 'SUPERVISION' | 'SUPERVISOR';
const STATUSES: RecordStatus[] = ['CONFIRMED', 'UNCONFIRMED'];

interface Route extends RouteGenericInterface {
  Params: { userId: string };
}

type SupervisionSummary = { practice: number; supervision: number; supervisor: number };
type PracticeAgg = { legacy: number; implementing: number; programming: number; supervisor: number };
export async function getUserSupervisionMatrixAdminHandler(req: FastifyRequest<Route>, reply: FastifyReply) {
  const { userId } = req.params;

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      fullName: true,
      groups: { select: { group: { select: { name: true, rank: true } } } },
    },
  });
  if (!user) return reply.code(404).send({ error: 'Пользователь не найден' });

  const groups = user.groups.map((g) => g.group).sort((a, b) => b.rank - a.rank);
  const current = groups[0]?.name ?? null;

  // ACTIVE cycle обязателен: в эпоху циклов админ смотрит матрицу только внутри цикла
  const activeCycle = await prisma.certificationCycle.findFirst({
    where: { userId, status: CycleStatus.ACTIVE },
    select: { id: true, targetLevel: true, type: true },
  });
  if (!activeCycle) return reply.code(400).send({ error: 'NO_ACTIVE_CYCLE' });

  // ===== matrix aggregation (ТОЛЬКО ACTIVE cycle) =====
  const [grouped, confirmedHours, mentorshipTotals] = await Promise.all([
    prisma.supervisionHour.groupBy({
      by: ['type', 'status'],
      where: {
        record: { userId, cycleId: activeCycle.id },
        status: { in: STATUSES },
      },
      _sum: { value: true },
    }),
    prisma.supervisionHour.findMany({
      where: {
        record: { userId, cycleId: activeCycle.id },
        status: RecordStatus.CONFIRMED,
      },
      select: { type: true, value: true },
    }),
    getCycleMentorshipTotal(activeCycle.id),
  ]);
  const mentorCorrection = mentorshipTotals.adminCorrection;

  const matrix = matrixEmpty();
  for (const g of grouped) {
    const lvl = normalize(g.type);
    if (!lvl) continue;
    matrix[lvl][g.status as RecordStatus] = g._sum.value ?? 0;
  }

  const isBasicSupervisor = current === 'Супервизор';
  const confirmedAgg = aggregate(confirmedHours);
  const { value: bonusPractice, sourceCycleId: bonusSourceCycleId } =
    await getSupervisorBonusPracticeHours(userId, activeCycle);

  const cycleTotals = await getCycleSupervisionTotals(
    activeCycle.id,
    activeCycle.targetLevel,
    bonusPractice,
  );
  const practiceCorrection = cycleTotals.adminCorrection;
  const required = cycleTotals.requirements;

  const usable: SupervisionSummary = {
    practice: cycleTotals.practiceConfirmed,
    supervision: cycleTotals.supervisionConfirmed,
    supervisor: mentorshipTotals.confirmed,
  };
  const pending: SupervisionSummary = {
    practice: cycleTotals.practicePending,
    supervision: cycleTotals.supervisionPending,
    supervisor: mentorshipTotals.pending,
  };

  const percent = {
    practice:
      required.practice > 0
        ? Math.floor((Math.min(usable.practice, required.practice) / required.practice) * 100)
        : 0,
    supervision:
      required.supervision > 0
        ? Math.floor((Math.min(usable.supervision, required.supervision) / required.supervision) * 100)
        : 0,
    supervisor: 0,
  };

  // для админ-матрицы показываем авто-часы в SUPERVISION-ячейке
  if (practiceCorrection) {
    matrix.PRACTICE.CONFIRMED = round2(
      cycleTotals.practiceImplementingConfirmedRaw + cycleTotals.practiceProgrammingConfirmedRaw,
    );
  }
  matrix.SUPERVISION.CONFIRMED = usable.supervision;
  matrix.SUPERVISION.UNCONFIRMED = pending.supervision;
  if (mentorCorrection) {
    matrix.SUPERVISOR.CONFIRMED = mentorshipTotals.confirmed;
  }

  return reply.send({
    user: short(user),
    cycle: { id: activeCycle.id, targetLevel: activeCycle.targetLevel, status: CycleStatus.ACTIVE },
    matrix,
    summary: {
      required,
      percent,
      usable,
      pending,
      bonus: bonusPractice > 0 ? { practice: bonusPractice, fromCycleId: bonusSourceCycleId } : null,
      mentor: isBasicSupervisor ? mentor(usable, pending) : null,
      practiceBreakdown: practiceCorrection
        ? {
            total: cycleTotals.practiceConfirmed,
            legacy: 0,
            implementing: cycleTotals.practiceImplementingConfirmedRaw,
            programming: cycleTotals.practiceProgrammingConfirmedRaw,
            bonus: round2(bonusPractice),
          }
        : practiceBreakdown(confirmedAgg, bonusPractice),
      supervisionBreakdown: cycleTotals.supervisionBreakdown,
      editableDistribution: cycleTotals.editableDistribution,
      creditedSupervision: cycleTotals.creditedSupervision,
      correctionRevision: cycleTotals.correctionRevision,
    },
  });
}

// ================= helpers ===================
function normalize(type: PracticeLevel | string): Level | null {
  if (
    type === PracticeLevel.INSTRUCTOR ||
    type === PracticeLevel.PRACTICE ||
    type === PracticeLevel.IMPLEMENTING ||
    type === PracticeLevel.PROGRAMMING
  ) {
    return 'PRACTICE';
  }
  if (type === PracticeLevel.SUPERVISOR) return 'SUPERVISOR';
  // SUPERVISION/ CURATOR etc. руками не вводим и не агрегируем как "ручные"
  return null;
}

function matrixEmpty(): Record<Level, Record<RecordStatus, number>> {
  const empty = {
    CONFIRMED: 0,
    UNCONFIRMED: 0,
    PARTIALLY_CONFIRMED: 0,
    REJECTED: 0,
    SPENT: 0,
  };

  return {
    PRACTICE: { ...empty },
    SUPERVISION: { ...empty },
    SUPERVISOR: { ...empty },
  };
}

function aggregate(rows: Array<{ type: PracticeLevel; value: number }>): PracticeAgg {
  const result: PracticeAgg = { legacy: 0, implementing: 0, programming: 0, supervisor: 0 };

  for (const row of rows) {
    if (row.type === PracticeLevel.PRACTICE) result.legacy += row.value;
    if (row.type === PracticeLevel.IMPLEMENTING) result.implementing += row.value;
    if (row.type === PracticeLevel.PROGRAMMING) result.programming += row.value;
    if (row.type === PracticeLevel.SUPERVISOR) result.supervisor += row.value;
  }

  return result;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function practiceBreakdown(agg: PracticeAgg, bonus: number) {
  return {
    total: round2(agg.legacy + agg.implementing + agg.programming + bonus),
    legacy: round2(agg.legacy),
    implementing: round2(agg.implementing),
    programming: round2(agg.programming),
    bonus: round2(bonus),
  };
}

function mentor(u: SupervisionSummary, p: SupervisionSummary) {
  const total = u.supervisor;
  const required = 24;
  return { total, required, percent: Math.floor((total / required) * 100), pending: p.supervisor };
}

function short(u: any) {
  return { id: u.id, email: u.email, fullName: u.fullName };
}
