import { Prisma, RecordStatus } from '@prisma/client';

export function cancelCompletedCycleRequests(
  tx: Prisma.TransactionClient,
  cycleId: string,
  cancelledAt: Date,
) {
  return tx.supervisionHour.updateMany({
    where: { status: RecordStatus.UNCONFIRMED, record: { cycleId } },
    data: {
      status: RecordStatus.REJECTED,
      rejectedReason: 'Заявка отменена автоматически: цикл сертификации завершён.',
      reviewedAt: cancelledAt,
      reviewedById: null,
    },
  });
}
