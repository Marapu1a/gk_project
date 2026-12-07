type ExportedConsent = {
  documentVersion: string;
  acceptedItems: unknown;
};

function readCheckboxes(raw: unknown) {
  const checks = new Map<string, boolean>();

  function read(value: unknown) {
    if (typeof value === 'string') {
      checks.set(value, true);
    } else if (Array.isArray(value)) {
      value.forEach(read);
    } else if (value && typeof value === 'object') {
      const item = value as Record<string, unknown>;
      if (typeof item.code === 'string') {
        checks.set(item.code, item.accepted === undefined || item.accepted === true);
        return;
      }
      for (const [key, checked] of Object.entries(item)) {
        if (typeof checked === 'boolean') checks.set(key, checked);
        else if (checked && typeof checked === 'object') read(checked);
      }
    }
  }

  read(raw);
  return checks;
}

function checkboxText(checked: boolean | undefined) {
  return checked === undefined ? '' : checked ? 'Да' : 'Нет';
}

export function getConsentExportFields(consent?: ExportedConsent | null) {
  const checks = readCheckboxes(consent?.acceptedItems);
  const processing = checks.get('PD_PROCESSING_ACCEPTED');
  const policyAcknowledged = checks.get('PRIVACY_POLICY_ACK');
  const userAgreement = checks.get('USER_AGREEMENT_ACCEPTED');

  return {
    consentAccepted: consent ? 'Да' : 'Нет',
    cbPublicOffer: checkboxText(checks.get('PUBLIC_OFFER_ACCEPTED')),
    cbPdProcessing: processing === undefined && policyAcknowledged === true
      ? 'Только ознакомление с политикой'
      : checkboxText(processing),
    cbUserAgreement: userAgreement === undefined && ['v1', 'v2'].includes(consent?.documentVersion ?? '')
      ? 'Отдельно не запрашивалось'
      : checkboxText(userAgreement),
    cbTransborder: checkboxText(
      checks.get('TRANSBORDER_PD_TRANSFER') ?? checks.get('TRANSBORDER_PD_TRANSFER_ACCEPTED'),
    ),
    cbInfoMailing: checkboxText(
      checks.get('EMAIL_MARKETING_ACCEPTED') ?? checks.get('INFO_MAILING_ACCEPTED'),
    ),
  };
}
