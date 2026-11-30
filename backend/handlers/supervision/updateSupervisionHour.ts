import { FastifyRequest, FastifyReply, RouteGenericInterface } from 'fastify';
import { prisma } from '../../lib/prisma';
import {
  PracticeLevel,
  CycleStatus,
  NotificationType,
  ReviewerCandidateKind,
} from '@prisma/client';
import { createNotification } from '../../utils/notifications';
import { reportOperationalFailure } from '../../lib/errorMonitoring';

interface UpdateSupervisionHourRoute extends RouteGenericInterface {
  Params: { id: string };
  Body: {
    status: 'CONFIRMED' | 'REJECTED';
    rejectedReason?: string;
  };
}

function normalizeNotificationType(type: PracticeLevel): 'PRACTICE' | 'SUPERVISION' | 'SUPERVISOR' {
  if (
    type === PracticeLevel.INSTRUCTOR ||
    type === PracticeLevel.PRACTICE ||
    type === PracticeLevel.IMPLEMENTING ||
    type === PracticeLevel.PROGRAMMING
  ) {
    return 'PRACTICE';
  }
  if (type === PracticeLevel.CURATOR) return 'SUPERVISION';
  if (type === PracticeLevel.SUPERVISOR) return 'SUPERVISOR';
  return 'SUPERVISION';
}

function notificationLabel(type: PracticeLevel) {
  const normalized = normalizeNotificationType(type);
  if (normalized === 'SUPERVISOR') return 'менторские часы';
  if (normalized === 'PRACTICE') return 'часы практики';
  return 'часы супервизии';
}

function relationKindForHour(type: PracticeLevel) {
  return type === PracticeLevel.SUPERVISOR || type === PracticeLevel.SUPERVISION
    ? ReviewerCandidateKind.MENTORSHIP
    : ReviewerCandidateKind.SUPERVISION;
}

