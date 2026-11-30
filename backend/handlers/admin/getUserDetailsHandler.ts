// src/handlers/user/getUserFullDetails.ts
import { FastifyRequest, FastifyReply } from 'fastify';
import {
  CycleStatus,
  PracticeLevel,
  RecordStatus,
  ReviewerCandidateKind,
  ReviewerCandidateStatus,
} from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { buildExamReadiness } from '../examApplications/readiness';
import { withResolvedDocumentReviewRequestStatus } from '../documentReviewAdmin/documentReviewFileStatusUtils';

const SUPERVISION_TYPES = [
  PracticeLevel.INSTRUCTOR,
  PracticeLevel.CURATOR,
  PracticeLevel.PRACTICE,
  PracticeLevel.IMPLEMENTING,
  PracticeLevel.PROGRAMMING,
];

const MENTORSHIP_TYPES = [PracticeLevel.SUPERVISOR, PracticeLevel.SUPERVISION];

// Локальная нормализация: старые значения → новые логические категории
function normalizeLevel(type: string): string {
  if (type === 'INSTRUCTOR') return 'PRACTICE';
  if (type === 'CURATOR') return 'SUPERVISION';
  return type; // SUPERVISOR, PRACTICE, SUPERVISION — без изменений
}

async function countPendingReviewerRequests(
  reviewerId: string,
  relations: Array<{
    kind: ReviewerCandidateKind;
    status: ReviewerCandidateStatus;
    candidate: { id: string };
    cycle: { id: string };
  }>,
  kind: ReviewerCandidateKind,
) {
  const acceptedRelations = relations.filter(
    (relation) => relation.kind === kind && relation.status === ReviewerCandidateStatus.ACCEPTED,
  );

  if (!acceptedRelations.length) return 0;

  const types = kind === ReviewerCandidateKind.MENTORSHIP ? MENTORSHIP_TYPES : SUPERVISION_TYPES;

  return prisma.supervisionRecord.count({
    where: {
      OR: acceptedRelations.map((relation) => ({
        userId: relation.candidate.id,
        cycleId: relation.cycle.id,
      })),
      cycle: { status: CycleStatus.ACTIVE },
      hours: {
        some: {
          reviewerId,
          type: { in: types },
          status: RecordStatus.UNCONFIRMED,
        },
      },
    },
  });
}

