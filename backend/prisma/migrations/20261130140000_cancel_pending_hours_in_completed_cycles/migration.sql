UPDATE "SupervisionHour" h
SET "status" = 'REJECTED',
    "rejectedReason" = 'Заявка отменена автоматически: цикл сертификации завершён.',
    "reviewedAt" = CURRENT_TIMESTAMP,
    "reviewedById" = NULL
FROM "SupervisionRecord" r
JOIN "CertificationCycle" c ON c.id = r."cycleId"
WHERE h."recordId" = r.id
  AND h."status" = 'UNCONFIRMED'
  AND c."status" = 'COMPLETED';