export async function updateSupervisionHourHandler(
  req: FastifyRequest<UpdateSupervisionHourRoute>,
  reply: FastifyReply
) {
  const actorId = req.user?.userId;
  const actorRole = req.user?.role;
  const { id } = req.params;
  const desiredStatus = req.body?.status;
  const rejectedReasonRaw = req.body?.rejectedReason ?? '';

  if (!actorId) return reply.code(401).send({ error: 'Не авторизован' });

  if (desiredStatus !== 'CONFIRMED' && desiredStatus !== 'REJECTED') {
    return reply.code(400).send({ error: 'Недопустимый статус' });
  }

  if (actorRole === 'ADMIN') {
    return reply.code(403).send({ error: 'Администратор не проверяет часы в этой форме' });
  }

  const rejectedReason = rejectedReasonRaw.trim();
  if (desiredStatus === 'REJECTED' && !rejectedReason) {
    return reply.code(400).send({ error: 'Причина отклонения обязательна' });
  }

  const existing = await prisma.supervisionHour.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      reviewerId: true,
      type: true,
      recordId: true,
      record: { select: { userId: true, cycleId: true } },
    },
  });

  if (!existing) return reply.code(404).send({ error: 'Заявка не найдена' });

  const isAssignedReviewer = existing.reviewerId === actorId;
  const recordOwnerId = existing.record.userId;

  if (recordOwnerId === actorId) {
    return reply.code(403).send({ error: 'Нельзя проверять собственные часы' });
  }

  if (!existing.record.cycleId) {
    return reply.code(400).send({ error: 'SUPERVISION_NOT_LINKED_TO_CYCLE' });
  }
  const cycleId = existing.record.cycleId;

  const ownerActiveCycle = await prisma.certificationCycle.findFirst({
    where: { userId: recordOwnerId, status: CycleStatus.ACTIVE },
    select: { id: true },
  });

  if (!ownerActiveCycle || ownerActiveCycle.id !== existing.record.cycleId) {
    return reply.code(400).send({ error: 'SUPERVISION_NOT_IN_ACTIVE_CYCLE' });
  }

  const [actor, recordOwner] = await Promise.all([
    prisma.user.findUnique({
      where: { id: actorId },
      select: { fullName: true, groups: { select: { group: { select: { name: true } } } } },
    }),
    prisma.user.findUnique({
      where: { id: recordOwnerId },
      select: { groups: { select: { group: { select: { name: true } } } } },
    }),
  ]);

  const actorGroupNames = (actor?.groups ?? []).map((g) => g.group.name);
  const ownerGroupNames = (recordOwner?.groups ?? []).map((g) => g.group.name);

  const isActorExperiencedSupervisor = actorGroupNames.includes('Опытный Супервизор');
  const isActorSupervisor = actorGroupNames.includes('Супервизор') || isActorExperiencedSupervisor;

  const isOwnerInstructorOrCurator =
    ownerGroupNames.includes('Инструктор') || ownerGroupNames.includes('Куратор');

  const isPracticeHour =
    existing.type === PracticeLevel.PRACTICE ||
    existing.type === PracticeLevel.IMPLEMENTING ||
    existing.type === PracticeLevel.PROGRAMMING;

  const isMentorHour = existing.type === PracticeLevel.SUPERVISOR;

  const canUseAssigned = isAssignedReviewer && isActorSupervisor;

  let canReview = false;

  if (canUseAssigned) {
    canReview = true;
  } else if (isMentorHour) {
    canReview = isActorExperiencedSupervisor;
  } else if (isPracticeHour && isOwnerInstructorOrCurator) {
    canReview = isActorSupervisor;
  }

  if (!canReview) {
    return reply.code(403).send({ error: 'Доступ запрещён' });
  }

  const isFinal = existing.status === 'CONFIRMED' || existing.status === 'REJECTED';
  if (isFinal) {
    return reply.code(400).send({ error: 'Статус уже установлен и не может быть изменён' });
  }

  const reviewableHours = await prisma.supervisionHour.findMany({
    where: {
      recordId: existing.recordId,
      ...(existing.reviewerId ? { reviewerId: existing.reviewerId } : { id: existing.id }),
    },
    select: { id: true, status: true, type: true, value: true },
  });

  const finalHour = reviewableHours.find((hour) => hour.status === 'CONFIRMED' || hour.status === 'REJECTED');
  if (finalHour) {
    return reply.code(400).send({ error: 'Статус уже установлен и не может быть изменён' });
  }

  let updatedHours;
  try {
    updatedHours = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${cycleId}))`;
      const activeCycle = await tx.certificationCycle.findUnique({
        where: { id: cycleId }, select: { status: true },
      });
      if (activeCycle?.status !== CycleStatus.ACTIVE) throw new Error('HOURS_ALREADY_PROCESSED');
      const reviewedAt = new Date();
      const changed = await tx.supervisionHour.updateMany({
        where: {
          id: { in: reviewableHours.map((hour) => hour.id) },
          status: 'UNCONFIRMED',
        },
        data: {
          status: desiredStatus,
          reviewedAt,
          rejectedReason: desiredStatus === 'REJECTED' ? rejectedReason : null,
          reviewedById: actorId,
        },
      });
      if (changed.count !== reviewableHours.length) throw new Error('HOURS_ALREADY_PROCESSED');

      return tx.supervisionHour.findMany({
        where: { recordId: existing.recordId },
        orderBy: { id: 'asc' },
      });
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'HOURS_ALREADY_PROCESSED') {
      return reply.code(409).send({ error: 'Заявка уже обработана или сотрудничество завершено. Обновите страницу.' });
    }
    throw error;
  }

  try {
    const uniqueKinds = new Set(reviewableHours.map((hour) => normalizeNotificationType(hour.type)));
    const label = uniqueKinds.size === 1 ? notificationLabel(existing.type) : 'часы практики';
    const message =
      desiredStatus === 'CONFIRMED'
        ? `Ваши ${label} подтверждены (подтвердил(а) ${actor?.fullName ?? 'супервизор'})`
        : `Ваши ${label} отклонены. Откройте историю заявок, чтобы посмотреть детали.`;

    await createNotification({
      userId: recordOwnerId,
      type:
        relationKindForHour(existing.type) === ReviewerCandidateKind.MENTORSHIP
          ? NotificationType.MENTORSHIP
          : NotificationType.SUPERVISION,
      message,
      link: '/supervision/hours?panel=history',
    });
  } catch (err) {
    reportOperationalFailure(
      'supervision_review_notification',
      err,
      { userId: recordOwnerId, hourId: id, nextStatus: desiredStatus, requestId: req.id },
      req.log,
    );
  }

  return reply.send({
    success: true,
    updated: {
      id,
      recordId: existing.recordId,
      status: desiredStatus,
      reviewedAt: updatedHours.find((hour) => hour.id === id)?.reviewedAt ?? null,
      rejectedReason: desiredStatus === 'REJECTED' ? rejectedReason : null,
      reviewerId: existing.reviewerId,
      reviewedById: actorId,
      hours: updatedHours,
    },
  });
}