export async function getUserFullDetailsHandler(req: FastifyRequest, reply: FastifyReply) {
  const { id } = req.params as { id: string };
  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      registrationNumber: true,
      fullName: true,
      fullNameLatin: true,
      phone: true,
      birthDate: true,
      country: true,
      city: true,
      avatarUrl: true,
      ibaoId: true,
      isProfileVisible: true,
      isEmailConfirmed: true,
      role: true,
      createdAt: true,
      archivedAt: true,
      archivedById: true,
      archiveReason: true,
      archiveRequestedAt: true,
      archiveRequestReason: true,
      externalSupervisorClaimStatus: true,
      externalSupervisorClaimedAt: true,
      externalSupervisorClaimReviewedAt: true,
      externalSupervisorClaimReviewedBy: true,

      targetLevel: true,
      targetLockRank: true,

      groups: { select: { group: { select: { id: true, name: true, rank: true } } } },

      candidateReviewerRelations: {
        where: {
          status: 'ACCEPTED',
          endedAt: null,
          cycle: { status: 'ACTIVE' },
          reviewer: { archivedAt: null },
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          kind: true,
          cycleId: true,
          reviewer: { select: { id: true, fullName: true, email: true } },
        },
      },
      reviewerCandidateRelations: {
        where: {
          cycle: { status: 'ACTIVE' },
          candidate: { archivedAt: null },
        },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          kind: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          candidate: {
            select: {
              id: true,
              email: true,
              fullName: true,
            },
          },
          cycle: {
            select: {
              id: true,
              targetLevel: true,
              startedAt: true,
            },
          },
        },
      },

      cycles: {
        where: { status: 'ACTIVE' },
        orderBy: { startedAt: 'desc' },
        take: 1,
        select: {
          id: true,
          type: true,
          status: true,
          targetLevel: true,
          startedAt: true,
          endedAt: true,
        },
      },

      certificates: {
        select: {
          id: true,
          number: true,
          title: true,
          issuedAt: true,
          expiresAt: true,
          isRenewal: true,
          comment: true,
          file: { select: { fileId: true, name: true } },
          group: { select: { id: true, name: true } },
          confirmedBy: { select: { email: true, fullName: true } },
        },
      },

      payments: {
        select: {
          id: true,
          type: true,
          targetLevel: true,
          status: true,
          comment: true,
          createdAt: true,
          requestedAt: true,
          confirmedAt: true,
        },
      },

      ceuRecords: {
        select: {
          id: true,
          eventName: true,
          eventDate: true,
          fileId: true,
          entries: {
            select: {
              id: true,
              category: true,
              value: true,
              status: true,
              reviewedAt: true,
              rejectedReason: true,
              reviewer: { select: { email: true, fullName: true } },
            },
          },
        },
      },

      supervisionRecords: {
        select: {
          id: true,
          cycleId: true,
          fileId: true,
          createdAt: true,
          hours: {
            select: {
              id: true,
              type: true,
              value: true,
              status: true,
              reviewedAt: true,
              rejectedReason: true,
              reviewer: { select: { email: true, fullName: true } },
            },
            orderBy: [{ reviewedAt: 'desc' }, { id: 'desc' }],
          },
        },
        orderBy: { createdAt: 'desc' },
      },

      uploadedFiles: {
        select: {
          id: true,
          fileId: true,
          name: true,
          mimeType: true,
          type: true,
          comment: true,
          createdAt: true,
          certificate: {
            select: { title: true, number: true, issuedAt: true, expiresAt: true },
          },
        },
      },

      documentReviewRequests: {
        select: {
          id: true,
          cycleId: true,
          status: true,
          reviewState: true,
          reviewClosedAt: true,
          reviewClosedById: true,
          paid: true,
          reviewerEmail: true,
          submittedAt: true,
          reviewedAt: true,
          comment: true,
          documents: { select: { fileId: true, name: true } },
          documentFiles: { select: { status: true } },
        },
      },

      examApplications: {
        select: {
          id: true,
          cycleId: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          cycle: {
            select: {
              id: true,
              type: true,
              status: true,
              targetLevel: true,
              startedAt: true,
            },
          },
        },
        orderBy: { updatedAt: 'desc' },
      },
    },
  });

  if (!user) return reply.code(404).send({ error: 'Пользователь не найден' });

  const groups = user.groups.map((g) => g.group);

  const supervisionRecords = user.supervisionRecords.map((r) => ({
    ...r,
    hours: r.hours.map((h) => ({ ...h, type: normalizeLevel(h.type) })),
  }));

  const activeCycle = user.cycles[0] ?? null;
  const { candidateReviewerRelations, ...userDetails } = user;
  const activeCooperations = candidateReviewerRelations
    .filter(({ cycleId }) => cycleId === activeCycle?.id)
    .map(({ id, kind, reviewer }) => ({ id, kind, reviewer }));
  const activeCycleExamApplication =
    user.examApplications.find((app) => app.cycleId && app.cycleId === activeCycle?.id) ??
    user.examApplications.find((app) => !app.cycleId) ??
    null;

  const latestCertificate =
    user.certificates
      .slice()
      .sort((a, b) =>
        new Date(b.issuedAt).getTime() - new Date(a.issuedAt).getTime() ||
        new Date(b.expiresAt).getTime() - new Date(a.expiresAt).getTime()
      )[0] ?? null;

  const examReadiness = await buildExamReadiness(user.id);
  const [supervisionPendingRequests, mentorshipPendingRequests] = await Promise.all([
    countPendingReviewerRequests(
      user.id,
      user.reviewerCandidateRelations,
      ReviewerCandidateKind.SUPERVISION,
    ),
    countPendingReviewerRequests(
      user.id,
      user.reviewerCandidateRelations,
      ReviewerCandidateKind.MENTORSHIP,
    ),
  ]);

  return reply.send({
    ...userDetails,
    activeCooperations,
    documentReviewRequests: user.documentReviewRequests.map(withResolvedDocumentReviewRequestStatus),
    groups,
    supervisionRecords,
    activeCycle,
    activeCycleExamApplication,
    latestCertificate,
    examReadiness,
    reviewerWorkload: {
      supervisionPendingRequests,
      mentorshipPendingRequests,
    },
    targetLevel: user.targetLevel,
    targetLockRank: user.targetLockRank,
  });
}
